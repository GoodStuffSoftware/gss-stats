// The lightbox's item list: applied receipts of the loaded rows, in row order, and where to open.
import { describe, expect, it } from 'vitest'
import { buildReceiptViews, receiptLabel } from './receiptView'
import type { ReceiptLink } from './receiptsClient'

const link = (over: Partial<ReceiptLink> = {}): ReceiptLink => ({
  merchant: 'Corner Shop', date: '2024-10-05', totalCents: 1234, taxCents: null, currency: 'USD', orderRef: null, cardLast4: null, items: [], source: 'email', ...over,
})
const rows = ['a', 'b', 'c', 'd'].map((id) => ({ id }))

describe('buildReceiptViews', () => {
  it('keeps only rows with a receipt, in row order, and finds the opened one', () => {
    const links: Record<string, ReceiptLink> = { a: link({ merchant: 'One' }), c: link({ merchant: 'Three' }), d: link({ merchant: 'Four' }) }
    const { items, index } = buildReceiptViews(rows, (id) => links[id] ?? null, 'c')
    expect(items.map((i) => i.txnId)).toEqual(['a', 'c', 'd'])
    expect(index).toBe(1)
    expect(items[1].link).toBe(links.c)
  })
  it('index is -1 when the opened row has no receipt or none is named', () => {
    const links: Record<string, ReceiptLink> = { a: link() }
    expect(buildReceiptViews(rows, (id) => links[id], 'b').index).toBe(-1)
    expect(buildReceiptViews(rows, (id) => links[id]).index).toBe(-1)
  })
  it('is empty with no receipts', () => {
    expect(buildReceiptViews(rows, () => null, 'a')).toEqual({ items: [], index: -1 })
  })
})

describe('receiptLabel', () => {
  it('is store and total, cleaned', () => {
    expect(receiptLabel(link())).toBe('Corner Shop · $12.34')
    expect(receiptLabel(link({ merchant: 'Shop‮x\n', totalCents: null }))).toBe('Shopx')
  })
  it('falls back to Receipt', () => {
    expect(receiptLabel(link({ merchant: null, totalCents: null }))).toBe('Receipt')
  })
})
