// Browser calls behind the Budget Receipts page (plan section 4): connection status, connect, check now,
// disconnect, the review list, dismiss, apply and the per-row receipt links. Every route answers JSON; an error body
// is { error, retryAfterSec? }. A failure is thrown as ReceiptsApiError, whose `message` is short plain English
// (receiptsMessage) and whose `status` / `code` carry the raw answer. Nothing here puts an address, amount,
// merchant or Gmail id in a URL: paths carry opaque ids, a status word and a cursor only.
import { checkSessionExpired, isAuthError, isNetworkError } from '../../session'

/** The consent text version the connect call sends (the server refuses any other). */
export const CONSENT_VERSION = 3

export interface ReceiptsConnection {
  status: string
  lastRunAt: string | null
  lastOkAt: string | null
  lastError: string | null
  consentVersion: number
  /** The connected Gmail address; the server sends it to the person who connected only, and null when it has none. */
  googleEmail?: string | null
}
export interface ReceiptsRun {
  trigger: string
  startedAt: string
  finishedAt: string | null
  listed: number
  fetched: number
  extracted: number
  skipped: number
  matched: number
  autoApplied: number
  errorCode: string | null
}
export interface ReceiptsStatus {
  configured: boolean
  connection: ReceiptsConnection | null
  lastRuns: ReceiptsRun[]
  nextRunAt: string | null
  /** This person has at least one receipt photo (any state): the photo list shows even without Gmail. */
  hasUploads?: boolean
}
export interface ReceiptMatchTxn {
  postedDate: string
  amountCents: number
  merchantName: string | null
  accountLabel: string | null
  categoryId: string | null
  categorySource: string | null
  /** Set on a business account's row only: it takes business categories (ADR 0015). */
  accountPurpose?: 'business'
  needsReview: boolean
  updatedAt: string
}
export interface ReceiptMatch {
  /** The server's numeric match id (apply and reject take it as a number). */
  matchId: number
  txnId: string
  /** Matches of one split (several charges of one receipt, or several receipts of one charge) share a key. */
  groupKey: string | null
  rule: string
  shareCents: number | null
  score: number
  status: string
  proposedCategoryId: string | null
  linkedOther: boolean
  categoryProtectedBy: string | null
  /** Applied by the receipts Worker on its own (not by a person), and not yet undone: it can be undone. */
  auto?: boolean
  txn: ReceiptMatchTxn
}
export interface ReceiptItem {
  seq: number
  description: string
  amountCents: number | null
  quantity: number | null
  categoryHint: string | null
}
export type ReceiptSource = 'email' | 'upload'
export interface ReceiptRow {
  id: string
  emailDate: string | null
  status: string
  kind: string
  merchant: string | null
  paymentVia: string | null
  cardLast4: string | null
  orderRef: string | null
  receiptDate: string | null
  relatedDate: string | null
  currency: string | null
  totalCents: number | null
  taxCents: number | null
  shippingCents: number | null
  /** Sent by the server so a receipt can be opened in Gmail; the review list never shows it as text. */
  gmailMsgId?: string
  /** Where the receipt came from: an email, or a photo uploaded on this page. */
  source?: ReceiptSource
  /** A photo is stored for this receipt (it may not be viewable by this person; see `imageUrl`). */
  hasImage?: boolean
  /** Present only when this viewer may see the photo; the server decides. */
  imageUrl?: string
  /** The viewer uploaded this receipt (the server may send it; Delete only shows when true). */
  mine?: boolean
  items: ReceiptItem[]
  matches: ReceiptMatch[]
}
export interface ReceiptsPage {
  receipts: ReceiptRow[]
  nextCursor: string | null
}
export interface ApplyItem {
  matchId: number
  expectedUpdatedAt: string
  categoryId?: string | null
}
/** Why a linked row kept its category: set by hand ('manual') or by a person's edit ('person_edit'); null when nothing was kept. */
export type CategoryKept = 'manual' | 'person_edit' | null
export type SkipReason = 'not_found' | 'not_suggested' | 'stale' | 'txn_linked' | 'incomplete_group' | 'group_blocked' | 'conflict' | 'not_auto' | 'already_undone'
export interface ApplyResponse {
  applied: { matchId: number; txnId: string; categorySet: boolean; categoryKept: CategoryKept; updatedAt: string }[]
  rejected: number[]
  skipped: { matchId: number; reason: SkipReason | string; currentUpdatedAt?: string }[]
  /** One per undone automatic settle; `restored` is false when only the link was removed (a person had changed the row). */
  undone?: { matchId: number; txnId: string; restored: boolean }[]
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
  source: ReceiptSource
  hasImage?: boolean
  /** Present only when this viewer may see the photo; "View photo" shows only then. */
  imageUrl?: string
  /** Present only for an email receipt this viewer may open: the stored, cleaned copy of the email (see `fetchOriginal`). */
  originalUrl?: string
}
/** A receipt still waiting for its Accept on a transaction (the Transactions Receipts column): the match and the receipt behind it.
 *  `matchId` is what apply and reject take; `proposedCategoryId` is what Accept would set (null = no change). Own receipts only. */
export interface ReceiptSuggestion {
  matchId: number
  rule: string
  score: number
  proposedCategoryId: string | null
  proposedCategory: string | null
  link: ReceiptLink
}
/** One batched answer for a page of transactions: the applied receipt of each, and the suggested ones of those with none. */
export interface ReceiptData {
  links: Record<string, ReceiptLink>
  suggestions: Record<string, ReceiptSuggestion[]>
}
/** `photos` is the person's own receipt photos in every state, newest first (so each one can be deleted). */
export type ReceiptsListStatus = 'suggested' | 'unmatched' | 'applied' | 'photos'

/** The photo path the server sent, only when it is a same-origin uploads path; anything else is not shown. */
export function photoUrlOf(u: unknown): string {
  return typeof u === 'string' && u.startsWith('/api/budget/uploads/') ? u : ''
}

/** The original-email path the server sent, only when it is a same-origin receipt path with an opaque id; anything else is not fetched. */
export function originalUrlOf(u: unknown): string {
  return typeof u === 'string' && /^\/api\/budget\/email\/receipts\/r[0-9a-f]{16}\/original$/.test(u) ? u : ''
}

/** Plain-English text for every fixed code the receipts routes, the connect callback and the sync runs return. */
const MESSAGES: Record<string, string> = {
  // connect callback (?email=<code>)
  connected: 'Gmail connected. Receipts will be read from now on.',
  denied: 'Gmail was not connected: access was declined on the Google screen.',
  google_error: 'Google reported a problem. Please try connecting again.',
  state_invalid: 'The connect step expired or did not match. Please start again.',
  state_used: 'That connect link was already used. Please start again.',
  not_configured: 'Receipts are not set up yet.',
  invalid_grant: 'Google did not accept the sign-in. Please try connecting again.',
  scope_missing: 'Read-only Gmail access was not granted. Please connect again and allow it.',
  no_refresh_token: 'Google did not give lasting access. Remove this app from your Google account access list, then connect again.',
  token_invalid: 'Google sent back a sign-in that could not be checked. Please try again.',
  not_allowed: 'This Google account is not allowed to connect.',
  exchange_failed: 'The connection could not be finished. Please try again.',
  // route errors
  receipts_not_configured: 'Receipts are not set up yet.',
  consent_required: 'Please read and accept the notice first.',
  receipts_unavailable: 'Receipts are not available right now. Please try again later.',
  receipts_failed: 'The receipt check could not start. Please try again in a few minutes.',
  worker_failed: 'The receipt check could not start. Please try again in a few minutes.',
  rate_limited: 'A check just ran. Please wait a few minutes before checking again.',
  not_connected: 'Gmail is not connected.',
  reconnect_needed: 'Gmail needs to be reconnected first.',
  paused: 'Receipts are paused.',
  // run / connection codes (the sync Worker's `lastError` and a run's `errorCode`)
  needs_reconnect: 'Gmail needs to be reconnected.',
  decrypt_failed: 'Gmail needs to be reconnected.',
  key_invalid: 'Gmail needs to be reconnected.',
  api_rejected: 'Receipts paused: the API rejected the request',
  auth_failed: 'Receipts paused: the API rejected the request',
  api_limited: 'Receipts paused: API limit reached, retrying at the next check',
  api_unavailable: 'Receipts paused: the reading service is unavailable, retrying at the next check',
  stop_run: 'Receipts paused: the reading service is unavailable, retrying at the next check',
  daily_cap: 'Receipts paused: the daily reading limit was reached, resuming tomorrow',
  secrets_missing: 'Receipts are not fully set up on the server, so no check can run yet.',
  not_active: 'No check ran: receipts are paused or Gmail is not connected.',
  match_failed: 'Receipts were read, but matching them to bank rows failed. Retrying at the next check.',
  run_failed: 'The last check failed. Retrying at the next check.',
  run_invalid: 'The last check failed. Retrying at the next check.',
  run_busy: 'A check is already running.',
  network_error: 'Gmail could not be reached. Retrying at the next check.',
  client_error: 'Gmail refused a request, which points to a setup problem. Retrying at the next check.',
  bad_response: 'Gmail sent back something unexpected. Retrying at the next check.',
  extract_invalid: 'One receipt could not be read.',
  // sync route errors
  too_large: 'That request was too large.',
  method_not_allowed: 'That request was not accepted. Reload and try again.',
  server_error: 'The receipt service had a problem. Please try again in a few minutes.',
  unauthorized: 'Your sign-in expired. Sign in again.',
  // photo upload errors
  convert_first: "Can't read this image type; take a photo or save it as JPEG",
  unavailable: 'The reading service is unavailable right now. Please try again in a few minutes.',
  // generic
  bad_state: 'That receipt cannot be changed that way.',
  conflict: 'A receipt was linked to one of these rows meanwhile. Reload and try again.',
  bad_request: 'That request was not accepted. Reload and try again.',
  not_found: 'That receipt is no longer there.',
  stale: 'That row changed meanwhile. Reload and try again.',
  forbidden: 'Budget access is needed for receipts.',
}

/** A short plain-English message for an error or run code; a generic line for an unknown one. */
export function receiptsMessage(code: string | null | undefined): string {
  if (code && Object.prototype.hasOwnProperty.call(MESSAGES, code)) return MESSAGES[code]
  return 'Something went wrong. Please try again.'
}

/** Run codes that mean the Gmail connection must be made again (the Reconnect button shows for these). */
export const RECONNECT_CODES: ReadonlySet<string> = new Set(['needs_reconnect', 'decrypt_failed', 'key_invalid'])

/**
 * Plain words for a code that came from a run or the connection (`lastError`, a run's `errorCode`). Two codes read
 * differently there than as a route or connect answer: `not_allowed` (the mailbox left the allow list) and `rate_limited`
 * (Gmail's own limit).
 */
export function receiptsRunMessage(code: string | null | undefined): string {
  if (code === 'not_allowed') return 'Receipts paused: this Google account is no longer allowed to use receipts.'
  if (code === 'rate_limited') return 'Gmail asked us to slow down. Retrying at the next check.'
  return receiptsMessage(code)
}

export class ReceiptsApiError extends Error {
  readonly status: number
  readonly code: string | null
  readonly retryAfterSec: number | null
  constructor(status: number, code: string | null, retryAfterSec: number | null = null, message?: string) {
    super(message ?? receiptsMessage(code ?? (status === 403 ? 'forbidden' : status === 404 ? 'not_found' : null)))
    this.name = 'ReceiptsApiError'
    this.status = status
    this.code = code
    this.retryAfterSec = retryAfterSec
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    const res = await fetch(`/api/budget/email${path}`, {
      cache: 'no-store',
      ...init,
      headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; retryAfterSec?: number } | null
      throw new ReceiptsApiError(res.status, typeof body?.error === 'string' ? body.error : null, typeof body?.retryAfterSec === 'number' ? body.retryAfterSec : null)
    }
    return (await res.json()) as T
  } catch (e) {
    if (isNetworkError(e) || isAuthError(e) || (e instanceof ReceiptsApiError && e.status === 401)) await checkSessionExpired()
    throw e
  }
}

const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) }) satisfies RequestInit

export function fetchReceiptsStatus(): Promise<ReceiptsStatus> {
  return call<ReceiptsStatus>('/status')
}

/** Starts the Google consent step; the caller sends the browser to the returned `url`. */
export function startReceiptsConnect(): Promise<{ url: string }> {
  return call<{ url: string }>('/connect', post({ consent: CONSENT_VERSION }))
}

/** Accepts the current consent wording for the connection already linked; no Google step. 404 `not_connected` otherwise. */
export function acceptReceiptsConsent(): Promise<{ ok: true; consentVersion: number }> {
  return call('/consent', { method: 'POST' })
}

/** "Check now". 429 `rate_limited` (retryAfterSec), 503 `receipts_unavailable`, 502 `receipts_failed`. */
export function syncReceiptsNow(): Promise<{ ok: true }> {
  return call<{ ok: true }>('/sync', { method: 'POST' })
}

/** Stops reading the mailbox. `purge: false` keeps the extracted receipts, `true` deletes them. */
export function disconnectReceipts(purge = false): Promise<{ ok: true; revoked: boolean; purged: boolean }> {
  return call('/disconnect', post({ purge }))
}

/** One page of the review list (stage 13). `cursor` is the opaque `nextCursor` of the page before. */
export function fetchReceipts(opts: { status?: ReceiptsListStatus; cursor?: string | null } = {}): Promise<ReceiptsPage> {
  const p = new URLSearchParams()
  if (opts.status) p.set('status', opts.status)
  if (opts.cursor) p.set('cursor', opts.cursor)
  const q = p.toString()
  return call<ReceiptsPage>(`/receipts${q ? `?${q}` : ''}`)
}

/** Dismiss (`true`) or restore (`false`) one receipt. `id` is the opaque receipt id. */
export function dismissReceipt(id: string, dismissed = true): Promise<{ id: string; status: string }> {
  return call(`/receipts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ dismissed }) })
}

/** Apply up to 50 chosen matches, reject others and/or undo automatic settles (up to 50 each), in one request. */
export function applyReceipts(items: ApplyItem[], reject: number[] = [], undo: number[] = []): Promise<ApplyResponse> {
  return call<ApplyResponse>('/apply', post({ items, ...(reject.length ? { reject } : {}), ...(undo.length ? { undo } : {}) }))
}

/** The applied receipt for each of up to 200 visible transaction ids: `{ [txnId]: ReceiptLink }`. */
export async function fetchReceiptLinks(txnIds: string[]): Promise<Record<string, ReceiptLink>> {
  const r = await call<{ links: Record<string, ReceiptLink> }>('/links', post({ txnIds }))
  return r.links
}

/** Plain words for each reason the server skipped a match (the Receipts page and the Transactions Receipts column say the same thing). */
export const SKIP_TEXT: Record<string, string> = {
  stale: 'Changed since loaded, refresh and try again.',
  txn_linked: 'That bank row already has a receipt.',
  incomplete_group: 'Part of a split purchase is missing, so none of it was linked.',
  group_blocked: 'Another part of this split purchase cannot be linked, so none of it was.',
  conflict: 'This receipt was already linked to another bank row, or a row changed meanwhile. Refresh and try again.',
  too_many: 'This purchase is split over too many charges to apply here.',
  not_found: 'This match is no longer there.',
  not_suggested: 'This match is no longer a suggestion.',
  not_auto: 'This match was not applied automatically.',
  already_undone: 'This was already undone.',
}
export const skipText = (reason: string): string => SKIP_TEXT[reason] ?? 'Not applied.'

/** Applied receipts and suggestions for up to 200 visible transaction ids in ONE request (the Receipts column). */
export async function fetchReceiptData(txnIds: string[]): Promise<ReceiptData> {
  const r = await call<{ links?: Record<string, ReceiptLink>; suggestions?: Record<string, ReceiptSuggestion[]> }>('/links', post({ txnIds }))
  return { links: r.links ?? {}, suggestions: r.suggestions ?? {} }
}

/** The 404 codes of the original route: still being copied, past the keep time, gone from Gmail, or too big to keep. */
export type OriginalCode = 'pending' | 'expired' | 'gone' | 'too_large'
/** A stored original: sanitized HTML (shown in a sandboxed frame) or plain text (shown escaped). */
export interface OriginalBody {
  kind: 'html' | 'text'
  body: string
}
/** The route's reason for no original (404); `code` is a fixed word, or 'unknown' for one this client does not know. */
export interface OriginalMissing {
  code: OriginalCode | 'unknown'
}
const ORIGINAL_CODES: ReadonlySet<string> = new Set(['pending', 'expired', 'gone', 'too_large'])

/**
 * The cleaned copy of one email receipt. 200 gives `{kind, body}`; 404 gives `{code}` (the caller falls back to the parsed
 * receipt and says why). A 502 (the reader is down), any other status, a malformed 200 or a network failure throws, so the
 * caller can offer Retry. A path that is not the server's own original path is never fetched.
 */
export async function fetchOriginal(url: string, signal?: AbortSignal): Promise<OriginalBody | OriginalMissing> {
  const path = originalUrlOf(url)
  if (!path) throw new ReceiptsApiError(404, 'not_found')
  let res: Response
  try {
    res = await fetch(path, { cache: 'no-store', headers: { Accept: 'application/json' }, signal })
  } catch (e) {
    // An abort is the caller moving on (stepped away, closed): not a session problem.
    if (!signal?.aborted && (isNetworkError(e) || isAuthError(e))) await checkSessionExpired()
    throw e
  }
  const j = (await res.json().catch(() => null)) as { kind?: unknown; body?: unknown; code?: unknown; error?: unknown } | null
  if (res.status === 200) {
    if (j && (j.kind === 'html' || j.kind === 'text') && typeof j.body === 'string') return { kind: j.kind, body: j.body }
    throw new ReceiptsApiError(502, 'bad_response')
  }
  if (res.status === 404) return { code: typeof j?.code === 'string' && ORIGINAL_CODES.has(j.code) ? (j.code as OriginalCode) : 'unknown' }
  if (res.status === 401) await checkSessionExpired()
  throw new ReceiptsApiError(res.status, typeof j?.code === 'string' ? j.code : typeof j?.error === 'string' ? j.error : 'unavailable')
}

// ---- Receipt photos (/api/budget/uploads) ----

export interface UploadStatus {
  id: string
  /** A receipt status: `pending` while it is still being read; else `error`, `no_total`, `unmatched`, `suggested`, `applied`, `dismissed` or `skipped`. */
  status: string
  /** The same shape as a review-list row; present once the receipt has been read. */
  row?: ReceiptRow
}
export interface UploadResult {
  id?: string
  /** The same photo was sent before; no new receipt was made. */
  duplicate: boolean
}

/** An upload answer's error words: the daily limit and size read differently here than for the email reader. */
function uploadMessage(code: string | null, status: number): string {
  if (code === 'daily_cap') return 'The daily limit of receipt photos was reached. Try again tomorrow.'
  if (code === 'not_allowed') return receiptsMessage('forbidden')
  if (code === 'bad_image') return 'That photo could not be used. Retake it, or save it as JPEG and try again.'
  if (code === 'too_large') return 'That photo is too large to send. Try a closer photo of the receipt.'
  return receiptsMessage(code ?? (status === 403 ? 'forbidden' : status === 404 ? 'not_found' : null))
}

async function uploadCall(path: string, init: RequestInit & { headers?: Record<string, string> }): Promise<Response> {
  try {
    const res = await fetch(`/api/budget/uploads${path}`, { cache: 'no-store', ...init, headers: { Accept: 'application/json', ...init.headers } })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { code?: string; error?: string } | null
      const code = typeof body?.code === 'string' ? body.code : typeof body?.error === 'string' ? body.error : null
      throw new ReceiptsApiError(res.status, code, null, uploadMessage(code, res.status))
    }
    return res
  } catch (e) {
    if (isNetworkError(e) || isAuthError(e) || (e instanceof ReceiptsApiError && e.status === 401)) await checkSessionExpired()
    throw e
  }
}

/**
 * Sends the re-encoded JPEG (at most 2,000,000 bytes; see receiptImage.ts). 202 `{id}`: it is being read. 200
 * `{duplicate: true, id?}`: sent before. Errors: 413 `too_large`, 415 `convert_first`, 429 `daily_cap`, 403, 502 `unavailable`.
 */
export async function uploadReceiptImage(jpeg: Blob): Promise<UploadResult> {
  const res = await uploadCall('', { method: 'POST', body: jpeg, headers: { 'Content-Type': 'image/jpeg' } })
  const body = (await res.json().catch(() => null)) as { id?: string; duplicate?: boolean } | null
  return { id: typeof body?.id === 'string' ? body.id : undefined, duplicate: body?.duplicate === true }
}

/** The state of one upload: poll this while `status` is `pending`. */
export async function fetchUpload(id: string): Promise<UploadStatus> {
  return (await (await uploadCall(`/${encodeURIComponent(id)}`, { method: 'GET' })).json()) as UploadStatus
}

/** Deletes the photo and its receipt (the uploader only). */
export async function deleteUpload(id: string): Promise<void> {
  await uploadCall(`/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
