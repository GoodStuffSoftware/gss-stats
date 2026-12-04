// The list the receipt lightbox steps through (plan section 3): the applied receipts of the loaded rows, in list order.
// A transaction has at most one applied receipt, so "next" means the next transaction that has one. Pure: BudgetTable
// passes its rows and its `receiptOf`; this is a new helper so tableModel.ts stays untouched.
import type { ReceiptLink } from './receiptsClient'
import { formatDate, receiptMoney, receiptText } from './tableModel'

export interface ReceiptView {
  txnId: string
  /** The lightbox title: "<store> · <total>", or "Receipt" when the receipt has neither. */
  label: string
  link: ReceiptLink
}

/** "<store> · <total>" from the receipt's own fields (cleaned: they came from an email or a photo reading). */
export function receiptLabel(link: ReceiptLink): string {
  const parts = [receiptText(link.merchant, 40), receiptMoney(link.totalCents, link.currency)].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'Receipt'
}

/**
 * One view per row that has a receipt, in row order, and the position of `openTxnId` among them (-1 when that row has none,
 * so the caller shows nothing instead of the wrong receipt).
 */
export function buildReceiptViews(
  rows: readonly { id: string }[],
  receiptOf: (txnId: string) => ReceiptLink | null | undefined,
  openTxnId?: string,
): { items: ReceiptView[]; index: number } {
  const items: ReceiptView[] = []
  let index = -1
  for (const r of rows) {
    const link = receiptOf(r.id)
    if (!link) continue
    if (r.id === openTxnId && index < 0) index = items.length
    items.push({ txnId: r.id, label: receiptLabel(link), link })
  }
  return { items, index }
}

/** The Transactions Receipts column's first line: "<store> · <total> · <date>" (any part the receipt lacks is left out; 'Receipt' when all are). */
export function receiptHeadline(link: ReceiptLink): string {
  const date = typeof link.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(link.date) ? formatDate(link.date) : ''
  const parts = [receiptText(link.merchant, 40), receiptMoney(link.totalCents, link.currency), date].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'Receipt'
}

/** A short summary of what was bought: the first `max` item descriptions and "+N more"; '' when the receipt lists no items. */
export function receiptItemsLine(link: ReceiptLink, max = 2): string {
  const names = (Array.isArray(link.items) ? link.items : []).map((i) => receiptText(i?.description, 40)).filter(Boolean)
  if (!names.length) return ''
  const shown = names.slice(0, max).join(', ')
  return names.length > max ? `${shown} +${names.length - max} more` : shown
}

/** The viewer's list for ONE receipt (a suggested one: it is not an applied link of the row, so it is not in the row-by-row list). */
export function singleReceiptView(txnId: string, link: ReceiptLink): { items: ReceiptView[]; index: number } {
  return { items: [{ txnId, label: receiptLabel(link), link }], index: 0 }
}
