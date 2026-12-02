// The list the receipt lightbox steps through (plan section 3): the applied receipts of the loaded rows, in list order.
// A transaction has at most one applied receipt, so "next" means the next transaction that has one. Pure: BudgetTable
// passes its rows and its `receiptOf`; this is a new helper so tableModel.ts stays untouched.
import type { ReceiptLink } from './receiptsClient'
import { receiptMoney, receiptText } from './tableModel'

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
