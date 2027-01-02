import { describe, expect, it } from 'vitest'
import { assetDefaults, computeTotals, downsampleWeekly, filterByPerson, NO_WITHDRAW_TEXT, noWithdrawDefault, noWithdrawWhy, resolvePerson, shapeTrend } from './assets'
import type { AssetRow } from './types'

const row = (o: Partial<AssetRow>): AssetRow => ({
  ref: { kind: 'bank', id: 'b0' }, label: 'Example Brokerage', mask: '0000', assetType: 'cash', taxType: 'taxable',
  propertyKind: null, personId: null, balanceCents: 0, asOf: '2026-01-10', stale: false, counted: true, canEdit: true,
  overridden: false, canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null, rateBp: null, apyBp: null, business: false, ...o,
})

describe('assetDefaults', () => {
  const cases: Array<[string | null, string | null, Parameters<typeof assetDefaults>[2], unknown]> = [
    ['depository', 'checking', null, { assetType: 'cash', taxType: 'taxable' }],
    ['depository', 'savings', null, { assetType: 'savings', taxType: 'taxable' }],
    ['depository', 'money market', null, { assetType: 'savings', taxType: 'taxable' }],
    ['depository', 'cd', null, { assetType: 'savings', taxType: 'taxable' }],
    ['depository', 'hsa', null, { assetType: 'savings', taxType: 'retirement' }],
    ['depository', 'prepaid', null, { assetType: 'cash', taxType: 'taxable' }],
    ['depository', null, null, { assetType: 'cash', taxType: 'taxable' }],
    ['investment', 'brokerage', null, { assetType: 'investment', taxType: 'taxable' }],
    ['investment', 'mutual fund', null, { assetType: 'investment', taxType: 'taxable' }],
    ['investment', 'crypto exchange', null, { assetType: 'investment', taxType: 'taxable' }],
    ['investment', 'non-taxable brokerage account', null, { assetType: 'investment', taxType: 'taxable' }],
    ['investment', null, null, { assetType: 'investment', taxType: 'taxable' }],
    ['investment', '401k', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', '403B', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', 'roth', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', 'ira', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', 'sep ira', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', 'pension', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', 'hsa', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', '529', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', 'other annuity', null, { assetType: 'retirement', taxType: 'retirement' }],
    ['investment', 'line of credit', null, null],
    ['credit', 'credit card', null, null],
    ['loan', 'mortgage', null, null],
    ['other', null, null, null],
    ['depository', 'checking', 'savings', { assetType: 'savings', taxType: 'taxable' }],
    ['depository', 'savings', 'checking', { assetType: 'cash', taxType: 'taxable' }],
    [null, null, 'checking', { assetType: 'cash', taxType: 'taxable' }],
    [null, null, 'savings', { assetType: 'savings', taxType: 'taxable' }],
    [null, null, 'card', null],
    ['depository', 'checking', 'card', null],
    [null, null, null, null],
  ]
  it.each(cases)('%s / %s / kind %s', (type, subtype, kind, want) => {
    expect(assetDefaults(type, subtype, kind)).toEqual(want)
  })
})

describe('person resolution and filter', () => {
  it('a mapped account uses its Budget person, even shared', () => {
    expect(resolvePerson({ mapped: true, budgetPerson: 'Alex', assetPerson: 'Sam' })).toBe('Alex')
    expect(resolvePerson({ mapped: true, budgetPerson: null, assetPerson: 'Sam' })).toBeNull()
  })
  it('an unmapped account uses the asset row person, else shared', () => {
    expect(resolvePerson({ mapped: false, budgetPerson: null, assetPerson: 'Sam' })).toBe('Sam')
    expect(resolvePerson({ mapped: false, budgetPerson: null, assetPerson: null })).toBeNull()
  })
  it('the filter keeps the person plus shared', () => {
    const rows = [{ personId: 'Alex' }, { personId: 'Sam' }, { personId: null }]
    expect(filterByPerson(rows, 'Alex')).toEqual([{ personId: 'Alex' }, { personId: null }])
    expect(filterByPerson(rows, null)).toHaveLength(3)
  })
})

describe('computeTotals', () => {
  it('sums counted assets, byType and byTax, minus debts', () => {
    const t = computeTotals([
      row({ assetType: 'cash', balanceCents: 100_000 }),
      row({ assetType: 'savings', balanceCents: 200_000 }),
      row({ assetType: 'retirement', taxType: 'retirement', balanceCents: 500_000 }),
      row({ assetType: 'property', taxType: null, propertyKind: 'home', balanceCents: 3_000_000 }),
    ], [{ balanceCents: 1_000_000 }])
    expect(t.assetsCents).toBe(3_800_000)
    expect(t.debtsCents).toBe(1_000_000)
    expect(t.netWorthCents).toBe(2_800_000)
    expect(t.byType.map(b => b.type)).toEqual(['cash', 'savings', 'retirement', 'property'])
    expect(t.byTax).toEqual({ taxable: 300_000, retirement: 500_000, property: 3_000_000 })
  })
  it('keeps cosigned debts out of the total and clamps negatives at 0', () => {
    const t = computeTotals([row({ balanceCents: 500_000 })], [
      { balanceCents: 100_000 }, { balanceCents: 400_000, cosigned: true }, { balanceCents: -5_000 }, { balanceCents: null },
    ])
    expect(t.debtsCents).toBe(100_000)
    expect(t.cosignedCents).toBe(400_000)
    expect(t.netWorthCents).toBe(400_000)
  })
  it('counts an overdraft negative', () => {
    const t = computeTotals([row({ balanceCents: -20_000 }), row({ balanceCents: 100_000 })], [])
    expect(t.assetsCents).toBe(80_000)
    expect(t.byType).toEqual([{ type: 'cash', cents: 80_000, count: 2 }])
  })
  it('business rows form a Business group; net worth total unchanged', () => {
    const rows = [row({ assetType: 'cash', balanceCents: 100_000 }), row({ assetType: 'savings', balanceCents: 200_000 }), row({ assetType: 'cash', balanceCents: 40_000 })]
    const debts = [{ balanceCents: 50_000 }]
    const plain = computeTotals(rows, debts)
    const split = computeTotals([rows[0], row({ assetType: 'savings', balanceCents: 200_000, business: true }), row({ assetType: 'cash', balanceCents: 40_000, business: true })], debts)
    expect(split.assetsCents).toBe(plain.assetsCents)
    expect(split.netWorthCents).toBe(plain.netWorthCents)
    expect(split.byTax).toEqual(plain.byTax)
    expect(split.byType).toEqual([{ type: 'cash', cents: 100_000, count: 1 }, { type: 'business', cents: 240_000, count: 2 }])
  })
  it('counted = 0 and null balances are left out', () => {
    const t = computeTotals([row({ balanceCents: 100_000, counted: false }), row({ balanceCents: null })], [])
    expect(t.assetsCents).toBe(0)
    expect(t.byType).toEqual([])
    expect(t.byTax).toEqual({ taxable: 0, retirement: 0, property: 0 })
  })
})

describe('shapeTrend', () => {
  const ser = (kind: 'cash' | 'savings' | 'debt', pts: Array<[string, number]>, cosigned = false) =>
    ({ kind, cosigned, points: pts.map(([day, cents]) => ({ day, cents })) } as const)

  it('carries values across gaps and starts at firstDay', () => {
    const r = shapeTrend([ser('cash', [['2026-01-03', 100], ['2026-01-06', 150]])], '2026-01-01', '2026-01-07')
    expect(r.firstDay).toBe('2026-01-03')
    expect(r.points.map(p => [p.day, p.assetsCents])).toEqual([
      ['2026-01-03', 100], ['2026-01-04', 100], ['2026-01-05', 100], ['2026-01-06', 150], ['2026-01-07', 150],
    ])
  })
  it('an account appearing mid-window adds from its first day only', () => {
    const r = shapeTrend([ser('cash', [['2026-01-01', 100]]), ser('savings', [['2026-01-03', 50]])], '2026-01-01', '2026-01-04')
    expect(r.points.map(p => p.assetsCents)).toEqual([100, 100, 150, 150])
    expect(r.points[2].byType).toMatchObject({ cash: 100, savings: 50 })
  })
  it('a lookback value within 31 days seeds the window', () => {
    const r = shapeTrend([ser('cash', [['2026-01-01', 100]])], '2026-01-31', '2026-02-01')
    expect(r.firstDay).toBe('2026-01-01')
    expect(r.points.map(p => p.assetsCents)).toEqual([100, 100])
  })
  it('a lookback miss (older than 31 days) leaves the series out until its next point', () => {
    const r = shapeTrend([ser('cash', [['2025-12-01', 100], ['2026-02-03', 120]])], '2026-02-01', '2026-02-04')
    expect(r.points.map(p => [p.day, p.assetsCents])).toEqual([
      ['2026-02-01', 0], ['2026-02-02', 0], ['2026-02-03', 120], ['2026-02-04', 120],
    ])
  })
  it('debts clamp at 0, cosigned debts are skipped, net worth subtracts', () => {
    const r = shapeTrend([
      ser('cash', [['2026-01-01', 1000]]), ser('debt', [['2026-01-01', 300]]),
      ser('debt', [['2026-01-01', 9000]], true), ser('debt', [['2026-01-02', -50]]),
    ], '2026-01-01', '2026-01-02')
    expect(r.points.map(p => [p.debtsCents, p.netWorthCents])).toEqual([[300, 700], [300, 700]])
  })
  it('an empty range has no points and no firstDay', () => {
    expect(shapeTrend([], '2026-01-01', '2026-01-03')).toEqual({ from: '2026-01-01', to: '2026-01-03', firstDay: null, points: [] })
  })
  it('thins to weekly past 120 days and keeps the last day', () => {
    const r = shapeTrend([ser('cash', [['2026-01-01', 100]])], '2026-01-01', '2026-06-01')
    expect(r.points[0].day).toBe('2026-01-01')
    expect(r.points[1].day).toBe('2026-01-08')
    expect(r.points[r.points.length - 1].day).toBe('2026-06-01')
    expect(r.points.length).toBeLessThan(30)
  })
  it('stays daily at 120 days or fewer', () => {
    const r = shapeTrend([ser('cash', [['2026-01-01', 100]])], '2026-01-01', '2026-04-30')
    expect(r.points).toHaveLength(120)
  })
})

describe('downsampleWeekly', () => {
  it('keeps every 7th plus the last', () => {
    const pts = Array.from({ length: 16 }, (_, i) => i)
    expect(downsampleWeekly(pts)).toEqual([0, 7, 14, 15])
    expect(downsampleWeekly([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])).toEqual([0, 7, 14])
    expect(downsampleWeekly([])).toEqual([])
  })
})

describe('noWithdrawDefault', () => {
  it('the health reimbursement subtype and health words are health', () => {
    expect(noWithdrawDefault('health reimbursement arrangement', ['Example Plan'])).toBe('health')
    expect(noWithdrawDefault('HEALTH REIMBURSEMENT ARRANGEMENT', [null])).toBe('health')
    for (const n of ['Example RHA', 'Retiree Health Account', 'HRA Fund']) expect(noWithdrawDefault(null, [n]), n).toBe('health')
  })
  it('giving words are giving', () => {
    for (const n of ['Maple Giving Fund', 'Charitable Gift Account', 'Donor-Advised Fund', 'Oak DAF', 'Donor advised fund']) expect(noWithdrawDefault(null, [n]), n).toBe('giving')
  })
  it('ordinary accounts can be withdrawn', () => {
    for (const n of ['Graham Checking', 'Thrift Savings', 'Share Savings', 'Brokerage', 'Hradec Savings']) expect(noWithdrawDefault('savings', [n]), n).toBeNull()
    expect(noWithdrawDefault(null, [])).toBeNull()
    expect(noWithdrawDefault(null, [null, null])).toBeNull()
  })
  it('the Budget label alone can trigger it', () => {
    expect(noWithdrawDefault(null, ['Plain Name', 'Maple Giving Fund'])).toBe('giving')
    expect(noWithdrawDefault('checking', ['Plain Name', 'Example RHA'])).toBe('health')
  })
})

describe('noWithdrawWhy', () => {
  it('can withdraw gives null', () => {
    expect(noWithdrawWhy({ canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null })).toBeNull()
    expect(noWithdrawWhy({ canWithdraw: true, withdrawSet: true, withdrawAutoWhy: 'health' })).toBeNull()
  })
  it('a person marking it can not withdraw wins over the automatic reason', () => {
    expect(noWithdrawWhy({ canWithdraw: false, withdrawSet: false, withdrawAutoWhy: 'health' })).toBe('set')
    expect(noWithdrawWhy({ canWithdraw: false, withdrawSet: false, withdrawAutoWhy: null })).toBe('set')
  })
  it('the automatic reason shows when nothing is set', () => {
    expect(noWithdrawWhy({ canWithdraw: false, withdrawSet: null, withdrawAutoWhy: 'giving' })).toBe('giving')
    expect(NO_WITHDRAW_TEXT.health).toContain('health reimbursement')
  })
})
