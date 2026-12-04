import { describe, expect, it } from 'vitest'
import { DEFAULT_W_CENTS, federalAuto, federalBasisCents, PAY_LABEL, penaltyAuto, returnAuto, stateAuto, taxLaterAuto, taxNowAuto, withdrawAutoLabel } from './compareDefaults'
import { householdFor } from './taxEstimate'
import { defaultWithdrawCents } from './whatIf'
import type { AssetRow, AssetType, TaxProfile, TaxType } from './types'

const asset = (assetType: AssetType, taxType: TaxType | null): AssetRow => ({
  ref: { kind: 'manual', id: 'm1' }, label: 'Sample', mask: null, assetType, taxType, propertyKind: null, personId: null,
  balanceCents: 100_000, asOf: '2026-11-01', stale: false, counted: true, canEdit: true, overridden: false,
})
const GUARD = /should|recommend|pay off|paid off|consider|better|makes sense|worth it|winner/i

describe('penaltyAuto', () => {
  it('is 10 for a retirement account and 0 for the rest, each with its label', () => {
    expect(penaltyAuto(asset('retirement', 'retirement'))).toEqual({ text: '10', label: 'retirement account: 10% early-withdrawal penalty' })
    expect(penaltyAuto(asset('savings', 'taxable'))).toEqual({ text: '0', label: 'no penalty on cash or savings' })
    expect(penaltyAuto(asset('cash', 'taxable'))).toEqual({ text: '0', label: 'no penalty on cash or savings' })
    expect(penaltyAuto(asset('investment', 'taxable'))).toEqual({ text: '0', label: 'no penalty on a taxable account' })
    expect(penaltyAuto(asset('property', 'taxable'))).toEqual({ text: '0', label: 'no penalty on property' })
  })
})

describe('penaltyAuto: health savings account and birth year', () => {
  it('a savings asset with the retirement tax type (an HSA) is 20 with its own label', () => {
    expect(penaltyAuto(asset('savings', 'retirement'))).toEqual({ text: '20', label: 'health savings account: 20% penalty on a non-medical withdrawal before 65; an estimate, not tax advice' })
  })
  it('an HSA follows the age-65 rule by birth year; a retirement account follows the 59½ rule', () => {
    const now = new Date(2026, 11, 2)
    const hh = (birthYear: number | null) => householdFor('p1', [{ ...PROFILE, birthYear }])!
    expect(penaltyAuto(asset('savings', 'retirement'), hh(1970), now).text).toBe('20')
    expect(penaltyAuto(asset('savings', 'retirement'), hh(1960), now).text).toBe('0')
    expect(penaltyAuto(asset('savings', 'retirement'), hh(1961), now).label).toContain('turns 65 around now')
    expect(penaltyAuto(asset('retirement', 'retirement'), hh(1970), now).text).toBe('10')
    expect(penaltyAuto(asset('retirement', 'retirement'), hh(1960), now).text).toBe('0')
    expect(penaltyAuto(asset('retirement', 'retirement'), hh(null), now).text).toBe('10')
  })
})

// Made-up W-2 figures: single, Box 1 $60,000, state Box 16 $60,000 and Box 17 $2,400 (4%).
const PROFILE: TaxProfile = { personId: 'p1', w2Year: 2025, filingStatus: 'single', wagesCents: 6_000_000, stateWagesCents: 6_000_000, stateTaxCents: 240_000, spouseId: null, birthYear: 1970, updatedAt: 'x' }
const NOW = new Date(2026, 11, 2)
const HH = householdFor('p1', [PROFILE])!

describe('federalAuto, stateAuto, returnAuto, federalBasisCents', () => {
  it('federalAuto: 0 for taxable cash, the incremental estimate for a retirement account with a profile, blank without one or for another asset', () => {
    expect(federalAuto(asset('cash', 'taxable'), null, 10_000, NOW)?.text).toBe('0')
    const f = federalAuto(asset('retirement', 'retirement'), HH, 10_000, NOW)!
    expect(f.text).toBe('12')
    expect(f.label).toBe('federal estimate from your 2025 W-2 and 2026 brackets, single, standard deduction, withdrawal counted as income; an estimate, not tax advice')
    expect(federalAuto(asset('retirement', 'retirement'), null, 10_000, NOW)).toBeNull()
    expect(federalAuto(asset('investment', 'taxable'), HH, 10_000, NOW)).toBeNull()
    expect(federalAuto(asset('property', 'retirement'), HH, 10_000, NOW)).toBeNull()
  })
  it('stateAuto: 0 for taxable cash, the withholding average for a retirement account, blank without state boxes', () => {
    expect(stateAuto(asset('savings', 'taxable'), null)?.text).toBe('0')
    expect(stateAuto(asset('retirement', 'retirement'), HH)?.text).toBe('4')
    expect(stateAuto(asset('retirement', 'retirement'), HH)?.label).toContain('an estimate, not tax advice')
    expect(stateAuto(asset('retirement', 'retirement'), householdFor('p1', [{ ...PROFILE, stateWagesCents: null, stateTaxCents: null }]))).toBeNull()
    expect(stateAuto(asset('retirement', 'retirement'), null)).toBeNull()
  })
  it('returnAuto: the long-run figure for an investment or retirement asset, blank for the rest', () => {
    expect(returnAuto(asset('investment', 'taxable'))?.text).toBe('10.02')
    expect(returnAuto(asset('retirement', 'retirement'))?.label).toContain('not a forecast')
    for (const t of ['cash', 'savings', 'property'] as AssetType[]) expect(returnAuto(asset(t, 'taxable'))).toBeNull()
  })
  it('federalBasisCents: a typed amount counts as typed (empty as 0); untouched it solves for the ticked debts or uses the default', () => {
    const a = { ...asset('retirement', 'retirement'), balanceCents: 500_000 }
    expect(federalBasisCents(a, HH, NOW, { typedCents: 250_000, debtCents: 0, statePct: 4, penaltyPct: 10 })).toBe(250_000)
    expect(federalBasisCents(a, HH, NOW, { typedCents: null, debtCents: 100_000, statePct: 4, penaltyPct: 10 })).toBe(0)
    expect(federalBasisCents(a, HH, NOW, { debtCents: 0, statePct: 4, penaltyPct: 10 })).toBe(DEFAULT_W_CENTS)
    expect(federalBasisCents(a, HH, NOW, { debtCents: 100_000, statePct: null, penaltyPct: 10 })).toBe(DEFAULT_W_CENTS)
    expect(federalBasisCents(a, null, NOW, { debtCents: 100_000, statePct: 4, penaltyPct: 10 })).toBe(DEFAULT_W_CENTS)
    // $1,000 at 12% federal + 4% state + 10% penalty: about 1000 / 0.74; at $1,351.34 the parts are 162.16 + 54.05 + 135.13, leaving exactly $1,000.00.
    expect(federalBasisCents(a, HH, NOW, { debtCents: 100_000, statePct: 4, penaltyPct: 10 })).toBe(135_134)
    expect(defaultWithdrawCents(100_000, 500_000, 12, 4, 10)).toBe(135_134) // the box at the shown 12% gives the same amount (F7)
  })
})

describe('taxNowAuto', () => {
  it('is 0 for taxable cash and savings, and blank for every other asset', () => {
    const zero = { text: '0', label: 'cash or savings: no income tax to take it out' }
    expect(taxNowAuto(asset('cash', 'taxable'))).toEqual(zero)
    expect(taxNowAuto(asset('savings', 'taxable'))).toEqual(zero)
    expect(taxNowAuto(asset('investment', 'taxable'))).toBeNull()
    expect(taxNowAuto(asset('retirement', 'retirement'))).toBeNull()
    expect(taxNowAuto(asset('property', 'taxable'))).toBeNull()
    expect(taxNowAuto(asset('savings', 'retirement'))).toBeNull()
  })
})

describe('taxLaterAuto', () => {
  it('is blank for a retirement account and 0 for the rest, each with its label', () => {
    expect(taxLaterAuto(asset('retirement', 'retirement'))).toBeNull()
    expect(taxLaterAuto(asset('savings', 'taxable'))).toEqual({ text: '0', label: 'cash or savings: no tax later' })
    expect(taxLaterAuto(asset('cash', 'taxable'))).toEqual({ text: '0', label: 'cash or savings: no tax later' })
    expect(taxLaterAuto(asset('property', 'taxable'))).toEqual({ text: '0', label: 'tax on a sale is not counted' })
    expect(taxLaterAuto(asset('investment', 'taxable'))).toEqual({ text: '0', label: 'tax on gains is not counted' })
  })
})

describe('labels', () => {
  it('uses none of the advice words', () => {
    const types: AssetType[] = ['cash', 'savings', 'investment', 'retirement', 'property']
    const taxes: Array<TaxType | null> = ['taxable', 'retirement', null]
    const all = [...Object.values(PAY_LABEL), withdrawAutoLabel()]
    for (const t of types) for (const x of taxes) {
      const a = asset(t, x)
      for (const v of [penaltyAuto(a), penaltyAuto(a, HH, NOW), taxNowAuto(a), taxLaterAuto(a), federalAuto(a, HH, 10_000, NOW), stateAuto(a, HH), returnAuto(a)]) if (v) all.push(v.label)
    }
    for (const label of all) expect(label).not.toMatch(GUARD)
  })
})
