import { describe, expect, it } from 'vitest'
import { PAY_LABEL, penaltyAuto, taxLaterAuto, taxNowAuto, withdrawAutoLabel } from './compareDefaults'
import type { AssetRow, AssetType, TaxType } from './types'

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
      for (const v of [penaltyAuto(a), taxNowAuto(a), taxLaterAuto(a)]) if (v) all.push(v.label)
    }
    for (const label of all) expect(label).not.toMatch(GUARD)
  })
})
