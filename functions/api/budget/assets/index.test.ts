// GET /api/budget/assets on the node:sqlite D1 fake. Made-up data: "Example Brokerage", people Alex / Sam, masks 0000 / 1111.
import { beforeEach, describe, expect, it } from 'vitest'
import type { AssetsResponse } from '../../../../src/lib/budget/types'
import { FIRST_DAY_SQL, LINKED_SQL, MANUAL_LATEST_SQL } from '../../../_lib/assetsDb'
import { DEBT_PAY_JOINS, lastFullMonths } from '../../../_lib/budgetDb'
import { callRoute, createBudgetDb, insertTxn, json, type FakeBudgetDb } from '../../../_lib/testing/budgetDb'
import { seedBankAccount, seedBankItem } from '../../../_lib/testing/banksFake'
import { onRequest } from './index'

const ME = 'alex@example.com'
const OTHER = 'sam@example.com'
const NOW = new Date()
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString()
const day = (daysAgo: number) => iso(daysAgo).slice(0, 10)

let db: FakeBudgetDb
beforeEach(async () => {
  db = await createBudgetDb({ seed: false })
  db.exec(`INSERT INTO people (id, label, sort) VALUES ('alex', 'Alex', 1), ('sam', 'Sam', 2)`)
  seedBankItem(db, { id: 'i000000000000a001', owner: ME, institutionName: 'Example Brokerage' })
  seedBankItem(db, { id: 'i000000000000a002', owner: OTHER, institutionName: 'Example Brokerage' })
})

const get = (query: Record<string, string | undefined> = {}, email: string | null = ME) =>
  callRoute(onRequest as never, db, '/api/budget/assets', { query, email })
const load = async (query: Record<string, string | undefined> = {}, email: string | null = ME) => json<AssetsResponse>(await get(query, email))
const bank = (id: string, o: { item?: string; type?: string; subtype?: string | null; cents?: number | null; asOf?: string | null; name?: string; mask?: string } = {}) => {
  seedBankAccount(db, { id, itemId: o.item ?? 'i000000000000a001', type: o.type ?? 'depository', subtype: o.subtype === undefined ? 'checking' : o.subtype,
    balanceCents: o.cents === undefined ? 100_000 : o.cents, name: o.name ?? 'Example Checking', mask: o.mask ?? '0000' })
  db.sqlite.prepare('UPDATE bank_accounts SET balance_as_of = ? WHERE id = ?').run(o.asOf === undefined ? iso(0) : o.asOf, id)
}
const manual = (id: string, o: { type?: string; kind?: string | null; tax?: string | null; person?: string | null; cents?: number; asOf?: string; archived?: number; label?: string } = {}) => {
  const type = o.type ?? 'property'
  db.sqlite.prepare(`INSERT INTO manual_assets (id, label, asset_type, property_kind, tax_type, person_id, archived, created_at, created_by, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, '2026-12-01T00:00:00.000Z', 'x@example.com', '2026-12-01T00:00:00.000Z', 'x@example.com')`)
    .run(id, o.label ?? 'Example Home', type, o.kind === undefined ? (type === 'property' ? 'home' : null) : o.kind, o.tax === undefined ? (type === 'property' ? null : 'taxable') : o.tax,
      o.person ?? null, o.archived ?? 0)
  if (o.cents !== undefined) db.sqlite.prepare(`INSERT INTO manual_asset_values (asset_id, as_of, value_cents, entered_at, entered_by) VALUES (?, ?, ?, '2026-12-01T00:00:00.000Z', 'x@example.com')`).run(id, o.asOf ?? day(1), o.cents)
}
const M1 = 'm0000000000000001'
const M2 = 'm0000000000000002'
const debt = (id: string, o: { person?: string | null; kind?: string; apr?: number | null } = {}) =>
  db.sqlite.prepare(`INSERT INTO accounts (id, label, kind, person_id, is_debt, apr_bp, sort) VALUES (?, ?, ?, ?, 1, ?, 5)`).run(id, `Debt ${id}`, o.kind ?? 'card', o.person ?? null, o.apr ?? null)

describe('totals', () => {
  it('adds only counted assets; counted = 0 leaves one out of every total', async () => {
    bank('b000000000000c001', { cents: 100_000 })
    bank('b000000000000c002', { type: 'investment', subtype: 'brokerage', cents: 500_000, name: 'Example Brokerage', mask: '1111' })
    manual(M1, { cents: 30_000_000 })
    let r = await load()
    expect(r).toMatchObject({ assetsCents: 30_600_000, debtsCents: 0, netWorthCents: 30_600_000, cosignedCents: 0 })
    expect(r.byTax).toEqual({ taxable: 600_000, retirement: 0, property: 30_000_000 })
    db.exec(`INSERT INTO bank_account_assets (bank_account_id, counted, updated_at, updated_by) VALUES ('b000000000000c002', 0, '2026-12-01T00:00:00.000Z', 'x@example.com')`)
    r = await load()
    expect(r.assetsCents).toBe(30_100_000)
    expect(r.byType.map((t) => t.type)).toEqual(['cash', 'property'])
    const left = r.assets.find((a) => a.ref.id === 'b000000000000c002')!
    expect(left).toMatchObject({ counted: false, overridden: true, balanceCents: 500_000 }) // still listed
  })

  it('an overdraft counts negative', async () => {
    bank('b000000000000c001', { cents: -25_000 })
    bank('b000000000000c002', { subtype: 'savings', cents: 100_000, mask: '1111' })
    const r = await load()
    expect(r.assetsCents).toBe(75_000)
    expect(r.byType).toEqual([{ type: 'cash', cents: -25_000, count: 1 }, { type: 'savings', cents: 100_000, count: 1 }])
  })

  it('subtracts debts; a cosigned debt is listed but kept out of the total', async () => {
    bank('b000000000000c001', { cents: 1_000_000 })
    debt('card-1'); debt('loan-1', { kind: 'loan' })
    db.exec(`INSERT INTO debt_balances VALUES ('card-1', '${day(1)}', 200000, NULL, '2026-12-01T00:00:00.000Z', 'x@example.com')`)
    db.exec(`INSERT INTO debt_balances VALUES ('loan-1', '${day(1)}', 5000000, NULL, '2026-12-01T00:00:00.000Z', 'x@example.com')`)
    db.exec(`INSERT INTO debt_terms (account_id, cosigned, updated_at, updated_by) VALUES ('loan-1', 1, '2026-12-01T00:00:00.000Z', 'x@example.com')`)
    const r = await load()
    expect(r.debts.map((d) => d.accountId).sort()).toEqual(['card-1', 'loan-1'])
    expect(r).toMatchObject({ debtsCents: 200_000, cosignedCents: 5_000_000, netWorthCents: 800_000 })
  })

  it('firstDay is the earliest snapshot or typed value, else null', async () => {
    expect((await load()).firstDay).toBeNull()
    manual(M1, { cents: 100, asOf: day(17) })
    expect((await load()).firstDay).toBe(day(17))
    bank('b000000000000c001')
    db.exec(`INSERT INTO bank_balance_days VALUES ('b000000000000c001', '${day(30)}', 100, 'accounts', '${iso(30)}')`)
    expect((await load()).firstDay).toBe(day(30))
  })
})

describe('person filter', () => {
  it("keeps the person's own rows and shared rows, for linked, manual and debts", async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, sort) VALUES ('chk-alex', 'Alex Checking', 'checking', 'alex', 1)`)
    bank('b000000000000c001', { cents: 100_000 }) // unmapped, no asset row: shared
    bank('b000000000000c002', { cents: 200_000, mask: '1111' })
    db.exec(`UPDATE bank_accounts SET account_id = 'chk-alex', sync = 'on' WHERE id = 'b000000000000c002'`) // mapped: Budget account's person (Alex)
    bank('b000000000000c003', { type: 'investment', subtype: 'brokerage', cents: 300_000 })
    db.exec(`INSERT INTO bank_account_assets (bank_account_id, person_id, updated_at, updated_by) VALUES ('b000000000000c003', 'sam', '2026-12-01T00:00:00.000Z', 'x@example.com')`)
    manual(M1, { cents: 1_000_000, person: 'alex' }); manual(M2, { cents: 2_000_000, person: 'sam', label: 'Example Car', kind: 'vehicle' })
    debt('card-a', { person: 'alex' }); debt('card-s', { person: 'sam' }); debt('card-shared')
    const ids = async (p: string) => { const r = await load({ person: p }); return [r.assets.map((a) => a.ref.id).sort(), r.debts.map((d) => d.accountId).sort()] }
    expect(await ids('alex')).toEqual([['b000000000000c001', 'b000000000000c002', M1], ['card-a', 'card-shared']])
    expect(await ids('sam')).toEqual([['b000000000000c001', 'b000000000000c003', M2], ['card-s', 'card-shared']])
    expect((await ids('all'))[0]).toHaveLength(5)
    expect((await load({ person: 'alex' })).assets.find((a) => a.ref.id === 'b000000000000c002')!.personId).toBe('alex')
  })

  it('400 for a bad or unknown person', async () => {
    expect((await get({ person: 'No Body!' })).status).toBe(400)
    const res = await get({ person: 'nobody' })
    expect(res.status).toBe(400)
    expect((await json<{ message: string }>(res)).message.startsWith('person')).toBe(true)
  })
})

describe('aprSource', () => {
  it('names the candidate that won, else the account rate, else null', async () => {
    debt('d-stmt'); debt('d-bank'); debt('d-typed'); debt('d-acct', { apr: 450 }); debt('d-none')
    const at = '2026-12-01T00:00:00.000Z'
    db.exec(`INSERT INTO statements (account_id, period_start, period_end, closing_balance_cents, apr_bp) VALUES ('d-stmt', '2026-11-01', '${day(2)}', 100000, 2199)`)
    db.exec(`INSERT INTO debt_balances VALUES ('d-bank', '${day(1)}', 100000, 1899, '${at}', 'sync:plaid')`)
    db.exec(`INSERT INTO debt_balances VALUES ('d-typed', '${day(1)}', 100000, 1599, '${at}', 'x@example.com')`)
    db.exec(`INSERT INTO debt_balances VALUES ('d-acct', '${day(1)}', 100000, NULL, '${at}', 'x@example.com')`) // newest row has no rate: the account's
    const by = Object.fromEntries((await load()).debts.map((d) => [d.accountId, [d.aprBp, d.aprSource]]))
    expect(by).toEqual({ 'd-stmt': [2199, 'statement'], 'd-bank': [1899, 'bank'], 'd-typed': [1599, 'typed'], 'd-acct': [450, 'account'], 'd-none': [null, null] })
  })
})

describe('debt type and possible duplicates', () => {
  const real = (id: string, kind: string, last4: string | null) =>
    db.sqlite.prepare(`INSERT INTO accounts (id, label, kind, person_id, last4, is_debt, in_spending, sort) VALUES (?, ?, ?, 'alex', ?, 1, 0, 5)`).run(id, `Debt ${id}`, kind, last4)
  const fed = (id: string, accountId: string, o: { subtype?: string; mask?: string } = {}) =>
    seedBankAccount(db, { id, itemId: 'i000000000000a001', type: 'loan', subtype: o.subtype ?? 'home equity', mask: o.mask ?? '0009', sync: 'on', accountId, plaidAccountId: `fake_${id}` })
  const stmt = (id: string) =>
    db.exec(`INSERT INTO statements (account_id, period_start, period_end, closing_balance_cents) VALUES ('${id}', '2026-11-01', '${day(2)}', 100000)`)

  it('each debt carries its type and where it came from (the bank subtype, the account kind, a person\'s choice)', async () => {
    real('stmt-loc', 'line_of_credit', '0009'); real('bk-heloc', 'loan', '0009'); real('card-1', 'card', '0003')
    fed('b000000000000c009', 'bk-heloc')
    db.exec("UPDATE accounts SET debt_type = 'auto', debt_type_by = 'x@example.com' WHERE id = 'card-1'")
    const by = Object.fromEntries((await load()).debts.map((d) => [d.accountId, [d.debtType, d.debtTypeFrom]]))
    expect(by).toEqual({ 'stmt-loc': ['line_of_credit', 'account'], 'bk-heloc': ['home_equity', 'bank'], 'card-1': ['auto', 'person'] })
  })

  it('lists the pair: keep = the statement side, copy = the bank-fed side with no statements', async () => {
    real('stmt-loc', 'line_of_credit', '0009'); real('bk-heloc', 'loan', '0009'); stmt('stmt-loc')
    fed('b000000000000c009', 'bk-heloc')
    expect((await load()).possibleDuplicates).toEqual([{ keepId: 'stmt-loc', copyId: 'bk-heloc', canMerge: true }])
    // canMerge is the merge route's owner rule: only the user who owns the copy's bank link gets true
    expect((await load({}, OTHER)).possibleDuplicates).toEqual([{ keepId: 'stmt-loc', copyId: 'bk-heloc', canMerge: false }])
  })

  it('no pair when the bank side has a statement, both are bank-fed, a third shares the last 4, or the types are unrelated', async () => {
    real('stmt-loc', 'line_of_credit', '0009'); real('bk-heloc', 'loan', '0009'); stmt('stmt-loc'); stmt('bk-heloc')
    fed('b000000000000c009', 'bk-heloc')
    expect((await load()).possibleDuplicates).toEqual([])
    db.exec("DELETE FROM statements WHERE account_id = 'bk-heloc'")
    expect((await load()).possibleDuplicates.length).toBe(1)
    real('third', 'line_of_credit', '0009')
    expect((await load()).possibleDuplicates).toEqual([])
    db.exec("DELETE FROM accounts WHERE id = 'third'")
    fed('b000000000000c010', 'stmt-loc', { mask: '0009' })
    expect((await load()).possibleDuplicates).toEqual([]) // both bank-fed
    db.exec("DELETE FROM bank_accounts WHERE id = 'b000000000000c010'")
    expect((await load()).possibleDuplicates.length).toBe(1)
    db.exec("UPDATE accounts SET debt_type = 'student' WHERE id = 'bk-heloc'; UPDATE accounts SET debt_type = 'card' WHERE id = 'stmt-loc'") // student vs card: no shared family
    expect((await load()).possibleDuplicates).toEqual([])
  })
})

describe('saved rate, bank APY and can\'t withdraw', () => {
  const asset = (r: AssetsResponse, id: string) => r.assets.find((a) => a.ref.id === id)!
  const markLinked = (id: string, cols: string, vals: string) =>
    db.exec(`INSERT INTO bank_account_assets (bank_account_id, ${cols}, updated_at, updated_by) VALUES ('${id}', ${vals}, '2026-12-01T00:00:00.000Z', 'x@example.com')`)

  it('maps apy_bp, rate_bp and withdrawable; a plain account can withdraw with no rate', async () => {
    bank('b000000000000c001', { name: 'Graham Checking' })
    bank('b000000000000c002', { subtype: 'savings', name: 'Example Savings', mask: '1111' })
    db.exec(`UPDATE bank_accounts SET apy_bp = 425 WHERE id = 'b000000000000c002'`)
    markLinked('b000000000000c002', 'rate_bp', '500')
    const r = await load()
    expect(asset(r, 'b000000000000c001')).toMatchObject({ canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null, rateBp: null, apyBp: null })
    expect(asset(r, 'b000000000000c002')).toMatchObject({ canWithdraw: true, withdrawSet: null, rateBp: 500, apyBp: 425 })
  })

  it('an HRA subtype, an "Example RHA" and a "Maple Giving Fund" come back can\'t withdraw with their reason', async () => {
    bank('b000000000000c001', { subtype: 'health reimbursement arrangement', name: 'Employer Account', mask: '1111' })
    bank('b000000000000c002', { subtype: 'savings', name: 'Example RHA', mask: '2222' })
    bank('b000000000000c003', { subtype: 'savings', name: 'Maple Giving Fund', mask: '3333' })
    manual(M1, { type: 'savings', label: 'Oak DAF', cents: 50_000 })
    const r = await load()
    expect(asset(r, 'b000000000000c001')).toMatchObject({ canWithdraw: false, withdrawAutoWhy: 'health', withdrawSet: null })
    expect(asset(r, 'b000000000000c002')).toMatchObject({ canWithdraw: false, withdrawAutoWhy: 'health' })
    expect(asset(r, 'b000000000000c003')).toMatchObject({ canWithdraw: false, withdrawAutoWhy: 'giving' })
    expect(asset(r, M1)).toMatchObject({ canWithdraw: false, withdrawAutoWhy: 'giving' })
  })

  it('a stored 1 beats the automatic mark; a stored 0 marks a plain checking account', async () => {
    bank('b000000000000c001', { subtype: 'savings', name: 'Example RHA', mask: '1111' })
    bank('b000000000000c002', { name: 'Graham Checking', mask: '2222' })
    markLinked('b000000000000c001', 'withdrawable', '1')
    markLinked('b000000000000c002', 'withdrawable', '0')
    const r = await load()
    expect(asset(r, 'b000000000000c001')).toMatchObject({ canWithdraw: true, withdrawSet: true, withdrawAutoWhy: 'health' })
    expect(asset(r, 'b000000000000c002')).toMatchObject({ canWithdraw: false, withdrawSet: false, withdrawAutoWhy: null })
  })

  it('a manual asset reads its saved rate and choice', async () => {
    manual(M1, { type: 'investment', label: 'Example Fund', cents: 1_000_000 })
    db.exec(`UPDATE manual_assets SET rate_bp = -250, withdrawable = 0 WHERE id = '${M1}'`)
    expect(asset(await load(), M1)).toMatchObject({ rateBp: -250, canWithdraw: false, withdrawSet: false })
  })

  it('the mark changes no count or total', async () => {
    bank('b000000000000c001', { cents: 100_000 })
    bank('b000000000000c002', { subtype: 'savings', name: 'Example RHA', cents: 250_000, mask: '1111' })
    const r = await load()
    expect(r).toMatchObject({ assetsCents: 350_000, netWorthCents: 350_000 })
    expect(asset(r, 'b000000000000c002')).toMatchObject({ counted: true, canWithdraw: false, balanceCents: 250_000 })
    markLinked('b000000000000c001', 'withdrawable', '0')
    const r2 = await load()
    expect(r2.assetsCents).toBe(350_000)
    expect(r2.assets.map((a) => a.counted)).toEqual([true, true])
  })
})

describe('stale and canEdit', () => {
  it('stale: a balance older than 3 days, or an Item that needs reconnecting; fresh is not', async () => {
    bank('b000000000000c001', { asOf: iso(1) })
    bank('b000000000000c002', { asOf: iso(5), mask: '1111' })
    bank('b000000000000c003', { asOf: iso(0) })
    seedBankItem(db, { id: 'i000000000000a004', owner: ME, status: 'needs_reconnect' })
    bank('b000000000000c004', { asOf: iso(0), item: 'i000000000000a004' })
    const r = await load()
    const stale = Object.fromEntries(r.assets.map((a) => [a.ref.id, a.stale]))
    expect(stale).toEqual({ b000000000000c001: false, b000000000000c002: true, b000000000000c003: false, b000000000000c004: true })
  })

  it('canEdit is true only for the Item owner; manual rows are editable by anyone; owner_email is never returned', async () => {
    bank('b000000000000c001'); bank('b000000000000c002', { item: 'i000000000000a002', mask: '1111' }); manual(M1, { cents: 1_000_000 })
    const edit = (r: AssetsResponse) => Object.fromEntries(r.assets.map((a) => [a.ref.id, a.canEdit]))
    expect(edit(await load({}, ME))).toEqual({ b000000000000c001: true, b000000000000c002: false, [M1]: true })
    const sam = await get({}, OTHER)
    const text = await sam.text()
    expect(text).not.toContain('example.com')
    expect(edit(JSON.parse(text))).toEqual({ b000000000000c001: false, b000000000000c002: true, [M1]: true })
  })

  it('403 with no identity; an archived manual asset and a debt-kind or credit account are left out', async () => {
    expect((await get({}, null)).status).toBe(403)
    manual(M1, { cents: 100, archived: 1 })
    bank('b000000000000c001', { type: 'credit', subtype: 'credit card' })
    expect((await load()).assets).toEqual([])
  })
})

describe('query plans', () => {
  const plan = (sql: string, values: unknown[] = []) => db.explain(sql, values).join('\n')
  it('LINKED_SQL reaches bank_accounts through its Item and the rest by primary key or index', () => {
    const p = plan(LINKED_SQL, [ME])
    expect(p).toMatch(/SEARCH b USING INDEX idx_bank_acct_item|SEARCH b USING/)
    expect(p).not.toMatch(/SCAN b\b/)
    expect(p).not.toMatch(/SCAN (a|x)\b/)
  })
  it('MANUAL_LATEST_SQL finds the newest value by the primary key', () => {
    const p = plan(MANUAL_LATEST_SQL)
    expect(p).toMatch(/SEARCH (v|v2) USING (PRIMARY KEY|INDEX sqlite_autoindex_manual_asset_values)/)
    expect(p).not.toMatch(/SCAN (v|v2)\b/)
  })
  it('FIRST_DAY_SQL reads the covering day index for snapshots and probes typed values by primary key, bounded by date', () => {
    const p = plan(FIRST_DAY_SQL, ['2026-12-01'])
    expect(p).toMatch(/idx_bank_bal_day \(day>\?\)|idx_bank_bal_day/)
    expect(p).toMatch(/SEARCH v USING (PRIMARY KEY|INDEX sqlite_autoindex_manual_asset_values) \(asset_id=\? AND as_of>\?\)/)
    expect(p).not.toMatch(/SCAN (v|bank_balance_days)/)
  })
  it('firstDay ignores a snapshot older than the trend window', async () => {
    bank('b000000000000c001')
    db.exec(`INSERT INTO bank_balance_days VALUES ('b000000000000c001', '${day(500)}', 100, 'accounts', '${iso(500)}')`)
    manual(M1, { cents: 100, asOf: day(600) })
    expect((await load()).firstDay).toBeNull()
    db.exec(`INSERT INTO bank_balance_days VALUES ('b000000000000c001', '${day(400)}', 100, 'accounts', '${iso(400)}')`)
    expect((await load()).firstDay).toBe(day(400))
  })
})

describe('minimum payment', () => {
  it('statement payment, bank min, bank monthly, monthly terms, payments median, bank last payment; else null', async () => {
    const { months, to } = lastFullMonths(new Date())
    const [m1, m2, m3] = months as [string, string, string]
    debt('d-paid'); debt('d-gap'); debt('d-min'); debt('d-next'); debt('d-stmt'); debt('d-stmt-old'); debt('d-terms', { kind: 'loan' }); debt('d-weekly', { kind: 'loan' })
    debt('d-last'); debt('d-none'); debt('d-ext', { kind: 'external_debt' })
    const at = '2026-12-01T00:00:00.000Z'
    db.exec(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-synth-1', 'test', '${at}', 'x@example.com', 0)`) // insertTxn's import
    const link = (n: number, accountId: string, col: string, cents: number) => {
      const acct = `b${n.toString(16).padStart(16, '0')}`
      seedBankAccount(db, { id: acct, itemId: 'i000000000000a001', accountId, type: 'credit', subtype: null, sync: 'on', syncFrom: '2026-12-01' })
      db.exec(`INSERT INTO bank_liabilities (bank_account_id, kind, fetched_at, ${col}) VALUES ('${acct}', 'credit', '${at}', ${cents})`)
    }
    const paid = (id: string, month: string, cents: number) => insertTxn(db, { account_id: id, kind: 'card_payment', posted_date: `${month}-10`, amount_cents: cents })
    // the median of three monthly totals, so the one large month does not move it
    paid('d-paid', m1, 10_000); paid('d-paid', m2, 12_000); paid('d-paid', m3, 50_000)
    // two of three months, plus a payment dated on the first day of the current month (outside the window): the bank minimum stands
    paid('d-gap', m1, 9000); paid('d-gap', m3, 9000)
    insertTxn(db, { account_id: 'd-gap', kind: 'card_payment', posted_date: to, amount_cents: 9000 })
    link(1, 'd-min', 'min_due_cents', 3500)
    link(2, 'd-next', 'next_monthly_payment_cents', 16_000)
    link(3, 'd-gap', 'min_due_cents', 3500)
    link(4, 'd-last', 'last_payment_cents', 4200)
    db.exec(`INSERT INTO statements (account_id, period_start, period_end, closing_balance_cents, min_due_cents) VALUES ('d-stmt', '2026-11-01', '${day(2)}', 100000, 6500)`)
    // a typed balance newer than the statement wins the balance, but the statement's payment is still the first source
    db.exec(`INSERT INTO statements (account_id, period_start, period_end, closing_balance_cents, min_due_cents) VALUES ('d-stmt-old', '2026-10-01', '${day(40)}', 100000, 6500)`)
    db.exec(`INSERT INTO debt_balances VALUES ('d-stmt-old', '${day(1)}', 90000, NULL, '${at}', 'x@example.com')`)
    db.exec(`INSERT INTO debt_terms (account_id, payment_cents, payment_every, updated_at, updated_by) VALUES ('d-terms', 25000, 'monthly', '${at}', 'x@example.com')`)
    // paid every two weeks: 9000 x 26 / 12 = 19,500 a month, and the source says it was converted
    db.exec(`INSERT INTO debt_terms (account_id, payment_cents, payment_every, updated_at, updated_by) VALUES ('d-weekly', 9000, 'biweekly', '${at}', 'x@example.com')`)
    // an external debt: its payments are linked by debt_account_id from a checking account
    db.exec(`INSERT INTO accounts (id, label, kind, is_debt, sort) VALUES ('chk-ext', 'Example Checking', 'checking', 0, 1)`)
    for (const [m, c] of [[m1, 20_000], [m2, 21_000], [m3, 22_000]] as const) {
      const id = insertTxn(db, { account_id: 'chk-ext', kind: 'transfer', posted_date: `${m}-12`, amount_cents: -c, merchant_key: 'x' })
      db.exec(`UPDATE transactions SET debt_account_id = 'd-ext' WHERE id = '${id}'`)
    }
    const by = Object.fromEntries((await load()).debts.map((d) => [d.accountId, [d.minPaymentCents, d.minPaymentSource]]))
    expect(by).toEqual({
      'd-paid': [12_000, 'payments'], 'd-gap': [3500, 'bank_min'], 'd-min': [3500, 'bank_min'], 'd-next': [16_000, 'bank_monthly'],
      'd-stmt': [6500, 'statement'], 'd-stmt-old': [6500, 'statement'], 'd-terms': [25_000, 'terms'], 'd-weekly': [19_500, 'terms_biweekly'],
      'd-last': [4200, 'bank_last'], 'd-none': [null, null], 'd-ext': [21_000, 'payments'],
    })
  })

  describe('statement first', () => {
    const at = '2026-12-01T00:00:00.000Z'
    const stmt = (id: string, end: string, minDue: number | null, escrow: number | null = null) =>
      db.exec(`INSERT INTO statements (account_id, period_start, period_end, closing_balance_cents, min_due_cents, escrow_cents) VALUES ('${id}', '2026-01-01', '${end}', 100000, ${minDue ?? 'NULL'}, ${escrow ?? 'NULL'})`)
    const liab = (n: number, accountId: string, cols: string, vals: string) => {
      const acct = `b${n.toString(16).padStart(16, '0')}`
      seedBankAccount(db, { id: acct, itemId: 'i000000000000a001', accountId, type: 'credit', subtype: null, sync: 'on', syncFrom: '2026-12-01' })
      db.exec(`INSERT INTO bank_liabilities (bank_account_id, kind, fetched_at, ${cols}) VALUES ('${acct}', 'credit', '${at}', ${vals})`)
    }
    beforeEach(() => db.exec(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-synth-1', 'test', '${at}', 'x@example.com', 0)`))
    const paidThree = (id: string, kind: string, cents: [number, number, number]) => {
      const { months } = lastFullMonths(new Date())
      months.forEach((m, i) => insertTxn(db, { account_id: id, kind, posted_date: `${m}-10`, amount_cents: cents[i] }))
    }
    const pay = async () => Object.fromEntries((await load()).debts.map((d) => [d.accountId, [d.minPaymentCents, d.minPaymentSource, d.minPaymentLessEscrow ?? false]]))

    it('the statement beats the payments median; an older statement with no payment is skipped for the newest with one', async () => {
      debt('s-beat', { kind: 'loan' }); debt('s-skip', { kind: 'loan' })
      paidThree('s-beat', 'loan_payment', [30_000, 30_000, 30_000])
      stmt('s-beat', day(5), 21_000)
      stmt('s-skip', day(40), 12_000); stmt('s-skip', day(10), null)
      const by = await pay()
      expect(by['s-beat']).toEqual([21_000, 'statement_loan', false])
      expect(by['s-skip']).toEqual([12_000, 'statement_loan', false])
    })

    it('a card with a bank min due for a newer statement uses the bank; an older or undated one keeps the statement', async () => {
      debt('c-new'); debt('c-old'); debt('c-undated'); debt('l-bank', { kind: 'loan' })
      for (const id of ['c-new', 'c-old', 'c-undated', 'l-bank']) stmt(id, day(30), 5000)
      liab(1, 'c-new', 'min_due_cents, last_statement_date', `3500, '${day(2)}'`)
      liab(2, 'c-old', 'min_due_cents, last_statement_date', `3500, '${day(60)}'`)
      liab(3, 'c-undated', 'min_due_cents', '3500')
      liab(4, 'l-bank', 'min_due_cents, last_statement_date', `3500, '${day(2)}'`)
      const by = await pay()
      expect(by['c-new']).toEqual([3500, 'bank_min', false])
      expect(by['c-old']).toEqual([5000, 'statement', false])
      expect(by['c-undated']).toEqual([5000, 'statement', false])
      expect(by['l-bank']).toEqual([5000, 'statement_loan', false]) // not revolving: the statement stays first
    })

    it('escrow comes off the statement and the payments median, not the terms payment, and not when it is not less than the payment', async () => {
      debt('m-stmt', { kind: 'loan' }); debt('m-med', { kind: 'loan' }); debt('m-terms', { kind: 'loan' }); debt('m-big', { kind: 'loan' }); debt('m-eq', { kind: 'loan' })
      stmt('m-stmt', day(5), 200_000, 50_000)
      stmt('m-med', day(5), null, 40_000); paidThree('m-med', 'loan_payment', [190_000, 200_000, 210_000])
      stmt('m-terms', day(5), null, 30_000)
      db.exec(`INSERT INTO debt_terms (account_id, payment_cents, payment_every, updated_at, updated_by) VALUES ('m-terms', 150000, 'monthly', '${at}', 'x@example.com')`)
      stmt('m-big', day(5), 80_000, 90_000)
      stmt('m-eq', day(5), 80_000, 80_000)
      const by = await pay()
      expect(by['m-stmt']).toEqual([150_000, 'statement_loan', true])
      expect(by['m-med']).toEqual([160_000, 'payments', true])
      expect(by['m-terms']).toEqual([150_000, 'terms', false])
      expect(by['m-big']).toEqual([80_000, 'statement_loan', false])
      expect(by['m-eq']).toEqual([80_000, 'statement_loan', false])
    })

    it('a terms payment paid every two weeks or twice a month counts as a month, rounded to the cent, with its own source', async () => {
      const terms = (id: string, cents: number, every: string) => {
        debt(id, { kind: 'loan' })
        db.exec(`INSERT INTO debt_terms (account_id, payment_cents, payment_every, updated_at, updated_by) VALUES ('${id}', ${cents}, '${every}', '${at}', 'x@example.com')`)
      }
      terms('t-bi', 12_000, 'biweekly') // 12000 x 26 / 12 = 26,000
      terms('t-semi', 12_000, 'semimonthly') // x 2 = 24,000
      terms('t-round', 10_001, 'biweekly') // 10001 x 26 / 12 = 21668.83... -> 21,669
      terms('t-up', 10_000, 'biweekly') // 21666.67 -> 21,667
      terms('t-down', 10_003, 'biweekly') // 10003 x 26 / 12 = 21673.17 -> 21,673
      const by = await pay()
      expect(by['t-bi']).toEqual([26_000, 'terms_biweekly', false])
      expect(by['t-semi']).toEqual([24_000, 'terms_semimonthly', false])
      expect(by['t-round']).toEqual([21_669, 'terms_biweekly', false])
      expect(by['t-up']).toEqual([21_667, 'terms_biweekly', false])
      expect(by['t-down']).toEqual([21_673, 'terms_biweekly', false])
    })

    it('a statement payment still wins over a converted terms payment, and escrow does not come off a terms payment', async () => {
      debt('w-stmt', { kind: 'loan' }); debt('w-esc', { kind: 'loan' }); debt('w-esc-semi', { kind: 'loan' })
      db.exec(`INSERT INTO debt_terms (account_id, payment_cents, payment_every, updated_at, updated_by) VALUES ('w-stmt', 12000, 'biweekly', '${at}', 'x@example.com'), ('w-esc', 12000, 'biweekly', '${at}', 'x@example.com'), ('w-esc-semi', 12000, 'semimonthly', '${at}', 'x@example.com')`)
      stmt('w-stmt', day(5), 70_000)
      stmt('w-esc', day(5), null, 5_000)
      stmt('w-esc-semi', day(5), null, 5_000)
      const by = await pay()
      expect(by['w-stmt']).toEqual([70_000, 'statement_loan', false])
      expect(by['w-esc']).toEqual([26_000, 'terms_biweekly', false])
      expect(by['w-esc-semi']).toEqual([24_000, 'terms_semimonthly', false])
    })

    it('no statement payment, no bank figure, no terms and no payments is null', async () => {
      debt('n-none', { kind: 'loan' }); stmt('n-none', day(5), null)
      expect((await pay())['n-none']).toEqual([null, null, false])
    })

    it('reads the statement payment with primary-key probes only', () => {
      const p = db.explain(`SELECT sp.min_due_cents, sn.escrow_cents FROM accounts a ${DEBT_PAY_JOINS} WHERE a.is_debt = 1`, []).join("\n")
      expect(p).not.toMatch(/SCAN (sp|sn|x|y)\b/)
      expect(p).toMatch(/SEARCH sp USING (PRIMARY KEY|INDEX sqlite_autoindex_statements_1) \(account_id=\? AND period_end=\?\)/)
    })
  })
})

describe('saved past returns (asset_returns, migration 0015)', () => {
  const A = 'b000000000000c001'
  const B = 'b000000000000c002'
  const ret = (acct: string, bp: number, readOn: string, o: { period?: string; label?: string } = {}) =>
    db.sqlite.prepare(`INSERT INTO asset_returns (bank_account_id, return_bp, basis, period, method, source_label, read_on, loaded_at, loaded_by)
      VALUES (?, ?, 'per_year', ?, 'time_weighted', ?, ?, '2026-12-12T00:00:00.000Z', 'import:example-returns')`).run(acct, bp, o.period ?? '1y', o.label ?? 'Example performance page', readOn)
  const seed = () => {
    bank(A, { type: 'investment', subtype: '401k', name: 'Example 401(k)' })
    bank(B, { name: 'Example Checking', mask: '1111' })
    manual(M1, { cents: 100 })
  }

  it('reaches the right row only, newest read first, with no loaded_by', async () => {
    seed()
    ret(A, 1000, '2026-06-01'); ret(A, 1234, '2026-12-12', { period: '3y' })
    const r = await load()
    const a = r.assets.find((x) => x.ref.id === A)!
    expect(a.returns).toEqual([
      { bp: 1234, basis: 'per_year', period: '3y', from: null, to: null, asOf: null, method: 'time_weighted', source: 'Example performance page', readOn: '2026-12-12' },
      { bp: 1000, basis: 'per_year', period: '1y', from: null, to: null, asOf: null, method: 'time_weighted', source: 'Example performance page', readOn: '2026-06-01' },
    ])
    expect(r.assets.find((x) => x.ref.id === B)).not.toHaveProperty('returns')
    expect(r.assets.find((x) => x.ref.id === M1)).not.toHaveProperty('returns')
    expect(JSON.stringify(r)).not.toContain('loaded_by')
    expect(JSON.stringify(r)).not.toContain('import:example-returns')
  })

  it('a missing table answers 200 with a body identical to the one with an empty table, and no returns key', async () => {
    seed()
    const empty = await (await get()).text()
    db.exec('DROP TABLE asset_returns')
    const res = await get()
    expect(res.status).toBe(200)
    const gone = await res.text()
    expect(gone).toBe(empty)
    expect(gone).not.toContain('"returns"')
  })

  it('another database error still fails', async () => {
    seed()
    db.exec('DROP TABLE asset_returns; CREATE VIEW asset_returns AS SELECT 1 AS id')
    const out = await get().then((r) => r.status, () => 'threw')
    expect(out === 'threw' || Number(out) >= 500).toBe(true)
  })

  it('a person filter that drops the asset drops its returns', async () => {
    seed()
    db.exec(`INSERT INTO bank_account_assets (bank_account_id, person_id, updated_at, updated_by) VALUES ('${A}', 'sam', '2026-12-01T00:00:00.000Z', 'x@example.com')`)
    ret(A, 1234, '2026-12-12')
    expect((await load({ person: 'sam' })).assets.find((x) => x.ref.id === A)?.returns?.length).toBe(1)
    const r = await load({ person: 'alex' })
    expect(r.assets.find((x) => x.ref.id === A)).toBeUndefined()
    expect(JSON.stringify(r)).not.toContain('"returns"')
  })

  it('403 with no identity even when returns are present', async () => {
    seed(); ret(A, 1234, '2026-12-12')
    const res = await get({}, null)
    expect(res.status).toBe(403)
    expect(await res.text()).not.toContain('returns')
  })
})

describe('business accounts (ADR 0015)', () => {
  it('business balances count in net worth and carry business: true', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, sort, purpose) VALUES ('biz-a', 'Example Business', 'checking', 20, 'business'), ('chk-p', 'Example Personal', 'checking', 21, 'personal')`)
    bank('b000000000000c001', { cents: 100_000 })
    bank('b000000000000c002', { cents: 250_000, name: 'Example Business', mask: '1111' })
    manual(M1, { cents: 1_000_000 })
    db.exec(`UPDATE bank_accounts SET account_id = 'chk-p', sync = 'on' WHERE id = 'b000000000000c001'`)
    db.exec(`UPDATE bank_accounts SET account_id = 'biz-a', sync = 'on' WHERE id = 'b000000000000c002'`)
    const r = await load()
    expect(r).toMatchObject({ assetsCents: 1_350_000, netWorthCents: 1_350_000 })
    expect(Object.fromEntries(r.assets.map((a) => [a.ref.id, a.business]))).toEqual({ b000000000000c001: false, b000000000000c002: true, [M1]: false })
    expect(r.byType).toEqual([{ type: 'cash', cents: 100_000, count: 1 }, { type: 'property', cents: 1_000_000, count: 1 }, { type: 'business', cents: 250_000, count: 1 }])
  })
})
