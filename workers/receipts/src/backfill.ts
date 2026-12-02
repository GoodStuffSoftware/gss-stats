// The automatic backfill of cleaned email copies (lightbox plan section 5, stage S3): receipts ingested before the copy was kept
// get one by reading their message again from Gmail (read-only), a few per hourly run, so nobody ever re-runs the mailbox.
// No Claude call and no D1 write: reads one keyset page of receipts through idx_rcpt_review, writes KV only.
//  - order: applied -> suggested -> unmatched -> no_total -> dismissed, each newest first; never skipped, pending or error rows
//  - cursor: KV `mailfill/<connection>` {stage, emailDate, id, doneAt?, defer?}; once a pass is done it rescans a week later
//  - every outcome is bounded: a copy, a `gone` marker (Gmail 404/410), a `none` marker (nothing readable, an unreadable message,
//    or a message that kept failing with a server error: MAX_DEFERRALS strikes), or "expired" (the email dated older than the retention)
//  - a message that keeps ending a run on a rate limit, a network error or a reconnect request is skipped after MAX_STOPS runs, with
//    no marker (the weekly rescan tries it again), so one such message cannot hold the backfill back for good
//  - before every write the connection is checked again, so a disconnect during a run leaves no copy behind
// Nothing here logs except through ./log (counts and one code); no id, address or message text ever reaches a log or an error.
import { readSecret } from './disconnect'
import { GmailError, createGmailClient, type GmailClient } from './gmail'
import { keepDays } from './imageStore'
import { log } from './log'
import { COPY_CONSENT_VERSION, fillKey, ingestOriginal, originalKey, originalsOn, putOriginal, type OriginalsEnv, type StoredOriginal } from './originalStore'
import * as S from './store'
import { decryptToken } from './tokenCrypto'
import type { ReceiptsSecretsEnv } from './disconnect'

const DAY_MS = 86_400_000
export const DEFAULT_PER_RUN = 20
export const MAX_PER_RUN = 50
/** A finished pass starts over this long after it finished (catches any ingest-time store failure). */
export const RESCAN_MS = 7 * DAY_MS
/** A message whose fetch keeps failing with a server error gets a `none` marker on this strike. */
export const MAX_DEFERRALS = 3
/** A message that ended this many runs in a row on a rate-limit, network or reconnect stop is skipped past, with no marker. */
export const MAX_STOPS = 6
const MAX_DEFER_ENTRIES = 50
const STOP_PREFIX = 's:'
const START = { emailDate: '9999-12-31', id: '~' } // after every real (email_date, id): ids start with "r"

export interface BackfillEnv extends ReceiptsSecretsEnv, OriginalsEnv {}
export interface BackfillDeps { fetch?: typeof fetch; now?: () => Date }
export interface BackfillResult { examined: number; stored: number; markers: number; code: string | null }

/** The run codes after which the backfill still goes ahead (the Gmail side works; the model side needs nothing here). */
const GO_AHEAD = new Set<string | null>([null, 'daily_cap', 'api_rejected', 'api_limited', 'api_unavailable', 'auth_failed', 'match_failed'])
export const backfillMayFollow = (runCode: string | null): boolean => GO_AHEAD.has(runCode)

interface FillState {
  stage: number
  emailDate: string
  id: string
  doneAt?: string
  defer?: Record<string, number>
}
const freshState = (defer?: Record<string, number>): FillState => ({ stage: 0, emailDate: START.emailDate, id: START.id, ...(defer && Object.keys(defer).length ? { defer } : {}) })

export const perRunOf = (v: string | undefined): number => {
  if (v === undefined || v.trim() === '') return DEFAULT_PER_RUN
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_PER_RUN, Math.floor(n))) : DEFAULT_PER_RUN
}

async function readState(kv: KVNamespace, connectionId: string): Promise<FillState | null> {
  try {
    const raw = await kv.get(fillKey(connectionId), 'text')
    if (!raw) return null
    const o = JSON.parse(raw) as Partial<FillState> | null
    if (!o || typeof o !== 'object' || !Number.isInteger(o.stage) || (o.stage as number) < 0 || typeof o.emailDate !== 'string' || typeof o.id !== 'string') return null
    const defer: Record<string, number> = {}
    if (o.defer && typeof o.defer === 'object') {
      for (const [k, v] of Object.entries(o.defer)) if (typeof v === 'number' && Number.isFinite(v)) defer[k] = v
    }
    return { stage: o.stage as number, emailDate: o.emailDate, id: o.id, ...(typeof o.doneAt === 'string' ? { doneAt: o.doneAt } : {}), ...(Object.keys(defer).length ? { defer } : {}) }
  } catch {
    return null
  }
}

/** True when the key holds anything (a copy or a marker): a stream get that is cancelled at once, so no body is read. */
async function keyExists(kv: KVNamespace, key: string): Promise<boolean> {
  const s = await kv.get(key, 'stream')
  if (!s) return false
  try {
    await s.cancel()
  } catch {
    // nothing to release
  }
  return true
}

async function openGmail(env: BackfillEnv, connectionId: string, deps: BackfillDeps): Promise<GmailClient | null> {
  try {
    const conn = await S.loadConnection(env.BUDGET_DB, connectionId)
    if (!conn || conn.status !== 'active' || !conn.tokenCt || !conn.tokenIv) return null
    const [clientId, clientSecret, keyCurrent, keyOld] = await Promise.all([
      readSecret(env.RECEIPTS_GMAIL_CLIENT_ID), readSecret(env.RECEIPTS_GMAIL_CLIENT_SECRET), readSecret(env.RECEIPTS_TOKEN_KEY), readSecret(env.RECEIPTS_TOKEN_KEY_OLD),
    ])
    if (!clientId || !clientSecret || !keyCurrent) return null
    const d = await decryptToken({ token_ct: conn.tokenCt, token_iv: conn.tokenIv, key_id: conn.keyId ?? '' }, connectionId, { current: keyCurrent, old: keyOld })
    const gmail = createGmailClient({ clientId, clientSecret, refreshToken: d.plaintext, fetch: deps.fetch ?? fetch })
    await gmail.refreshAccessToken()
    return gmail
  } catch {
    return null
  }
}

/**
 * One backfill step for one connection: examine up to RECEIPTS_ORIGINALS_PER_RUN receipts from the cursor on, keep a copy for each
 * that has none, move the cursor. Never throws. A no-op with the kill switch off (RECEIPTS_ORIGINALS), no KV bound, or a
 * finished pass less than a week old. Reads at most one page per stage from D1 (limit = what is left of the run's allowance).
 */
export async function backfillOriginals(env: BackfillEnv, connectionId: string, deps: BackfillDeps = {}): Promise<BackfillResult> {
  const result: BackfillResult = { examined: 0, stored: 0, markers: 0, code: null }
  try {
    const kv = env.RECEIPT_IMAGES_KV
    const perRun = perRunOf(env.RECEIPTS_ORIGINALS_PER_RUN)
    if (!originalsOn(env) || !kv || perRun === 0) return result
    const db = env.BUDGET_DB
    const nowMs = (deps.now ?? (() => new Date()))().getTime()
    const days = keepDays(env.RECEIPTS_IMAGE_KEEP_DAYS)
    let state = (await readState(kv, connectionId)) ?? freshState()
    let dirty = false
    if (state.stage >= S.BACKFILL_STATUSES.length) {
      const doneMs = Date.parse(state.doneAt ?? '')
      if (Number.isFinite(doneMs) && nowMs - doneMs < RESCAN_MS) return result
      state = freshState(state.defer)
      dirty = true
    }
    // Copies wait for the one-time agreement to the wording that names them (v2); a v1 connection is left alone.
    if (((await S.loadConnection(env.BUDGET_DB, connectionId))?.consentVersion ?? 0) < COPY_CONSENT_VERSION) return result
    // A copy expires `days` after the email's own date, and mail with under a day left is not worth one (putOriginal would refuse it), so the floor is a day early.
    const emailAfter = new Date(nowMs - (days - 1) * DAY_MS).toISOString().slice(0, 10)
    const canWrite = (): Promise<boolean> => S.connectionIsActive(db, connectionId)

    let gmail: GmailClient | null | undefined
    const getGmail = async (): Promise<GmailClient | null> => (gmail === undefined ? (gmail = await openGmail(env, connectionId, deps)) : gmail)

    const marker = async (kind: 'gone' | 'none', row: S.BackfillCandidate): Promise<boolean> => {
      if (!(await canWrite())) return false
      const value: StoredOriginal = { v: 1, kind, at: new Date(nowMs).toISOString() }
      await putOriginal(kv, connectionId, row.id, row.keepFrom, days, value, nowMs)
      result.markers++
      return true
    }
    /** A strike against one message; true when it reached the cap (then it needs a `none` marker). */
    const strike = (id: string): boolean => {
      const defer = (state.defer ??= {})
      const n = (defer[id] ?? 0) + 1
      if (n >= MAX_DEFERRALS || (!(id in defer) && Object.keys(defer).length >= MAX_DEFER_ENTRIES)) {
        delete defer[id]
        if (Object.keys(defer).length === 0) delete state.defer
        dirty = true
        return true
      }
      defer[id] = n
      dirty = true
      return false
    }
    const clearStrike = (id: string): void => {
      for (const k of [id, STOP_PREFIX + id]) {
        if (state.defer && k in state.defer) {
          delete state.defer[k]
          if (Object.keys(state.defer).length === 0) delete state.defer
          dirty = true
        }
      }
    }
    /** A run-ending stop (rate limit, network, reconnect) on one message: 'stop' ends the run with the cursor on it, until it has
     *  ended MAX_STOPS runs; then 'go' moves past it with no marker (the weekly rescan retries). Counted in the cursor under `s:<id>`. */
    const stopOn = (id: string, code: string): 'go' | 'stop' => {
      const defer = (state.defer ??= {})
      const key = STOP_PREFIX + id
      const n = (defer[key] ?? 0) + 1
      if (n >= MAX_STOPS || (!(key in defer) && Object.keys(defer).length >= MAX_DEFER_ENTRIES)) {
        delete defer[key]
        if (Object.keys(defer).length === 0) delete state.defer
        dirty = true
        return 'go'
      }
      defer[key] = n
      dirty = true
      result.code = code
      return 'stop'
    }

    /** One candidate. 'go' = handled, move the cursor past it; 'stop' = end this run with the cursor still on it. */
    const handle = async (row: S.BackfillCandidate): Promise<'go' | 'stop'> => {
      if (await keyExists(kv, originalKey(connectionId, row.id))) return 'go'
      const client = await getGmail()
      if (!client) {
        result.code = 'no_gmail'
        return 'stop'
      }
      let msg
      try {
        msg = await client.getMessage(row.gmailMsgId, { notFound: true })
      } catch (e) {
        const code = e instanceof GmailError ? e.code : 'client_error'
        if (code === 'not_found') {
          if (!(await marker('gone', row))) { result.code = 'not_active'; return 'stop' }
          clearStrike(row.id)
          return 'go'
        }
        if (code === 'needs_reconnect' || code === 'rate_limited' || code === 'network_error') return stopOn(row.id, code)
        if (code === 'server_error') {
          if (!strike(row.id)) { result.code = code; return 'stop' }
        }
        // A server error that struck out, or a message Gmail will not give (bad request, unreadable answer): bounded by a marker.
        if (!(await marker('none', row))) { result.code = 'not_active'; return 'stop' }
        clearStrike(row.id)
        return 'go'
      }
      const report: { deferredCode?: string } = {}
      const outcome = await ingestOriginal(env, client, { connectionId, receiptId: row.id, gmailMsgId: row.gmailMsgId, createdAtIso: row.keepFrom, payload: msg.payload, canWrite, report }, nowMs)
      if (outcome === 'blocked') { result.code = 'not_active'; return 'stop' }
      if (outcome === 'deferred') {
        const code = report.deferredCode ?? 'server_error'
        if (code !== 'server_error') return stopOn(row.id, code)
        if (!strike(row.id)) { result.code = code; return 'stop' }
        if (!(await marker('none', row))) { result.code = 'not_active'; return 'stop' }
        clearStrike(row.id)
        return 'go'
      }
      if (outcome === 'stored') result.stored++
      else if (outcome === 'marker' || outcome === 'nothing') result.markers++
      clearStrike(row.id)
      return 'go'
    }

    let remaining = perRun
    let stopped = false
    while (!stopped && remaining > 0 && state.stage < S.BACKFILL_STATUSES.length) {
      const asked = remaining
      const rows = await S.loadBackfillCandidates(db, connectionId, S.BACKFILL_STATUSES[state.stage], { emailDate: state.emailDate, id: state.id }, emailAfter, asked)
      for (const row of rows) {
        if ((await handle(row)) === 'stop') { stopped = true; break }
        state.emailDate = row.emailDate
        state.id = row.id
        dirty = true
        remaining--
        result.examined++
      }
      if (!stopped && rows.length < asked) {
        // fewer rows than asked for: this stage has no more
        state = { ...freshState(state.defer), stage: state.stage + 1 }
        dirty = true
      }
    }
    if (!stopped && state.stage >= S.BACKFILL_STATUSES.length) {
      state = { stage: S.BACKFILL_STATUSES.length, emailDate: START.emailDate, id: START.id, doneAt: new Date(nowMs).toISOString(), ...(state.defer ? { defer: state.defer } : {}) }
      dirty = true
    }
    // The cursor is written only for a connection that is still active: a disconnect leaves nothing, not even this.
    if (dirty && (await canWrite())) await kv.put(fillKey(connectionId), JSON.stringify(state))
    log('original_backfill', { examined: result.examined, stored: result.stored, markers: result.markers }, result.code)
  } catch {
    result.code = result.code ?? 'backfill_failed'
    log('original_backfill', {}, result.code)
  }
  return result
}
