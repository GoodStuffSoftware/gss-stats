/// <reference types="@cloudflare/workers-types" />
//
// POST /api/budget/email/links: the applied receipt of each transaction on screen, for the Receipt block (plan
// section 4, decisions file: sharing). Body `{txnIds: [id]}`, at most 200 ids. One read-only query: the keyed
// json_each(?) list drives idx_match_applied (or idx_match_txn), then receipts, email_connections (primary key),
// receipt_items (primary key prefix) and categories (primary key). Suggested, rejected and superseded matches never
// come back.
//
// Visibility, by the RECEIPTS_SHARE var (default `none`):
//   none            only the caller's own receipts
//   fields          every listed person's receipt fields; `gmailMsgId` only to the mailbox owner
//   fields_and_link every listed person's fields and `gmailMsgId`
// An upload (photo) receipt follows the same modes; it has no gmailMsgId. Its `imageUrl` goes to the uploader always and to the
// other listed person only when RECEIPTS_IMAGE_SHARE is `both` (the default; `owner` = uploader only).
// An email receipt's `originalUrl` (the kept copy of the mail): its mailbox owner always, the other listed person only when
// RECEIPTS_SHARE is not `none` and RECEIPTS_ORIGINAL_SHARE is `both` (default `owner`: it is the owner's mail, not a receipt field).
// `mine` in the row already tells the owner from the other person, so the query is unchanged.
// Never returned: tokens, key_id, the Google sub, any email address, connection ids, or raw email text.

import { budgetJson, type BudgetEnv } from '../../../_lib/budgetAccess'
import { badRequest, defineRoute, readJsonObject } from '../../../_lib/budgetDb'
import { imageUrlFor, originalUrlFor } from '../../../_lib/receiptsDb'
import { imageShareBoth, originalShareBoth } from '../../../_lib/receiptUploads'

export const MAX_LINK_TXNS = 200
const TXN_ID_RE = /^[0-9a-f]{32}$/
const MAX_BODY_BYTES = 16 * 1024

export type ShareMode = 'none' | 'fields' | 'fields_and_link'

export function shareMode(raw: unknown): ShareMode {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return v === 'fields' || v === 'fields_and_link' ? v : 'none'
}

export const LINKS_SQL = `SELECT m.txn_id AS txn_id, r.merchant AS merchant, coalesce(r.receipt_date, r.email_date) AS date,
       r.total_cents AS total_cents, r.tax_cents AS tax_cents, r.currency AS currency, r.order_ref AS order_ref,
       r.card_last4 AS card_last4, r.gmail_msg_id AS gmail_msg_id, (coalesce(c.owner_email, r.uploader_email) = ?) AS mine,
       r.id AS receipt_id, r.source AS source, (r.image_key IS NOT NULL) AS has_image,
       i.seq AS seq, i.description AS description, i.quantity AS quantity, i.amount_cents AS amount_cents,
       i.category_hint AS category_id, k.label AS category_label
  FROM json_each(?) j
  JOIN receipt_matches m ON m.txn_id = j.value AND m.status = 'applied'
  JOIN receipts r ON r.id = m.receipt_id
  LEFT JOIN email_connections c ON c.id = r.connection_id
  LEFT JOIN receipt_items i ON i.receipt_id = r.id
  LEFT JOIN categories k ON k.id = i.category_hint
 WHERE (? = 1 OR coalesce(c.owner_email, r.uploader_email) = ?)`

interface LinkRow {
  txn_id: string
  merchant: string | null
  date: string | null
  total_cents: number | null
  tax_cents: number | null
  currency: string | null
  order_ref: string | null
  card_last4: string | null
  gmail_msg_id: string | null
  mine: number
  receipt_id: string
  source: string
  has_image: number
  seq: number | null
  description: string | null
  quantity: number | null
  amount_cents: number | null
  category_id: string | null
  category_label: string | null
}

export interface ReceiptLinkItem {
  description: string
  quantity: number | null
  amountCents: number | null
  categoryId: string | null
  category: string | null
}
export interface ReceiptLink {
  merchant: string | null
  date: string | null
  totalCents: number | null
  taxCents: number | null
  currency: string | null
  orderRef: string | null
  cardLast4: string | null
  items: ReceiptLinkItem[]
  gmailMsgId?: string
  source: 'email' | 'upload'
  hasImage?: boolean
  /** Only when this viewer may see the photo (RECEIPTS_IMAGE_SHARE). */
  imageUrl?: string
  /** An email receipt only, when this viewer may see the kept copy of the mail (owner always; the other person only on RECEIPTS_ORIGINAL_SHARE=both). An opaque path: no address or Gmail id. */
  originalUrl?: string
}

export function parseTxnIds(body: Record<string, unknown>): string[] {
  const ids = body.txnIds
  if (!Array.isArray(ids)) throw badRequest('txnIds: expected an array')
  if (ids.length > MAX_LINK_TXNS) throw badRequest(`txnIds: at most ${MAX_LINK_TXNS}`)
  for (const id of ids) if (typeof id !== 'string' || !TXN_ID_RE.test(id)) throw badRequest('txnIds: each id must be a 32-character hex string')
  return [...new Set(ids as string[])]
}

export const onRequest = defineRoute({
  POST: async (ctx) => {
    const env = ctx.env as BudgetEnv & { RECEIPTS_SHARE?: string; RECEIPTS_IMAGE_SHARE?: string; RECEIPTS_ORIGINAL_SHARE?: string }
    const ids = parseTxnIds(await readJsonObject(ctx.request, MAX_BODY_BYTES))
    if (ids.length === 0) return budgetJson(200, { links: {} })
    const mode = shareMode(env.RECEIPTS_SHARE)
    const imageBoth = imageShareBoth(env.RECEIPTS_IMAGE_SHARE)
    const originalBoth = originalShareBoth(env.RECEIPTS_ORIGINAL_SHARE)
    const email = ctx.data.budgetEmail!
    const { results } = await env
      .BUDGET_DB!.prepare(LINKS_SQL)
      .bind(email, JSON.stringify(ids), mode === 'none' ? 0 : 1, email)
      .all<LinkRow>()
    const links: Record<string, ReceiptLink> = {}
    const seqs = new Map<string, number[]>()
    for (const r of results) {
      let link = links[r.txn_id]
      if (!link) {
        link = links[r.txn_id] = {
          merchant: r.merchant,
          date: r.date,
          totalCents: r.total_cents,
          taxCents: r.tax_cents,
          currency: r.currency,
          orderRef: r.order_ref,
          cardLast4: r.card_last4,
          items: [],
          source: r.source === 'upload' ? 'upload' : 'email',
        }
        if (r.source === 'upload') {
          link.hasImage = r.has_image === 1
          if (r.has_image === 1 && (r.mine === 1 || imageBoth)) link.imageUrl = imageUrlFor(r.receipt_id)
        } else {
          if (r.gmail_msg_id !== null && (r.mine === 1 || mode === 'fields_and_link')) link.gmailMsgId = r.gmail_msg_id
          // The kept copy of the email: the owner's mail, so the other person only on RECEIPTS_ORIGINAL_SHARE=both (the row is applied
          // here; mode `none` returns only the caller's own). Never offered when the route would 404.
          if (r.mine === 1 || (mode !== 'none' && originalBoth)) link.originalUrl = originalUrlFor(r.receipt_id)
        }
      }
      if (r.seq !== null && r.description !== null) {
        link.items.push({ description: r.description, quantity: r.quantity, amountCents: r.amount_cents, categoryId: r.category_id, category: r.category_label })
        const list = seqs.get(r.txn_id) ?? []
        list.push(r.seq)
        seqs.set(r.txn_id, list)
      }
    }
    // Items come back in line order (seq), without an ORDER BY temp b-tree in the query.
    for (const [txn, link] of Object.entries(links)) {
      const order = seqs.get(txn) ?? []
      const idx = link.items.map((_, n) => n).sort((a, b) => order[a] - order[b])
      link.items = idx.map((n) => link.items[n])
    }
    return budgetJson(200, { links })
  },
})
