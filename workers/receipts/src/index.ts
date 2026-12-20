// gss-budget-receipts: the cron (hourly tick; Gmail is read only on the 11:23 UTC tick) and the Service Binding entry (no public URL, no route). Every request is treated as
// untrusted anyway: a fixed route table, fixed-code answers, no echo of input, no stack or message text in a response.
// Plan: email receipts sections 1, 5 and 9; ADR 0008.
import { loadActiveConnectionIds, loadConnection, loadRevokedConnectionIds, BACKFILL_STATUSES } from './store'
import { backfillMayFollow, backfillOriginals } from './backfill'
import { CRON_BUDGET_MS, MANUAL_BUDGET_MS, allowedEmails, jsonResponse, rematchScopes, runConnection, runIsOpen, runUploads, sweepImages, type Env } from './run'
import { handleDisconnect } from './disconnect'
import { handleExchange } from './exchange'
import { markSettleDay, resolveReviewMatches, reviewAutoApplyEnabled, settleTier } from './settle'
import { log } from './log'
import { isMailTick } from '../../../src/lib/budget/receiptsSchedule'
import { getOriginal, isExpired, loadOriginalRow, originalsOn, purgeOriginals } from './originalStore'
import { keepDays } from './imageStore'
import { caller, handleImage, handleUpload, handleUploadDelete } from './upload'

export type { Env } from './run'
type Handler = (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>

const fail = (status: number, code: string): Response => jsonResponse(status, { ok: false, code })
const MAX_BODY_CHARS = 2048
const CONNECTION_ID = /^c[0-9a-f]{16}$/

/** POST /sync {connectionId, runId, email}: check, answer 202 at once, then fill run row `runId` in waitUntil. */
export const handleSync: Handler = async (request, env, ctx) => {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed')
  let body: { connectionId?: unknown; runId?: unknown; email?: unknown }
  try {
    const text = await request.text()
    if (text.length > MAX_BODY_CHARS) return fail(413, 'too_large')
    body = JSON.parse(text)
  } catch {
    return fail(400, 'bad_request')
  }
  const { connectionId, runId, email } = body ?? {}
  if (typeof connectionId !== 'string' || !CONNECTION_ID.test(connectionId) || typeof runId !== 'number' || !Number.isSafeInteger(runId) || runId < 1
    || typeof email !== 'string' || email.length < 3 || email.length > 254) return fail(400, 'bad_request')
  try {
    const allowed = await allowedEmails(env)
    if (allowed === null) return fail(503, 'secrets_missing')
    const owner = email.trim().toLowerCase()
    const conn = await loadConnection(env.BUDGET_DB, connectionId)
    // One answer for an unknown connection, another person's connection and an address off the list.
    if (!conn || conn.ownerEmail !== owner || !allowed.has(owner)) return fail(403, 'forbidden')
    if (conn.status !== 'active') return fail(409, 'not_active')
    if (!(await runIsOpen(env.BUDGET_DB, runId, connectionId))) return fail(409, 'run_invalid')
  } catch {
    return fail(500, 'server_error')
  }
  ctx.waitUntil(runConnection(env, connectionId, runId, 'manual', { budgetMs: MANUAL_BUDGET_MS }))
  return jsonResponse(202, { ok: true })
}

/** POST /rematch (service binding only, no body read): re-match every allowlisted person's open receipts (connections that are active or
 *  needs_reconnect, and uploaders), suggestions only, so a new batch of bank rows is not left waiting for the next hourly tick. A connection
 *  with a run open is skipped (that run re-matches it at its end). Answers counts only: {ok, suggested, scopes}. */
export const handleRematch: Handler = async (request, env) => {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed')
  try {
    const r = await rematchScopes(env, ['active', 'needs_reconnect'], true, new Date())
    if (r === null) return fail(503, 'secrets_missing')
    return jsonResponse(200, { ok: true, suggested: r.suggested, scopes: r.scopes })
  } catch {
    return fail(500, 'server_error')
  }
}

const RECEIPT_ID = /^r[0-9a-f]{16}$/
/** Statuses whose email copy is still to come: the backfill's stages, and a row whose read is still being retried. */
const COPY_COMING: ReadonlySet<string> = new Set<string>([...BACKFILL_STATUSES, 'pending'])
const missing = (code: 'pending' | 'expired' | 'gone' | 'too_large' | 'not_found'): Response => jsonResponse(404, { code })

/** GET /original?id=<receiptId> (service binding only, like /image): the kept sanitized copy of an email receipt.
 *  200 {kind: 'html'|'text', body}; 404 {code: 'pending'|'expired'|'gone'|'too_large'|'not_found'} (lightbox plan section 2).
 *  Pages decides who may see which receipt; this checks the allowlist only. One read of the receipt row, then one KV get. */
export const handleOriginal: Handler = async (request, env) => {
  if (request.method !== 'GET') return fail(405, 'method_not_allowed')
  const who = await caller(request, env)
  if ('res' in who) return who.res
  const id = new URL(request.url).searchParams.get('id') ?? ''
  if (!RECEIPT_ID.test(id)) return missing('not_found')
  if (!originalsOn(env) || !env.RECEIPT_IMAGES_KV) return missing('not_found') // kill switch or no store: 404 not_found (the button hides) before any read; never `pending` forever
  const row = await loadOriginalRow(env.BUDGET_DB, id)
  if (!row || row.source !== 'email' || !row.connectionId) return missing('not_found')
  // A disconnected (revoked or removed) connection keeps no copies and gets none: not_found before any KV read, never `pending`.
  if (row.connectionStatus === null || row.connectionStatus === 'revoked') return missing('not_found')
  const days = keepDays(env.RECEIPTS_IMAGE_KEEP_DAYS)
  if (isExpired(row.createdAt, days, Date.now())) return missing('expired')
  const stored = await getOriginal(env.RECEIPT_IMAGES_KV, row.connectionId, id)
  // No copy yet: `pending` only for a receipt the backfill (or a retried read) will still copy. A skipped or unreadable one never gets
  // one, so it answers not_found at once instead of pending forever.
  if (!stored) return missing(COPY_COMING.has(row.status) ? 'pending' : 'not_found')
  if (stored.kind === 'none') return missing('not_found')
  if (stored.kind === 'gone' || stored.kind === 'too_large') return missing(stored.kind)
  return jsonResponse(200, { kind: stored.kind, body: stored.body ?? '' })
}

// ---- ROUTE TABLE: one line per route, exact path match. Add a route here and nowhere else. ----
export const ROUTES: Readonly<Record<string, Handler>> = {
  '/sync': handleSync,
  '/rematch': handleRematch,
  '/exchange': (request, env) => handleExchange(request, env),
  '/disconnect': (request, env, ctx) => handleDisconnect(request, env, ctx),
  '/upload': handleUpload,
  '/upload-delete': handleUploadDelete,
  '/image': handleImage,
  '/original': handleOriginal,
}
// ---- END ROUTE TABLE ----

export async function handleFetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  let path: string
  try {
    path = new URL(request.url).pathname
  } catch {
    return fail(404, 'not_found')
  }
  if (!Object.prototype.hasOwnProperty.call(ROUTES, path)) return fail(404, 'not_found')
  try {
    return await ROUTES[path](request, env, ctx)
  } catch {
    log('route_failed')
    return fail(500, 'server_error')
  }
}

/** The hourly cron tick. Gmail work (a run per active connection, one after another, each followed by its email-copy backfill step; one
 *  failure never blocks the other) happens ONLY on a mail tick (11:23 UTC, src/lib/budget/receiptsSchedule.ts): any other tick makes no
 *  Gmail call and writes no run row. Every tick: the review settle pass, the re-match, the purge of disconnected connections' copies, the upload
 *  retries, and at 03:xx UTC the image retention sweep. A non-mail tick also re-matches the active connections (a mail tick does that at the end of each run). */
export async function handleScheduled(env: Env, now: Date = new Date()): Promise<void> {
  const mail = isMailTick(now)
  const startedMs = Date.now()
  if (mail) {
    const ids = await loadActiveConnectionIds(env.BUDGET_DB)
    log('scheduled_start', { connections: ids.length })
    for (const id of ids) {
      try {
        const left = CRON_BUDGET_MS - (Date.now() - startedMs)
        if (left <= 0) { log('cron_budget_spent'); break } // the rest wait for the next mail read
        const out = await runConnection(env, id, null, 'cron', { budgetMs: left })
        if (backfillMayFollow(out.errorCode)) await backfillOriginals(env, id) // never throws; reads Gmail only, no model call, no D1 write
      } catch {
        log('connection_failed')
      }
    }
  } else {
    log('scheduled_start', { connections: 0, mail: 0 })
  }
  if (reviewAutoApplyEnabled(env.RECEIPTS_REVIEW_AUTO_APPLY)) {
    try {
      // Settle review rows that have a Strong receipt match: the last 14 days every tick, the last year on the first tick of each UTC day.
      const { tier, day } = await settleTier(env.RECEIPT_IMAGES_KV, now)
      const r = await resolveReviewMatches(env, now, { tier, deadlineMs: startedMs + CRON_BUDGET_MS })
      if (tier === 'daily' && !r.capped) await markSettleDay(env.RECEIPT_IMAGES_KV, day)
    } catch {
      log('settle_failed')
    }
  }
  try {
    // A connection awaiting reconnect is not read, but its parsed receipts are still matched against new bank rows (suggestions only).
    // On a non-mail tick the active connections are re-matched too (a mail run does that itself at its end); open runs are skipped.
    await rematchScopes(env, mail ? ['needs_reconnect'] : ['active', 'needs_reconnect'], false, now)
  } catch {
    log('rematch_failed')
  }
  try {
    await purgeRevoked(env)
  } catch {
    log('purge_failed')
  }
  try {
    await runUploads(env)
    if (now.getUTCHours() === 3) await sweepImages(env) // the image retention sweep runs once a day
  } catch {
    log('uploads_failed')
  }
}

/** Every disconnected connection's copies and cursor are deleted (idempotent, paged): the immediate purge at /disconnect is best effort,
 *  this finishes what it left and removes a copy that a run put just before the disconnect landed. Runs with the kill switch off too. */
export async function purgeRevoked(env: Env): Promise<void> {
  const kv = env.RECEIPT_IMAGES_KV
  if (!kv) return
  let deleted = 0
  let incomplete = 0
  for (const id of await loadRevokedConnectionIds(env.BUDGET_DB)) {
    const r = await purgeOriginals(kv, id)
    deleted += r.deleted
    if (!r.complete) incomplete++
  }
  if (deleted > 0 || incomplete > 0) log('original_purge', { deleted, incomplete })
}

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => handleFetch(request, env, ctx),
  scheduled: (_event: ScheduledController, env: Env, ctx: ExecutionContext): void => {
    ctx.waitUntil(handleScheduled(env))
  },
}
