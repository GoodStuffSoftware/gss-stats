// The kept, sanitized original of a receipt email (lightbox plan section 2): where it lives, how long, and the ingest step.
// KV (RECEIPT_IMAGES_KV, the private namespace the photos fall back to), key `mail/<connectionId>/<receiptId>`: opaque ids
// only, never an address or a Gmail id. Value {v:1, kind, body?, at}; `gone`, `too_large` and `none` are body-less markers
// (`none`: nothing readable, so the route answers not_found and no later pass re-reads the mail).
// Retention: ONE absolute expiration, the email's own date + keep days (RECEIPTS_IMAGE_KEEP_DAYS, the photos' variable; a photo
// upload counts from its created_at), so a later store (the backfill) never extends it and old history mail gets no copy. With less than a day left nothing is put. RECEIPTS_ORIGINALS must be "1" to store
// or serve at all. Nothing here logs; the caller logs a code.
import type { GmailPart } from './bodyText'
import { GmailError, RETRY_NEXT_RUN, type GmailClient } from './gmail'
import { keepDays, type ImageStoreEnv } from './imageStore'
import { log } from './log'
import { buildOriginal } from './originalHtml'

export interface OriginalsEnv extends ImageStoreEnv {
  /** Kill switch: "1" = originals are stored and served; anything else = neither. */
  RECEIPTS_ORIGINALS?: string
  /** Backfill size: messages examined per connection per hourly run (default 20, 0 = backfill off, at most 50). */
  RECEIPTS_ORIGINALS_PER_RUN?: string
}

export type StoredKind = 'html' | 'text' | 'gone' | 'too_large' | 'none'
export interface StoredOriginal {
  v: 1
  kind: StoredKind
  body?: string
  /** ISO time the value was written. */
  at: string
}

const DAY_S = 86_400
/** Less than this left before the expiration: not worth a put (and KV refuses an expiration under 60 s away). */
const MIN_REMAINING_S = DAY_S

/** Email copies need the connection's recorded consent to be at least this version (v2 is the wording that names the copies). */
export const COPY_CONSENT_VERSION = 2
export const originalsOn = (env: OriginalsEnv): boolean => env.RECEIPTS_ORIGINALS === '1'
export const originalKey = (connectionId: string, receiptId: string): string => `mail/${connectionId}/${receiptId}`

/** Absolute KV expiration (epoch seconds) for a receipt created at `createdAtIso`, or null when under a day would remain
 *  (or the date is unreadable). */
export function expirationOf(createdAtIso: string, days: number, nowMs: number): number | null {
  const created = Date.parse(createdAtIso)
  if (!Number.isFinite(created)) return null
  const exp = Math.floor(created / 1000) + days * DAY_S
  return exp - Math.floor(nowMs / 1000) < MIN_REMAINING_S ? null : exp
}

/** True once a receipt created at `createdAtIso` is past retention (the route says `expired` even before KV evicts the key). */
export const isExpired = (createdAtIso: string, days: number, nowMs: number): boolean => {
  const created = Date.parse(createdAtIso)
  return !Number.isFinite(created) || created + days * DAY_S * 1000 <= nowMs
}

/** Put one value with the receipt's absolute expiration. 'skipped' when under a day remains. */
export async function putOriginal(
  kv: KVNamespace, connectionId: string, receiptId: string, createdAtIso: string, days: number, value: StoredOriginal, nowMs: number,
): Promise<'stored' | 'skipped'> {
  const expiration = expirationOf(createdAtIso, days, nowMs)
  if (expiration === null) return 'skipped'
  await kv.put(originalKey(connectionId, receiptId), JSON.stringify(value), { expiration })
  return 'stored'
}

/** The stored value, or null for no key or anything that is not a v1 value of a known shape. */
export async function getOriginal(kv: KVNamespace, connectionId: string, receiptId: string): Promise<StoredOriginal | null> {
  const raw = await kv.get(originalKey(connectionId, receiptId), 'text')
  if (raw === null || raw === undefined) return null
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return null
  }
  const o = v as Partial<StoredOriginal> | null
  if (!o || typeof o !== 'object' || o.v !== 1 || typeof o.at !== 'string') return null
  if (o.kind === 'gone' || o.kind === 'too_large' || o.kind === 'none') return { v: 1, kind: o.kind, at: o.at }
  if ((o.kind === 'html' || o.kind === 'text') && typeof o.body === 'string') return { v: 1, kind: o.kind, body: o.body, at: o.at }
  return null
}

/** The receipt row and its connection's status in one statement (a primary-key read plus a primary-key subselect). */
export const ORIGINAL_ROW_SQL = `SELECT r.connection_id, CASE WHEN r.source = 'email' THEN r.email_date ELSE r.created_at END AS created_at, r.source, r.status,
 (SELECT c.status FROM email_connections c WHERE c.id = r.connection_id) AS connection_status FROM receipts r WHERE r.id = ?1`
export interface OriginalRow { connectionId: string | null; createdAt: string; source: string; status: string; connectionStatus: string | null }

/** One primary-key read; `connectionStatus` is null when the connection row is gone. */
export async function loadOriginalRow(db: D1Database, id: string): Promise<OriginalRow | null> {
  const r = await db.prepare(ORIGINAL_ROW_SQL).bind(id).first<{ connection_id: string | null; created_at: string; source: string; status: string; connection_status: string | null }>()
  return r ? { connectionId: r.connection_id, createdAt: r.created_at, source: r.source, status: r.status, connectionStatus: r.connection_status } : null
}

export type IngestOutcome = 'stored' | 'marker' | 'skipped' | 'nothing' | 'deferred' | 'blocked'

/**
 * Build and keep the original of one just-stored email receipt. Never throws: a failure is one logged code and the receipt
 * stays as it is. No D1 write, no model call, read-only Gmail (attachments.get is a read).
 *  - off (kill switch) or no KV bound, or under a day of retention left: 'skipped', no Gmail call
 *  - html or text: stored; too_large: a marker; nothing readable: a `none` marker ('nothing'; the route answers `not_found`, never retried)
 *  - an attachment fetch that failed for a reason that may pass (rate limit, 5xx, network, reconnect): 'deferred', nothing
 *    stored, so a later pass builds the whole original; a 404 or another 4xx drops just that image. `report.deferredCode` then names it
 *  (needs_reconnect, rate_limited, server_error or network_error) so the backfill can tell a run-wide stop from one bad message
 *  - `canWrite` (the backfill's connection check) is asked right before each put: false means nothing is put ('blocked'), so a
 *    disconnect during a run never leaves a copy behind
 */
export async function ingestOriginal(
  env: OriginalsEnv, gmail: Pick<GmailClient, 'getAttachment'>, args: { connectionId: string; receiptId: string; gmailMsgId: string; createdAtIso: string; payload: GmailPart; canWrite?: () => Promise<boolean>; report?: { deferredCode?: string } }, nowMs: number,
): Promise<IngestOutcome> {
  try {
    const kv = env.RECEIPT_IMAGES_KV
    if (!originalsOn(env) || !kv) return 'skipped'
    const days = keepDays(env.RECEIPTS_IMAGE_KEEP_DAYS)
    if (expirationOf(args.createdAtIso, days, nowMs) === null) return 'skipped'
    const transient: { code: string | null } = { code: null }
    const built = await buildOriginal(args.payload, async (part) => {
      const id = part.body?.attachmentId
      if (!id) return null
      try {
        return await gmail.getAttachment(args.gmailMsgId, id)
      } catch (e) {
        if (e instanceof GmailError && (e.code === 'needs_reconnect' || RETRY_NEXT_RUN.has(e.code))) transient.code = transient.code ?? e.code
        return null
      }
    })
    if (transient.code) {
      log('original_deferred', {}, transient.code)
      if (args.report) args.report.deferredCode = transient.code
      return 'deferred'
    }
    const at = new Date(nowMs).toISOString()
    if (args.canWrite && !(await args.canWrite())) return 'blocked'
    if (!built) {
      await putOriginal(kv, args.connectionId, args.receiptId, args.createdAtIso, days, { v: 1, kind: 'none', at }, nowMs)
      return 'nothing'
    }
    const value: StoredOriginal = built.kind === 'too_large' ? { v: 1, kind: 'too_large', at } : { v: 1, kind: built.kind, body: built.body ?? '', at }
    if ((await putOriginal(kv, args.connectionId, args.receiptId, args.createdAtIso, days, value, nowMs)) === 'skipped') return 'skipped'
    return built.kind === 'too_large' ? 'marker' : 'stored'
  } catch {
    log('original_failed', {}, 'store_failed')
    return 'skipped'
  }
}

// ---------- the backfill cursor and the disconnect purge (lightbox S3) ----------

/** The history scan's per-connection cursor (run.ts); purged with the copies when the connection is disconnected. */
export const historyKey = (connectionId: string): string => `hist/${connectionId}`
/** KV key of one connection's backfill cursor (`mailfill/` never matches the `mail/` copy prefix). */
export const fillKey = (connectionId: string): string => `mailfill/${connectionId}`
const copyPrefix = (connectionId: string): string => `mail/${connectionId}/`

/** KV operations (list pages + deletes) one purge call may make: far under the per-invocation subrequest limit. */
export const PURGE_MAX_OPS = 400
const PURGE_PAGE = 100
const PURGE_CHUNK = 10

/**
 * Delete every `mail/<connectionId>/*` copy and the `mailfill/<connectionId>` cursor, in pages, at most `maxOps` KV operations per
 * call. `complete` is false when the budget ran out (or KV failed) with keys left: the hourly cron calls this again for every
 * disconnected connection, so leftovers (and a copy a run put just before the disconnect) are cleaned on a later run. Never throws,
 * never logs; works with the kill switch off (a disconnect always deletes).
 */
export async function purgeOriginals(kv: KVNamespace, connectionId: string, maxOps: number = PURGE_MAX_OPS): Promise<{ deleted: number; complete: boolean }> {
  let ops = 0
  let deleted = 0
  let cursor: string | undefined
  try {
    for (;;) {
      if (ops >= maxOps) return { deleted, complete: false }
      ops++
      // Page with the list cursor: KV list lags behind deletes, so re-listing from the start can return keys just deleted.
      const page = await kv.list({ prefix: copyPrefix(connectionId), limit: PURGE_PAGE, ...(cursor ? { cursor } : {}) })
      const keys = page.keys.map((k) => k.name)
      for (let idx = 0; idx < keys.length;) {
        const room = maxOps - ops
        if (room <= 0) return { deleted, complete: false }
        const chunk = keys.slice(idx, idx + Math.min(PURGE_CHUNK, room))
        await Promise.all(chunk.map((k) => kv.delete(k)))
        idx += chunk.length
        ops += chunk.length
        deleted += chunk.length
      }
      if (page.list_complete || !page.cursor) break
      cursor = page.cursor
    }
    // A key a run put after the last list is caught by the next cron pass (every disconnected connection is purged hourly).
    // The cursor key is only deleted when it exists, so the hourly sweep does not delete a missing key for every revoked connection.
    if ((await kv.get(fillKey(connectionId))) !== null) await kv.delete(fillKey(connectionId))
    if ((await kv.get(historyKey(connectionId))) !== null) await kv.delete(historyKey(connectionId))
    return { deleted, complete: true }
  } catch {
    return { deleted, complete: false }
  }
}
