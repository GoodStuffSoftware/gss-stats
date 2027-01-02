// GET /api/budget/business on the node:sqlite D1 fake (synthetic data plus two made-up business accounts).
import { beforeEach, describe, expect, it } from 'vitest'
import type { BusinessYearResponse, SummaryResponse } from '../../../src/lib/budget/types'
import { buildBusinessYear, buildSummary, parseBusinessQuery } from '../../_lib/budgetDb'
import { callRoute, createBudgetDb, insertTxn, json, type FakeBudgetDb, type TxnSeed } from '../../_lib/testing/budgetDb'
import { onRequest } from './business'
import { onRequest as summary } from './summary'
import { onRequest as patchTxn } from './transactions/[id]'

let db: FakeBudgetDb
const get = (query: Record<string, string | undefined> = {}) => callRoute(onRequest, db, '/api/budget/business', { query: { year: '2026', ...query } })
const read = async (query: Record<string, string | undefined> = {}) => json<BusinessYearResponse>(await get(query))
const line = (y: BusinessYearResponse, id: string) => y.lines.find((l) => l.id === id)

const biz = (cents: number, extra: TxnSeed = {}): string =>
  insertTxn(db, { account_id: 'biz-a', amount_cents: cents, posted_date: '2026-11-10', ...extra })
const filed = (cents: number, category: string, extra: TxnSeed = {}): string =>
  biz(cents, { category_id: category, category_source: 'manual', ...extra })
const transfer = (account: string, cents: number, extra: TxnSeed = {}): string =>
  insertTxn(db, { account_id: account, amount_cents: cents, kind: 'transfer', merchant_name: 'Owner Move', posted_date: '2026-11-10', ...extra })
const pair = (a: string, b: string): void => {
  db.exec(`UPDATE transactions SET pair_id = '${b}' WHERE id = '${a}'`)
  db.exec(`UPDATE transactions SET pair_id = '${a}' WHERE id = '${b}'`)
}

beforeEach(async () => {
  db = await createBudgetDb()
  db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, purpose) VALUES
    ('biz-a', 'Example Business', 'checking', 'pa', '0006', 20, 'business'), ('biz-s', 'Example Reserve', 'savings', 'pa', '0007', 21, 'business')`)
  db.exec(`INSERT INTO categories (id, label, sort, parent_id) VALUES ('bu-flyers', 'Flyers', 3000, 'sc-advertising')`)
})

describe('GET /api/budget/business', () => {
  it('403 without an identity; only GET; private, no-store', async () => {
    const denied = await callRoute(onRequest, db, '/api/budget/business', { query: { year: '2026' }, email: null })
    expect(denied.status).toBe(403)
    expect((await callRoute(onRequest, db, '/api/budget/business', { query: { year: '2026' }, method: 'POST' })).status).toBe(405)
    const ok = await get()
    expect(ok.status).toBe(200)
    expect(ok.headers.get('Cache-Control')).toBe('private, no-store')
  })

  it('year is required, from 2000 to next year; an unknown person is 400', async () => {
    const next = String(new Date().getUTCFullYear() + 1)
    for (const year of ['', '26', '1999', 'abcd', String(Number(next) + 1)]) expect((await get({ year })).status, year).toBe(400)
    expect((await get({ year: String(new Date().getUTCFullYear() + 1) })).status).toBe(200)
    expect((await callRoute(onRequest, db, '/api/budget/business')).status).toBe(400)
    expect((await get({ person: 'nobody' })).status).toBe(400)
    const now = new URLSearchParams({ year: '2027', person: 'pa' })
    expect(parseBusinessQuery(now, '2027-01-02')).toEqual({ year: 2027, person: 'pa' })
    // January 1 east of UTC: the browser is already in the next year
    expect(parseBusinessQuery(now, '2026-12-31')).toEqual({ year: 2027, person: 'pa' })
    expect(() => parseBusinessQuery(now, '2025-12-31')).toThrow(/year/)
  })

  it('sums only business accounts, by Schedule C line, every line with zero', async () => {
    const empty = await read()
    expect(empty).toMatchObject({ year: 2026, from: '2026-01-01', to: '2026-12-31', note: 'An estimate, not tax advice.', totalCents: 0, grossReceiptsCents: 0, moves: [], movesCount: 0, drawsCents: 0, contributionsCents: 0 })
    expect(empty.lines).toHaveLength(27) // 26 seeded lines and Uncategorized; household categories with nothing on business are not rows
    expect(empty.lines.every((l) => l.netCents === 0 && l.count === 0)).toBe(true)

    filed(-5_000, 'bu-flyers') // a category under a line counts in it
    filed(-1_000, 'sc-advertising')
    filed(-2_000, 'sc-office')
    filed(300, 'sc-office', { kind: 'refund' }) // nets against the line
    filed(-150, 'sc-other', { kind: 'fee' })
    biz(-400)
    filed(-9_999, 'sc-office', { posted_date: '2025-12-31' })
    filed(-9_999, 'sc-office', { posted_date: '2027-01-01' })
    db.exec(`UPDATE transactions SET included = 0 WHERE id = '${filed(-8_888, 'sc-office')}'`)
    biz(80_000, { kind: 'income' })
    biz(20_000, { kind: 'income', account_id: 'biz-s' })
    biz(12, { kind: 'interest_earned' }) // not a receipt
    db.exec(`UPDATE transactions SET included = 0 WHERE id = '${biz(7_000, { kind: 'income' })}'`) // switched off
    insertTxn(db, { kind: 'income', amount_cents: 500_000, posted_date: '2026-11-10' }) // household income

    const y = await read()
    expect(line(y, 'sc-advertising')).toEqual({ id: 'sc-advertising', label: 'Advertising', taxLine: '8', netCents: 6_000, count: 2 })
    expect(line(y, 'sc-office')).toMatchObject({ netCents: 1_700, count: 2 })
    expect(line(y, 'sc-other')).toMatchObject({ netCents: 150, count: 1 })
    expect(line(y, '__none__')).toMatchObject({ netCents: 400, count: 1 })
    expect(y.totalCents).toBe(8_250)
    expect(y.grossReceiptsCents).toBe(100_000)
    // the same spending the Business pie shows for the year
    const pie = await json<SummaryResponse>(await callRoute(summary, db, '/api/budget/summary', { query: { from: '2026-01-01', to: '2026-12-31', purpose: 'business' } }))
    expect(pie.totalCents).toBe(y.totalCents)
    expect(pie.slices.map((s) => [s.key, s.netCents]).sort()).toEqual(y.lines.filter((l) => l.count).map((l) => [l.id, l.netCents]).sort())
  })

  it('lists draws, contributions and moves between business accounts, newest first', async () => {
    const draw = transfer('biz-a', -50_000, { posted_date: '2026-11-03' })
    pair(draw, transfer('chk-a', 50_000, { posted_date: '2026-11-03' }))
    const back = transfer('biz-a', 25_000, { posted_date: '2026-11-04', kind: 'transfer_external' }) // no pair
    const out = transfer('biz-a', -7_000, { posted_date: '2026-11-05' })
    const into = transfer('biz-s', 7_000, { posted_date: '2026-11-05' })
    pair(out, into)
    transfer('biz-a', -111, { posted_date: '2025-11-05' }) // another year

    const y = await read()
    expect(y.moves.map((m) => [m.date, m.type, m.amountCents])).toEqual([
      ['2026-11-05', 'between_business', expect.any(Number)], ['2026-11-05', 'between_business', expect.any(Number)],
      ['2026-11-04', 'contribution', 25_000], ['2026-11-03', 'draw', -50_000],
    ])
    expect(y.moves.find((m) => m.id === draw)).toEqual({ id: draw, date: '2026-11-03', accountId: 'biz-a', pairAccountId: 'chk-a', label: 'Owner Move', amountCents: -50_000, type: 'draw', unlinked: false, returned: false })
    expect(y.moves.find((m) => m.id === back)).toMatchObject({ pairAccountId: null, unlinked: true })
    expect([y.drawsCents, y.contributionsCents, y.movesCount]).toEqual([50_000, 25_000, 4])
    expect(y.totalCents).toBe(0) // none of it is spending
  })

  it('a card or loan payment across the two purposes is a draw or a contribution, and spending on neither side', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, is_debt, purpose) VALUES
      ('home-card', 'Example Card', 'card', 'pa', '0008', 22, 1, 'personal'),
      ('biz-loan', 'Example Business Loan', 'loan', 'pa', '0009', 23, 1, 'business')`)
    const months = () => Promise.all(['business', undefined].map(async (purpose) => {
      const m = await json<SummaryResponse>(await callRoute(summary, db, '/api/budget/summary', { query: { from: '2026-11-01', to: '2026-11-30', purpose } }))
      return { totalCents: m.totalCents, slices: m.slices }
    }))
    const before = await months()
    const payment = (account: string, cents: number, kind: 'card_payment' | 'loan_payment', date: string): string =>
      insertTxn(db, { account_id: account, amount_cents: cents, kind, merchant_name: 'Payment', posted_date: date })
    const toCard = payment('biz-a', -40_000, 'card_payment', '2026-11-03') // business money pays a household card
    pair(toCard, payment('home-card', 40_000, 'card_payment', '2026-11-03'))
    const atLoan = payment('biz-loan', 15_000, 'loan_payment', '2026-11-04') // household money pays a business debt
    pair(atLoan, payment('chk-a', -15_000, 'loan_payment', '2026-11-04'))
    const between = payment('biz-a', -999, 'loan_payment', '2026-11-05') // business to business: neither
    pair(between, payment('biz-loan', 999, 'loan_payment', '2026-11-05'))
    pair(payment('chk-a', -555, 'card_payment', '2026-11-06'), payment('home-card', 555, 'card_payment', '2026-11-06'))

    const y = await read()
    expect(y.moves.map((m) => [m.id, m.type, m.amountCents, m.pairAccountId])).toEqual([
      [atLoan, 'contribution', 15_000, 'chk-a'], [toCard, 'draw', -40_000, 'home-card'],
    ])
    expect([y.drawsCents, y.contributionsCents, y.totalCents, y.grossReceiptsCents]).toEqual([40_000, 15_000, 0, 0])
    expect(await months()).toEqual(before)
  })

  it('a debt payment, or an unpaired card or loan payment, from a business account is a draw and spending on neither side', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, is_debt, purpose) VALUES
      ('home-debt', 'Example Lender', 'external_debt', 'pa', '0008', 22, 1, 'personal')`)
    const months = () => Promise.all(['business', undefined].map(async (purpose) => {
      const m = await json<SummaryResponse>(await callRoute(summary, db, '/api/budget/summary', { query: { from: '2026-11-01', to: '2026-11-30', purpose } }))
      return { totalCents: m.totalCents, slices: m.slices }
    }))
    const before = await months()
    const payment = (kind: 'card_payment' | 'loan_payment' | 'debt_payment', cents: number, date: string): string =>
      biz(cents, { kind, merchant_name: 'Payment', posted_date: date })
    const toDebt = (id: string): string => {
      db.exec(`UPDATE transactions SET debt_account_id = 'home-debt' WHERE id = '${id}'`)
      return id
    }
    const debt = toDebt(payment('debt_payment', -30_000, '2026-11-03'))
    const card = payment('card_payment', -2_000, '2026-11-04')
    const loan = payment('loan_payment', -700, '2026-11-05')
    const known = toDebt(payment('loan_payment', -60, '2026-11-06'))
    const between = payment('debt_payment', -999, '2026-11-08') // paired with the other business account
    pair(between, insertTxn(db, { account_id: 'biz-s', amount_cents: 999, kind: 'card_payment', posted_date: '2026-11-08' }))
    insertTxn(db, { account_id: 'chk-a', amount_cents: -444, kind: 'card_payment', posted_date: '2026-11-09' }) // household

    const y = await read()
    expect(y.moves.map((m) => [m.id, m.type, m.amountCents, m.unlinked])).toEqual([
      [known, 'draw', -60, false], [loan, 'draw', -700, true], [card, 'draw', -2_000, true], [debt, 'draw', -30_000, false],
    ])
    expect([y.drawsCents, y.contributionsCents, y.totalCents]).toEqual([32_760, 0, 0])
    expect(await months()).toEqual(before)
  })

  it('a payment returned as a refund or income comes off draws, and counts only there', async () => {
    const pay = (cents: number, kind: 'loan_payment' | 'refund' | 'income', date: string): string => biz(cents, { kind, merchant_name: 'Payment', posted_date: date })
    const first = pay(-5_000, 'loan_payment', '2026-11-01')
    const asRefund = pay(5_000, 'refund', '2026-11-03')
    const second = pay(-6_000, 'loan_payment', '2026-11-04')
    const asIncome = pay(6_000, 'income', '2026-11-06')
    pay(777, 'income', '2026-11-07') // a customer: no payment to reverse
    const y = await read()
    expect(y.moves.map((m) => [m.id, m.type, m.returned])).toEqual([
      [asIncome, 'draw', true], [second, 'draw', false], [asRefund, 'draw', true], [first, 'draw', false],
    ])
    expect([y.drawsCents, y.totalCents, y.grossReceiptsCents]).toEqual([0, 0, 777])
  })

  const drawTo = (cents: number): string => biz(-cents, { kind: 'loan_payment', merchant_name: 'Example Card Co', posted_date: '2026-11-01' })

  it('a client payment of the same amount as a draw stays in gross receipts', async () => {
    drawTo(5_000)
    biz(5_000, { kind: 'income', merchant_name: 'Example Client', posted_date: '2026-11-05' })
    const y = await read()
    expect([y.drawsCents, y.grossReceiptsCents, y.movesCount]).toEqual([5_000, 5_000, 1])
  })

  it('a shop refund of the same amount as a draw stays an expense refund', async () => {
    drawTo(5_000)
    filed(-9_000, 'sc-office')
    filed(5_000, 'sc-office', { kind: 'refund', merchant_name: 'Example Shop', posted_date: '2026-11-05' })
    const y = await read()
    expect(line(y, 'sc-office')).toMatchObject({ netCents: 4_000, count: 2 })
    expect([y.drawsCents, y.totalCents]).toEqual([5_000, 4_000])
  })

  it('a bounce under the same name offsets the draw and leaves its expense line', async () => {
    drawTo(5_000)
    drawTo(300)
    filed(-100, 'bu-flyers')
    filed(5_000, 'bu-flyers', { kind: 'refund', merchant_name: 'EXAMPLE CARD  CO', posted_date: '2026-11-05' })
    filed(300, 'fuel', { kind: 'refund', merchant_name: 'Example Card Co', posted_date: '2026-11-05' }) // its category's only row
    const y = await read()
    expect(line(y, 'sc-advertising')).toMatchObject({ netCents: 100, count: 1 })
    expect(line(y, 'fuel')).toBeUndefined()
    expect([y.drawsCents, y.totalCents]).toEqual([0, 100])
  })

  it('a January return finds a December payment up to 30 days before it, not 31', async () => {
    const row = (cents: number, kind: 'loan_payment' | 'loan_advance' | 'income', date: string): string => biz(cents, { kind, merchant_name: 'Payment', posted_date: date })
    row(-2_000, 'loan_payment', '2025-12-02')
    const back30 = row(2_000, 'loan_advance', '2026-01-01')
    row(-3_000, 'loan_payment', '2025-12-03')
    const incomeBack30 = row(3_000, 'income', '2026-01-02')
    row(-4_000, 'loan_payment', '2025-12-03')
    row(4_000, 'loan_advance', '2026-01-03') // 31 days after
    const y = await read()
    expect(y.moves.map((m) => [m.id, m.type, m.returned])).toEqual([[incomeBack30, 'draw', true], [back30, 'draw', true]])
    expect(y.drawsCents).toBe(-5_000)
  })

  it('a payment that comes back as a payment or a loan advance comes off what it reverses', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, sort, is_debt, purpose) VALUES
      ('home-card', 'Example Card', 'card', 'pa', '0008', 22, 1, 'personal')`)
    const pay = (account: string, cents: number, kind: 'card_payment' | 'loan_payment' | 'debt_payment' | 'loan_advance', date: string): string =>
      insertTxn(db, { account_id: account, amount_cents: cents, kind, merchant_name: 'Payment', posted_date: date })
    const out = pay('biz-a', -40_000, 'card_payment', '2026-11-01')
    const bounced = pay('biz-a', 40_000, 'card_payment', '2026-11-02') // no pair
    const owed = pay('biz-a', -3_000, 'debt_payment', '2026-10-31')
    const debtBack = pay('biz-a', 3_000, 'loan_advance', '2026-11-03') // what the classifier calls money back from a lender
    const paid = pay('biz-a', -500, 'loan_payment', '2026-11-03')
    const refunded = pay('biz-a', 500, 'loan_payment', '2026-11-04') // sent back by the household card
    pair(refunded, pay('home-card', -500, 'loan_payment', '2026-11-04'))
    const given = pay('biz-a', 15_000, 'card_payment', '2026-11-05') // advance from the household card
    pair(given, pay('home-card', -15_000, 'card_payment', '2026-11-05'))
    const takenBack = pay('biz-a', -15_000, 'card_payment', '2026-11-06') // and it is sent back
    pay('biz-a', 77, 'loan_advance', '2026-11-07') // borrowed: in neither
    pay('biz-a', 88, 'card_payment', '2026-11-08') // money in from nowhere known: in neither

    const y = await read()
    expect(y.moves.map((m) => [m.id, m.type, m.amountCents, m.returned])).toEqual([
      [takenBack, 'contribution', -15_000, true], [given, 'contribution', 15_000, false], [refunded, 'draw', 500, true],
      ...[[paid, 'draw', -500, false], [debtBack, 'draw', 3_000, true]].sort((a, b) => (a[0] < b[0] ? 1 : -1)),
      [bounced, 'draw', 40_000, true], [out, 'draw', -40_000, false], [owed, 'draw', -3_000, false],
    ])
    expect([y.drawsCents, y.contributionsCents, y.totalCents, y.grossReceiptsCents]).toEqual([0, 0, 0, 0])
  })

  it('a move switched off is in no total and not listed', async () => {
    const off = [transfer('biz-a', -900), transfer('biz-a', 400, { kind: 'transfer_external' }), biz(-70, { kind: 'card_payment' })]
    db.exec(`UPDATE transactions SET included = 0 WHERE id IN (${off.map((id) => `'${id}'`).join(',')})`)
    const y = await read()
    expect([y.moves, y.movesCount, y.drawsCents, y.contributionsCents]).toEqual([[], 0, 0, 0])
  })

  it('money transferred in from outside is a marked contribution until its kind is Income', async () => {
    const client = transfer('biz-a', 90_000, { kind: 'transfer_external', merchant_name: 'Example Client' })
    const first = await read()
    expect(first.moves.map((m) => [m.id, m.type, m.unlinked])).toEqual([[client, 'contribution', true]])
    expect([first.contributionsCents, first.grossReceiptsCents]).toEqual([90_000, 0])
    const res = await callRoute(patchTxn, db, `/api/budget/transactions/${client}`, {
      method: 'PATCH', params: { id: client }, body: { kind: 'income', expectedUpdatedAt: '2026-12-05T10:00:00.000Z' },
    })
    expect(res.status).toBe(200)
    const after = await read()
    expect([after.moves, after.contributionsCents, after.grossReceiptsCents]).toEqual([[], 0, 90_000])
  })

  it('personal transfers never listed', async () => {
    const a = transfer('chk-a', -30_000)
    pair(a, transfer('sav-a', 30_000))
    transfer('chk-a', -1_000, { kind: 'transfer_external' })
    expect((await read()).moves).toEqual([])
  })

  it('a person filter reads that person\'s business accounts; a merchant with no name shows its description', async () => {
    db.exec("UPDATE accounts SET person_id = 'pb' WHERE id = 'biz-s'")
    transfer('biz-a', -100, { merchant_name: '', description: 'TRANSFER OUT' })
    transfer('biz-s', -900)
    filed(-40, 'sc-office')
    filed(-60, 'sc-office', { account_id: 'biz-s' })
    const pa = await read({ person: 'pa' })
    expect(pa.moves.map((m) => [m.label, m.amountCents])).toEqual([['TRANSFER OUT', -100]])
    expect(pa.totalCents).toBe(40)
    expect((await read({ person: 'pb' })).totalCents).toBe(60)
  })

  it('one view: the account ids and one batch of three transactions reads and the category names', async () => {
    const from = db.statements.length
    await read()
    const ran = db.statements.slice(from)
    const built = buildBusinessYear('2026-01-01', '2026-12-31', '[]')
    expect(ran).toEqual([
      expect.stringContaining('FROM accounts WHERE purpose'),
      built.lines.sql, built.receipts.sql, built.moves.sql,
      'SELECT id, label, tax_line FROM categories ORDER BY sort, id',
    ])
    // the lines read is the Business pie's own statement, held to the account index
    const pie = buildSummary({ from: '2026-01-01', to: '2026-12-31', person: 'all', purpose: 'business' }, '[]').main.sql
    expect(built.lines.sql).toBe(pie.replace('t.kind IN', '+t.kind IN'))
    expect(built.lines.sql).not.toBe(pie)
  })

  it('the three reads are index-backed: the account or date index, and key lookups for the pair', () => {
    const built = buildBusinessYear('2026-01-01', '2026-12-31', JSON.stringify(['biz-a', 'biz-s']))
    for (const [name, b] of Object.entries(built)) {
      const plan = db.explain(b.sql, b.params).join('\n')
      expect(plan, `${name}\n${plan}`).toMatch(/idx_txn_account|idx_txn_date/)
      expect(plan, `${name}\n${plan}`).not.toMatch(/SCAN (transactions|t\b|p\b|pa\b|c\b)|idx_txn_kind/)
    }
    const moves = db.explain(built.moves.sql, built.moves.params).join('\n')
    expect(moves, moves).toMatch(/SEARCH p USING INDEX sqlite_autoindex_transactions_1/)
    expect(moves, moves).toMatch(/SEARCH pa USING INDEX sqlite_autoindex_accounts_1/)
  })
})
