// GET /api/budget/transactions on the node:sqlite D1 fake (synthetic data).
import { beforeEach, describe, expect, it } from 'vitest'
import type { SummaryResponse, TxnPage } from '../../../../src/lib/budget/types'
import { defaultViewState, summaryQueryOf, txnQueryOf, type BudgetViewState } from '../../../../src/lib/budget/viewState'
import { addPersonB, callRoute, createBudgetDb, insertTxn, json, type FakeBudgetDb } from '../../../_lib/testing/budgetDb'
import { onRequest } from './index'
import { onRequest as summary } from '../summary'

let db: FakeBudgetDb
beforeEach(async () => { db = await createBudgetDb() })
const RANGE = { from: '2026-11-01', to: '2026-12-31', person: 'all', scope: 'spending' }
const get = (query: Record<string, string | undefined>) => callRoute(onRequest, db, '/api/budget/transactions', { query })

describe('GET /api/budget/transactions', () => {
  it('a page in the contract shape, newest first, spending scope by default', async () => {
    const res = await get({ from: '2026-11-01', to: '2026-12-31' })
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    const page = await json<TxnPage>(res)
    expect(Object.keys(page).sort()).toEqual(['nextCursor', 'rows'])
    expect(page.nextCursor).toBeNull()
    expect(page.rows.length).toBe(17) // spend + refund + fee rows
    expect(page.rows.every((r) => ['spend', 'refund', 'fee'].includes(r.kind))).toBe(true)
    expect(page.rows[0]).toMatchObject({ postedDate: '2026-12-01', merchantKey: 'bramblewood-market', needsReview: true, reviewReason: 'low_confidence' })
    const fuel = page.rows.find((r) => r.storeNo === '1001')!
    expect(fuel).toMatchObject({ amountCents: -6200, categoryId: 'fuel', categorySource: 'rule', kind: 'spend', kindSource: 'auto', accountId: 'chk-a', note: null, included: true })
    expect(Object.keys(fuel).sort()).toEqual(['accountId', 'amountCents', 'categoryId', 'categorySource', 'confidence', 'debtAccountId', 'description', 'id', 'included', 'interestCents',
      'kind', 'kindSource', 'merchantKey', 'merchantName', 'needsReview', 'note', 'pairId', 'postedDate', 'principalCents', 'reviewReason', 'ruleId', 'ruleSafe', 'storeNo', 'txnDate', 'updatedAt', 'updatedBy'])
  })

  it('ruleSafe: true only on a manual row whose key has one display name and is no payment service', async () => {
    const mk = (key: string, name: string, manual = true) => insertTxn(db, {
      merchant_key: key, merchant_name: name, posted_date: '2026-12-03', ...(manual ? { category_id: 'shopping', category_source: 'manual' } : {}),
    })
    const single = mk('solo-shop', 'Solo Shop')
    const auto = mk('solo-shop', 'Solo Shop', false)
    const sharedA = mk('shared-key', 'Merchant One')
    mk('shared-key', 'Merchant Two', false)
    const rail = mk('paypal-purchase', 'Made Up Merchant')
    const page = await json<TxnPage>(await get({ from: '2026-11-01', to: '2026-12-31', limit: '200' }))
    const flag = (id: string) => page.rows.find((r) => r.id === id)!.ruleSafe
    expect([flag(single), flag(auto), flag(sharedA), flag(rail)]).toEqual([true, false, false, false])
  })

  it('returns a stored note, and null when there is none', async () => {
    const id = insertTxn(db, { merchant_name: 'Note Cafe', posted_date: '2026-12-02', kind: 'spend' })
    db.sqlite.prepare('UPDATE transactions SET note = ? WHERE id = ?').run('Team lunch (made-up)', id)
    const page = await json<TxnPage>(await get({ from: '2026-11-01', to: '2026-12-31', limit: '200' }))
    expect(page.rows.find((r) => r.id === id)!.note).toBe('Team lunch (made-up)')
    expect(page.rows.filter((r) => r.id !== id).every((r) => r.note === null)).toBe(true)
  })

  it('scope all includes transfers, payments and income', async () => {
    const page = await json<TxnPage>(await get({ ...RANGE, scope: 'all', limit: '200' }))
    expect(new Set(page.rows.map((r) => r.kind))).toContain('card_payment')
    expect(page.rows.length).toBe(db.get<{ n: number }>('SELECT COUNT(*) n FROM transactions')!.n)
  })

  it('keyset cursor paging is stable and complete', async () => {
    const all: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await json<TxnPage>(await get({ ...RANGE, limit: '5', cursor }))
      expect(page.rows.length).toBeLessThanOrEqual(5)
      all.push(...page.rows.map((r) => r.id))
      cursor = page.nextCursor ?? undefined
      pages++
    } while (cursor)
    expect(pages).toBe(4)
    expect(new Set(all).size).toBe(17)
    const whole = await json<TxnPage>(await get({ ...RANGE, limit: '200' }))
    expect(all).toEqual(whole.rows.map((r) => r.id))
  })

  it('filters: category, uncategorized, merchant, account, review, person', async () => {
    const ids = async (q: Record<string, string>) => (await json<TxnPage>(await get({ ...RANGE, limit: '200', ...q }))).rows
    expect((await ids({ category: 'fuel' })).length).toBe(2)
    expect((await ids({ category: '__none__' })).every((r) => r.categoryId === null)).toBe(true)
    expect((await ids({ category: 'groceries', merchant: 'Chain X' })).length).toBe(2)
    expect((await ids({ category: 'dining', account: 'card-a' })).map((r) => r.amountCents)).toEqual([-7800])
    expect((await ids({ review: '1' })).length).toBe(6)
    expect((await ids({ review: '1', category: 'groceries' })).length).toBe(2)
    addPersonB(db)
    insertTxn(db, { account_id: 'chk-b', needs_review: 1, review_reason: 'low_confidence' })
    expect((await ids({ person: 'pb' })).length).toBe(1)
    expect((await ids({ person: 'pb', review: '1' })).length).toBe(1)
    expect((await ids({ person: 'pa' })).length).toBe(17)
  })

  it('the pie levels sum to the same numbers as the matching pages', async () => {
    const pie = await json<SummaryResponse>(await callRoute(summary, db, '/api/budget/summary', { query: { from: RANGE.from, to: RANGE.to, person: 'all', category: 'dining', groupBy: 'account' } }))
    for (const s of pie.slices) {
      const rows = (await json<TxnPage>(await get({ ...RANGE, category: 'dining', account: s.key, limit: '200' }))).rows
      expect(-rows.reduce((t, r) => t + r.amountCents, 0)).toBe(s.netCents)
    }
  })

  it('review list and reviewCount are the same set: a flagged row of any kind is listed, with its kind', async () => {
    const xfer = insertTxn(db, { kind: 'transfer', amount_cents: -50_000, needs_review: 1, review_reason: 'rule', merchant_key: 'acct-move', merchant_name: 'Acct Move' })
    const pay = insertTxn(db, { kind: 'card_payment', amount_cents: -9000, needs_review: 1, review_reason: 'rule', merchant_key: 'card-pay', merchant_name: 'Card Pay' })
    const pieAll = await json<SummaryResponse>(await callRoute(summary, db, '/api/budget/summary', { query: { from: RANGE.from, to: RANGE.to, person: 'all' } }))
    // both scopes list the same rows once review=1 is on, and the count agrees with them
    for (const scope of ['spending', 'all']) {
      const rows = (await json<TxnPage>(await get({ ...RANGE, scope, review: '1', limit: '200' }))).rows
      expect(rows.length, scope).toBe(pieAll.reviewCount)
      expect(rows.find((r) => r.id === xfer)).toMatchObject({ kind: 'transfer', needsReview: true })
      expect(rows.find((r) => r.id === pay)?.kind).toBe('card_payment')
    }
    // without review=1 the spending scope still hides non-spending kinds
    expect((await json<TxnPage>(await get({ ...RANGE, limit: '200' }))).rows.some((r) => r.id === xfer)).toBe(false)
    // the count follows the drill, like the list does
    const drilled = { from: RANGE.from, to: RANGE.to, person: 'all', category: 'groceries' }
    const pie = await json<SummaryResponse>(await callRoute(summary, db, '/api/budget/summary', { query: drilled }))
    const rows = (await json<TxnPage>(await get({ ...RANGE, category: 'groceries', review: '1', limit: '200' }))).rows
    expect(pie.reviewCount).toBe(rows.length)
    expect(pie.reviewCount).toBeLessThan(pieAll.reviewCount)
  })

  it('an account drill: the view state feeds /summary and /transactions the same account, so slice total = table total', async () => {
    const state: BudgetViewState = {
      ...defaultViewState('2026-12-15'), from: RANGE.from, to: RANGE.to, groupBy: 'account',
      path: [{ level: 'category', key: 'dining', label: 'Dining' }, { level: 'merchant', key: 'chk-a', label: 'Checking A' }],
    }
    const sq = summaryQueryOf(state)
    const tq = txnQueryOf(state)
    expect(sq.account).toBe('chk-a')
    expect(tq.account).toBe('chk-a')
    const toQuery = (q: object) => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])) as Record<string, string>
    const pie = await json<SummaryResponse>(await callRoute(summary, db, '/api/budget/summary', { query: toQuery(sq) }))
    const table = await json<TxnPage>(await get({ ...toQuery(tq), limit: '200' }))
    expect(table.rows.length).toBeGreaterThan(0)
    expect(table.rows.every((r) => r.accountId === 'chk-a')).toBe(true)
    expect(pie.level).toBe('purchase')
    expect(pie.totalCents).toBe(-table.rows.reduce((t, r) => t + r.amountCents, 0))
    // one level up, the account slice total is the same number as that table
    const up = await json<SummaryResponse>(await callRoute(summary, db, '/api/budget/summary', { query: toQuery(summaryQueryOf({ ...state, path: state.path.slice(0, 1) })) }))
    expect(up.slices.find((x) => x.key === 'chk-a')?.netCents).toBe(pie.totalCents)
  })

  it('400 for bad dates, range over 400 days, bad limit, scope, review, cursor, category, person', async () => {
    const bad = async (q: Record<string, string | undefined>, field: string) => {
      const res = await get(q)
      expect(res.status, JSON.stringify(q)).toBe(400)
      const body = await json<{ error: string; message: string }>(res)
      expect(body.error).toBe('bad_request')
      expect(body.message.startsWith(field)).toBe(true)
    }
    await bad({ from: '2026-11-01' }, 'to')
    await bad({ ...RANGE, to: '2026-13-01' }, 'to')
    await bad({ ...RANGE, from: '2025-01-01', to: '2026-02-06' }, 'to')
    for (const limit of ['0', '201', '-3', 'x', '2.5']) await bad({ ...RANGE, limit }, 'limit')
    await bad({ ...RANGE, scope: 'wild' }, 'scope')
    await bad({ ...RANGE, review: 'perhaps' }, 'review')
    await bad({ ...RANGE, cursor: 'not-a-cursor' }, 'cursor')
    await bad({ ...RANGE, category: 'nonesuch' }, 'category')
    await bad({ ...RANGE, person: 'nobody' }, 'person')
  })

  describe('?facets=1 (the Merchant and Category filter choices)', () => {
    const facets = async (q: Record<string, string> = {}) => (await json<TxnPage>(await get({ ...RANGE, facets: '1', ...q }))).facets!
    const keys = (f: { merchants: { key: string }[] }) => f.merchants.map((m) => m.key).sort()
    // a store's option key is the shown name, case and spacing folded
    const nameKey = (r: { merchantName: string; description: string }) => (r.merchantName || r.description).toLowerCase().replace(/\s+/g, ' ').trim()

    it('covers the whole range, not just the loaded page', async () => {
      for (let i = 0; i < 12; i++) insertTxn(db, { posted_date: '2026-11-03', merchant_key: `far-shop-${i}`, merchant_name: `Far Shop ${i}`, category_id: 'fuel' })
      const page = await json<TxnPage>(await get({ ...RANGE, facets: '1', limit: '5' }))
      expect(page.rows.length).toBe(5)
      expect(page.nextCursor).not.toBeNull()
      const loaded = new Set(page.rows.map(nameKey))
      const far = page.facets!.merchants.filter((m) => m.key.startsWith('far shop '))
      expect(far.length).toBe(12)
      expect(far.some((m) => !loaded.has(m.key))).toBe(true)
      expect(far.find((m) => m.key === 'far shop 3')!.label).toBe('Far Shop 3')
      expect(page.facets!.categories).toContain('fuel')
    })

    it('a drilled level lists only what can produce rows there', async () => {
      insertTxn(db, { merchant_key: 'only-dining-spot', merchant_name: 'Only Dining Spot', category_id: 'dining' })
      insertTxn(db, { merchant_key: 'out-of-range', merchant_name: 'Out Of Range', category_id: 'dining', posted_date: '2026-09-01' })
      const all = await facets()
      expect(keys(all)).toContain('only dining spot')
      expect(keys(all)).not.toContain('out of range')
      const drilled = await facets({ category: 'dining' })
      const rows = (await json<TxnPage>(await get({ ...RANGE, category: 'dining', limit: '200' }))).rows
      expect(keys(drilled)).toEqual([...new Set(rows.map(nameKey))].sort())
      expect(drilled.categories).toEqual(['dining'])
      expect(keys(drilled).length).toBeLessThan(keys(all).length)
      const acct = await facets({ category: 'dining', account: 'chk-a' })
      const acctRows = (await json<TxnPage>(await get({ ...RANGE, category: 'dining', account: 'chk-a', limit: '200' }))).rows
      expect(keys(acct)).toEqual([...new Set(acctRows.map(nameKey))].sort())
    })

    it('follows the person and scope', async () => {
      addPersonB(db)
      insertTxn(db, { account_id: 'chk-b', merchant_key: 'pb-only-shop', merchant_name: 'Pb Only Shop' })
      expect(keys(await facets({ person: 'pb' }))).toEqual(['pb only shop'])
      expect(keys(await facets({ person: 'pa' }))).not.toContain('pb only shop')
      insertTxn(db, { merchant_key: 'a-transfer', merchant_name: 'A Transfer', kind: 'transfer' })
      expect(keys(await facets())).not.toContain('a transfer')
      expect(keys(await facets({ scope: 'all' }))).toContain('a transfer')
    })

    it('the client request (scope=all&review=1): spending kinds plus flagged rows of any kind, not every row', async () => {
      insertTxn(db, { kind: 'transfer', merchant_key: 'plain-move', merchant_name: 'Plain Move', category_id: 'travel', needs_review: 0 })
      insertTxn(db, { kind: 'transfer', merchant_key: 'flagged-move', merchant_name: 'Flagged Move', category_id: 'gifts', needs_review: 1, review_reason: 'low_confidence' })
      const on = await facets({ scope: 'all', review: '1' })
      expect(keys(on)).toContain('flagged move')
      expect(keys(on)).not.toContain('plain move')
      expect(on.categories).toContain('gifts')
      expect(on.categories).not.toContain('travel')
      expect(keys(await facets({ scope: 'all' }))).toContain('plain move')
    })

    it('uncategorized rows list as __none__', async () => {
      insertTxn(db, { merchant_key: 'no-cat-shop', merchant_name: 'No Cat Shop', category_id: null })
      expect((await facets()).categories).toContain('__none__')
    })

    it('rides on the first page only; 400 for a bad value', async () => {
      const first = await json<TxnPage>(await get({ ...RANGE, facets: '1', limit: '3' }))
      expect(first.facets).toBeDefined()
      const next = await json<TxnPage>(await get({ ...RANGE, facets: '1', limit: '3', cursor: first.nextCursor! }))
      expect(next.facets).toBeUndefined()
      expect((await get({ ...RANGE, facets: 'yes' })).status).toBe(400)
    })

    it('the response is unchanged without the flag', async () => {
      const plain = await json<TxnPage>(await get({ ...RANGE, limit: '200' }))
      expect(Object.keys(plain).sort()).toEqual(['nextCursor', 'rows'])
      const zero = await json<TxnPage>(await get({ ...RANGE, limit: '200', facets: '0' }))
      expect(zero).toEqual(plain)
      const flagged = await json<TxnPage>(await get({ ...RANGE, limit: '200', facets: '1' }))
      expect({ rows: flagged.rows, nextCursor: flagged.nextCursor }).toEqual(plain)
    })

    it('403 without identity, before any read', async () => {
      expect((await callRoute(onRequest, db, '/api/budget/transactions', { query: { ...RANGE, facets: '1' }, email: null })).status).toBe(403)
    })
  })

  it('limit 200 is the most a page returns; the default page is 100', async () => {
    for (let i = 0; i < 260; i++) insertTxn(db, { posted_date: '2026-11-12', amount_cents: -100 - i })
    const dflt = await json<TxnPage>(await get({ ...RANGE }))
    expect(dflt.rows.length).toBe(100)
    expect(dflt.nextCursor).not.toBeNull()
    expect((await json<TxnPage>(await get({ ...RANGE, limit: '200' }))).rows.length).toBe(200)
  })

  it('only GET and HEAD (405 with Allow), 403 without identity', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await callRoute(onRequest, db, '/api/budget/transactions', { method, query: RANGE, body: {} })
      expect(res.status).toBe(405)
      expect(res.headers.get('Allow')).toBe('GET, HEAD')
    }
    expect((await callRoute(onRequest, db, '/api/budget/transactions', { query: RANGE, email: null })).status).toBe(403)
  })
})

describe('account purpose (ADR 0015)', () => {
  const addBusiness = (purpose = 'business'): string[] => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, purpose) VALUES ('biz-a', 'Example Business', 'checking', 'pa', '0006', 20, '${purpose}')`)
    return [
      insertTxn(db, { account_id: 'biz-a', amount_cents: -7_700, category_id: 'fuel', category_source: 'manual', merchant_key: 'biz-only', merchant_name: 'Biz Only Shop', posted_date: '2026-12-02' }),
      insertTxn(db, { account_id: 'biz-a', amount_cents: -1_200, needs_review: 1, review_reason: 'low_confidence', posted_date: '2026-12-02' }),
    ]
  }
  const listed = async (q: Record<string, string> = {}) => json<TxnPage>(await get({ ...RANGE, limit: '200', ...q }))

  it('list and facets leave out business rows by default', async () => {
    const before = await listed({ facets: '1' })
    const ids = addBusiness()
    const after = await listed({ facets: '1' })
    expect(after.rows.map((r) => r.id)).toEqual(before.rows.map((r) => r.id))
    expect(after.facets).toEqual(before.facets)
    expect((await listed({ review: '1' })).rows.some((r) => ids.includes(r.id))).toBe(false)
    const biz = await listed({ purpose: 'business', facets: '1' })
    expect(biz.rows.map((r) => r.id).sort()).toEqual([...ids].sort())
    expect(biz.facets!.merchants.map((m) => m.label)).toContain('Biz Only Shop')
  })

  it('rows loaded before the flip drop out with no row change', async () => {
    const ids = addBusiness('personal')
    expect((await listed()).rows.filter((r) => ids.includes(r.id)).length).toBe(2)
    const stamps = () => db.all('SELECT id, account_id, category_id, updated_at, updated_by FROM transactions ORDER BY id')
    const before = stamps()
    db.exec("UPDATE accounts SET purpose = 'business' WHERE id = 'biz-a'")
    expect((await listed()).rows.some((r) => ids.includes(r.id))).toBe(false)
    expect((await listed({ purpose: 'business' })).rows.length).toBe(2)
    expect(stamps()).toEqual(before)
  })
})

describe('business rows filed by hand with a household category', () => {
  const listed = async (q: Record<string, string>) => json<TxnPage>(await get({ ...RANGE, limit: '200', ...q }))
  const handFiled = (): string => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, purpose) VALUES ('biz-a', 'Example Business', 'checking', 'pa', '0006', 20, 'business')`)
    return insertTxn(db, { account_id: 'biz-a', category_id: 'shopping', category_source: 'manual', needs_review: 0, posted_date: '2026-12-02' })
  }

  it('a hand-filed household category on a business row is listed in review with a flag and keeps its category', async () => {
    const id = handFiled()
    const fine = insertTxn(db, { account_id: 'biz-a', category_id: 'sc-office', category_source: 'manual', posted_date: '2026-12-02' })
    const stored = db.get('SELECT * FROM transactions WHERE id = ?', id)
    const review = await listed({ purpose: 'business', review: '1', facets: '1' })
    expect(review.rows.map((r) => r.id)).toEqual([id])
    expect(review.rows[0]).toMatchObject({ categoryId: 'shopping', categorySource: 'manual', needsReview: false, purposeMismatch: true })
    expect(review.facets!.categories).toContain('shopping')
    const all = await listed({ purpose: 'business' })
    expect(all.rows.find((r) => r.id === fine)).not.toHaveProperty('purposeMismatch')
    expect(all.rows.find((r) => r.id === id)!.purposeMismatch).toBe(true)
    expect(db.get('SELECT * FROM transactions WHERE id = ?', id)).toEqual(stored)
  })

  it('the personal review list is unchanged', async () => {
    const before = await listed({ review: '1' })
    handFiled()
    const after = await listed({ review: '1' })
    expect(after.rows).toEqual(before.rows)
    expect((await listed({})).rows.some((r) => 'purposeMismatch' in r)).toBe(false)
  })
})

describe('Business page list (ADR 0015)', () => {
  const listed = async (query: Record<string, string>) => json<TxnPage>(await get({ ...RANGE, purpose: 'business', ...query }))

  beforeEach(() => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, purpose) VALUES ('biz-a', 'Example Business', 'checking', 'pa', '0006', 20, 'business')`)
    db.exec(`INSERT INTO categories (id, label, sort, parent_id) VALUES ('bu-flyers', 'Flyers', 3000, 'sc-advertising')`)
    for (const [category, merchant] of [['bu-flyers', 'Print House'], ['sc-advertising', 'Ad Board'], ['sc-office', 'Paper Depot']]) {
      insertTxn(db, { account_id: 'biz-a', category_id: category, category_source: 'manual', merchant_key: category, merchant_name: merchant })
    }
  })

  it('a line lists its own rows and its categories; `sub` narrows to one of them', async () => {
    const line = await listed({ category: 'sc-advertising', facets: '1' })
    expect(line.rows.map((r) => r.merchantName).sort()).toEqual(['Ad Board', 'Print House'])
    expect(line.facets!.categories.sort()).toEqual(['bu-flyers', 'sc-advertising'])
    const child = await listed({ category: 'sc-advertising', sub: 'bu-flyers', facets: '1' })
    expect(child.rows.map((r) => r.merchantName)).toEqual(['Print House'])
    expect(child.facets!.categories).toEqual(['bu-flyers'])
    expect((await listed({ category: 'sc-advertising', sub: 'sc-advertising' })).rows.map((r) => r.merchantName)).toEqual(['Ad Board'])
  })

  it('`sub` is only for a business line, and an unsigned request is 403', async () => {
    expect((await get({ ...RANGE, category: 'fuel', sub: 'fuel' })).status).toBe(400)
    expect((await get({ ...RANGE, purpose: 'business', sub: 'bu-flyers' })).status).toBe(400)
    expect((await callRoute(onRequest, db, '/api/budget/transactions', { query: { ...RANGE, purpose: 'business' }, email: null })).status).toBe(403)
  })
})
