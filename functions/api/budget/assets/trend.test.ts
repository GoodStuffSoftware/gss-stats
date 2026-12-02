// GET /api/budget/assets/trend on the node:sqlite D1 fake. Made-up data: "Example Brokerage", people Alex / Sam, masks 0000 / 1111.
import { beforeEach, describe, expect, it } from 'vitest'
import type { AssetTrendResponse } from '../../../../src/lib/budget/types'
import { DEBT_BAL_RANGE_SQL, DEBT_STMT_RANGE_SQL, MANUAL_LIST_SQL, MANUAL_VALUES_SQL, TREND_DAYS_SQL } from '../../../_lib/assetsDb'
import { callRoute, createBudgetDb, json, type FakeBudgetDb } from '../../../_lib/testing/budgetDb'
import { seedBankAccount, seedBankItem } from '../../../_lib/testing/banksFake'
import { onRequest } from './trend'

const ME = 'alex@example.com'
const DAY_MS = 86_400_000
const day = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10)
const AT = '2026-12-01T00:00:00.000Z'
const B1 = 'b000000000000c001'
const B2 = 'b000000000000c002'
const M1 = 'm0000000000000001'

let db: FakeBudgetDb
beforeEach(async () => {
  db = await createBudgetDb({ seed: false })
  db.exec(`INSERT INTO people (id, label, sort) VALUES ('alex', 'Alex', 1), ('sam', 'Sam', 2)`)
  seedBankItem(db, { id: 'i000000000000a001', owner: ME, institutionName: 'Example Brokerage' })
})

const get = (query: Record<string, string | undefined> = {}) => callRoute(onRequest as never, db, '/api/budget/assets/trend', { query, email: ME })
const load = async (query: Record<string, string | undefined> = {}) => json<AssetTrendResponse>(await get(query))
const bank = (id: string, o: { type?: string; subtype?: string | null; mask?: string } = {}) =>
  seedBankAccount(db, { id, itemId: 'i000000000000a001', type: o.type ?? 'depository', subtype: o.subtype === undefined ? 'checking' : o.subtype, balanceCents: 0, name: 'Example Checking', mask: o.mask ?? '0000' })
const snap = (id: string, daysAgo: number, cents: number) => db.exec(`INSERT INTO bank_balance_days VALUES ('${id}', '${day(daysAgo)}', ${cents}, 'accounts', '${AT}')`)
const manual = (id: string, o: { person?: string | null; cents: number; daysAgo: number }) => {
  db.sqlite.prepare(`INSERT INTO manual_assets (id, label, asset_type, property_kind, tax_type, person_id, created_at, created_by, updated_at, updated_by)
    VALUES (?, 'Example Home', 'property', 'home', NULL, ?, '${AT}', 'x@example.com', '${AT}', 'x@example.com')`).run(id, o.person ?? null)
  db.exec(`INSERT INTO manual_asset_values VALUES ('${id}', '${day(o.daysAgo)}', ${o.cents}, '${AT}', 'x@example.com')`)
}
const debt = (id: string, o: { person?: string | null; cosigned?: boolean; balances?: Array<[number, number]> } = {}) => {
  db.sqlite.prepare(`INSERT INTO accounts (id, label, kind, person_id, is_debt, sort) VALUES (?, ?, 'card', ?, 1, 5)`).run(id, `Debt ${id}`, o.person ?? null)
  for (const [daysAgo, cents] of o.balances ?? []) db.exec(`INSERT INTO debt_balances VALUES ('${id}', '${day(daysAgo)}', ${cents}, NULL, '${AT}', 'x@example.com')`)
  if (o.cosigned) db.exec(`INSERT INTO debt_terms (account_id, cosigned, updated_at, updated_by) VALUES ('${id}', 1, '${AT}', 'x@example.com')`)
}
const at = (r: AssetTrendResponse, daysAgo: number) => r.points.find((p) => p.day === day(daysAgo))

describe('range', () => {
  it('defaults to the last 90 days (today and the 89 before)', async () => {
    bank(B1); snap(B1, 100, 100_000)
    snap(B1, 40, 100_000); snap(B1, 20, 100_000) // daily snapshots: the 31-day lookback needs one near the window start
    const r = await load()
    expect(r.from).toBe(day(89))
    expect(r.to).toBe(day(0))
    expect(r.points).toHaveLength(90)
  })

  it('caps at 400 days: 400 is fine, 401 is a 400', async () => {
    expect((await get({ from: day(400), to: day(0) })).status).toBe(200)
    const res = await get({ from: day(401), to: day(0) })
    expect(res.status).toBe(400)
    expect((await json<{ message: string }>(res)).message).toContain('400')
  })

  it('400 for a bad date, a missing end, from after to, or a bad person', async () => {
    expect((await get({ from: '2026-13-01', to: day(0) })).status).toBe(400)
    expect((await get({ from: 'yesterday', to: day(0) })).status).toBe(400)
    expect((await get({ from: day(5) })).status).toBe(400)
    expect((await get({ from: day(0), to: day(5) })).status).toBe(400)
    expect((await get({ person: 'nobody' })).status).toBe(400)
  })

  it('thins a long range to weekly points and keeps the last day', async () => {
    bank(B1); snap(B1, 300, 100_000)
    const r = await load({ from: day(300), to: day(0) })
    expect(r.points.length).toBeLessThan(60)
    expect(r.points[r.points.length - 1].day).toBe(day(0))
  })
})

describe('shape', () => {
  it('carries a snapshot forward, sums asset types and subtracts debts', async () => {
    bank(B1); snap(B1, 10, 100_000)
    bank(B2, { type: 'investment', subtype: 'brokerage', mask: '1111' }); snap(B2, 5, 500_000)
    manual(M1, { cents: 30_000_000, daysAgo: 8 })
    debt('card-1', { balances: [[7, 200_000]] })
    const r = await load({ from: day(10), to: day(0) })
    expect(r.firstDay).toBe(day(10))
    expect(at(r, 10)).toMatchObject({ assetsCents: 100_000, debtsCents: 0, netWorthCents: 100_000 })
    expect(at(r, 7)).toMatchObject({ assetsCents: 30_100_000, debtsCents: 200_000, netWorthCents: 29_900_000 })
    expect(at(r, 0)).toMatchObject({ assetsCents: 30_600_000, debtsCents: 200_000, netWorthCents: 30_400_000 })
    expect(at(r, 0)!.byType).toEqual({ cash: 100_000, savings: 0, investment: 500_000, retirement: 0, property: 30_000_000 })
  })

  it('no data gives no points and a null firstDay', async () => {
    expect(await load()).toMatchObject({ firstDay: null, points: [] })
  })

  it('the trend starts at firstDay, with no backfill', async () => {
    bank(B1); snap(B1, 3, 100_000)
    const r = await load({ from: day(10), to: day(0) })
    expect(r.firstDay).toBe(day(3))
    expect(r.points[0].day).toBe(day(3))
    expect(r.points).toHaveLength(4)
  })

  it('a typed value older than the lookback still carries in', async () => {
    manual(M1, { cents: 20_000_000, daysAgo: 200 })
    const r = await load()
    expect(r.firstDay).toBe(day(200))
    expect(r.points).toHaveLength(90)
    expect(r.points[0]).toMatchObject({ assetsCents: 20_000_000 })
  })
})

describe('debts', () => {
  it('carries in a debt whose newest point is older than the window', async () => {
    bank(B1); snap(B1, 20, 1_000_000)
    debt('card-1', { balances: [[60, 300_000]] }) // 60 days before today: before the 31-day lookback of a 30-day window
    const r = await load({ from: day(30), to: day(0) })
    expect(at(r, 30)).toMatchObject({ debtsCents: 300_000 })
    expect(at(r, 0)).toMatchObject({ debtsCents: 300_000, netWorthCents: 700_000 })
  })

  it('carries in the newest point even when it is older than the debt range reads', async () => {
    bank(B1); snap(B1, 20, 1_000_000)
    debt('card-1', { balances: [[150, 400_000]] })
    const r = await load({ from: day(30), to: day(0) })
    expect(at(r, 0)).toMatchObject({ debtsCents: 400_000 })
    expect(r.firstDay).toBe(day(150))
  })

  it('a newer value inside the range replaces the carried one', async () => {
    debt('card-1', { balances: [[60, 300_000], [10, 100_000]] })
    bank(B1); snap(B1, 30, 1_000_000)
    const r = await load({ from: day(30), to: day(0) })
    expect(at(r, 11)).toMatchObject({ debtsCents: 300_000 })
    expect(at(r, 10)).toMatchObject({ debtsCents: 100_000 })
  })

  it('keeps a cosigned debt out of every total', async () => {
    bank(B1); snap(B1, 5, 1_000_000)
    debt('loan-1', { cosigned: true, balances: [[5, 5_000_000]] })
    debt('card-1', { balances: [[5, 200_000]] })
    const r = await load({ from: day(5), to: day(0) })
    expect(at(r, 0)).toMatchObject({ debtsCents: 200_000, netWorthCents: 800_000 })
  })

  it('a statement closing balance is a point too', async () => {
    bank(B1); snap(B1, 20, 1_000_000)
    debt('card-1')
    db.exec(`INSERT INTO statements (account_id, period_start, period_end, closing_balance_cents) VALUES ('card-1', '${day(50)}', '${day(15)}', 250000)`)
    const r = await load({ from: day(20), to: day(0) })
    expect(at(r, 16)).toMatchObject({ debtsCents: 0 })
    expect(at(r, 15)).toMatchObject({ debtsCents: 250_000 })
  })
})

describe('what is counted', () => {
  it('counted = 0 stays out of the trend, and an archived manual asset too', async () => {
    bank(B1); snap(B1, 5, 100_000)
    bank(B2, { type: 'investment', subtype: 'brokerage', mask: '1111' }); snap(B2, 5, 500_000)
    db.exec(`INSERT INTO bank_account_assets (bank_account_id, counted, updated_at, updated_by) VALUES ('${B2}', 0, '${AT}', 'x@example.com')`)
    manual(M1, { cents: 9_000_000, daysAgo: 5 })
    db.exec(`UPDATE manual_assets SET archived = 1 WHERE id = '${M1}'`)
    const r = await load({ from: day(5), to: day(0) })
    expect(at(r, 0)).toMatchObject({ assetsCents: 100_000 })
    expect(at(r, 0)!.byType.investment).toBe(0)
  })

  it('a credit account is not an asset', async () => {
    bank(B1, { type: 'credit', subtype: 'credit card' }); snap(B1, 5, 100_000)
    expect((await load()).points).toEqual([])
  })
})

describe('person filter', () => {
  it("keeps the person's own rows and shared rows, for linked, manual and debts", async () => {
    bank(B1); snap(B1, 3, 100_000) // unmapped, no asset row: shared
    bank(B2, { type: 'investment', subtype: 'brokerage', mask: '1111' }); snap(B2, 3, 300_000)
    db.exec(`INSERT INTO bank_account_assets (bank_account_id, person_id, updated_at, updated_by) VALUES ('${B2}', 'sam', '${AT}', 'x@example.com')`)
    manual(M1, { cents: 1_000_000, daysAgo: 3, person: 'alex' })
    debt('card-a', { person: 'alex', balances: [[3, 10_000]] }); debt('card-s', { person: 'sam', balances: [[3, 20_000]] }); debt('card-x', { balances: [[3, 40_000]] })
    const net = async (p: string) => { const pt = at(await load({ person: p, from: day(3), to: day(0) }), 0)!; return [pt.assetsCents, pt.debtsCents] }
    expect(await net('alex')).toEqual([1_100_000, 50_000])
    expect(await net('sam')).toEqual([400_000, 60_000])
    expect(await net('all')).toEqual([1_400_000, 70_000])
  })
})

describe('query plans', () => {
  const plan = (sql: string, values: unknown[] = []) => db.explain(sql, values).join('\n')
  it('TREND_DAYS_SQL reads the covering day index, never a table scan', () => {
    const p = plan(TREND_DAYS_SQL, [day(30), day(0)])
    expect(p).toMatch(/USING COVERING INDEX idx_bank_bal_day/)
    expect(p).not.toMatch(/SCAN bank_balance_days/)
  })
  it('MANUAL_VALUES_SQL is a primary-key search', () => {
    const p = plan(MANUAL_VALUES_SQL, [day(30), day(0)])
    expect(p).toMatch(/SEARCH v USING (PRIMARY KEY|INDEX sqlite_autoindex_manual_asset_values) \(asset_id=\? AND as_of>\? AND as_of<\?\)/)
    expect(p).toMatch(/SEARCH v2 USING (PRIMARY KEY|INDEX sqlite_autoindex_manual_asset_values) \(asset_id=\? AND as_of<\?\)/)
    expect(p).not.toMatch(/SCAN (v|v2|manual_asset_values)/)
  })
  it('MANUAL_LIST_SQL reads only manual_assets', () => {
    expect(plan(MANUAL_LIST_SQL)).not.toMatch(/manual_asset_values/)
  })
  it.each([['DEBT_STMT_RANGE_SQL', DEBT_STMT_RANGE_SQL, 'statements'], ['DEBT_BAL_RANGE_SQL', DEBT_BAL_RANGE_SQL, 'debt_balances']])('%s is a primary-key search', (_n, sql, table) => {
    const p = plan(sql, ['all', day(30), day(0)])
    expect(p).toMatch(new RegExp(`SEARCH \\w+ USING (PRIMARY KEY|INDEX sqlite_autoindex_${table})`))
    expect(p).not.toMatch(new RegExp(`SCAN ${table}`))
  })
})
