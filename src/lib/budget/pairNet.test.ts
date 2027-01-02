import { describe, expect, it } from 'vitest'
import { federalAuto, federalBasisCents, penaltyAuto, returnAuto } from './compareDefaults'
import { assetClass, cellFor, netColumns, netGrid, netLabel, netRows, noWithdrawAssets, parseYears, type DebtRow, type PairInput } from './pairNet'
import { householdFor } from './taxEstimate'
import type { AssetRow, TaxProfile } from './types'

// All figures are made up. Cents throughout.
const NOW = new Date(2026, 11, 2)
const asset = (o: Partial<AssetRow> & { id: string }): AssetRow => ({
  ref: { kind: 'bank', id: o.id }, label: o.id, mask: null, assetType: 'investment', taxType: 'taxable', propertyKind: null, personId: 'p1',
  balanceCents: 0, asOf: '2026-12-01', stale: false, counted: true, canEdit: false, overridden: false, canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null, rateBp: null, apyBp: null, business: false, ...o,
})
const debt = (o: Partial<DebtRow> & { accountId: string }): DebtRow => ({
  label: o.accountId, kind: 'card', last4: null, personId: 'p1', balanceCents: 0, asOf: '2026-12-01', source: 'statement',
  aprBp: null, creditLimitCents: null, aprSource: null, debtType: 'card', debtTypeFrom: 'account', ...o,
})
const ira = (o: Partial<AssetRow> & { id?: string } = {}) => asset({ id: 'ira', assetType: 'retirement', taxType: 'retirement', balanceCents: 5_000_000, ...o })
const card = (o: Partial<DebtRow> = {}) => debt({ accountId: 'd1', balanceCents: 1_000_000, aprBp: 1200, ...o })
const RATES = { federalPct: 20, statePct: 5, penaltyPct: 10, returnPct: 10, taxLaterPct: 25, penaltyLaterPct: 10 }
const pair = (o: Partial<PairInput> = {}): PairInput => ({ asset: ira(), debt: card(), hh: null, now: NOW, years: 1, paymentCents: null, typed: RATES, ...o })
const PROFILE: TaxProfile = { personId: 'p1', w2Year: 2025, filingStatus: 'single', wagesCents: 6_000_000, stateWagesCents: 6_000_000, stateTaxCents: 270_000, spouseId: null, birthYear: 1970, updatedAt: 'x' }

describe('assetClass', () => {
  it('T-P1 sorts the assets into the four classes', () => {
    expect(assetClass(asset({ id: 'a', assetType: 'cash' }))).toBe('cash')
    expect(assetClass(asset({ id: 'a', assetType: 'savings' }))).toBe('cash')
    expect(assetClass(asset({ id: 'a', assetType: 'investment' }))).toBe('taxable')
    expect(assetClass(asset({ id: 'a', assetType: 'retirement', taxType: 'retirement' }))).toBe('retirement')
    expect(assetClass(asset({ id: 'a', assetType: 'savings', taxType: 'retirement' }))).toBe('retirement')
    expect(assetClass(asset({ id: 'a', assetType: 'property', taxType: 'taxable' }))).toBe('property')
  })
})

describe('netColumns and netRows', () => {
  it('T-P2 keeps the assets and debts that can be compared, in order', () => {
    const cols = netColumns([
      asset({ id: 'a', balanceCents: 100 }),
      asset({ id: 'prop', assetType: 'property', balanceCents: 900 }),
      asset({ id: 'nul', balanceCents: null }),
      asset({ id: 'zero', balanceCents: 0 }),
      asset({ id: 'off', balanceCents: 100, counted: false }),
      asset({ id: 'b', balanceCents: 200 }),
    ])
    expect(cols.map((a) => a.ref.id)).toEqual(['a', 'b'])
    const rows = netRows([
      debt({ accountId: 'x', balanceCents: 100, aprBp: 100 }),
      debt({ accountId: 'cos', balanceCents: 100, aprBp: 100, cosigned: true }),
      debt({ accountId: 'norate', balanceCents: 100, aprBp: null }),
      debt({ accountId: 'neg', balanceCents: -5, aprBp: 100 }),
      debt({ accountId: 'zero', balanceCents: 0, aprBp: 100 }),
      debt({ accountId: 'y', balanceCents: 300, aprBp: 0 }),
    ])
    expect(rows.map((d) => d.accountId)).toEqual(['x', 'y'])
  })
})

describe('cellFor', () => {
  it('T-P3 the picked retirement column with typed values nets +$200.00', () => {
    const c = cellFor(pair())
    expect(c).toMatchObject({ kind: 'net', withdrawCents: 1_538_461 })
    if (c.kind === 'net') expect(c.parts.netCents).toBe(20_000)
  })

  it('T-P4 a loss is negative and the label carries the sign and the word', () => {
    const c = cellFor(pair({ debt: card({ aprBp: 600 }), typed: { ...RATES, penaltyLaterPct: 0 } }))
    expect(c.kind === 'net' && c.parts.netCents).toBe(-209_230)
    expect(netLabel(-209_230)).toEqual({ text: '−$2,092.30 loss', tone: 'loss' })
    expect(netLabel(20_000)).toEqual({ text: '+$200.00 gain', tone: 'gain' })
    expect(netLabel(0)).toEqual({ text: '$0.00 even', tone: 'even' })
  })

  it('T-P5 the later rate defaults to federal + state now, and a typed one overrides it', () => {
    const hh = householdFor('p1', [PROFILE])
    expect(hh?.stateRatePct).toBe(4.5)
    const a = ira()
    const d = card()
    const base = pair({ asset: a, debt: d, hh, typed: {} })
    const auto = cellFor(base)
    expect(auto.kind).toBe('net')
    const penaltyPct = Number(penaltyAuto(a, hh, NOW).text)
    const federalPct = Number(federalAuto(a, hh, federalBasisCents(a, hh, NOW, { debtCents: 1_000_000, statePct: 4.5, penaltyPct }), NOW)?.text)
    const explicit = cellFor({ ...base, typed: { taxLaterPct: federalPct + 4.5 } })
    expect(auto).toEqual(explicit)
    const higher = cellFor({ ...base, typed: { taxLaterPct: 40 } })
    // A higher tax later means leaving the money in costs more later, so covering the debt now nets more (as T-W2).
    expect(auto.kind === 'net' && higher.kind === 'net' && higher.parts.netCents > auto.parts.netCents).toBe(true)
  })

  it('T-P6 a retirement asset with no profile waits for the federal and state rates', () => {
    expect(cellFor(pair({ typed: {} }))).toEqual({ kind: 'wait', needs: ['federal rate', 'state rate'] })
  })

  it('T-P7 a savings column: the typed return decides, the default 0% is even', () => {
    const sav = asset({ id: 'sav', assetType: 'savings', balanceCents: 500_000 })
    const d = debt({ accountId: 'd1', balanceCents: 120_000, aprBp: 0 })
    const win = cellFor(pair({ asset: sav, debt: d, paymentCents: 10_000, typed: { returnPct: 12 } }))
    expect(win.kind === 'net' && win.parts.netCents).toBe(-7_935)
    const flat = cellFor(pair({ asset: sav, debt: d, paymentCents: 10_000, typed: {} }))
    expect(flat.kind === 'net' && flat.parts.netCents).toBe(0)
    expect(netLabel(0).text).toBe('$0.00 even')
  })

  it('T-P8 a taxable column: the later tax is on the growth only', () => {
    const tx = asset({ id: 'tx', balanceCents: 2_000_000 })
    const d = debt({ accountId: 'd1', balanceCents: 100_000, aprBp: 2400 })
    const c = cellFor(pair({ asset: tx, debt: d, typed: { taxLaterPct: 20, returnPct: 10 } }))
    expect(c.kind === 'net' && c.parts.netCents).toBe(16_000)
  })

  it('T-P9 an asset that cannot cover the debt reports what it covers', () => {
    const c = cellFor(pair({ asset: ira({ balanceCents: 100_000 }), debt: card({ balanceCents: 100_000 }) }))
    expect(c.kind).toBe('net')
    if (c.kind === 'net') {
      expect(c.parts.coveredCents).toBe(65_000)
      expect(c.parts.debtCents).toBe(100_000)
    }
  })

  it('T-P10 tax and penalty that take everything leave no cell', () => {
    expect(cellFor(pair({ typed: { ...RATES, federalPct: 60, statePct: 30, penaltyPct: 10 } })).kind).toBe('none')
  })
})

describe('netGrid', () => {
  it('T-P11 only the picked column has typed values; the others wait', () => {
    const a1 = ira({ id: 'ira1' })
    const a2 = ira({ id: 'ira2' })
    const g = netGrid({ assets: [a1, a2], debts: [card()], profiles: [], now: NOW, years: 1, pickedKey: 'bank:ira1', typed: RATES, payments: {} })
    expect(g.columns.map((a) => a.ref.id)).toEqual(['ira1', 'ira2'])
    expect(g.rows).toHaveLength(1)
    expect(g.rows[0].cells[0].kind).toBe('net')
    expect(g.rows[0].cells[1]).toEqual({ kind: 'wait', needs: ['federal rate', 'state rate'] })
  })
  it('T-P13 the picked asset gets a column even when it is left out of totals, and its cell equals the row net', () => {
    const off = ira({ id: 'off', counted: false })
    const other = ira({ id: 'ira2' })
    const g = netGrid({ assets: [off, other], debts: [card()], profiles: [], now: NOW, years: 1, pickedKey: 'bank:off', typed: RATES, payments: {} })
    expect(g.columns.map((a) => a.ref.id)).toEqual(['off', 'ira2'])
    expect(g.rows[0].cells[0]).toEqual(cellFor(pair({ asset: off, typed: RATES })))
    const none = netGrid({ assets: [off, other], debts: [card()], profiles: [], now: NOW, years: 1, pickedKey: 'bank:ira2', typed: RATES, payments: {} })
    expect(none.columns.map((a) => a.ref.id)).toEqual(['ira2'])
  })

  it('T-P12 the payment: the typed one (null = interest only), else the minimum on file, else interest only', () => {
    const sav = asset({ id: 'sav', assetType: 'savings', balanceCents: 500_000 })
    const mk = (d: DebtRow, payments: Record<string, number | null>) =>
      netGrid({ assets: [sav], debts: [d], profiles: [], now: NOW, years: 1, pickedKey: 'bank:sav', typed: { returnPct: 12 }, payments }).rows[0].cells[0]
    const net = (c: ReturnType<typeof mk>) => (c.kind === 'net' ? c.parts.netCents : null)
    const d = debt({ accountId: 'd1', balanceCents: 120_000, aprBp: 0, minPaymentCents: 5_000 })
    // typed 10_000 -> the T-P7 number
    expect(net(mk(d, { d1: 10_000 }))).toBe(-7_935)
    // typed empty -> interest only: nothing to free up, so the growth given up is not offset
    const interestOnly = net(mk(d, { d1: null }))
    expect(interestOnly).toBe(net(mk(debt({ accountId: 'd1', balanceCents: 120_000, aprBp: 0, minPaymentCents: null }), {})))
    // absent -> the minimum on file
    const onMin = net(mk(d, {}))
    expect(onMin).toBe(net(mk(debt({ accountId: 'd1', balanceCents: 120_000, aprBp: 0 }), { d1: 5_000 })))
    expect(onMin).not.toBe(interestOnly)
    expect(net(mk(d, { d1: 10_000 }))).not.toBe(onMin)
  })
})

describe('can\'t withdraw, saved rate and bank APY', () => {
  const hh = householdFor('p1', [PROFILE])
  const locked = (id: string, o: Partial<AssetRow> = {}) => asset({ id, label: 'Example RHA', balanceCents: 123_456, canWithdraw: false, withdrawAutoWhy: 'health', ...o })

  it('T-P14 netColumns drops a can\'t-withdraw asset, even as the picked key', () => {
    const list = [asset({ id: 'a', balanceCents: 100 }), locked('rha'), asset({ id: 'b', balanceCents: 200 })]
    expect(netColumns(list).map((a) => a.ref.id)).toEqual(['a', 'b'])
    expect(netColumns(list, 'bank:rha').map((a) => a.ref.id)).toEqual(['a', 'b'])
    const g = netGrid({ assets: list, debts: [card()], profiles: [], now: NOW, years: 1, pickedKey: 'bank:rha', typed: RATES, payments: {} })
    expect(g.columns.map((a) => a.ref.id)).toEqual(['a', 'b'])
  })

  it('T-P15 noWithdrawAssets lists the counted, positive-balance, non-property can\'t-withdraw assets only', () => {
    const list = [
      locked('rha'),
      locked('uncounted', { counted: false }),
      locked('zero', { balanceCents: 0 }),
      locked('nobal', { balanceCents: null }),
      locked('house', { assetType: 'property' }),
      asset({ id: 'ok', balanceCents: 100 }),
      locked('fund', { label: 'Maple Giving Fund', withdrawAutoWhy: 'giving' }),
    ]
    expect(noWithdrawAssets(list).map((a) => a.ref.id)).toEqual(['rha', 'fund'])
  })

  it('T-P16 parity: a saved rate of 5% gives the same cell as a typed 5%', () => {
    for (const taxType of ['taxable', 'retirement'] as const) {
      const base = asset({ id: 'x', assetType: taxType === 'retirement' ? 'retirement' : 'investment', taxType, balanceCents: 3_000_000 })
      for (const d of [card({ balanceCents: 800_000, aprBp: 1900 }), card({ accountId: 'd2', balanceCents: 250_000, aprBp: 700 })]) {
        const saved = cellFor(pair({ asset: { ...base, rateBp: 500 }, debt: d, hh, typed: {} }))
        const typed = cellFor(pair({ asset: { ...base, rateBp: null }, debt: d, hh, typed: { returnPct: 5 } }))
        expect(saved.kind).toBe('net')
        expect(saved).toEqual(typed)
      }
    }
  })

  it('T-P17 parity: a bank APY of 4.25% on a cash column gives the same cell as a typed 4.25%', () => {
    const sav = asset({ id: 'sav', label: 'Graham Savings', assetType: 'savings', balanceCents: 500_000 })
    const d = debt({ accountId: 'd1', balanceCents: 120_000, aprBp: 0 })
    const viaApy = cellFor(pair({ asset: { ...sav, apyBp: 425, business: false }, debt: d, paymentCents: 10_000, typed: {} }))
    const viaTyped = cellFor(pair({ asset: sav, debt: d, paymentCents: 10_000, typed: { returnPct: 4.25 } }))
    expect(viaApy.kind).toBe('net')
    expect(viaApy).toEqual(viaTyped)
    const noRate = cellFor(pair({ asset: sav, debt: d, paymentCents: 10_000, typed: {} }))
    expect(viaApy).not.toEqual(noRate)
    // a typed value still wins over the bank's APY
    expect(cellFor(pair({ asset: { ...sav, apyBp: 425, business: false }, debt: d, paymentCents: 10_000, typed: { returnPct: 12 } })))
      .toEqual(cellFor(pair({ asset: sav, debt: d, paymentCents: 10_000, typed: { returnPct: 12 } })))
  })

  it('T-P18 a retirement cell with no saved rate and no APY is unchanged: the long-run return, 10% penalty, same federal and state', () => {
    const a = ira({ balanceCents: 4_000_000 })
    const d = card({ balanceCents: 900_000, aprBp: 1500 })
    const old = householdFor('p1', [{ ...PROFILE, birthYear: 1960 }])
    expect(Number(penaltyAuto(a, old, NOW).text)).toBe(0) // born 1960: past 59 1/2 in 2026
    const young = householdFor('p1', [{ ...PROFILE, birthYear: 1990 }])
    expect(Number(penaltyAuto(a, young, NOW).text)).toBe(10)
    const auto = cellFor(pair({ asset: a, debt: d, hh: young, typed: {} }))
    const returnPct = Number(returnAuto(a)?.text)
    const explicit = cellFor(pair({ asset: a, debt: d, hh: young, typed: { returnPct } }))
    expect(auto.kind).toBe('net')
    expect(auto).toEqual(explicit)
    // an APY on a retirement asset is ignored
    expect(cellFor(pair({ asset: { ...a, apyBp: 425, business: false }, debt: d, hh: young, typed: {} }))).toEqual(auto)
  })

  it('T-P19 in the grid a non-picked column uses its own saved rate', () => {
    const grid = (a: AssetRow, pickedKey: string | null, typed: PairInput['typed']) =>
      netGrid({ assets: [a], debts: [card()], profiles: [PROFILE], now: NOW, years: 1, pickedKey, typed, payments: {} }).rows[0].cells[0]
    const saved = grid(ira({ id: 'ira2', rateBp: 500 }), null, {})
    expect(saved.kind).toBe('net')
    expect(saved).toEqual(grid(ira({ id: 'ira2' }), 'bank:ira2', { returnPct: 5 }))
  })
})

describe('parseYears', () => {
  it('accepts whole numbers from 1 to 30 and explains the rest', () => {
    expect(parseYears('5')).toEqual({ years: 5, error: null })
    expect(parseYears(' 30 ').years).toBe(30)
    expect(parseYears('1').years).toBe(1)
    for (const t of ['0', '31', '2.5', 'abc', '-3']) expect(parseYears(t).error).toContain('1 to 30')
    expect(parseYears('').error).toContain('Type the years')
  })
})

// Requirement 3 pin (migration 0015): saved past returns are shown and never read by the math. The literals were captured by running
// these inputs on the commit before returns existed (d9ea6df4).
describe('saved returns never reach the net figures', () => {
  const RET: AssetRow['returns'] = [{ bp: 1234, basis: 'per_year', period: '1y', from: null, to: null, asOf: null, method: 'time_weighted', source: 'Example performance page', readOn: '2026-12-12' },
    { bp: 1150, basis: 'total', period: 'range', from: '2024-01-01', to: '2024-12-31', asOf: null, method: 'time_weighted', source: 'Example statement', readOn: '2026-12-12' }]
  const NOW3 = new Date(2026, 11, 2)
  const base = (o: Partial<AssetRow>) => asset({ id: 'ira', balanceCents: 5_000_000, ...o })
  const d = card({ balanceCents: 1_000_000, aprBp: 1200 })
  const LITERALS = [{"kind":"net","parts":{"netCents":-375990,"interestSavedCents":289231,"taxNowCents":333334,"growthGivenCents":442302,"laterAvoidedCents":0,"freedGrowthCents":110415,"coveredCents":1000000,"debtCents":1000000},"withdrawCents":1333334},{"kind":"net","parts":{"netCents":-242415,"interestSavedCents":289231,"taxNowCents":333334,"growthGivenCents":265951,"laterAvoidedCents":0,"freedGrowthCents":67639,"coveredCents":1000000,"debtCents":1000000},"withdrawCents":1333334},{"kind":"net","parts":{"netCents":-285511,"interestSavedCents":289231,"taxNowCents":333334,"growthGivenCents":323063,"laterAvoidedCents":0,"freedGrowthCents":81655,"coveredCents":1000000,"debtCents":1000000},"withdrawCents":1333334},{"kind":"net","parts":{"netCents":-242415,"interestSavedCents":289231,"taxNowCents":333334,"growthGivenCents":265951,"laterAvoidedCents":0,"freedGrowthCents":67639,"coveredCents":1000000,"debtCents":1000000},"withdrawCents":1333334}]
  const cases: Array<[string, Partial<AssetRow>, { returnPct?: number }]> = [
    ['default', {}, {}], ['typed over the default', {}, { returnPct: 6.25 }], ['saved rateBp', { rateBp: 750 }, {}], ['typed over a saved rate', { rateBp: 750 }, { returnPct: 6.25 }],
  ]
  it.each(cases.map((c, i) => [...c, i] as const))('%s: cellFor and netGrid are the same with and without returns, and match the captured literal', (_n, o, typed, i) => {
    const t = { federalPct: 20, statePct: 5, penaltyPct: 0, taxLaterPct: 0, penaltyLaterPct: 0, ...typed }
    const cell = (a: AssetRow) => cellFor({ asset: a, debt: d, hh: null, now: NOW3, years: 3, paymentCents: 20_000, typed: t })
    const grid = (a: AssetRow) => netGrid({ assets: [a], debts: [d], profiles: [], now: NOW3, years: 3, pickedKey: 'bank:ira', typed: t, payments: { d1: 20_000 } })
    expect(cell(base({ ...o, returns: RET }))).toEqual(cell(base(o)))
    expect(cell(base({ ...o, returns: RET }))).toEqual(LITERALS[i])
    expect(grid(base({ ...o, returns: RET })).rows.map((r) => r.cells)).toEqual(grid(base(o)).rows.map((r) => r.cells))
  })
})
