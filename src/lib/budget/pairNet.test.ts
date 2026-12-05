import { describe, expect, it } from 'vitest'
import { federalAuto, federalBasisCents, penaltyAuto } from './compareDefaults'
import { assetClass, cellFor, netColumns, netGrid, netLabel, netRows, type DebtRow, type PairInput } from './pairNet'
import { householdFor } from './taxEstimate'
import type { AssetRow, TaxProfile } from './types'

// All figures are made up. Cents throughout.
const NOW = new Date(2026, 11, 2)
const asset = (o: Partial<AssetRow> & { id: string }): AssetRow => ({
  ref: { kind: 'bank', id: o.id }, label: o.id, mask: null, assetType: 'investment', taxType: 'taxable', propertyKind: null, personId: 'p1',
  balanceCents: 0, asOf: '2026-12-01', stale: false, counted: true, canEdit: false, overridden: false, ...o,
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
