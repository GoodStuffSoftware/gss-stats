import { describe, expect, it } from 'vitest'
import { DEFAULT_W_CENTS, federalAuto, federalBasisCents, fundGrowthAuto, laterBaseFor, PAY_LABEL, payNote, penaltyAuto, penaltyLaterAuto, returnAuto, stateAuto, taxLaterAuto, taxNowAuto, withdrawAutoLabel } from './compareDefaults'
import { LONG_RUN_RETURN } from './marketAverages'
import { householdFor } from './taxEstimate'
import { defaultWithdrawCents } from './whatIf'
import type { AssetRow, AssetType, TaxProfile, TaxType } from './types'

const asset = (assetType: AssetType, taxType: TaxType | null): AssetRow => ({
  ref: { kind: 'manual', id: 'm1' }, label: 'Sample', mask: null, assetType, taxType, propertyKind: null, personId: null,
  balanceCents: 100_000, asOf: '2026-11-01', stale: false, counted: true, canEdit: true, overridden: false, canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null, rateBp: null, apyBp: null, business: false,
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
    expect(federalAuto(asset('investment', 'taxable'), HH, 10_000, NOW)?.text).toBe('0') // taxable account: today's balance is the cost basis
    expect(federalAuto(asset('property', 'retirement'), HH, 10_000, NOW)).toBeNull()
  })
  it('stateAuto: 0 for taxable cash, the withholding average for a retirement account, blank without state boxes', () => {
    expect(stateAuto(asset('savings', 'taxable'), null)?.text).toBe('0')
    expect(stateAuto(asset('retirement', 'retirement'), HH)?.text).toBe('4')
    expect(stateAuto(asset('retirement', 'retirement'), HH)?.label).toContain('an estimate, not tax advice')
    expect(stateAuto(asset('retirement', 'retirement'), householdFor('p1', [{ ...PROFILE, stateWagesCents: null, stateTaxCents: null }]))).toBeNull()
    expect(stateAuto(asset('retirement', 'retirement'), null)).toBeNull()
  })
  it('returnAuto: an HSA is labelled as an HSA, not as cash or savings', () => {
    const hsa = returnAuto(asset('savings', 'retirement'))!
    expect(hsa.text).toBe('0')
    expect(hsa.label).toMatch(/^HSA/)
    expect(hsa.label).not.toContain('cash or savings')
    expect(hsa.label).toContain('type one here')
  })
  it('returnAuto: the long-run figure for an investment or retirement asset, 0 for cash or savings, blank for property', () => {
    expect(returnAuto(asset('investment', 'taxable'))?.text).toBe('10.02')
    expect(returnAuto(asset('retirement', 'retirement'))?.label).toContain('not a forecast')
    expect(returnAuto(asset('property', 'taxable'))).toBeNull()
    for (const t of ['cash', 'savings'] as AssetType[]) expect(returnAuto(asset(t, 'taxable'))).toEqual({ text: '0', label: 'cash or savings: 0%, no rate saved; type one here' })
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
  it('is 0 for taxable cash, savings and investments, and blank for every other asset', () => {
    const zero = { text: '0', label: 'cash or savings: no income tax to take it out' }
    expect(taxNowAuto(asset('cash', 'taxable'))).toEqual(zero)
    expect(taxNowAuto(asset('savings', 'taxable'))).toEqual(zero)
    const basis = taxNowAuto(asset('investment', 'taxable'))!
    expect(basis.text).toBe('0')
    expect(basis.label).toContain('cost basis')
    expect(federalAuto(asset('investment', 'taxable'), null, 10_000, NOW)?.text).toBe('0')
    expect(stateAuto(asset('investment', 'taxable'), null)?.text).toBe('0')
    expect(taxNowAuto(asset('retirement', 'retirement'))).toBeNull()
    expect(taxNowAuto(asset('property', 'taxable'))).toBeNull()
    expect(taxNowAuto(asset('savings', 'retirement'))).toBeNull()
  })
})

describe('taxLaterAuto', () => {
  const none = { federalPct: null, statePct: null, hh: null }
  it('a retirement account: the federal + state rate now, blank until both are known', () => {
    const o = { federalPct: 20, statePct: 5, hh: HH }
    expect(taxLaterAuto(asset('retirement', 'retirement'), o)).toEqual({ text: '25', label: 'federal + state rate now, taken from your current tax estimate; an estimate, not tax advice' })
    expect(taxLaterAuto(asset('savings', 'retirement'), o)?.text).toBe('25')
    expect(taxLaterAuto(asset('retirement', 'retirement'), { ...o, federalPct: null })).toBeNull()
    expect(taxLaterAuto(asset('retirement', 'retirement'), { ...o, statePct: null })).toBeNull()
    expect(taxLaterAuto(asset('retirement', 'retirement'), none)).toBeNull()
  })
  it('a taxable investment: the 15% gains rate plus the W-2 state rate, on the growth only', () => {
    const withState = taxLaterAuto(asset('investment', 'taxable'), { ...none, hh: { ...HH, stateRatePct: 4.5 } })!
    expect(withState.text).toBe('19.5')
    expect(withState.label).toContain('on the growth only')
    expect(withState.label).toContain('cost basis')
    const noState = taxLaterAuto(asset('investment', 'taxable'), none)!
    expect(noState.text).toBe('15')
    expect(noState.label).toContain('no state rate on file')
    expect(taxLaterAuto(asset('investment', 'taxable'), { ...none, hh: { ...HH, stateRatePct: null } })?.text).toBe('15')
  })
  it('cash, savings and property: 0, each with its label', () => {
    expect(taxLaterAuto(asset('savings', 'taxable'), none)).toEqual({ text: '0', label: 'cash or savings: no tax later' })
    expect(taxLaterAuto(asset('cash', 'taxable'), none)).toEqual({ text: '0', label: 'cash or savings: no tax later' })
    expect(taxLaterAuto(asset('property', 'taxable'), none)).toEqual({ text: '0', label: 'tax on a sale is not counted' })
  })
})

describe('penaltyLaterAuto', () => {
  // Born 1969: 59½ falls between 2028-07-01 and 2029-06-30. NOW is 2026-12-02.
  const hhBorn = (birthYear: number | null) => ({ ...HH, birthYear })
  const ret = asset('retirement', 'retirement')
  it('a retirement account follows the age rule at the end of the years', () => {
    expect(penaltyLaterAuto(ret, hhBorn(1969), NOW, 1)).toEqual({ text: '10', label: '10% penalty later: still under 59½ then, from your birth year; an estimate, not tax advice' })
    const mid = penaltyLaterAuto(ret, hhBorn(1969), NOW, 2)
    expect(mid.text).toBe('10')
    expect(mid.label).toContain('around then')
    expect(penaltyLaterAuto(ret, hhBorn(1969), NOW, 5)).toEqual({ text: '0', label: '0% penalty later: over 59½ by then, from your birth year; an estimate, not tax advice' })
  })
  it('no birth year: the penalty now is taken as still due', () => {
    expect(penaltyLaterAuto(ret, null, NOW, 5)).toEqual({ text: '10', label: 'retirement account: 10% penalty taken as still due then; no birth year on file' })
    expect(penaltyLaterAuto(ret, hhBorn(null), NOW, 5).text).toBe('10')
    expect(penaltyLaterAuto(asset('savings', 'retirement'), null, NOW, 5)).toEqual({ text: '20', label: 'health savings account: 20% penalty taken as still due then; no birth year on file' })
  })
  it('an HSA follows the age-65 rule at the end of the years', () => {
    const hsa = asset('savings', 'retirement')
    expect(penaltyLaterAuto(hsa, hhBorn(1962), NOW, 1).text).toBe('20')
    expect(penaltyLaterAuto(hsa, hhBorn(1962), NOW, 1).label).toContain('turns 65 around then')
    expect(penaltyLaterAuto(hsa, hhBorn(1962), NOW, 3).text).toBe('0')
    expect(penaltyLaterAuto(hsa, hhBorn(1970), NOW, 3).text).toBe('20')
  })
  it('cash, a taxable account and property: no penalty later', () => {
    for (const a of [asset('cash', 'taxable'), asset('investment', 'taxable'), asset('property', 'taxable')]) expect(penaltyLaterAuto(a, HH, NOW, 5)).toEqual({ text: '0', label: 'no penalty later' })
  })
})

describe('laterBaseFor', () => {
  it('growth for a taxable investment, all for the rest', () => {
    expect(laterBaseFor(asset('investment', 'taxable'))).toBe('growth')
    for (const a of [asset('retirement', 'retirement'), asset('savings', 'retirement'), asset('cash', 'taxable'), asset('savings', 'taxable')]) expect(laterBaseFor(a)).toBe('all')
  })
})

describe('payNote', () => {
  it('names the statement figure by kind and adds less escrow', () => {
    expect(payNote('statement')).toBe('minimum due on your last statement')
    expect(payNote('statement_loan')).toBe('scheduled payment on your last statement')
    expect(payNote('statement_loan', true)).toBe('scheduled payment on your last statement, less escrow')
    expect(payNote('terms', false)).toBe('from loan terms')
    expect(payNote('terms_biweekly')).toBe('loan terms, paid every two weeks, as a monthly figure')
    expect(payNote('terms_semimonthly')).toBe('loan terms, paid twice a month, as a monthly figure')
  })
})

describe('labels', () => {
  it('uses none of the advice words', () => {
    const types: AssetType[] = ['cash', 'savings', 'investment', 'retirement', 'property']
    const taxes: Array<TaxType | null> = ['taxable', 'retirement', null]
    const all = [...Object.values(PAY_LABEL), ...(Object.keys(PAY_LABEL) as Array<keyof typeof PAY_LABEL>).map((k) => payNote(k, true)), withdrawAutoLabel()]
    for (const t of types) for (const x of taxes) {
      const a = asset(t, x)
      const o = { federalPct: 20, statePct: 5, hh: HH }
      for (const v of [penaltyAuto(a), penaltyAuto(a, HH, NOW), taxNowAuto(a), taxLaterAuto(a, o), taxLaterAuto(a, { federalPct: null, statePct: null, hh: null }), penaltyLaterAuto(a, HH, NOW, 1), penaltyLaterAuto(a, HH, NOW, 5), penaltyLaterAuto(a, null, NOW, 5), federalAuto(a, HH, 10_000, NOW), stateAuto(a, HH), returnAuto(a)]) if (v) all.push(v.label)
    }
    for (const label of all) expect(label).not.toMatch(GUARD)
  })
})

describe('returnAuto order and fundGrowthAuto', () => {
  const a = (assetType: AssetType, taxType: TaxType | null, o: Partial<AssetRow> = {}): AssetRow => ({ ...asset(assetType, taxType), ...o })
  const LONG = fundGrowthAuto(asset('investment', 'taxable'))
  it('a saved rate wins over the APY', () => {
    const r = returnAuto(a('cash', 'taxable', { rateBp: 500, apyBp: 425, business: false }))!
    expect(r.text).toBe('5')
    expect(r.label).toBe('5% saved for this account on the Assets page')
  })
  it('the APY is used for savings, cash and an HSA when nothing is saved', () => {
    const s = returnAuto(a('savings', 'taxable', { apyBp: 425, business: false }))!
    expect(s.text).toBe('4.25')
    expect(s.label).toBe('4.25% APY from the bank')
    expect(returnAuto(a('savings', 'retirement', { apyBp: 310, business: false }))!.text).toBe('3.1')
    expect(returnAuto(a('cash', 'taxable', { apyBp: 0, business: false }))!.text).toBe('0')
  })
  it('the "no rate" wording: from the bank for a linked asset, "no rate saved" for a typed-in one', () => {
    const linked = a('cash', 'taxable', { ref: { kind: 'bank', id: 'b1' } })
    expect(returnAuto(linked)!.label).toContain('no rate from the bank')
    expect(returnAuto(a('cash', 'taxable'))!.label).toContain('no rate saved')
    expect(returnAuto(a('cash', 'taxable'))!.label).not.toContain('from the bank')
  })
  it('no rate and no APY: 0 for cash, savings and an HSA, with a note that names where to save one', () => {
    for (const x of [a('cash', 'taxable'), a('savings', 'taxable'), a('savings', 'retirement')]) {
      const r = returnAuto(x)!
      expect(r.text).toBe('0')
      expect(r.label).toContain('type one here')
      expect(r.label).not.toMatch(GUARD)
    }
  })
  it('an investment or retirement asset starts from the growth estimate; a saved rate replaces it', () => {
    expect(returnAuto(a('investment', 'taxable'))).toEqual(LONG)
    expect(returnAuto(a('retirement', 'retirement'))).toEqual(LONG)
    expect(returnAuto(a('retirement', 'retirement', { rateBp: -250 }))!.text).toBe('-2.5')
  })
  it('the APY on an investment-type asset is ignored; a property has none', () => {
    expect(returnAuto(a('investment', 'taxable', { apyBp: 425, business: false }))).toEqual(LONG)
    expect(returnAuto(a('property', null))).toBeNull()
    expect(returnAuto(a('property', null, { rateBp: 500 }))).toBeNull()
  })
  it('fundGrowthAuto is the long-run average', () => {
    expect(LONG.text).toBe(String(LONG_RUN_RETURN.pct))
    expect(LONG.label).toContain('long-run US stock average')
  })
})
