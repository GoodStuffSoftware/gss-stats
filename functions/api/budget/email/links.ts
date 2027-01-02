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
//
// The answer also carries `suggestions`: for each transaction with no applied receipt, the caller's OWN receipts that are still
// suggested matches for it (the Transactions table's Receipts column draws them with Accept and Dismiss, which use the existing
// POST /api/budget/email/apply). Own receipts only, whatever RECEIPTS_SHARE says, because apply and the review list are per
// owner (ADR 0008 decision 5): so `gmailMsgId`, `imageUrl` and `originalUrl` are always the caller's to see. At most
// MAX_SUGGESTIONS per transaction, best score first. One more keyed read (idx_match_txn), no per-row request.

import { lineLabel, receiptCategory } from '../../../../src/lib/budget/business'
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

export const MAX_SUGGESTIONS = 5
export const LINE_LABELS_SQL = 'SELECT id, label, tax_line FROM categories WHERE id IN (SELECT value FROM json_each(?))'

export const SUGGESTIONS_SQL = `SELECT m.txn_id AS txn_id, m.id AS match_id, m.rule AS rule, m.score AS score, m.proposed_category_id AS proposed_category_id,
       pk.label AS proposed_label, r.merchant AS merchant, coalesce(r.receipt_date, r.email_date) AS date,
       r.total_cents AS total_cents, r.tax_cents AS tax_cents, r.currency AS currency, r.order_ref AS order_ref,
       r.card_last4 AS card_last4, r.gmail_msg_id AS gmail_msg_id, 1 AS mine,
       r.id AS receipt_id, r.source AS source, (r.image_key IS NOT NULL) AS has_image,
       i.seq AS seq, i.description AS description, i.quantity AS quantity, i.amount_cents AS amount_cents,
       i.category_hint AS category_id, k.label AS category_label,
       (SELECT a.purpose FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.id = m.txn_id) AS account_purpose
  FROM json_each(?) j
  JOIN receipt_matches m ON m.txn_id = j.value AND m.status = 'suggested'
  JOIN receipts r ON r.id = m.receipt_id AND r.status = 'suggested'
  LEFT JOIN email_connections c ON c.id = r.connection_id
  LEFT JOIN receipt_items i ON i.receipt_id = r.id
  LEFT JOIN categories k ON k.id = i.category_hint
  LEFT JOIN categories pk ON pk.id = m.proposed_category_id
 WHERE coalesce(c.owner_email, r.uploader_email) = ?
   AND NOT EXISTS (SELECT 1 FROM receipt_matches o WHERE o.txn_id = m.txn_id AND o.status = 'applied')`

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
interface SuggestionRow extends LinkRow {
  match_id: number
  rule: string
  score: number
  proposed_category_id: string | null
  proposed_label: string | null
  account_purpose: string | null
}

/** Business rows only: the suggestion names the Schedule C line the receipt would file on (one read, none for household rows). */
async function mapBusinessSuggestions(db: D1Database, rows: SuggestionRow[]): Promise<void> {
  const business = rows.filter((r) => r.account_purpose === 'business' && r.proposed_category_id !== null)
  if (business.length === 0) return
  for (const r of business) r.proposed_category_id = receiptCategory(r.proposed_category_id, 'business')
  const ids = [...new Set(business.map((r) => r.proposed_category_id).filter((x): x is string => x !== null))]
  const lines = ids.length ? (await db.prepare(LINE_LABELS_SQL).bind(JSON.stringify(ids)).all<{ id: string; label: string; tax_line: string | null }>()).results : []
  const labels = new Map(lines.map((l) => [l.id, lineLabel(l.label, l.tax_line)]))
  for (const r of business) r.proposed_label = r.proposed_category_id === null ? null : (labels.get(r.proposed_category_id) ?? null)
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

/** A receipt still waiting for its Accept: the match (`matchId` is what apply and reject take), how strong it is, and the receipt. */
export interface ReceiptSuggestion {
  matchId: number
  rule: string
  score: number
  proposedCategoryId: string | null
  proposedCategory: string | null
  link: ReceiptLink
}

export function parseTxnIds(body: Record<string, unknown>): string[] {
  const ids = body.txnIds
  if (!Array.isArray(ids)) throw badRequest('txnIds: expected an array')
  if (ids.length > MAX_LINK_TXNS) throw badRequest(`txnIds: at most ${MAX_LINK_TXNS}`)
  for (const id of ids) if (typeof id !== 'string' || !TXN_ID_RE.test(id)) throw badRequest('txnIds: each id must be a 32-character hex string')
  return [...new Set(ids as string[])]
}

/** One receipt's fields as the viewer may see them (the sharing rules in the header). `mode` is the RECEIPTS_SHARE mode. */
function buildLink(r: LinkRow, mode: ShareMode, imageBoth: boolean, originalBoth: boolean): ReceiptLink {
  const link: ReceiptLink = {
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
  return link
}

/** Items come back in line order (seq), without an ORDER BY temp b-tree in the query. */
function sortItems(link: ReceiptLink, order: number[]): void {
  const idx = link.items.map((_, n) => n).sort((a, b) => order[a] - order[b])
  link.items = idx.map((n) => link.items[n])
}

export const onRequest = defineRoute({
  POST: async (ctx) => {
    const env = ctx.env as BudgetEnv & { RECEIPTS_SHARE?: string; RECEIPTS_IMAGE_SHARE?: string; RECEIPTS_ORIGINAL_SHARE?: string }
    const ids = parseTxnIds(await readJsonObject(ctx.request, MAX_BODY_BYTES))
    if (ids.length === 0) return budgetJson(200, { links: {}, suggestions: {} })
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
      if (!link) link = links[r.txn_id] = buildLink(r, mode, imageBoth, originalBoth)
      if (r.seq !== null && r.description !== null) {
        link.items.push({ description: r.description, quantity: r.quantity, amountCents: r.amount_cents, categoryId: r.category_id, category: r.category_label })
        const list = seqs.get(r.txn_id) ?? []
        list.push(r.seq)
        seqs.set(r.txn_id, list)
      }
    }
    for (const [txn, link] of Object.entries(links)) sortItems(link, seqs.get(txn) ?? [])

    // Suggested matches of the rows that have no applied receipt: the caller's own receipts only.
    const unlinked = ids.filter((id) => !(id in links))
    const suggestions: Record<string, ReceiptSuggestion[]> = {}
    if (unlinked.length > 0) {
      const sug = await env.BUDGET_DB!.prepare(SUGGESTIONS_SQL).bind(JSON.stringify(unlinked), email).all<SuggestionRow>()
      await mapBusinessSuggestions(env.BUDGET_DB!, sug.results)
      const byMatch = new Map<number, { s: ReceiptSuggestion; txn: string; order: number[] }>()
      for (const r of sug.results) {
        let entry = byMatch.get(r.match_id)
        if (!entry) {
          const s: ReceiptSuggestion = {
            matchId: r.match_id,
            rule: r.rule,
            score: r.score,
            proposedCategoryId: r.proposed_category_id,
            proposedCategory: r.proposed_label,
            // Own receipts only (the query's WHERE), so every field the owner may see is offered.
            link: buildLink(r, 'fields_and_link', true, true),
          }
          entry = { s, txn: r.txn_id, order: [] }
          byMatch.set(r.match_id, entry)
        }
        if (r.seq !== null && r.description !== null) {
          entry.s.link.items.push({ description: r.description, quantity: r.quantity, amountCents: r.amount_cents, categoryId: r.category_id, category: r.category_label })
          entry.order.push(r.seq)
        }
      }
      for (const { s, txn, order } of byMatch.values()) {
        sortItems(s.link, order)
        ;(suggestions[txn] ??= []).push(s)
      }
      for (const [txn, list] of Object.entries(suggestions)) {
        list.sort((a, b) => b.score - a.score || a.matchId - b.matchId)
        suggestions[txn] = list.slice(0, MAX_SUGGESTIONS)
      }
    }
    return budgetJson(200, { links, suggestions })
  },
})
