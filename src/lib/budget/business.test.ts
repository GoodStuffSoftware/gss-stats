import { describe, expect, it } from 'vitest'
import { HINT_TO_LINE, businessHint, isLineId, receiptCategory } from './business'

describe('the Schedule C line of a receipt hint', () => {
  it('maps each listed household hint to a line', () => {
    expect(businessHint('shopping')).toBe('sc-supplies')
    expect(businessHint('fuel')).toBe('sc-car')
    expect(Object.values(HINT_TO_LINE).every(isLineId)).toBe(true)
  })

  it('gives nothing for an unlisted, missing or inherited name', () => {
    for (const id of ['groceries', '', null, undefined, 'toString', '__proto__']) expect(businessHint(id), String(id)).toBeNull()
  })

  it('maps only on a business row, and keeps a business category', () => {
    expect(receiptCategory('shopping', 'personal')).toBe('shopping')
    expect(receiptCategory('shopping', 'business')).toBe('sc-supplies')
    expect(receiptCategory('bu-flyers', 'business')).toBe('bu-flyers')
    expect(receiptCategory('groceries', 'business')).toBeNull()
    expect(receiptCategory(null, 'business')).toBeNull()
  })
})
