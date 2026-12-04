// Gmail REST client for the receipts Worker: fetch only, no SDK, scope gmail.readonly only (plan: sections 2, 5, 9).
// Read-only by construction: the only Gmail calls are GET users/me/messages (list), GET users/me/messages/{id} and
// GET users/me/messages/{id}/attachments/{attachmentId} (inline images of a stored original), and the only other
// call is the OAuth token refresh. There is no modify, send, label or trash method.
// Errors are fixed codes: never a token, address, subject or message content (the response body is never copied
// into an error). Logging is the caller's job and takes the code only.
import { b64urlToBytes, type GmailPart } from './bodyText'

export type GmailErrorCode =
  | 'needs_reconnect' // invalid_grant, or a 401 that survived one refresh, or a missing scope
  | 'rate_limited' // 429 or a Gmail rate-limit 403: stop this run, retry next run
  | 'server_error' // 5xx: stop this run, retry next run
  | 'network_error' // fetch threw: stop this run, retry next run
  | 'not_found' // 404/410 on an attachment fetch (the part is gone), or on getMessage when the caller asks (`notFound: true`, the original backfill); otherwise getMessage keeps client_error
  | 'client_error' // any other 4xx (bad request, invalid_client): a config problem, not a retry
  | 'bad_response' // 2xx with a body that is not what the API documents

/** Codes after which the run stops and the next hourly run tries again. */
export const RETRY_NEXT_RUN: ReadonlySet<GmailErrorCode> = new Set(['rate_limited', 'server_error', 'network_error'])

export class GmailError extends Error {
  readonly code: GmailErrorCode
  constructor(code: GmailErrorCode) {
    super(code)
    this.name = 'GmailError'
    this.code = code
  }
}

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const MESSAGES_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
const HEX_ID = /^[0-9a-f]{8,32}$/
const ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,2048}$/

export interface GmailMessage {
  /** Gmail's opaque hex message id (re-checked here). */
  id: string
  /** Gmail's receive time, epoch milliseconds. */
  internalDateMs: number
  /** The MIME tree, as returned (format=full), for bodyText. Headers are not read by this client. */
  payload: GmailPart
}

export interface ListResult {
  ids: string[]
  /** True when more pages exist beyond maxPages. */
  more: boolean
  /** Ids Gmail returned that failed the hex/length check: skipped, counted, never used. */
  skipped: number
}

export interface GmailClientOptions {
  clientId: string
  clientSecret: string
  refreshToken: string
  /** Injected for tests; defaults to the global fetch. */
  fetch?: typeof fetch
}

export interface GmailClient {
  /** Exchange the refresh token for an access token (cached in memory for this client only). */
  refreshAccessToken(): Promise<void>
  /** messages.list, newest first, at most `maxPages` pages of `pageSize` ids. */
  listMessageIds(query: string, opts?: { pageSize?: number; maxPages?: number }): Promise<ListResult>
  /** messages.get with format=full. */
  getMessage(id: string, opts?: { notFound?: boolean }): Promise<GmailMessage>
  /** messages.attachments.get: the decoded bytes of one attachment part. A deleted message or part is GmailError('not_found'). */
  getAttachment(messageId: string, attachmentId: string): Promise<Uint8Array>
  /** messages.get with format=metadata: Date, From and Authentication-Results headers only (no body). */
  getMessageMeta(id: string): Promise<GmailMessageMeta>
}

export interface GmailMessageMeta {
  id: string
  /** Gmail's receive time, epoch milliseconds. */
  internalDate: number
  /** The From header value, or null when absent. */
  from: string | null
  /** Every Authentication-Results header value, in header order (topmost first). */
  authResults: string[]
}

function classify(status: number): GmailErrorCode {
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'server_error'
  return 'client_error'
}

export function createGmailClient(opts: GmailClientOptions): GmailClient {
  const doFetch = opts.fetch ?? fetch
  let accessToken: string | null = null

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(url, init)
    } catch {
      throw new GmailError('network_error')
    }
  }

  async function refreshAccessToken(): Promise<void> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      refresh_token: opts.refreshToken,
    })
    const res = await send(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        let err: unknown = null
        try {
          err = ((await res.json()) as { error?: unknown }).error
        } catch {
          /* unreadable body: treated as a plain client error below */
        }
        if (err === 'invalid_grant') throw new GmailError('needs_reconnect')
      }
      throw new GmailError(classify(res.status))
    }
    let token: unknown
    try {
      token = ((await res.json()) as { access_token?: unknown }).access_token
    } catch {
      throw new GmailError('bad_response')
    }
    if (typeof token !== 'string' || token.length < 10 || token.length > 4096) throw new GmailError('bad_response')
    accessToken = token
  }

  /** GET a Gmail URL as JSON. 401: one refresh and one retry, then needs_reconnect. `notFound`: a 404 or 410 is 'not_found'. */
  async function getJson(url: string, notFound = false): Promise<unknown> {
    if (!accessToken) await refreshAccessToken()
    for (let attempt = 0; ; attempt++) {
      const res = await send(url, { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } })
      if (res.status === 401) {
        if (attempt === 0) {
          await refreshAccessToken()
          continue
        }
        throw new GmailError('needs_reconnect')
      }
      if (!res.ok) {
        if (res.status === 403) {
          // Gmail answers rate limits with 403 and a reason; anything else on 403 is a scope or access problem.
          let reason: unknown = null
          try {
            const j = (await res.json()) as { error?: { errors?: Array<{ reason?: unknown }>; status?: unknown } }
            reason = j.error?.errors?.[0]?.reason ?? j.error?.status
          } catch {
            /* fall through */
          }
          if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded' || reason === 'RESOURCE_EXHAUSTED') {
            throw new GmailError('rate_limited')
          }
          throw new GmailError('needs_reconnect')
        }
        if (notFound && (res.status === 404 || res.status === 410)) throw new GmailError('not_found')
        throw new GmailError(classify(res.status))
      }
      try {
        return await res.json()
      } catch {
        throw new GmailError('bad_response')
      }
    }
  }

  async function listMessageIds(query: string, o: { pageSize?: number; maxPages?: number } = {}): Promise<ListResult> {
    const pageSize = Math.max(1, Math.min(o.pageSize ?? 100, 500))
    const maxPages = Math.max(1, Math.min(o.maxPages ?? 2, 10))
    const ids: string[] = []
    let skipped = 0
    let pageToken: string | null = null
    for (let page = 0; page < maxPages; page++) {
      const qs = new URLSearchParams({ q: query, maxResults: String(pageSize), includeSpamTrash: 'false' })
      if (pageToken) qs.set('pageToken', pageToken)
      const j = (await getJson(`${MESSAGES_URL}?${qs.toString()}`)) as {
        messages?: unknown
        nextPageToken?: unknown
      } | null
      if (!j || typeof j !== 'object') throw new GmailError('bad_response')
      if (j.messages !== undefined && !Array.isArray(j.messages)) throw new GmailError('bad_response')
      for (const m of (j.messages as Array<{ id?: unknown }> | undefined) ?? []) {
        if (typeof m?.id === 'string' && HEX_ID.test(m.id)) ids.push(m.id)
        else skipped++
      }
      const next = typeof j.nextPageToken === 'string' && j.nextPageToken.length > 0 && j.nextPageToken.length < 1024 ? j.nextPageToken : null
      if (!next) return { ids, more: false, skipped }
      pageToken = next
    }
    return { ids, more: true, skipped }
  }

  async function getMessage(id: string, opts: { notFound?: boolean } = {}): Promise<GmailMessage> {
    if (!HEX_ID.test(id)) throw new GmailError('client_error')
    const j = (await getJson(`${MESSAGES_URL}/${id}?format=full`, opts.notFound === true)) as {
      id?: unknown
      internalDate?: unknown
      payload?: unknown
    } | null
    if (!j || typeof j !== 'object' || j.id !== id) throw new GmailError('bad_response')
    const ms = Number(j.internalDate)
    if (!Number.isFinite(ms) || ms <= 0) throw new GmailError('bad_response')
    if (!j.payload || typeof j.payload !== 'object') throw new GmailError('bad_response')
    return { id, internalDateMs: ms, payload: j.payload as GmailPart }
  }

  async function getAttachment(messageId: string, attachmentId: string): Promise<Uint8Array> {
    if (!HEX_ID.test(messageId) || !ATTACHMENT_ID.test(attachmentId)) throw new GmailError('client_error')
    const j = (await getJson(`${MESSAGES_URL}/${messageId}/attachments/${encodeURIComponent(attachmentId)}`, true)) as { data?: unknown } | null
    if (!j || typeof j !== 'object' || typeof j.data !== 'string') throw new GmailError('bad_response')
    const bytes = b64urlToBytes(j.data)
    if (bytes.length === 0) throw new GmailError('bad_response')
    return bytes
  }

  async function getMessageMeta(id: string): Promise<GmailMessageMeta> {
    if (!HEX_ID.test(id)) throw new GmailError('client_error')
    const qs = new URLSearchParams({ format: 'metadata' })
    for (const h of ['Date', 'From', 'Authentication-Results']) qs.append('metadataHeaders', h)
    const j = (await getJson(`${MESSAGES_URL}/${id}?${qs.toString()}`)) as {
      id?: unknown
      internalDate?: unknown
      payload?: { headers?: unknown }
    } | null
    if (!j || typeof j !== 'object' || j.id !== id) throw new GmailError('bad_response')
    const ms = Number(j.internalDate)
    if (!Number.isFinite(ms) || ms <= 0) throw new GmailError('bad_response')
    const headers = j.payload?.headers
    if (headers !== undefined && !Array.isArray(headers)) throw new GmailError('bad_response')
    let from: string | null = null
    const authResults: string[] = []
    for (const h of (headers as Array<{ name?: unknown; value?: unknown }> | undefined) ?? []) {
      if (typeof h?.name !== 'string' || typeof h.value !== 'string') continue
      const name = h.name.toLowerCase()
      if (name === 'from' && from === null) from = h.value
      else if (name === 'authentication-results') authResults.push(h.value)
    }
    return { id, internalDate: ms, from, authResults }
  }

  return { refreshAccessToken, listMessageIds, getMessage, getAttachment, getMessageMeta }
}

// ---------- query builder ----------

export interface ReceiptQueries {
  from: string[]
  subject: string[]
  excludeFrom: string[]
}

/** Row shape of the receipt_queries table (only active rows are passed in). */
export function groupQueries(rows: Array<{ kind: string; value: string }>): ReceiptQueries {
  const q: ReceiptQueries = { from: [], subject: [], excludeFrom: [] }
  for (const r of rows) {
    if (r.kind === 'from') q.from.push(r.value)
    else if (r.kind === 'subject') q.subject.push(r.value)
    else if (r.kind === 'exclude_from') q.excludeFrom.push(r.value)
  }
  return q
}

/**
 * Transactional sender addresses always searched, alongside the `receipt_queries` rows (an OR with the subject phrases). Amazon's
 * order and shipment mail ("Ordered:", "Shipped:") and PayPal's payment receipts carry none of the generic subject phrases, so
 * without these they are never listed. These are public company addresses; promo and newsletter senders are deliberately absent
 * (add one as an `exclude_from` row to drop mail from it). Every `from` and `exclude_from` row in the table still applies.
 */
export const PLATFORM_SENDERS: readonly string[] = [
  'auto-confirm@amazon.com', // Amazon order confirmations
  'order-update@amazon.com', // Amazon order updates ("Shipped:")
  'digital-no-reply@amazon.com', // Amazon digital orders
  'service@paypal.com', // PayPal payment receipts
]
// Left out on purpose: shipment-tracking@amazon.com (tracking notices rarely carry a total; each one is a paid call) and
// paypal@mail.paypal.com (PayPal's marketing sender).

// Values are data: anything that could change the query's structure is dropped, never escaped.
const SAFE_VALUE = /^[^\s(){}"\\\x00-\x1f\x7f][^(){}"\\\x00-\x1f\x7f]{0,99}$/
const SAFE_FROM = /^[A-Za-z0-9@._+*-]{1,100}$/

/** Gmail search string. `afterEpochSec` is the lower bound (watermark minus overlap, or now minus the backfill). */
export function buildReceiptQuery(q: ReceiptQueries, afterEpochSec: number, beforeEpochSec?: number): string {
  if (!Number.isFinite(afterEpochSec) || afterEpochSec <= 0) throw new GmailError('client_error')
  if (beforeEpochSec !== undefined && (!Number.isFinite(beforeEpochSec) || beforeEpochSec <= afterEpochSec)) throw new GmailError('client_error')
  const from = [...new Set([...PLATFORM_SENDERS, ...q.from])].filter((v) => SAFE_FROM.test(v)).map((v) => `from:${v}`)
  const subject = q.subject.filter((v) => SAFE_VALUE.test(v)).map((v) => `"${v}"`)
  const exclude = q.excludeFrom.filter((v) => SAFE_FROM.test(v)).map((v) => `from:${v}`)
  const parts: string[] = [`after:${Math.floor(afterEpochSec)}`]
  if (beforeEpochSec !== undefined) parts.push(`before:${Math.floor(beforeEpochSec)}`)
  const matchers: string[] = []
  if (from.length) matchers.push(`{${from.join(' ')}}`)
  if (subject.length) matchers.push(`subject:(${subject.join(' OR ')})`)
  parts.push(matchers.length > 1 ? `(${matchers.join(' OR ')})` : matchers[0])
  if (exclude.length) parts.push(`-{${exclude.join(' ')}}`)
  parts.push('-in:spam', '-in:trash', '-in:drafts')
  return parts.join(' ')
}

const DAY_S = 86_400
/** Lower bound for the `after:` term: watermark minus 2 days; on the first run, now minus the backfill days. */
export function afterBound(watermarkMs: number | null, nowMs: number, backfillDays: number): number {
  if (watermarkMs && watermarkMs > 0) return Math.floor(watermarkMs / 1000) - 2 * DAY_S
  return Math.floor(nowMs / 1000) - Math.max(1, Math.floor(backfillDays)) * DAY_S
}

// ---------- related-email lookup (email-first receipts) ----------

/**
 * Sender check on the topmost Authentication-Results header only (Gmail's own, authserv-id mx.google.com). Lower headers can be
 * added by the sender and are ignored. Pass = dmarc=pass, or dkim=pass whose signing domain (header.d, or the domain of
 * header.i) is the From domain or a parent of it.
 * This proves ONLY that the mail came from the From domain. It does not prove who the merchant is, and freemail senders (gmail.com
 * and the like) pass it too. It is a spoofing and injection guard, not a trust signal about the content.
 */
export function authPass(meta: Pick<GmailMessageMeta, 'from' | 'authResults'>): boolean {
  const top = meta.authResults[0]
  if (typeof top !== 'string') return false
  const segs = top.split(';')
  if (segs[0].trim().split(/\s+/)[0]?.toLowerCase() !== 'mx.google.com') return false
  const rest = segs.slice(1).map((x) => x.toLowerCase())
  if (rest.some((x) => /(?:^|\s)dmarc=pass(?![a-z0-9])/.test(x))) return true
  const fromDom = fromDomain(meta.from)
  if (!fromDom) return false
  for (const seg of rest) {
    if (!/(?:^|\s)dkim=pass(?![a-z0-9])/.test(seg)) continue
    for (const m of seg.matchAll(/header\.([di])=("?)([^\s;"]+)\2/g)) {
      const dom = m[1] === 'i' ? m[3].slice(m[3].lastIndexOf('@') + 1) : m[3]
      if (dom.includes('.') && (fromDom === dom || fromDom.endsWith(`.${dom}`))) return true
    }
  }
  return false
}

function fromDomain(from: string | null): string | null {
  if (!from) return null
  const angle = /<([^<>]*)>\s*$/.exec(from)
  const addr = (angle ? angle[1] : from).trim()
  const at = addr.lastIndexOf('@')
  if (at < 1) return null
  const d = addr.slice(at + 1).trim().toLowerCase()
  return /^[a-z0-9.-]+$/.test(d) && d.includes('.') ? d : null
}

/** Words that say nothing about the merchant. Dropped from lookup terms. */
export const LOOKUP_STOP_WORDS: ReadonlySet<string> = new Set([
  'paypal', 'venmo', 'inc', 'llc', 'ltd', 'corp', 'com', 'www', 'http', 'https', 'payment', 'purchase', 'pos', 'debit',
  'credit', 'card', 'the', 'and', 'ach', 'online', 'store', 'order',
])

/** Up to 3 merchant words for a Gmail search: lowercase [a-z0-9] only (so nothing in them can be a search operator or quote). */
export function lookupTerms(merchant: string | null): string[] {
  if (!merchant) return []
  const out: string[] = []
  for (const w of merchant.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!/^[a-z0-9]{3,30}$/.test(w) || /^[0-9]+$/.test(w) || LOOKUP_STOP_WORDS.has(w) || out.includes(w)) continue
    out.push(w)
    if (out.length === 3) break
  }
  return out
}

const DAY_MS = 86_400_000
function dayStartMs(postedDate: string, offsetDays: number): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(postedDate)
  if (!m) throw new GmailError('client_error')
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + offsetDays * DAY_MS
}
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Mike's rule: only mail within 3 days either side of the purchase record is looked at. after/before pad one day for Gmail's day granularity and time zones. */
export function lookupWindow(postedDate: string): { after: number; before: number; minDay: string; maxDay: string } {
  return {
    after: dayStartMs(postedDate, -4) / 1000,
    before: dayStartMs(postedDate, 5) / 1000,
    minDay: ymd(dayStartMs(postedDate, -3)),
    maxDay: ymd(dayStartMs(postedDate, 3)),
  }
}

/** True iff the UTC date of the message's receive time is within [D-3, D+3] inclusive. */
export function inLookupWindow(internalDateMs: number, postedDate: string): boolean {
  if (!Number.isFinite(internalDateMs)) return false
  const { minDay, maxDay } = lookupWindow(postedDate)
  const day = ymd(internalDateMs)
  return day >= minDay && day <= maxDay
}

/** Gmail search for mail about one transaction: the window, the amount (absolute, 2 places) and up to 3 merchant words. Null when the amount is unusable. */
export function buildLookupQuery(o: { amount: number; merchant: string | null; postedDate: string }): string | null {
  if (!Number.isFinite(o.amount) || o.amount === 0) return null
  const { after, before } = lookupWindow(o.postedDate)
  // Work in integer cents; from $1,000 up a receipt may write the amount with or without a thousands comma.
  const cents = Math.round(Math.abs(o.amount) * 100)
  const whole = Math.floor(cents / 100)
  const frac = String(cents % 100).padStart(2, '0')
  const plain = `${whole}.${frac}`
  const amount = cents >= 100_000 ? `("${String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}" OR "${plain}")` : plain
  const parts = [`after:${after}`, `before:${before}`, amount]
  const terms = lookupTerms(o.merchant)
  if (terms.length) parts.push(`(${terms.join(' OR ')})`)
  return parts.join(' ')
}
