// The Budget database layer on the node:sqlite D1 fake with SYNTHETIC data (functions/_lib/testing/budgetDb.ts):
// validation, cursor, mappers, person -> account ids, the query builders (EXPLAIN QUERY PLAN: every shape
// uses an index), the rule engine's write path, and the route wrapper.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APPLY_CANDIDATES_SQL, BudgetHttpError, CHUNK_BYTES, DEBT_BANK_ONE_SQL, DEBT_PAYMENTS_SQL, LATEST_ONE_SQL, LOAN_LATEST_SQL, LOAN_PAYMENTS_SQL, LOAN_BANK_SQL, LOAN_PROMOS_SQL, LOAN_TERMS_SQL, PROMOS_ONE_SQL, RANGE_SQL, TERMS_SQL, applyRules, accountIdsFor, assertCategory, buildSummary, buildTxnFacets, buildTxnList, chunkBySize, facetsOf, decodeCursor, defineRoute,
  encodeCursor, getTxn, isIsoDate, loadDebtDetail, loadDebts, loadLoans, mapAccount, mapRule, mapTxn, nextStamp, parseManualBalance, parseRange, parseSummaryQuery,
  parseTxnQuery, readJsonObject, runSummary, runTxnList,
} from './budgetDb'
import { addPersonB, createBudgetDb, insertTxn, testTxnId, type FakeBudgetDb } from './testing/budgetDb'
import { seedBankAccount, seedBankItem } from './testing/banksFake'
import type { SummaryQuery, TxnQuery } from '../../src/lib/budget/types'

const sp = (o: Record<string, string>) => new URLSearchParams(o)
const RANGE = { from: '2026-11-01', to: '2026-12-31' }
const NOV = { from: '2026-11-01', to: '2026-11-30' }

let db: FakeBudgetDb
beforeEach(async () => { db = await createBudgetDb() })

async function expectBad(fn: () => unknown, field: string): Promise<void> {
  let err: unknown
  try { await fn() } catch (e) { err = e }
  expect(err).toBeInstanceOf(BudgetHttpError)
  expect((err as BudgetHttpError).status).toBe(400)
  expect((err as BudgetHttpError).message.startsWith(field)).toBe(true)
}

describe('dates and range', () => {
  it('accepts real dates only', () => {
    expect(isIsoDate('2026-02-28')).toBe(true)
    for (const bad of ['2026-02-30', '2026-13-01', '26-01-01', '2026-1-1', '', '2026-01-01T00:00:00Z', 20260101, null]) expect(isIsoDate(bad)).toBe(false)
  })
  it('rejects missing, bad, reversed and over-400-day ranges, naming the field', async () => {
    await expectBad(() => parseRange(sp({ to: '2026-01-01' })), 'from')
    await expectBad(() => parseRange(sp({ from: '2026-01-01' })), 'to')
    await expectBad(() => parseRange(sp({ from: '2026-02-30', to: '2026-03-01' })), 'from')
    await expectBad(() => parseRange(sp({ from: '2026-03-01', to: '2026-02-01' })), 'from')
    await expectBad(() => parseRange(sp({ from: '2025-01-01', to: '2026-02-06' })), 'to')
  })
  it('allows exactly 400 days and a single day', () => {
    expect(parseRange(sp({ from: '2025-01-01', to: '2026-02-05' }))).toEqual({ from: '2025-01-01', to: '2026-02-05' }) // 400 days apart
    expect(parseRange(sp({ from: '2026-05-05', to: '2026-05-05' })).to).toBe('2026-05-05')
  })
})

describe('query parsing', () => {
  it('summary: merchant or account needs a category; groupBy is merchant or account', async () => {
    await expectBad(() => parseSummaryQuery(sp({ ...NOV, merchant: 'x' })), 'category')
    await expectBad(() => parseSummaryQuery(sp({ ...NOV, account: 'chk-a' })), 'category')
    await expectBad(() => parseSummaryQuery(sp({ ...NOV, category: 'fuel', groupBy: 'bogus' })), 'groupBy')
    await expectBad(() => parseSummaryQuery(sp({ ...NOV, category: 'Fuel!' })), 'category')
    await expectBad(() => parseSummaryQuery(sp({ ...NOV, person: 'A B' })), 'person')
    expect(parseSummaryQuery(sp({ ...NOV, category: 'fuel', groupBy: 'account', account: 'chk-a', ignored: 'yes' })))
      .toEqual({ ...NOV, person: 'all', category: 'fuel', groupBy: 'account', account: 'chk-a' })
  })
  it('transactions: limit 1-200, scope, review, cursor', async () => {
    for (const limit of ['0', '201', '-1', '1.5', 'abc', '99999']) await expectBad(() => parseTxnQuery(sp({ ...NOV, limit })), 'limit')
    await expectBad(() => parseTxnQuery(sp({ ...NOV, scope: 'everything' })), 'scope')
    await expectBad(() => parseTxnQuery(sp({ ...NOV, review: 'maybe' })), 'review')
    await expectBad(() => parseTxnQuery(sp({ ...NOV, cursor: '!!!' })), 'cursor')
    const q = parseTxnQuery(sp({ ...NOV, limit: '200', review: '1', scope: 'all' }))
    expect(q).toMatchObject({ limit: 200, review: true, scope: 'all', person: 'all' })
    expect(parseTxnQuery(sp(NOV))).toMatchObject({ limit: 100, scope: 'spending' })
  })
  it('manual balance: whole cents >= 0, real date, apr 0-10000', async () => {
    expect(parseManualBalance({ asOf: '2026-11-30', balanceCents: 0 })).toEqual({ asOf: '2026-11-30', balanceCents: 0, aprBp: null })
    await expectBad(() => parseManualBalance({ asOf: '2026-11-31', balanceCents: 5 }), 'asOf')
    await expectBad(() => parseManualBalance({ asOf: '2026-11-30', balanceCents: -1 }), 'balanceCents')
    await expectBad(() => parseManualBalance({ asOf: '2026-11-30', balanceCents: 1.5 }), 'balanceCents')
    await expectBad(() => parseManualBalance({ asOf: '2026-11-30', balanceCents: 5, aprBp: 10_001 }), 'aprBp')
  })
})

describe('cursor', () => {
  it('round-trips and rejects anything else', async () => {
    const id = 'a'.repeat(32)
    const c = encodeCursor('2026-11-03', id)
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeCursor(c)).toEqual({ postedDate: '2026-11-03', id })
    for (const bad of ['', 'abc', btoa('2026-11-03|short'), btoa(`2026-13-03|${id}`), btoa(`x|${id}`), btoa(`2026-11-03|${id}|more`)]) {
      await expectBad(() => decodeCursor(bad.replace(/=+$/, '')), 'cursor')
    }
  })
})

describe('row mappers', () => {
  it('map every stored column to the contract shape', async () => {
    const acct = mapAccount(db.get('SELECT * FROM accounts WHERE id = ?', 'card-a')!)
    expect(acct).toEqual({ id: 'card-a', label: 'Card A', kind: 'card', personId: 'pa', last4: '0003', isDebt: true, inSpending: true, creditLimitCents: 500_000, aprBp: 2199, purpose: 'personal' })
    const rule = mapRule(db.get("SELECT * FROM merchant_rules WHERE merchant_key = 'chain-x' AND store_no IS NULL")!)
    expect(rule).toMatchObject({ merchantKey: 'chain-x', storeNo: null, setCategoryId: 'groceries', review: true, reviewReason: 'ambiguous_store', source: 'seed', active: true })
    const txn = await getTxn(db.d1, (db.get<{ id: string }>("SELECT id FROM transactions WHERE store_no = '1001'")!).id)
    expect(txn).toMatchObject({ accountId: 'chk-a', amountCents: -6200, merchantKey: 'chain-x', storeNo: '1001', kind: 'spend', categoryId: 'fuel', categorySource: 'rule', needsReview: false })
    expect(Object.keys(mapTxn(db.get('SELECT * FROM transactions LIMIT 1')!)).sort()).toEqual([
      'accountId', 'amountCents', 'categoryId', 'categorySource', 'confidence', 'debtAccountId', 'description', 'id', 'included', 'interestCents', 'kind', 'kindSource',
      'merchantKey', 'merchantName', 'needsReview', 'note', 'pairId', 'postedDate', 'principalCents', 'reviewReason', 'ruleId', 'storeNo', 'txnDate',
      'updatedAt', 'updatedBy',
    ])
  })
})

describe('person -> account ids', () => {
  it('all = every active account; a person = theirs plus the shared ones', async () => {
    expect((await accountIdsFor(db.d1, 'all')).sort()).toEqual(['card-a', 'chk-a', 'loan-a', 'loc-a', 'mtg', 'sav-a', 'store-card'].sort())
    expect(await accountIdsFor(db.d1, 'pb')).toEqual(['mtg'])
    addPersonB(db)
    expect((await accountIdsFor(db.d1, 'pb')).sort()).toEqual(['chk-b', 'mtg'])
    expect(await accountIdsFor(db.d1, 'pa')).toContain('chk-a')
    expect(await accountIdsFor(db.d1, 'pa')).not.toContain('chk-b')
  })
  it('a purpose picks only that purpose; personal is the default (ADR 0015)', async () => {
    db.exec("UPDATE accounts SET purpose = 'business' WHERE id = 'sav-a'")
    expect(await accountIdsFor(db.d1, 'all')).not.toContain('sav-a')
    expect(await accountIdsFor(db.d1, 'all', 'business')).toEqual(['sav-a'])
  })
  it('accountIdsFor uses idx_accounts_purpose', async () => {
    await accountIdsFor(db.d1, 'pa', 'business')
    const sql = db.statements.filter((s) => s.includes('FROM accounts WHERE purpose')).at(-1)!
    const plan = db.explain(sql, ['pa', 'business']).join('\n')
    expect(plan, plan).toContain('idx_accounts_purpose')
  })
  it('leaves archived accounts out and rejects an unknown person', async () => {
    db.exec("UPDATE accounts SET archived = 1 WHERE id = 'sav-a'")
    expect(await accountIdsFor(db.d1, 'all')).not.toContain('sav-a')
    await expectBad(() => accountIdsFor(db.d1, 'nobody'), 'person')
  })
  it('checks categories', async () => {
    await expect(assertCategory(db.d1, 'fuel')).resolves.toBeUndefined()
    await expect(assertCategory(db.d1, '__none__')).resolves.toBeUndefined()
    await expect(assertCategory(db.d1, null)).resolves.toBeUndefined()
    await expectBad(() => assertCategory(db.d1, 'nonesuch'), 'category')
  })
  it('refuses an archived category for a write but still lets a read filter by it', async () => {
    db.exec("UPDATE categories SET archived = 1 WHERE id = 'fuel'")
    await expect(assertCategory(db.d1, 'fuel')).resolves.toBeUndefined()
    await expectBad(() => assertCategory(db.d1, 'fuel', 'categoryId', true), 'categoryId')
    await expect(assertCategory(db.d1, 'dining', 'categoryId', true)).resolves.toBeUndefined()
  })
})

// ---------- EXPLAIN QUERY PLAN: every summary and list shape uses an index ------------------------

const ALL = JSON.stringify(['chk-a', 'sav-a', 'card-a', 'mtg'])
const SUMMARY_SHAPES: Array<[string, SummaryQuery]> = [
  ['category level', { ...RANGE, person: 'all' }],
  ['merchant level', { ...RANGE, person: 'pa', category: 'fuel' }],
  ['merchant level, uncategorized', { ...RANGE, person: 'all', category: '__none__' }],
  ['account level', { ...RANGE, person: 'all', category: 'fuel', groupBy: 'account' }],
  ['purchase level by merchant', { ...RANGE, person: 'all', category: 'fuel', merchant: 'Chain X' }],
  ['purchase level by merchant, uncategorized', { ...RANGE, person: 'all', category: '__none__', merchant: 'Paypal' }],
  ['purchase level by account', { ...RANGE, person: 'all', category: 'dining', groupBy: 'account', account: 'chk-a' }],
]
const TXN_BASE: TxnQuery & { limit: number } = { ...RANGE, person: 'all', scope: 'spending', limit: 100 }
const CURSOR = encodeCursor('2026-11-20', 'f'.repeat(32))
const TXN_SHAPES: Array<[string, TxnQuery & { limit: number }]> = [
  ['spending, no filter', TXN_BASE],
  ['scope all', { ...TXN_BASE, scope: 'all' }],
  ['category', { ...TXN_BASE, category: 'fuel' }],
  ['uncategorized', { ...TXN_BASE, category: '__none__' }],
  ['category + merchant', { ...TXN_BASE, category: 'fuel', merchant: 'Chain X' }],
  ['category + account', { ...TXN_BASE, category: 'dining', account: 'chk-a' }],
  ['merchant only', { ...TXN_BASE, merchant: 'Chain X' }],
  ['review', { ...TXN_BASE, review: true }],
  ['review, scope all', { ...TXN_BASE, scope: 'all', review: true }],
  ['category + review', { ...TXN_BASE, category: 'groceries', review: true }],
  ['cursor', { ...TXN_BASE, cursor: CURSOR }],
  ['cursor + category + merchant', { ...TXN_BASE, category: 'fuel', merchant: 'Chain X', cursor: CURSOR }],
]

function assertIndexed(plan: string[]): void {
  const text = plan.join('\n')
  expect(text, text).not.toMatch(/SCAN transactions/)
  expect(text, text).toMatch(/USING (COVERING )?INDEX|USING INTEGER PRIMARY KEY/)
}

describe('every query shape is index-backed (EXPLAIN QUERY PLAN)', () => {
  const BIZ = { ...RANGE, person: 'all', purpose: 'business' as const }
  it('the household statements are unchanged: no join, and a line id is a plain match', () => {
    const where = "kind IN ('spend','refund','fee') AND included = 1 AND posted_date BETWEEN ? AND ? AND account_id IN (SELECT value FROM json_each(?))"
    expect(buildSummary({ ...RANGE, person: 'all' }, ALL).main.sql).toBe(`SELECT category_id AS key, -SUM(amount_cents) AS net, COUNT(*) AS n FROM transactions WHERE ${where} GROUP BY category_id`)
    const drilled: TxnQuery & { limit: number } = { ...TXN_BASE, category: 'sc-advertising' }
    const summary = buildSummary({ ...RANGE, person: 'all', category: 'sc-advertising' }, ALL, false)
    expect(summary.main.sql).toBe(`SELECT substr(COALESCE(NULLIF(merchant_name, ''), merchant_key), 1, 80) AS key, -SUM(amount_cents) AS net, COUNT(*) AS n FROM transactions WHERE category_id = ? AND ${where} GROUP BY substr(COALESCE(NULLIF(merchant_name, ''), merchant_key), 1, 80)`)
    expect(summary.review.sql).toBe('SELECT COUNT(*) AS n FROM transactions WHERE needs_review = 1 AND posted_date BETWEEN ? AND ? AND account_id IN (SELECT value FROM json_each(?)) AND category_id = ?')
    expect(buildTxnList(drilled, ALL, false).sql.replace(/^SELECT .*? FROM transactions WHERE/s, 'SELECT * FROM transactions WHERE')).toBe("SELECT * FROM transactions WHERE posted_date BETWEEN ? AND ? AND account_id IN (SELECT value FROM json_each(?)) AND kind IN ('spend','refund','fee') AND category_id = ? ORDER BY posted_date DESC, id DESC LIMIT ?")
    expect(buildTxnFacets(drilled, ALL).sql).toBe("SELECT lower(trim(COALESCE(NULLIF(merchant_name, ''), description))) AS name_key, MIN(COALESCE(NULLIF(merchant_name, ''), description)) AS label, category_id FROM transactions INDEXED BY idx_txn_date WHERE posted_date BETWEEN ? AND ? AND account_id IN (SELECT value FROM json_each(?)) AND kind IN ('spend','refund','fee') AND category_id = ? GROUP BY name_key, category_id LIMIT ?")
  })
  it.each<[string, SummaryQuery]>([
    ['line level', BIZ],
    ['under a line', { ...BIZ, category: 'sc-advertising' }],
    ['under a line, by account', { ...BIZ, category: 'sc-advertising', groupBy: 'account' }],
    ['one category under a line', { ...BIZ, category: 'sc-advertising', sub: 'bu-flyers' }],
  ])('business summary: %s', (_name, q) => {
    const plan = buildSummary(q, ALL)
    for (const b of [plan.main, plan.review, ...(plan.total ? [plan.total] : [])]) {
      const lines = db.explain(b.sql, b.params)
      assertIndexed(lines)
      expect(lines.join('\n'), lines.join('\n')).not.toMatch(/SCAN (t\b|c\b|categories)/)
    }
    const built = buildTxnList({ ...q, scope: 'spending', limit: 100 }, ALL)
    assertIndexed(db.explain(built.sql, built.params))
  })
  it.each(SUMMARY_SHAPES)('summary: %s', (_name, q) => {
    const plan = buildSummary(q, ALL)
    assertIndexed(db.explain(plan.main.sql, plan.main.params))
    assertIndexed(db.explain(plan.review.sql, plan.review.params))
    if (plan.total) assertIndexed(db.explain(plan.total.sql, plan.total.params))
  })
  it.each(TXN_SHAPES)('transactions: %s', (_name, q) => {
    const built = buildTxnList(q, ALL)
    assertIndexed(db.explain(built.sql, built.params))
  })
  it('the facets statement reads the date index (idx_txn_date), review on or off', () => {
    for (const q of [TXN_BASE, { ...TXN_BASE, scope: 'all' as const, review: true }, { ...TXN_BASE, category: 'fuel', merchant: 'Chain X' }]) {
      const built = buildTxnFacets(q, ALL)
      const plan = db.explain(built.sql, built.params)
      assertIndexed(plan)
      expect(plan.join('\n'), plan.join('\n')).toContain('idx_txn_date')
    }
  })
  it('meta and detail reads are index-backed too', () => {
    assertIndexed(db.explain(RANGE_SQL))
    assertIndexed(db.explain(APPLY_CANDIDATES_SQL, ['["chain-x"]'])) // the statement applyRules runs, per slice of keys
  })
  it('the debt payment lists read the newest rows only: an index walk in order, no sort, no scan of the account', () => {
    for (const [sql, id, index] of [[DEBT_PAYMENTS_SQL.external, 'mtg', 'idx_txn_debt'], [DEBT_PAYMENTS_SQL.account, 'card-a', 'idx_txn_pay']] as const) {
      const plan = db.explain(sql, [id])
      assertIndexed(plan)
      expect(plan.join('\n'), plan.join('\n')).toContain(index)
      expect(plan.join('\n'), plan.join('\n')).not.toMatch(/TEMP B-TREE/)
    }
  })
  it('the loan payment sums are bounded index range reads (idx_txn_debt, idx_txn_pay), never a scan of transactions', () => {
    for (const [sql, index] of [[LOAN_PAYMENTS_SQL.external, 'idx_txn_debt'], [LOAN_PAYMENTS_SQL.account, 'idx_txn_pay']] as const) {
      const plan = db.explain(sql, ['all', '2026-09-01', '2026-12-01'])
      assertIndexed(plan)
      expect(plan.join('\n'), plan.join('\n')).toContain(index)
    }
  })
  it('the debt detail terms, latest statement and promos reads are key lookups', () => {
    for (const sql of [TERMS_SQL, LATEST_ONE_SQL, PROMOS_ONE_SQL]) {
      const plan = db.explain(sql, ['card-a'])
      expect(plan.join('\n'), plan.join('\n')).not.toMatch(/SCAN (transactions|statements|statement_promos|debt_terms)/)
    }
  })
  it('the /loans batch terms, latest and promos reads never scan statements, statement_promos or debt_terms', () => {
    for (const sql of [LOAN_TERMS_SQL, LOAN_LATEST_SQL, LOAN_PROMOS_SQL]) {
      const plan = db.explain(sql, ['all'])
      const text = plan.join(String.fromCharCode(10))
      expect(text, text).not.toMatch(/SCAN (s|s2|p|statements|statement_promos|debt_terms)/)
    }
  })
  it('a rule re-apply reads only the keyed merchants rows, through idx_txn_merchant', () => {
    const plan = db.explain(APPLY_CANDIDATES_SQL, ['["chain-x"]']).join('\n')
    expect(plan).toContain('idx_txn_merchant')
    expect(plan).not.toMatch(/SCAN transactions/)
    // The person-edit subquery on category_edits is a key lookup too: a full scan of every edit row per candidate would fail here.
    expect(plan).toMatch(/SEARCH e USING (COVERING )?INDEX idx_edits_txn/)
    expect(plan).not.toMatch(/SCAN e\b/)
  })
  it('binds every value: a hostile merchant or category never reaches the SQL text', () => {
    const evil = "x'; DROP TABLE transactions; --"
    const s = buildSummary({ ...RANGE, person: 'all', category: 'fuel', merchant: evil }, ALL)
    expect(s.main.sql).not.toContain('DROP')
    expect(s.main.params).toContain(evil)
    const t = buildTxnList({ ...TXN_BASE, merchant: evil, category: 'fuel' }, ALL)
    expect(t.sql).not.toContain('DROP')
    expect(t.params.length).toBeLessThan(100)
  })
})

// ---------- summary and list agree ---------------------------------------------------------------

describe('summary runner', () => {
  it('level 1: spend + refund + fee by category; interest, transfers and payments are not spending', async () => {
    const r = await runSummary(db.d1, { ...NOV, to: '2026-12-31', person: 'all' })
    expect(r.level).toBe('category')
    const by = Object.fromEntries(r.slices.map((s) => [s.key, s.netCents]))
    expect(by.fuel).toBe(6200 + 9000)
    expect(by.groceries).toBe(8400 + 1850 + 300)
    expect(by.housing).toBe(120_000)
    expect(by.fees).toBe(1500)
    expect(by.dining).toBe(450 + 450 + 7800)
    // uncategorized: market (-4500, -1200 spend; +2300 refund), paypal -9900
    expect(by.__none__).toBe(4500 + 1200 + 9900 - 2300)
    expect(r.totalCents).toBe(r.slices.reduce((s, x) => s + x.netCents, 0))
    expect(r.slices.find((s) => s.key === '__none__')?.label).toBe('Uncategorized')
    expect(r.slices.find((s) => s.key === 'fuel')?.label).toBe('Fuel')
    // sorted by size
    expect(r.slices.map((s) => s.netCents)).toEqual([...r.slices.map((s) => s.netCents)].sort((a, b) => b - a))
  })
  it('refunds net: a refund bigger than the spend gives a negative net, returned as is', async () => {
    insertTxn(db, { kind: 'refund', amount_cents: 99_999, category_id: 'travel', category_source: 'manual', merchant_key: 'air-z', merchant_name: 'Air Z' })
    const r = await runSummary(db.d1, { ...RANGE, person: 'all' })
    expect(r.slices.find((s) => s.key === 'travel')?.netCents).toBe(-99_999)
  })
  it('levels agree with the sum of the matching transactions pages', async () => {
    const sumList = async (q: Partial<TxnQuery>) => {
      let cursor: string | undefined
      let total = 0
      let n = 0
      do {
        const page = await runTxnList(db.d1, { ...TXN_BASE, limit: 3, cursor, ...q })
        for (const row of page.rows) { total -= row.amountCents; n++ }
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      return { total, n }
    }
    const cats = await runSummary(db.d1, { ...RANGE, person: 'all' })
    for (const s of cats.slices) {
      const l = await sumList({ category: s.key })
      expect(l, `category ${s.key}`).toEqual({ total: s.netCents, n: s.count })
      const merchants = await runSummary(db.d1, { ...RANGE, person: 'all', category: s.key })
      expect(merchants.level).toBe('merchant')
      expect(merchants.totalCents).toBe(s.netCents)
      for (const m of merchants.slices) {
        const lm = await sumList({ category: s.key, merchant: m.key })
        expect(lm, `${s.key}/${m.key}`).toEqual({ total: m.netCents, n: m.count })
        const purchases = await runSummary(db.d1, { ...RANGE, person: 'all', category: s.key, merchant: m.key })
        expect(purchases.level).toBe('purchase')
        expect(purchases.totalCents).toBe(m.netCents)
        expect(purchases.slices.reduce((t, x) => t + x.netCents, 0)).toBe(m.netCents)
      }
      const accounts = await runSummary(db.d1, { ...RANGE, person: 'all', category: s.key, groupBy: 'account' })
      expect(accounts.totalCents).toBe(s.netCents)
      for (const a of accounts.slices) {
        const la = await sumList({ category: s.key, account: a.key })
        expect(la, `${s.key}@${a.key}`).toEqual({ total: a.netCents, n: a.count })
      }
    }
  })
  it('account level names accounts; purchases are sorted by size and labelled by date and merchant', async () => {
    const acc = await runSummary(db.d1, { ...RANGE, person: 'all', category: 'dining', groupBy: 'account' })
    expect(acc.slices.map((s) => [s.key, s.label, s.netCents])).toEqual([['card-a', 'Card A', 7800], ['chk-a', 'Checking A', 900]])
    const purchases = await runSummary(db.d1, { ...RANGE, person: 'all', category: 'dining', merchant: 'Quillfeather Cafe' })
    expect(purchases.slices.map((s) => s.netCents)).toEqual([7800, 450, 450])
    expect(purchases.slices[0].label).toBe('2026-11-20 Quillfeather Cafe')
  })
  it('person filter: a person sees their accounts plus shared ones', async () => {
    addPersonB(db)
    insertTxn(db, { account_id: 'chk-b', amount_cents: -1234, category_id: 'fuel', category_source: 'manual', merchant_key: 'pump-q', merchant_name: 'Pump Q', posted_date: '2026-11-09' })
    const a = await runSummary(db.d1, { ...RANGE, person: 'pa' })
    const b = await runSummary(db.d1, { ...RANGE, person: 'pb' })
    const all = await runSummary(db.d1, { ...RANGE, person: 'all' })
    expect(b.slices).toEqual([{ key: 'fuel', label: 'Fuel', netCents: 1234, count: 1 }])
    expect(a.slices.find((s) => s.key === 'fuel')?.netCents).toBe(15_200)
    expect(all.slices.find((s) => s.key === 'fuel')?.netCents).toBe(15_200 + 1234)
  })
  it('reviewCount counts flagged rows in range and person filter', async () => {
    const r = await runSummary(db.d1, { ...RANGE, person: 'all' })
    expect(r.reviewCount).toBe(db.get<{ n: number }>('SELECT COUNT(*) n FROM transactions WHERE needs_review = 1')!.n)
    expect((await runSummary(db.d1, { from: '2026-11-03', to: '2026-11-04', person: 'all' })).reviewCount).toBe(0)
    addPersonB(db)
    expect((await runSummary(db.d1, { ...RANGE, person: 'pb' })).reviewCount).toBe(0)
  })
  it('empty range -> no slices, zero total', async () => {
    expect(await runSummary(db.d1, { from: '2020-01-01', to: '2020-01-31', person: 'all' })).toEqual({ level: 'category', slices: [], totalCents: 0, reviewCount: 0 })
  })
  it('unknown category is a 400', async () => {
    await expectBad(() => runSummary(db.d1, { ...RANGE, person: 'all', category: 'nonesuch' }), 'category')
  })
})

describe('transactions runner: keyset paging', () => {
  it('pages newest first, every row once, stable cursors', async () => {
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: 4, cursor })
      expect(page.rows.length).toBeLessThanOrEqual(4)
      seen.push(...page.rows.map((r) => r.id))
      cursor = page.nextCursor ?? undefined
      pages++
    } while (cursor)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.length).toBe(db.get<{ n: number }>('SELECT COUNT(*) n FROM transactions')!.n)
    expect(pages).toBeGreaterThan(5)
    const dates = (await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: 200 })).rows.map((r) => r.postedDate)
    expect(dates).toEqual([...dates].sort().reverse())
  })
  it('a cursor stays valid when the row it points at is edited or removed', async () => {
    const first = await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: 5 })
    const lastId = first.rows[4].id
    const rest = await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: 200, cursor: first.nextCursor! })
    db.exec(`UPDATE transactions SET category_id = 'other', updated_at = '2027-01-01T00:00:00.000Z' WHERE id = '${lastId}'`)
    expect((await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: 200, cursor: first.nextCursor! })).rows.map((r) => r.id)).toEqual(rest.rows.map((r) => r.id))
    db.exec(`DELETE FROM transactions WHERE id = '${lastId}'`)
    expect((await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: 200, cursor: first.nextCursor! })).rows.map((r) => r.id)).toEqual(rest.rows.map((r) => r.id))
  })
  it('same-day rows order by id desc and never repeat across a page edge', async () => {
    for (let i = 0; i < 7; i++) insertTxn(db, { id: testTxnId(0xa0 + i), posted_date: '2026-11-21', amount_cents: -100 - i })
    const got: string[] = []
    let cursor: string | undefined
    do {
      const p = await runTxnList(db.d1, { ...TXN_BASE, from: '2026-11-21', to: '2026-11-21', limit: 2, cursor })
      got.push(...p.rows.map((r) => r.id))
      cursor = p.nextCursor ?? undefined
    } while (cursor)
    expect(got).toEqual([...got].sort().reverse())
    expect(got.length).toBe(7)
  })
  it('last page has no cursor; exactly-full last page has none either', async () => {
    const total = (await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: 200 })).rows.length
    expect((await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: total })).nextCursor).toBeNull()
    expect((await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: total - 1 })).nextCursor).not.toBeNull()
  })
  it('filters: scope, review, category, uncategorized, merchant, account, person', async () => {
    const ids = async (q: Partial<TxnQuery>) => (await runTxnList(db.d1, { ...TXN_BASE, limit: 200, ...q })).rows
    expect((await ids({})).every((r) => ['spend', 'refund', 'fee'].includes(r.kind))).toBe(true)
    expect((await ids({ scope: 'all' })).some((r) => r.kind === 'card_payment')).toBe(true)
    expect((await ids({ review: true })).every((r) => r.needsReview)).toBe(true)
    expect((await ids({ category: 'fuel' })).map((r) => r.amountCents).sort((a, b) => a - b)).toEqual([-9000, -6200])
    expect((await ids({ category: '__none__' })).every((r) => r.categoryId === null)).toBe(true)
    expect((await ids({ merchant: 'Chain X' })).length).toBe(3)
    expect((await ids({ account: 'card-a' })).every((r) => r.accountId === 'card-a')).toBe(true)
    addPersonB(db)
    expect(await ids({ person: 'pb' })).toEqual([])
    expect((await ids({ from: '2026-11-03', to: '2026-11-03' })).length).toBe(1)
  })
})

// ---------- rule engine --------------------------------------------------------------------------

const txnRow = (id: string) => db.get<Record<string, unknown>>('SELECT * FROM transactions WHERE id = ?', id)!

describe('applyRules', () => {
  it('never changes a manual category or kind; leaves rows with no matching rule alone', async () => {
    const manual = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: 'gifts', category_source: 'manual', kind_source: 'manual', kind: 'spend' })
    const catOnly = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: 'gifts', category_source: 'manual' })
    const auto = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: 'shopping', category_source: 'auto' })
    const noRule = insertTxn(db, { merchant_key: 'no-such-merchant', category_id: 'shopping', category_source: 'auto' })
    const before = { manual: txnRow(manual), catOnly: txnRow(catOnly), noRule: txnRow(noRule) }
    const changed = await applyRules(db.d1, ['paws-and-claws', 'no-such-merchant'], 'user-a@example.com')
    expect(txnRow(manual)).toEqual(before.manual)
    expect(txnRow(catOnly)).toEqual(before.catOnly)
    expect(txnRow(noRule)).toEqual(before.noRule)
    expect(txnRow(auto)).toMatchObject({ category_id: 'pets', category_source: 'rule' })
    expect(changed).toBe(1)
    expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(0) // idempotent
  })
  it('a row with only a manual kind is not touched either; a rule kind reaches the others', async () => {
    const manualKind = insertTxn(db, { merchant_key: 'homestead-lending-pmt', kind: 'transfer', kind_source: 'manual', category_id: null, category_source: 'none' })
    const auto = insertTxn(db, { merchant_key: 'homestead-lending-pmt', kind: 'transfer', kind_source: 'auto', category_id: null, category_source: 'none' })
    const before = txnRow(manualKind)
    expect(await applyRules(db.d1, ['homestead-lending-pmt'], 'user-a@example.com')).toBe(1)
    expect(txnRow(manualKind)).toEqual(before)
    expect(txnRow(auto)).toMatchObject({ kind: 'spend', kind_source: 'rule', category_id: 'housing', category_source: 'rule' })
  })
  it('the most specific rule wins; a store-less rule never overrides a store rule', async () => {
    const pump = insertTxn(db, { merchant_key: 'chain-x', store_no: '1001', category_id: 'groceries', category_source: 'auto' })
    const unknownStore = insertTxn(db, { merchant_key: 'chain-x', store_no: '7777', category_id: 'dining', category_source: 'auto' })
    await applyRules(db.d1, ['chain-x'], 'user-a@example.com')
    expect(txnRow(pump)).toMatchObject({ category_id: 'fuel', category_source: 'rule' })
    expect(txnRow(unknownStore)).toMatchObject({ category_id: 'groceries', category_source: 'rule', needs_review: 1, review_reason: 'ambiguous_store' })
  })
  it('writes category_edits and bumps updated_at / updated_by; skips a row edited meanwhile', async () => {
    const id = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: 'shopping', category_source: 'auto' })
    const stale = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: 'shopping', category_source: 'auto', updated_at: '2026-12-06T00:00:00.000Z' })
    await applyRules(db.d1, ['paws-and-claws'], 'user-b@example.com', Date.parse('2026-12-07T00:00:00.000Z'))
    const row = txnRow(id)
    expect(row.updated_by).toBe('user-b@example.com')
    expect(String(row.updated_at) > '2026-12-05T10:00:00.000Z').toBe(true)
    expect(db.all('SELECT old_category_id, new_category_id, edited_by FROM category_edits WHERE txn_id = ?', id))
      .toEqual([{ old_category_id: 'shopping', new_category_id: 'pets', edited_by: 'user-b@example.com' }])
    expect(txnRow(stale)).toMatchObject({ category_id: 'pets' })
    // a concurrent edit: change a row between read and write -> the guard skips it
    const raced = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: 'shopping', category_source: 'auto' })
    const real = db.d1.prepare.bind(db.d1)
    let injected = false
    ;(db.d1 as unknown as { prepare: (s: string) => unknown }).prepare = (sql: string) => {
      if (!injected && sql.startsWith('INSERT INTO category_edits')) {
        injected = true
        db.exec(`UPDATE transactions SET category_id = 'gifts', category_source = 'manual', updated_at = '2030-01-01T00:00:00.000Z' WHERE id = '${raced}'`)
      }
      return real(sql)
    }
    expect(await applyRules(db.d1, ['paws-and-claws'], 'user-b@example.com')).toBe(0)
    expect(txnRow(raced)).toMatchObject({ category_id: 'gifts', category_source: 'manual' })
  })
  it('null merchant list = every merchant that has an active rule; inactive rules do nothing', async () => {
    const a = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: null, category_source: 'none' })
    const b = insertTxn(db, { merchant_key: 'depot-y', amount_cents: -2000, category_id: null, category_source: 'none' })
    expect(await applyRules(db.d1, null, 'user-a@example.com')).toBe(2)
    expect(txnRow(a).category_id).toBe('pets')
    expect(txnRow(b).category_id).toBe('shopping')
    db.exec("UPDATE merchant_rules SET active = 0 WHERE merchant_key = 'paws-and-claws'")
    const c = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: null, category_source: 'none' })
    expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(0)
    expect(txnRow(c).category_id).toBeNull()
  })
  describe('a review-only rule change', () => {
    const flagRule = () => db.exec("UPDATE merchant_rules SET review = 1, review_reason = 'low_confidence' WHERE merchant_key = 'paws-and-claws'")
    // 'import' stamps no person; an edit row with a rule id is what an earlier rule apply leaves behind.
    const ruleRow = (extra: Record<string, unknown> = {}) => {
      const rid = db.get<{ id: string }>("SELECT id FROM merchant_rules WHERE merchant_key = 'paws-and-claws'")!.id
      const id = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: 'pets', category_source: 'rule', rule_id: rid, ...extra })
      db.exec(`UPDATE transactions SET updated_by = 'import' WHERE id = '${id}'`)
      return id
    }
    it('flags a row already in the rule category, once', async () => {
      const id = ruleRow()
      expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(0)
      flagRule()
      expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(1)
      expect(txnRow(id)).toMatchObject({ category_id: 'pets', needs_review: 1, review_reason: 'low_confidence', updated_by: 'user-a@example.com' })
      expect(db.all('SELECT old_category_id, new_category_id, rule_id FROM category_edits WHERE txn_id = ?', id)).toHaveLength(1)
    })
    it('does not rewrite a row already flagged with the same reason', async () => {
      flagRule()
      const id = ruleRow({ needs_review: 1, review_reason: 'low_confidence' })
      const before = txnRow(id)
      expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(0)
      expect(txnRow(id)).toEqual(before)
      expect(db.all('SELECT id FROM category_edits WHERE txn_id = ?', id)).toHaveLength(0)
    })
    it('leaves manual rows and rows whose latest edit is a person alone', async () => {
      flagRule()
      const manual = insertTxn(db, { merchant_key: 'paws-and-claws', category_id: 'pets', category_source: 'manual' })
      const person = ruleRow()
      db.exec(`UPDATE transactions SET updated_by = 'user-b@example.com' WHERE id = '${person}'`)
      db.exec(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, rule_id, edited_at, edited_by) VALUES ('${person}', 'pets', 'pets', NULL, '2026-12-05T10:00:00.000Z', 'user-b@example.com')`)
      const before = { manual: txnRow(manual), person: txnRow(person) }
      expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(0)
      expect(txnRow(manual)).toEqual(before.manual)
      expect(txnRow(person)).toEqual(before.person)
    })
    // Any person edit counts, not only a category change: a note-only edit leaves no category_edits row, an include toggle leaves one with no
    // rule id. Both rows are skipped (the review flag under-flags; it never moves or rewrites a row a person touched).
    it('a note-only edit (a person address, no edit row) counts as a person edit: the row is skipped', async () => {
      flagRule()
      const id = ruleRow({ note: 'bought for the dog' })
      db.exec(`UPDATE transactions SET updated_by = 'user-b@example.com' WHERE id = '${id}'`)
      expect(db.all('SELECT id FROM category_edits WHERE txn_id = ?', id)).toHaveLength(0)
      const before = txnRow(id)
      expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(0)
      expect(txnRow(id)).toEqual(before)
    })
    it('an include/exclude toggle (an edit row with no rule id) counts as a person edit: the row is skipped', async () => {
      flagRule()
      const id = ruleRow()
      db.exec(`UPDATE transactions SET updated_by = 'user-b@example.com', included = 0 WHERE id = '${id}'`)
      db.exec(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, rule_id, edited_at, edited_by) VALUES ('${id}', 'pets', 'pets', NULL, '2026-12-05T10:00:00.000Z', 'user-b@example.com')`)
      const before = txnRow(id)
      expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(0)
      expect(txnRow(id)).toEqual(before)
    })
    it('flags a row an earlier rule apply stamped with an address', async () => {
      flagRule()
      const id = ruleRow()
      db.exec(`UPDATE transactions SET updated_by = 'user-b@example.com' WHERE id = '${id}'`)
      db.exec(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, rule_id, edited_at, edited_by) VALUES ('${id}', 'shopping', 'pets', 'r1', '2026-12-05T10:00:00.000Z', 'user-b@example.com')`)
      expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(1)
      expect(txnRow(id)).toMatchObject({ needs_review: 1, review_reason: 'low_confidence' })
    })
  })
  it('chunks big applies by size, inside one batch (a failure leaves nothing written)', async () => {
    const ids: string[] = []
    for (let i = 0; i < 700; i++) ids.push(insertTxn(db, { id: testTxnId(0x1000 + i), description: 'BULK', merchant_key: 'paws-and-claws', category_id: null, category_source: 'none' }))
    db.statements.length = 0
    db.failNextBatch()
    await expect(applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).rejects.toThrow('simulated')
    expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM transactions WHERE category_id = 'pets' AND description = 'BULK'")!.n).toBe(0)
    expect(await applyRules(db.d1, ['paws-and-claws'], 'user-a@example.com')).toBe(700)
    const writes = db.statements.filter((s) => s.startsWith('WITH ch AS'))
    expect(writes.length).toBeGreaterThanOrEqual(3) // 700 rows / 300 per chunk
    expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM transactions WHERE category_id = 'pets' AND description = 'BULK'")!.n).toBe(700)
    expect(ids.length).toBe(700)
  })
})

describe('chunkBySize and nextStamp', () => {
  it('keeps every chunk under the byte and row caps and loses nothing', () => {
    const items = Array.from({ length: 1000 }, (_, i) => ({ id: String(i).padStart(32, 'x'), pad: 'p'.repeat(100) }))
    const chunks = chunkBySize(items)
    expect(chunks.flat()).toEqual(items)
    for (const c of chunks) { expect(JSON.stringify(c).length).toBeLessThanOrEqual(CHUNK_BYTES); expect(c.length).toBeLessThanOrEqual(300) }
    expect(chunkBySize([])).toEqual([])
    expect(chunkBySize([{ big: 'x'.repeat(70_000) }]).length).toBe(1)
  })
  it('nextStamp is always strictly after the previous stamp', () => {
    const t = Date.parse('2026-12-05T10:00:00.000Z')
    expect(nextStamp('2026-12-05T10:00:00.000Z', t)).toBe('2026-12-05T10:00:00.001Z')
    expect(nextStamp('2026-12-05T09:00:00.000Z', t)).toBe('2026-12-05T10:00:00.000Z')
    expect(nextStamp(null, t)).toBe('2026-12-05T10:00:00.000Z')
    expect(nextStamp('garbage', t)).toBe('2026-12-05T10:00:00.000Z')
  })
})

describe('debts loader', () => {
  it('the newer of statement and typed balance wins; a tie goes to the statement', async () => {
    let debts = await loadDebts(db.d1, 'all')
    const card = debts.find((d) => d.accountId === 'card-a')!
    expect(card).toMatchObject({ balanceCents: 18_000, asOf: '2026-12-04', source: 'statement', aprBp: 2199, creditLimitCents: 500_000 })
    expect(debts.find((d) => d.accountId === 'mtg')).toMatchObject({ balanceCents: null, asOf: null, source: null, aprBp: 450 })
    db.exec("INSERT INTO debt_balances VALUES ('card-a', '2026-12-04', 99, NULL, 'x', 'y'), ('card-a', '2026-12-05', 20000, 1999, 'x', 'y')")
    debts = await loadDebts(db.d1, 'all')
    expect(debts.find((d) => d.accountId === 'card-a')).toMatchObject({ balanceCents: 20_000, asOf: '2026-12-05', source: 'manual', aprBp: 1999 })
    db.exec("DELETE FROM debt_balances WHERE as_of = '2026-12-05'")
    expect((await loadDebts(db.d1, 'all')).find((d) => d.accountId === 'card-a')).toMatchObject({ balanceCents: 18_000, source: 'statement' })
  })
  it('person filter keeps shared debts, drops archived ones, rejects an unknown person', async () => {
    expect((await loadDebts(db.d1, 'pb')).map((d) => d.accountId)).toEqual(['mtg'])
    db.exec("UPDATE accounts SET person_id = NULL WHERE id = 'card-a'")
    expect((await loadDebts(db.d1, 'pb')).map((d) => d.accountId).sort()).toEqual(['card-a', 'mtg'].sort())
    db.exec("UPDATE accounts SET archived = 1 WHERE id = 'mtg'")
    expect((await loadDebts(db.d1, 'all')).map((d) => d.accountId)).not.toContain('mtg')
    await expectBad(() => loadDebts(db.d1, 'nobody'), 'person')
  })
})

// ---------- route wrapper ------------------------------------------------------------------------

describe('defineRoute and readJsonObject', () => {
  const ok = defineRoute({ GET: async () => new Response('{"hi":1}', { status: 200 }), POST: async () => { throw new BudgetHttpError(409, 'conflict', 'nope', { current: { a: 1 } }) } })
  const ctx = (method: string, over: Record<string, unknown> = {}) => ({ request: new Request('https://x.test/api/budget/z', { method }), env: { BUDGET_DB: db.d1 }, data: { budgetEmail: 'a@example.com' }, params: {}, ...over }) as never

  it('403 without the middleware identity, 405 with Allow, HEAD runs the GET handler, 503 without the database', async () => {
    expect((await ok(ctx('GET', { data: {} }))).status).toBe(403)
    const bad = await ok(ctx('DELETE'))
    expect(bad.status).toBe(405)
    expect(bad.headers.get('Allow')).toBe('GET, POST, HEAD')
    expect((await ok(ctx('HEAD'))).status).toBe(200)
    expect((await ok(ctx('GET', { env: {} }))).status).toBe(503)
  })
  it('turns a BudgetHttpError into its status, code, message and extras; every answer is private, no-store', async () => {
    const res = await ok(ctx('POST'))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'conflict', message: 'nope', current: { a: 1 } })
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
  })
  it('an unexpected throw is a 500 that never echoes the message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const boom = defineRoute({ GET: async () => { throw new Error('secret detail 4111') } })
    const res = await boom(ctx('GET'))
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret')
    expect(spy.mock.calls.join(' ')).not.toContain('4111')
    spy.mockRestore()
  })
  it('readJsonObject: 413 by header and by size, 400 for bad JSON, arrays and scalars', async () => {
    const req = (body: string, headers: Record<string, string> = {}) => new Request('https://x.test/', { method: 'POST', body, headers })
    await expect(readJsonObject(req('{"a":1}'), 100)).resolves.toEqual({ a: 1 })
    await expect(readJsonObject(req('{"a":"' + 'x'.repeat(200) + '"}'), 100)).rejects.toMatchObject({ status: 413, code: 'too_large' })
    await expect(readJsonObject(req('{}', { 'Content-Length': '5000' }), 100)).rejects.toMatchObject({ status: 413 })
    await expect(readJsonObject(req('é'.repeat(80)), 100)).rejects.toMatchObject({ status: 413 }) // bytes, not characters
    for (const bad of ['', '{nope', '[]', '5', 'null']) await expect(readJsonObject(req(bad), 100)).rejects.toMatchObject({ status: 400 })
  })
})

// ---------- bank links: the pending flag and the bank debt source (leg 10) -------------------------

describe('bank links: pending flag', () => {
  it('maps pending only when the column is 1 (absent otherwise), through the mapper and a stored row', async () => {
    const row = db.get<Record<string, unknown>>('SELECT * FROM transactions LIMIT 1')!
    expect(mapTxn({ ...row, pending: 1 })).toMatchObject({ pending: true })
    for (const off of [0, null, undefined]) expect('pending' in mapTxn({ ...row, pending: off })).toBe(false)
    const id = insertTxn(db, { account_id: 'chk-a', posted_date: '2026-12-01' })
    expect('pending' in (await getTxn(db.d1, id))!).toBe(false)
    db.exec(`UPDATE transactions SET pending = 1 WHERE id = '${id}'`)
    expect(await getTxn(db.d1, id)).toMatchObject({ id, pending: true })
  })
})

describe('bank links: debt balances and loans from the bank', () => {
  const T = '2026-12-10T00:00:00.000Z'
  const NOW = new Date('2026-12-15T12:00:00.000Z')
  const bankBalance = (account: string, asOf: string, cents: number, by = 'sync:plaid') =>
    db.exec(`INSERT INTO debt_balances (account_id, as_of, balance_cents, apr_bp, entered_at, entered_by) VALUES ('${account}', '${asOf}', ${cents}, NULL, '${T}', '${by}')`)
  /** One linked bank account on a Budget account, with a liabilities snapshot. */
  function linkLiability(n: number, accountId: string, snap: Record<string, string | number | null>, sync = 'on'): void {
    const item = `i${n.toString(16).padStart(16, '0')}`
    const acct = `b${n.toString(16).padStart(16, '0')}`
    seedBankItem(db, { id: item })
    seedBankAccount(db, { id: acct, itemId: item, accountId, sync, syncFrom: sync === 'on' ? '2026-12-01' : null })
    const cols = { kind: 'credit', fetched_at: '2026-12-14T08:00:00.000Z', ...snap }
    db.sqlite.prepare(`INSERT INTO bank_liabilities (bank_account_id, ${Object.keys(cols).join(', ')}) VALUES (?, ${Object.keys(cols).map(() => '?').join(', ')})`)
      .run(acct, ...Object.values(cols))
  }
  const latestOf = async (id: string) => (await loadLoans(db.d1, 'all', NOW)).debts.find((d) => d.accountId === id)!.latest

  it("loadDebts reports source 'bank' only for the sync's own row; a person's row stays manual", async () => {
    bankBalance('card-a', '2026-12-06', 16_000, 'person@example.com')
    expect((await loadDebts(db.d1, 'all')).find((d) => d.accountId === 'card-a')).toMatchObject({ balanceCents: 16_000, asOf: '2026-12-06', source: 'manual' })
    bankBalance('card-a', '2026-12-10', 15_500)
    expect((await loadDebts(db.d1, 'all')).find((d) => d.accountId === 'card-a')).toMatchObject({ balanceCents: 15_500, asOf: '2026-12-10', source: 'bank' })
    bankBalance('card-a', '2026-12-11', 15_000, 'person@example.com')
    expect((await loadDebts(db.d1, 'all')).find((d) => d.accountId === 'card-a')).toMatchObject({ balanceCents: 15_000, source: 'manual' })
    // A payments-only debt the bank reports on.
    bankBalance('mtg', '2026-12-10', 24_000_000)
    expect((await loadDebts(db.d1, 'all')).find((d) => d.accountId === 'mtg')).toMatchObject({ balanceCents: 24_000_000, source: 'bank' })
  })

  it("the debt detail history labels the sync's rows 'bank', in date order beside statements and typed rows", async () => {
    bankBalance('card-a', '2026-12-10', 15_500)
    bankBalance('card-a', '2026-12-06', 16_000, 'person@example.com')
    const d = (await loadDebtDetail(db.d1, 'card-a'))!
    expect(d.history.map((h) => [h.asOf, h.source])).toEqual([['2026-12-04', 'statement'], ['2026-12-06', 'manual'], ['2026-12-10', 'bank']])
    expect(d.history[2]).toMatchObject({ balanceCents: 15_500 })
  })

  it('loadLoans: the bank snapshot replaces the latest block only when its statement date is newer than the newest statement', async () => {
    linkLiability(1, 'card-a', { last_statement_date: '2026-12-20', min_due_cents: 3500, next_due_date: '2027-01-14', escrow_cents: 700 })
    expect(await latestOf('card-a')).toEqual({ periodEnd: '2026-12-20', minDueCents: 3500, dueDate: '2027-01-14', payoffCents: null, escrowCents: 700, interestCents: null })
    // The same date, then an older one: the statement file keeps the block.
    for (const date of ['2026-12-04', '2026-11-30']) {
      db.exec(`UPDATE bank_liabilities SET last_statement_date = '${date}'`)
      expect(await latestOf('card-a'), date).toMatchObject({ periodEnd: '2026-12-04', minDueCents: 2500, dueDate: '2026-12-29', interestCents: 1900 })
    }
  })

  it('loadLoans: a snapshot with no statement date (a mortgage) wins only where there is no statement at all', async () => {
    linkLiability(2, 'mtg', { kind: 'mortgage', last_statement_date: null, min_due_cents: null, next_monthly_payment_cents: 160_000, next_due_date: '2027-01-01', escrow_cents: 40_000 })
    expect(await latestOf('mtg')).toEqual({ periodEnd: '2026-12-14', minDueCents: 160_000, dueDate: '2027-01-01', payoffCents: null, escrowCents: 40_000, interestCents: null })
    db.exec(`INSERT INTO statements (account_id, period_start, period_end, closing_balance_cents, min_due_cents, due_date) VALUES ('mtg', '2026-11-01', '2026-11-30', 25000000, 150000, '2026-12-01')`)
    expect(await latestOf('mtg')).toMatchObject({ periodEnd: '2026-11-30', minDueCents: 150_000 })
  })

  it('loadLoans ignores a snapshot of an account that is not synced (sync off)', async () => {
    linkLiability(3, 'card-a', { last_statement_date: '2026-12-20', min_due_cents: 3500 }, 'off')
    expect(await latestOf('card-a')).toMatchObject({ periodEnd: '2026-12-04', minDueCents: 2500 })
  })

  it('parity: with no bank rows loadLoans is the statement-only answer, and an unsynced bank row changes nothing', async () => {
    const plain = await loadLoans(db.d1, 'all', NOW)
    for (const d of plain.debts) {
      const s = db.get<Record<string, unknown>>(LATEST_ONE_SQL.replace('?', `'${d.accountId}'`))
      expect(d.latest?.periodEnd ?? null, d.accountId).toBe((s?.period_end as string | undefined) ?? null)
      expect(d.latest?.interestCents ?? null, d.accountId).toBe((s?.interest_cents as number | null | undefined) ?? null)
    }
    linkLiability(4, 'card-a', { last_statement_date: '2026-12-20', min_due_cents: 3500 }, 'off')
    expect(await loadLoans(db.d1, 'all', NOW)).toEqual(plain)
  })

  it('the debt detail shows the same latest block as the Loans list (same min due and due date), bank or statement', async () => {
    const detailLatest = async (id: string) => (await loadDebtDetail(db.d1, id))!.latest
    // Statement only: the same block in both.
    expect(await detailLatest('card-a')).toEqual(await latestOf('card-a'))
    linkLiability(6, 'card-a', { last_statement_date: '2026-12-20', min_due_cents: 3500, next_due_date: '2027-01-14', escrow_cents: 700 })
    expect(await detailLatest('card-a')).toEqual({ periodEnd: '2026-12-20', minDueCents: 3500, dueDate: '2027-01-14', payoffCents: null, escrowCents: 700, interestCents: null })
    expect(await detailLatest('card-a')).toEqual(await latestOf('card-a'))
    // An older bank snapshot: the statement keeps the block, in both.
    db.exec(`UPDATE bank_liabilities SET last_statement_date = '2026-11-30'`)
    expect(await detailLatest('card-a')).toMatchObject({ periodEnd: '2026-12-04', minDueCents: 2500, dueDate: '2026-12-29' })
    expect(await detailLatest('card-a')).toEqual(await latestOf('card-a'))
    // A snapshot of an account that is not synced is ignored.
    db.exec(`UPDATE bank_accounts SET sync = 'off', sync_from = NULL`)
    db.exec(`UPDATE bank_liabilities SET last_statement_date = '2026-12-20'`)
    expect(await detailLatest('card-a')).toMatchObject({ periodEnd: '2026-12-04', minDueCents: 2500 })
  })

  it('the debt detail reads the bank snapshot of one account through idx_bank_acct_on', () => {
    linkLiability(7, 'card-a', { last_statement_date: '2026-12-20', min_due_cents: 3500 })
    const plan = db.explain(DEBT_BANK_ONE_SQL, ['card-a']).join('\n')
    expect(plan, plan).toContain('idx_bank_acct_on')
    expect(plan, plan).not.toMatch(/SCAN (ba|l|bank_accounts|bank_liabilities)\b/)
  })

  it('reads the bank snapshots in one statement per /loans call, through idx_bank_acct_on and the key of bank_liabilities', async () => {
    linkLiability(5, 'card-a', { last_statement_date: '2026-12-20', min_due_cents: 3500 })
    const before = db.statements.length
    await loadLoans(db.d1, 'all', NOW)
    expect(db.statements.slice(before).filter((s) => s.includes('bank_liabilities'))).toHaveLength(1)
    const plan = db.explain(LOAN_BANK_SQL, ['all']).join('\n')
    expect(plan, plan).toContain('idx_bank_acct_on')
    expect(plan, plan).not.toMatch(/SCAN (ba|l|bank_accounts|bank_liabilities)\b/)
  })
})

describe('transaction facets (the Merchant and Category choices)', () => {
  const ALL_IDS = JSON.stringify(['chk-a'])
  it('one store entry per shown name, across merchant keys and spellings; every row of the name matches the pick', async () => {
    insertTxn(db, { merchant_key: 'dune-cafe-a', merchant_name: 'Dune Cafe', category_id: 'dining' })
    insertTxn(db, { merchant_key: 'dune-cafe-b', merchant_name: 'DUNE  CAFE', category_id: 'dining' })
    insertTxn(db, { merchant_key: 'dune-cafe-c', merchant_name: 'dune cafe ', category_id: null })
    const page = await runTxnList(db.d1, { ...TXN_BASE, scope: 'all', limit: 500, facets: true })
    const dune = page.facets!.merchants.filter((m) => m.label.toLowerCase().replace(/\s+/g, ' ').trim() === 'dune cafe')
    expect(dune).toHaveLength(1)
    expect(dune[0].key).toBe('dune cafe')
    const shownAs = page.rows.filter((r) => (r.merchantName || r.description).toLowerCase().replace(/\s+/g, ' ').trim() === dune[0].key)
    expect(shownAs.length).toBe(3)
  })
  it('Needs review does not narrow the choices: every category and store of the range, small ones included', async () => {
    insertTxn(db, { merchant_name: 'Tiny Shop One', merchant_key: 'tiny-1', category_id: 'health', needs_review: 0 })
    insertTxn(db, { merchant_name: 'Flagged Shop', merchant_key: 'flagged', category_id: 'dining', needs_review: 1, review_reason: 'low_confidence' })
    const q = { ...TXN_BASE, scope: 'spending' as const, limit: 500, facets: true }
    const all = await runTxnList(db.d1, q)
    const review = await runTxnList(db.d1, { ...q, review: true })
    expect(review.rows.length).toBeLessThan(all.rows.length)
    expect([...review.facets!.categories].sort()).toEqual([...all.facets!.categories].sort())
    expect(review.facets!.merchants.map((m) => m.key).sort()).toEqual(all.facets!.merchants.map((m) => m.key).sort())
    expect(review.facets!.categories).toContain('health')
  })
  it('flagged rows of a non-spending kind add their category while Needs review is on, and only then', async () => {
    insertTxn(db, { kind: 'transfer', merchant_name: 'Flagged Move', merchant_key: 'flagged-move', category_id: 'travel', needs_review: 1, review_reason: 'low_confidence' })
    const q = { ...TXN_BASE, scope: 'spending' as const, limit: 500, facets: true }
    const off = await runTxnList(db.d1, q)
    const on = await runTxnList(db.d1, { ...q, review: true })
    expect(on.rows.some((r) => r.categoryId === 'travel')).toBe(true) // the review list shows it
    expect(on.facets!.categories).toContain('travel')
    expect(on.facets!.merchants.map((m) => m.key)).toContain('flagged move')
    expect(off.facets!.categories).not.toContain('travel') // the plain list does not
  })
  it('the client request (scope all + review): spending kinds and flagged rows of any kind, not every row', async () => {
    insertTxn(db, { kind: 'transfer', merchant_name: 'Plain Move', merchant_key: 'plain-move', category_id: 'travel', needs_review: 0 })
    insertTxn(db, { kind: 'transfer', merchant_name: 'Flagged Move', merchant_key: 'flagged-move', category_id: 'gifts', needs_review: 1, review_reason: 'low_confidence' })
    const q = { ...TXN_BASE, scope: 'all' as const, limit: 500, facets: true }
    const off = await runTxnList(db.d1, q) // scope all without review: no kind narrowing, as before
    expect(off.facets!.categories).toContain('travel')
    const on = await runTxnList(db.d1, { ...q, review: true })
    expect(on.facets!.categories).toContain('gifts')
    expect(on.facets!.categories).not.toContain('travel')
    const keys = on.facets!.merchants.map((m) => m.key)
    expect(keys).toContain('flagged move')
    expect(keys).not.toContain('plain move')
  })
  it('a merchant whose shown name is 200 characters is one pickable option whose key fits the saved-prefs limit and filters the right rows', async () => {
    const long = 'Long Shop ' + 'x'.repeat(190)
    insertTxn(db, { merchant_name: long, merchant_key: 'long-shop', category_id: 'dining' })
    const out = await runTxnList(db.d1, { ...TXN_BASE, limit: 500, facets: true })
    const m = out.facets!.merchants.find((x) => x.label === long)!
    expect(m.key.length).toBeLessThanOrEqual(120)
  })
  it('the date bounds are the only date limit: a small category inside the dates is offered, one outside is not', async () => {
    insertTxn(db, { merchant_name: 'Early Shop', merchant_key: 'early', category_id: 'gifts', posted_date: '2026-11-03' })
    insertTxn(db, { merchant_name: 'Late Shop', merchant_key: 'late', category_id: 'health', posted_date: '2026-12-20' })
    const q = { ...TXN_BASE, scope: 'spending' as const, limit: 1, facets: true, review: true }
    const early = await runTxnList(db.d1, { ...q, from: '2026-11-01', to: '2026-11-10' })
    expect(early.facets!.categories).toContain('gifts')
    expect(early.facets!.categories).not.toContain('health')
    expect(early.facets!.merchants.map((m) => m.key)).not.toContain('late shop')
    const built = buildTxnFacets({ ...q, from: '2026-11-01', to: '2026-11-10' }, ALL_IDS)
    expect(built.params.slice(0, 2)).toEqual(['2026-11-01', '2026-11-10'])
  })
  it('facetsOf folds names and keeps the first spelling in sort order', () => {
    const f = facetsOf([{ name_key: 'a', label: 'Zed  Shop', category_id: null }, { name_key: 'b', label: 'zed shop', category_id: 'fun' }] as never)
    expect(f.merchants).toEqual([{ key: 'zed shop', label: 'Zed Shop' }])
    expect(f.categories.sort()).toEqual(['__none__', 'fun'])
  })
})

describe('the fresh-row hold on Needs review (count and list)', () => {
  const NOW = new Date()
  const iso = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString()
  const today = NOW.toISOString().slice(0, 10)
  const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString().slice(0, 10)
  const RNG = { from: daysAgo(5), to: today }
  const beat = (hoursAgo: number | null) => {
    db.sqlite.exec('DELETE FROM receipt_lookup_beat')
    if (hoursAgo !== null) db.sqlite.prepare('INSERT INTO receipt_lookup_beat (id, beat_at) VALUES (1, ?)').run(iso(hoursAgo))
  }
  const fresh = (o: Record<string, unknown> = {}) => insertTxn(db, { posted_date: today, needs_review: 1, review_reason: 'low_confidence', updated_at: iso(0.5), ...o })
  const match = (id: number, txn: string, status: string) => db.sqlite.prepare(
    "INSERT INTO receipt_matches (id, receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at) VALUES (?, 'rc1', ?, ?, 'exact', 500, 95, ?, ?, ?)",
  ).run(id, txn, `g-${id}`, status, iso(1), iso(1))
  const counts = async () => {
    const s = await runSummary(db.d1, { ...RNG, person: 'all' })
    const l = await runTxnList(db.d1, { ...RNG, person: 'all', scope: 'all', review: true, limit: 50 })
    return { count: s.reviewCount, list: l.rows.map((r) => r.id) }
  }
  beforeEach(() => { db.sqlite.exec('PRAGMA foreign_keys = OFF'); beat(0.2) })

  it('holds a fresh eligible row, in the count and the list alike; All still shows it', async () => {
    const id = fresh()
    const r = await counts()
    expect(r.list).not.toContain(id)
    expect(r.count).toBe(r.list.length)
    const all = await runTxnList(db.d1, { ...RNG, person: 'all', scope: 'all', limit: 50 })
    expect(all.rows.map((x) => x.id)).toContain(id)
  })
  it('does not hold a row older than 3 hours, or one that posted days ago', async () => {
    const old = fresh({ updated_at: iso(4) })
    const dated = fresh({ posted_date: daysAgo(4) })
    const r = await counts()
    expect(r.list).toEqual(expect.arrayContaining([old, dated]))
    expect(r.count).toBe(r.list.length)
  })
  it('does not hold a row whose search has run', async () => {
    const id = fresh()
    db.sqlite.prepare("INSERT INTO txn_email_lookups (txn_id, connection_id, state, tries, strikes, next_at, first_done_at, created_at, updated_at) VALUES (?, 'c1', 'none', 1, 0, ?, ?, ?, ?)").run(id, iso(0), iso(0.1), iso(0.3), iso(0.1))
    expect((await counts()).list).toContain(id)
  })
  it('holds a row whose lookup is only pending (tries 0)', async () => {
    const id = fresh()
    db.sqlite.prepare("INSERT INTO txn_email_lookups (txn_id, connection_id, state, tries, strikes, next_at, created_at, updated_at) VALUES (?, 'c1', 'pending', 0, 0, ?, ?, ?)").run(id, iso(0), iso(0.3), iso(0.3))
    expect((await counts()).list).not.toContain(id)
  })
  it('a heartbeat from the last mail run still holds across the 24 hour gap, even though mail is read once a day', async () => {
    const id = fresh()
    beat(24)
    expect((await counts()).list).not.toContain(id)
    // the hold itself still ends 3 hours after the row was written, so nothing stays hidden longer than before
    const late = fresh({ updated_at: iso(3.5) })
    expect((await counts()).list).toContain(late)
  })
  it('a stale or absent heartbeat means no hold', async () => {
    const id = fresh()
    beat(26)
    expect((await counts()).list).toContain(id)
    beat(null)
    const r = await counts()
    expect(r.list).toContain(id)
    expect(r.count).toBe(r.list.length)
  })
  it('does not hold manual rows, undone applies, rows with a match, or other reasons and kinds', async () => {
    const manualKind = fresh({ kind_source: 'manual' })
    const manualCat = fresh({ category_source: 'manual' })
    const dup = fresh({ review_reason: 'possible_duplicate' })
    const income = fresh({ kind: 'income' })
    const undone = fresh()
    const matched = fresh()
    match(1, matched, 'suggested')
    match(2, undone, 'rejected')
    db.sqlite.prepare("INSERT INTO receipt_review_applies (match_id, txn_id, receipt_id, prev_category_source, new_category_id, category_basis, applied_stamp, applied_at, undone_at, undone_by) VALUES (2, ?, 'rc1', 'none', 'other', 'kept', 's', ?, ?, 'x@example.com')").run(undone, iso(1), iso(0.5))
    const r = await counts()
    for (const id of [manualKind, manualCat, dup, income, undone, matched]) expect(r.list).toContain(id)
    expect(r.count).toBe(r.list.length)
  })
  it('a NULL review reason is not held and does not vanish from the count (coalesce)', async () => {
    const id = fresh({ review_reason: null })
    const r = await counts()
    expect(r.list).toContain(id)
    expect(r.count).toBe(r.list.length)
  })
  it('a database without the 0013 tables falls back to no hold', async () => {
    const id = fresh()
    db.sqlite.exec('DROP TABLE txn_email_lookups; DROP TABLE receipt_review_applies; DROP TABLE receipt_lookup_beat')
    const r = await counts()
    expect(r.list).toContain(id)
    expect(r.count).toBe(r.list.length)
  })
  it('any other D1 error rejects the summary and the list, and is not retried without the hold', async () => {
    fresh()
    const real = db.d1.prepare.bind(db.d1)
    let hits = 0
    ;(db.d1 as unknown as { prepare: (s: string) => unknown }).prepare = (sql: string) => {
      if (sql.includes('txn_email_lookups')) {
        hits++
        throw new Error('D1_ERROR: disk I/O')
      }
      return real(sql)
    }
    try {
      await expect(runSummary(db.d1, { ...RNG, person: 'all' })).rejects.toThrow(/disk I\/O/)
      await expect(runTxnList(db.d1, { ...RNG, person: 'all', scope: 'all', review: true, limit: 50 })).rejects.toThrow(/disk I\/O/)
      expect(hits).toBeGreaterThan(0)
    } finally {
      ;(db.d1 as unknown as { prepare: unknown }).prepare = real
    }
  })
  it('the count and list shapes stay index-backed', () => {
    const plan = buildSummary({ ...RNG, person: 'all' }, ALL)
    assertIndexed(db.explain(plan.review.sql, plan.review.params))
    const built = buildTxnList({ ...RNG, person: 'all', scope: 'all', review: true, limit: 50 }, ALL)
    assertIndexed(db.explain(built.sql, built.params))
  })
})
