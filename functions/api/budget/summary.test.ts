// GET /api/budget/summary on the node:sqlite D1 fake (synthetic data).
import { beforeEach, describe, expect, it } from 'vitest'
import type { SummaryResponse } from '../../../src/lib/budget/types'
import { addPersonB, callRoute, createBudgetDb, insertTxn, json, type FakeBudgetDb } from '../../_lib/testing/budgetDb'
import { onRequest } from './summary'

let db: FakeBudgetDb
beforeEach(async () => { db = await createBudgetDb() })
const RANGE = { from: '2026-11-01', to: '2026-12-31', person: 'all' }
const get = (query: Record<string, string | undefined>) => callRoute(onRequest, db, '/api/budget/summary', { query })

describe('GET /api/budget/summary', () => {
  it('level category: slices, total, review count; private, no-store', async () => {
    const res = await get(RANGE)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    const body = await json<SummaryResponse>(res)
    expect(body.level).toBe('category')
    expect(Object.keys(body).sort()).toEqual(['level', 'reviewCount', 'slices', 'totalCents'])
    for (const s of body.slices) expect(Object.keys(s).sort()).toEqual(['count', 'key', 'label', 'netCents'])
    expect(body.slices.find((s) => s.key === 'fuel')).toEqual({ key: 'fuel', label: 'Fuel', netCents: 15_200, count: 2 })
    expect(body.totalCents).toBe(body.slices.reduce((s, x) => s + x.netCents, 0))
    expect(body.reviewCount).toBe(6)
  })

  it('level merchant: category drills to merchants; `__none__` is uncategorized; groupBy=account swaps the key', async () => {
    const m = await json<SummaryResponse>(await get({ ...RANGE, category: 'groceries' }))
    expect(m.level).toBe('merchant')
    // the slice key is the display name (several merchant keys can share one); one name, one slice
    expect(m.slices).toEqual([
      { key: 'Chain X Grocery', label: 'Chain X Grocery', netCents: 8400, count: 1 },
      { key: 'Chain X', label: 'Chain X', netCents: 2150, count: 2 },
    ])
    const none = await json<SummaryResponse>(await get({ ...RANGE, category: '__none__' }))
    expect(none.slices.map((s) => s.key).sort()).toEqual(['Bramblewood Market', 'Paypal'])
    const acc = await json<SummaryResponse>(await get({ ...RANGE, category: 'dining', groupBy: 'account' }))
    expect(acc.level).toBe('merchant')
    expect(acc.slices.map((s) => [s.key, s.label])).toEqual([['card-a', 'Card A'], ['chk-a', 'Checking A']])
  })

  it('level purchase: by merchant, or by account when the pie is grouped by account', async () => {
    const p = await json<SummaryResponse>(await get({ ...RANGE, category: 'dining', merchant: 'Quillfeather Cafe' }))
    expect(p.level).toBe('purchase')
    expect(p.slices.map((s) => s.netCents)).toEqual([7800, 450, 450])
    expect(p.slices.every((s) => s.count === 1 && /^[0-9a-f]{32}$/.test(s.key))).toBe(true)
    expect(p.totalCents).toBe(8700)
    // each purchase also carries its date and store (the pie builds a short legend label from them)
    expect(p.slices.every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.date ?? '') && s.merchant === 'Quillfeather Cafe')).toBe(true)
    const byAcc = await json<SummaryResponse>(await get({ ...RANGE, category: 'dining', groupBy: 'account', account: 'chk-a' }))
    expect(byAcc.level).toBe('purchase')
    expect(byAcc.slices.map((s) => s.netCents)).toEqual([450, 450])
    // a purchase list is capped at 200 rows but the total is the whole slice
    for (let i = 0; i < 230; i++) insertTxn(db, { amount_cents: -100, merchant_key: 'bulk-shop', merchant_name: 'Bulk Shop', category_id: 'other', category_source: 'manual', posted_date: '2026-11-11' })
    const big = await json<SummaryResponse>(await get({ ...RANGE, category: 'other', merchant: 'Bulk Shop' }))
    expect(big.slices.length).toBe(200)
    expect(big.totalCents).toBe(23_000)
  })

  it('one store is one slice even when several merchant keys share its display name; drilling lists every purchase', async () => {
    for (const [key, cents] of [['maple-mart', -1000], ['maple-mart-online', -2500], ['maple-mart-www', -400]] as const) {
      insertTxn(db, { amount_cents: cents, merchant_key: key, merchant_name: 'Maple Mart', category_id: 'shopping', category_source: 'manual', posted_date: '2026-11-12' })
    }
    insertTxn(db, { amount_cents: -700, merchant_key: 'oak-outlet', merchant_name: 'Oak Outlet', category_id: 'shopping', category_source: 'manual', posted_date: '2026-11-12' })
    const m = await json<SummaryResponse>(await get({ ...RANGE, category: 'shopping' }))
    expect(m.slices.filter((s) => s.label === 'Maple Mart')).toEqual([{ key: 'Maple Mart', label: 'Maple Mart', netCents: 3900, count: 3 }])
    expect(new Set(m.slices.map((s) => s.label)).size).toBe(m.slices.length)
    const p = await json<SummaryResponse>(await get({ ...RANGE, category: 'shopping', merchant: 'Maple Mart' }))
    expect(p.level).toBe('purchase')
    expect(p.totalCents).toBe(3900)
    expect(p.slices.map((s) => s.netCents)).toEqual([2500, 1000, 400])
    expect(m.slices.find((s) => s.key === 'Maple Mart')!.netCents).toBe(p.totalCents)
  })

  it('refunds net against spend', async () => {
    insertTxn(db, { kind: 'refund', amount_cents: 2000, category_id: 'fuel', category_source: 'manual', merchant_key: 'chain-x', merchant_name: 'Chain X' })
    const body = await json<SummaryResponse>(await get({ ...RANGE, category: 'fuel' }))
    expect(body.slices[0]).toMatchObject({ key: 'Chain X', netCents: 9000 - 2000, count: 2 })
  })

  it('person filter', async () => {
    addPersonB(db)
    insertTxn(db, { account_id: 'chk-b', amount_cents: -4321, category_id: 'kids', category_source: 'manual', merchant_key: 'toy-box', merchant_name: 'Toy Box' })
    const b = await json<SummaryResponse>(await get({ ...RANGE, person: 'pb' }))
    expect(b.slices).toEqual([{ key: 'kids', label: 'Kids', netCents: 4321, count: 1 }])
    const a = await json<SummaryResponse>(await get({ ...RANGE, person: 'pa' }))
    expect(a.slices.map((s) => s.key)).not.toContain('kids')
  })

  it('400 bad_request, naming the field, for every bad input', async () => {
    const bad = async (query: Record<string, string | undefined>, field: string) => {
      const res = await get(query)
      expect(res.status, JSON.stringify(query)).toBe(400)
      const body = await json<{ error: string; message: string }>(res)
      expect(body.error).toBe('bad_request')
      expect(body.message.startsWith(field), body.message).toBe(true)
    }
    await bad({ to: '2026-12-31' }, 'from')
    await bad({ ...RANGE, from: '2026-02-30' }, 'from')
    await bad({ ...RANGE, from: 'yesterday' }, 'from')
    await bad({ ...RANGE, from: '2026-12-31', to: '2026-01-01' }, 'from')
    await bad({ ...RANGE, from: '2025-01-01', to: '2026-02-06' }, 'to') // 401 days
    await bad({ ...RANGE, category: 'fuel', groupBy: 'level2' }, 'groupBy')
    await bad({ ...RANGE, category: 'nonesuch' }, 'category')
    await bad({ ...RANGE, person: 'nobody' }, 'person')
    await bad({ ...RANGE, merchant: 'chain-x' }, 'category')
  })

  it('a 400-day range is allowed', async () => {
    expect((await get({ from: '2025-01-01', to: '2026-02-05', person: 'all' })).status).toBe(200)
  })

  it('ignores unknown params; binds hostile values instead of running them', async () => {
    expect((await get({ ...RANGE, utm: 'x', category: 'fuel', merchant: "x'; DROP TABLE transactions; --" })).status).toBe(200)
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM transactions')!.n).toBeGreaterThan(20)
  })

  it('excluded purchases leave every total, pie level and drill; parity: total before - total after = the excluded sum', async () => {
    const patchRoute = (await import('./transactions/[id]')).onRequest
    const SEED_STAMP = '2026-12-05T10:00:00.000Z'
    const ids = db.all<{ id: string; amount_cents: number }>(
      "SELECT id, amount_cents FROM transactions WHERE kind = 'spend' AND category_id = 'groceries' AND posted_date BETWEEN '2026-11-01' AND '2026-12-31' ORDER BY id LIMIT 2")
    expect(ids.length).toBe(2)
    const before = await json<SummaryResponse>(await get(RANGE))
    const cat = (b: SummaryResponse, k: string) => b.slices.find((s) => s.key === k)
    const drillBefore = await json<SummaryResponse>(await get({ ...RANGE, category: 'groceries' }))
    for (const r of ids) {
      const res = await callRoute(patchRoute, db, `/api/budget/transactions/${r.id}`, { method: 'PATCH', params: { id: r.id }, body: { included: false, expectedUpdatedAt: SEED_STAMP } })
      expect(res.status).toBe(200)
    }
    const excluded = ids.reduce((s, r) => s - r.amount_cents, 0)
    expect(excluded).toBeGreaterThan(0)
    const after = await json<SummaryResponse>(await get(RANGE))
    expect(before.totalCents - after.totalCents).toBe(excluded)
    expect(cat(before, 'groceries')!.netCents - cat(after, 'groceries')!.netCents).toBe(excluded)
    expect(after.reviewCount).toBe(before.reviewCount)
    const drillAfter = await json<SummaryResponse>(await get({ ...RANGE, category: 'groceries' }))
    const sum = (b: SummaryResponse) => b.slices.reduce((s, x) => s + x.netCents, 0)
    expect(sum(drillBefore) - sum(drillAfter)).toBe(excluded)
    // the purchase level's true total agrees with its slices, and the excluded rows are not among them
    const store = drillBefore.slices[0].key
    const purchases = await json<SummaryResponse>(await get({ ...RANGE, category: 'groceries', merchant: store }))
    expect(purchases.totalCents).toBe(sum(purchases))
    for (const r of ids) expect(purchases.slices.some((s) => s.key === r.id)).toBe(false)
    // the excluded rows stay in the table's list
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions WHERE included = 0')!.n).toBe(2)
  })

  it('only GET and HEAD (405 with Allow), 403 without identity', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await callRoute(onRequest, db, '/api/budget/summary', { method, query: RANGE, body: {} })
      expect(res.status).toBe(405)
      expect(res.headers.get('Allow')).toBe('GET, HEAD')
    }
    expect((await callRoute(onRequest, db, '/api/budget/summary', { query: RANGE, email: null })).status).toBe(403)
  })
})

describe('account purpose (ADR 0015)', () => {
  /** A made-up business checking account with two spend rows, one of them waiting for review. */
  const addBusiness = (): string[] => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, purpose) VALUES ('biz-a', 'Example Business', 'checking', 'pa', '0006', 20, 'business')`)
    return [
      insertTxn(db, { account_id: 'biz-a', amount_cents: -7_700, category_id: 'fuel', category_source: 'manual', merchant_key: 'biz-fuel', merchant_name: 'Biz Fuel' }),
      insertTxn(db, { account_id: 'biz-a', amount_cents: -1_200, needs_review: 1, review_reason: 'low_confidence' }),
    ]
  }

  it('business accounts are left out of household totals', async () => {
    const before = await json<SummaryResponse>(await get(RANGE))
    addBusiness()
    const after = await json<SummaryResponse>(await get(RANGE))
    expect(after).toEqual(before)
    expect(after.totalCents).toBe(before.totalCents)
    expect(after.reviewCount).toBe(6)
  })

  it('purpose=business returns only business accounts', async () => {
    addBusiness()
    const body = await json<SummaryResponse>(await get({ ...RANGE, purpose: 'business' }))
    expect(body.totalCents).toBe(8_900)
    expect(body.reviewCount).toBe(2) // the flagged row, and the one filed by hand with a household category
    expect(body.slices.map((s) => s.key).sort()).toEqual(['__none__', 'fuel'])
  })

  it('business review count includes household-category rows', async () => {
    addBusiness()
    insertTxn(db, { account_id: 'biz-a', category_id: 'sc-office', category_source: 'manual' })
    const body = await json<SummaryResponse>(await get({ ...RANGE, purpose: 'business' }))
    expect(body.reviewCount).toBe(2)
    db.exec("UPDATE transactions SET category_id = 'sc-supplies' WHERE account_id = 'biz-a' AND category_id = 'fuel'")
    expect((await json<SummaryResponse>(await get({ ...RANGE, purpose: 'business' }))).reviewCount).toBe(1)
  })

  it('bad purpose is 400', async () => {
    for (const purpose of ['shared', '', 'Business']) expect((await get({ ...RANGE, purpose })).status).toBe(400)
    expect((await get({ ...RANGE, purpose: 'personal' })).status).toBe(200)
  })
})

describe('Business page by month (ADR 0015)', () => {
  const MONTH = { from: '2026-11-01', to: '2026-11-30', person: 'all', purpose: 'business' }
  const read = async (query: Record<string, string | undefined> = {}) => json<SummaryResponse>(await get({ ...MONTH, ...query }))

  beforeEach(() => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, purpose) VALUES ('biz-a', 'Example Business', 'checking', 'pa', '0006', 20, 'business')`)
    db.exec(`INSERT INTO categories (id, label, sort, parent_id) VALUES ('bu-flyers', 'Flyers', 3000, 'sc-advertising'), ('bu-banners', 'Banners', 3001, 'sc-advertising')`)
    const add = (cents: number, category: string | null, merchant: string) => insertTxn(db, {
      account_id: 'biz-a', amount_cents: cents, category_id: category, category_source: category ? 'manual' : 'none',
      merchant_key: merchant.toLowerCase().replace(/ /g, '-'), merchant_name: merchant,
    })
    add(-5_000, 'bu-flyers', 'Print House')
    add(-3_000, 'bu-banners', 'Sign Shop')
    add(-1_000, 'sc-advertising', 'Ad Board')
    add(-2_000, 'sc-office', 'Paper Depot')
    add(-400, null, 'Mystery Vendor')
  })

  it('business summary groups children under their line', async () => {
    const body = await read()
    expect(body.level).toBe('category')
    expect(body.slices).toEqual([
      { key: 'sc-advertising', label: 'Line 8 · Advertising', netCents: 9_000, count: 3 },
      { key: 'sc-office', label: 'Line 18 · Office expense', netCents: 2_000, count: 1 },
      { key: '__none__', label: 'Uncategorized', netCents: 400, count: 1 },
    ])
    expect(body.totalCents).toBe(11_400)
  })

  it('a line lists its categories and the rows filed on the line; each drills to purchases with `sub`', async () => {
    const line = await read({ category: 'sc-advertising' })
    expect(line.level).toBe('merchant')
    expect(line.slices).toEqual([
      { key: 'bu-flyers', label: 'Flyers', netCents: 5_000, count: 1 },
      { key: 'bu-banners', label: 'Banners', netCents: 3_000, count: 1 },
      { key: 'sc-advertising', label: 'Filed on the line itself', netCents: 1_000, count: 1 },
    ])
    const child = await read({ category: 'sc-advertising', sub: 'bu-flyers' })
    expect(child.level).toBe('purchase')
    expect(child.slices.map((s) => [s.merchant, s.netCents])).toEqual([['Print House', 5_000]])
    const own = await read({ category: 'sc-advertising', sub: 'sc-advertising' })
    expect(own.slices.map((s) => s.merchant)).toEqual(['Ad Board'])
    expect(own.totalCents).toBe(1_000)
    // a category that is not under the line, or not there at all, is refused like an unknown category
    for (const sub of ['sc-office', 'bu-nope']) expect((await get({ ...MONTH, category: 'sc-advertising', sub })).status, sub).toBe(400)
    expect(await (await get({ ...MONTH, category: 'sc-advertising', sub: 'bu-nope' })).text()).toContain('sub: unknown category')
    // grouped by account, the line still covers its categories
    const acc = await read({ category: 'sc-advertising', groupBy: 'account' })
    expect(acc.slices).toEqual([{ key: 'biz-a', label: 'Example Business', netCents: 9_000, count: 3 }])
    // a category with no line keeps the store level
    expect((await read({ category: '__none__' })).slices.map((s) => s.key)).toEqual(['Mystery Vendor'])
  })

  it('the review count follows the drill through the line', async () => {
    db.exec("UPDATE transactions SET needs_review = 1, review_reason = 'low_confidence' WHERE category_id = 'bu-flyers'")
    expect((await read()).reviewCount).toBe(1)
    expect((await read({ category: 'sc-advertising' })).reviewCount).toBe(1)
    expect((await read({ category: 'sc-advertising', sub: 'bu-banners' })).reviewCount).toBe(0)
  })

  it('owner draws, contributions and moves to or from household accounts are not spending on either side', async () => {
    const business = await read()
    const household = await json<SummaryResponse>(await get({ ...RANGE }))
    for (const [account, cents] of [['biz-a', -50_000], ['biz-a', 25_000], ['chk-a', 50_000], ['chk-a', -25_000]] as const) {
      for (const kind of ['transfer', 'transfer_external']) insertTxn(db, { account_id: account, amount_cents: cents, kind, merchant_key: 'owner-move', merchant_name: 'Owner Move' })
    }
    expect((await read()).slices).toEqual(business.slices)
    expect((await json<SummaryResponse>(await get({ ...RANGE }))).slices).toEqual(household.slices)
  })

  it('reads one aggregate, one review count and the category names, as the household view does', async () => {
    const shape = async (query: Record<string, string | undefined>) => {
      const from = db.statements.length
      await read(query)
      return db.statements.slice(from)
    }
    for (const query of [{}, { category: 'sc-advertising' }]) {
      const ran = await shape(query)
      expect(ran.filter((s) => s.includes('FROM accounts WHERE purpose')).length).toBe(1)
      expect(ran.filter((s) => s.includes('transactions')).length).toBe(2)
      expect(ran.length).toBe(query.category ? 5 : 4) // a drilled level also checks the category exists
    }
  })

  it('`sub` is only for a business line', async () => {
    for (const query of [
      { ...RANGE, category: 'fuel', sub: 'fuel' }, { ...RANGE, category: 'sc-advertising', sub: 'bu-flyers' },
      { ...MONTH, sub: 'bu-flyers' }, { ...MONTH, category: 'bu-flyers', sub: 'bu-flyers' }, { ...MONTH, category: 'sc-advertising', sub: 'No Good' },
    ]) expect((await get(query)).status, JSON.stringify(query)).toBe(400)
  })

  it('403 without an identity', async () => {
    expect((await callRoute(onRequest, db, '/api/budget/summary', { query: MONTH, email: null })).status).toBe(403)
  })
})
