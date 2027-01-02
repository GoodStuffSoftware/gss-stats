// One receipts run for one connection (plan sections 5-7): decrypt the token, list new Gmail ids, get, extract, store,
// re-match, mark stale, auto-apply when RECEIPTS_AUTO_APPLY is "1", and close the run row with counts and one code.
// Every error is a fixed code (never Google, mail or model text). Nothing here logs except through ./log (counts, codes).
import { matchReceipts } from '../../../src/lib/budget/receiptMatch'
import { extractBodyText, type GmailPart } from './bodyText'
import { readSecret, type ReceiptsSecretsEnv, type SecretBinding } from './disconnect'
import { FALLBACK_USAGE, extractReceipt, extractReceiptImage, type ExtractedReceipt } from './extract'
import { GmailError, RETRY_NEXT_RUN, afterBound, buildReceiptQuery, createGmailClient } from './gmail'
import { keepDays, selectImageStore, type ImageStoreEnv } from './imageStore'
import { log } from './log'
import { LOOKUP_MIN_CONSENT, lookupBudgetMs, markFound, parseLookupConfig, runLookupPass, type IngestOutcome, type LookIngest } from './lookup'
import { COPY_CONSENT_VERSION, historyKey, ingestOriginal, type OriginalsEnv } from './originalStore'
import { resolveReviewMatches, reviewAutoApplyEnabled } from './settle'
import * as S from './store'
import { TokenCryptoError, decryptToken, reencryptToken } from './tokenCrypto'

export interface Env extends ReceiptsSecretsEnv, ImageStoreEnv, OriginalsEnv {
  RECEIPTS_ANTHROPIC_KEY?: SecretBinding
  RECEIPTS_MODEL?: string
  RECEIPTS_MAX_PER_RUN?: string
  RECEIPTS_DAILY_CAP?: string
  RECEIPTS_BACKFILL_DAYS?: string
  /** History pass kill switch: "1" reads older mail after each live scan; anything else = off. */
  RECEIPTS_HISTORY?: string
  /** Oldest day (YYYY-MM-DD) the history pass reads back to; it stops for good there. */
  RECEIPTS_HISTORY_FLOOR?: string
  /** History messages handled per connection per run (default 40). */
  RECEIPTS_HISTORY_PER_RUN?: string
  /** History messages handled per connection per UTC day (default 800). */
  RECEIPTS_HISTORY_DAILY_CAP?: string
  RECEIPTS_AUTO_APPLY?: string
  RECEIPTS_AUTO_MIN_SCORE?: string
  /** Needs-review settle (settle.ts): "1" settles eligible review rows from a Strong receipt match; anything else = off. */
  RECEIPTS_REVIEW_AUTO_APPLY?: string
  /** Photo uploads one person may make per UTC day (the upload route checks it). */
  RECEIPTS_UPLOAD_DAILY_CAP?: string
  /** Related-email lookup (lookup.ts): "1" searches mail for a purchase waiting on review; anything else = off. Needs consent v3 and all the vars below. */
  RECEIPTS_LOOKUP?: string
  LOOKUP_DAILY_USD?: string
  LOOKUP_DAILY_CAP?: string
  LOOKUP_FRESH_RESERVE?: string
  LOOKUP_ROWS_PER_RUN?: string
  LOOKUP_MSGS_PER_RUN?: string
  LOOKUP_USD_PER_MTOK_IN?: string
  LOOKUP_USD_PER_MTOK_OUT?: string
}

export interface RunDeps {
  fetch?: typeof fetch
  now?: () => Date
  /** Wall-clock budget (ms): past it the run ends cleanly between messages (the next run continues). A manual run sets one because waitUntil is time-limited. */
  budgetMs?: number
  /** Most list calls one run makes (default 8); only a test needs another value. */
  maxLists?: number
}

/** Budget of a manual (/sync) run: Workers keep waitUntil work alive about 30 s after the response. */
export const MANUAL_BUDGET_MS = 25_000
/** Wall-clock budget of the whole cron tick (all connections): well inside the Worker's 15-minute limit, so a run ends between messages,
 *  saves its cursor and counts, and the next run continues, instead of being killed with the run lock held. */
export const CRON_BUDGET_MS = 10 * 60_000

export function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
}

export async function allowedEmails(env: Env): Promise<Set<string> | null> {
  const raw = await readSecret(env.RECEIPTS_ALLOWED_EMAILS)
  return raw === '' ? null : new Set(raw.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean))
}

const intVar = (v: string | undefined, dflt: number): number => {
  const n = Number(v)
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) ? n : dflt
}

export interface RunOutcome { errorCode: string | null; counts: S.RunCounts }

const SKIPPED: ExtractedReceipt = {
  status: 'skipped', kind: null, merchant: null, paymentVia: null, cardLast4: null, orderRef: null, receiptDate: null, relatedDate: null,
  currency: null, totalCents: null, taxCents: null, shippingCents: null, charges: [], chargesJson: '[]', items: [],
}

function senderDomain(payload: { headers?: Array<{ name?: string; value?: string }> }): string | null {
  const from = payload.headers?.find((h) => h.name?.toLowerCase() === 'from')?.value ?? ''
  const m = /@([A-Za-z0-9.-]{1,80})>?\s*$/.exec(from.trim())
  return m ? m[1].toLowerCase() : null
}

/** New-message listing: slice length (seconds), floor for halving, and the most list calls one run makes. */
const SLICE_S = 7 * 86_400
const MIN_SLICE_S = 3_600
const MAX_LISTS_PER_RUN = 8

// ---------- history pass ----------

/** The history pass's cursor, one KV value per connection (`hist/<connection>`, no D1 schema). `before` = epoch seconds: mail older than
 *  it is still to be read (newest first, going back); `day`/`used` = the UTC day's history messages so far; `done` = it reached the floor. */
export interface HistoryState {
  v: 1; before: number; day: string; used: number; done: boolean
  /** Failed-run strikes per message id for the slice in hand (cleared when the cursor moves past it); at HISTORY_MAX_STRIKES it is skipped. */
  strikes?: Record<string, number>
}
const HISTORY_SLICE_S = 7 * 86_400
/** Runs a history message may end (a Gmail 5xx, a model 400 and the like) before it is skipped and the pass moves on. */
export const HISTORY_MAX_STRIKES = 3
const HISTORY_MAX_STRIKE_ENTRIES = 50
/** Codes that mean this message (or a passing outage), not the whole connection: they strike the message; anything else ends the run as before. */
const HISTORY_STRIKE_CODES: ReadonlySet<string> = new Set(['api_rejected', 'api_unavailable', 'api_limited', 'max_tokens', 'rate_limited', 'server_error', 'network_error', 'run_failed'])

async function readHistoryState(kv: KVNamespace, connectionId: string): Promise<HistoryState | null> {
  try {
    const raw = await kv.get(historyKey(connectionId), 'text')
    if (!raw) return null
    const o = JSON.parse(raw) as Partial<HistoryState> | null
    if (!o || typeof o !== 'object' || typeof o.before !== 'number' || !Number.isFinite(o.before) || typeof o.day !== 'string') return null
    const strikes: Record<string, number> = {}
    if (o.strikes && typeof o.strikes === 'object') {
      for (const [k, n] of Object.entries(o.strikes).slice(0, HISTORY_MAX_STRIKE_ENTRIES)) if (typeof n === 'number' && n > 0) strikes[k] = n
    }
    return { v: 1, before: o.before, day: o.day, used: typeof o.used === 'number' && o.used >= 0 ? o.used : 0, done: o.done === true, ...(Object.keys(strikes).length ? { strikes } : {}) }
  } catch {
    return null
  }
}

/** The floor as epoch seconds, or null when the var is not a YYYY-MM-DD date (the pass then stays off). */
function historyFloorSec(v: string | undefined): number | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return null
  const t = Date.parse(`${v.trim()}T00:00:00.000Z`)
  return Number.isFinite(t) ? Math.floor(t / 1000) : null
}

/** Messages the history pass may handle this run: 0 when it is off, finished, or out of today's allowance. */
function historyAllowance(env: Env, kv: KVNamespace | undefined, state: HistoryState | null, now: Date): number {
  if (env.RECEIPTS_HISTORY !== '1' || !kv || historyFloorSec(env.RECEIPTS_HISTORY_FLOOR) === null || state?.done) return 0
  const used = state && state.day === now.toISOString().slice(0, 10) ? state.used : 0
  return Math.max(0, Math.min(Math.floor(intVar(env.RECEIPTS_HISTORY_PER_RUN, 40)), Math.floor(intVar(env.RECEIPTS_HISTORY_DAILY_CAP, 800)) - used))
}

/** The hints offered to the model: household categories only (business receipts are not extracted into business lines yet). */
export const CATEGORIES_SQL = `SELECT id FROM categories WHERE archived = 0 AND NOT (id GLOB 'sc-*' OR id GLOB 'bu-*') ORDER BY id`
/** The run is still open and its connection still active (a disconnect pauses or revokes the connection first). */
const RUN_ACTIVE_SQL = `SELECT 1 AS ok FROM receipt_sync_runs r JOIN email_connections c ON c.id = r.connection_id
WHERE r.id = ?1 AND r.connection_id = ?2 AND r.finished_at IS NULL AND c.status = 'active'`
const RUN_OPEN_SQL =`SELECT 1 AS ok FROM receipt_sync_runs WHERE id = ?1 AND connection_id = ?2 AND finished_at IS NULL`
/** Re-encrypted token: only the row still holding the ciphertext we read, still active. */
const REKEY_SQL = `UPDATE email_connections SET token_ct = ?3, token_iv = ?4, key_id = ?5, updated_at = ?6 WHERE id = ?1 AND token_ct = ?2 AND status = 'active'`

/** True when run `runId` exists for the connection and is still open (the /sync route checks this before answering 202). */
export async function runIsOpen(db: D1Database, runId: number, connectionId: string): Promise<boolean> {
  return (await db.prepare(RUN_OPEN_SQL).bind(runId, connectionId).first()) !== null
}

/** Run one connection into run row `runId` (or a new cron row). Never throws: the row is always closed with counts and one code. */
export async function runConnection(env: Env, connectionId: string, runId: number | null, trigger: 'cron' | 'manual', deps: RunDeps = {}): Promise<RunOutcome> {
  const clock = deps.now ?? (() => new Date())
  const db = env.BUDGET_DB
  const counts: S.RunCounts = { ...S.ZERO_COUNTS }
  let code: string | null = null
  let watermarkAt: string | null = null
  let id = runId
  try {
    if (id === null) {
      id = await S.createRunIfIdle(db, connectionId, trigger, clock())
      // Another run of this mailbox is still going: do nothing (no row, no result), so the two never spend at once.
      if (id === null) return { errorCode: 'run_busy', counts }
    }
    const r = await runInner(env, connectionId, id, counts, deps, clock, trigger)
    code = r.code
    watermarkAt = r.watermarkAt
  } catch {
    code = 'run_failed'
  }
  try {
    const at = clock()
    if (id !== null) await S.finishRun(db, id, counts, code, at)
    await S.recordConnectionResult(db, connectionId, { runAtIso: at.toISOString(), ok: code === null, watermarkAt, lastError: code })
    await S.pruneRuns(db, connectionId)
  } catch {
    code = code ?? 'run_failed'
  }
  log('run_done', { listed: counts.listed, fetched: counts.fetched, extracted: counts.extracted, skipped: counts.skipped, matched: counts.matched, auto_applied: counts.autoApplied }, code)
  return { errorCode: code, counts }
}

async function runInner(env: Env, connectionId: string, runId: number | null, counts: S.RunCounts, deps: RunDeps, clock: () => Date, trigger: 'cron' | 'manual' = 'cron'): Promise<{ code: string | null; watermarkAt: string | null }> {
  const db = env.BUDGET_DB
  const doFetch = deps.fetch ?? fetch
  const startedMs = clock().getTime()
  const conn = await S.loadConnection(db, connectionId)
  if (!conn || conn.status !== 'active' || !conn.tokenCt || !conn.tokenIv) return { code: 'not_active', watermarkAt: null }

  // The owner must still be on the Budget list (a removed person's mailbox stops syncing; no Gmail call).
  const allowed = await allowedEmails(env)
  if (allowed === null) return { code: 'secrets_missing', watermarkAt: null }
  if (!allowed.has(conn.ownerEmail)) {
    await S.setConnectionStatus(db, connectionId, 'paused', 'not_allowed', clock())
    return { code: 'not_allowed', watermarkAt: null }
  }

  const [clientId, clientSecret, keyCurrent, keyOld, apiKey] = await Promise.all([
    readSecret(env.RECEIPTS_GMAIL_CLIENT_ID), readSecret(env.RECEIPTS_GMAIL_CLIENT_SECRET), readSecret(env.RECEIPTS_TOKEN_KEY),
    readSecret(env.RECEIPTS_TOKEN_KEY_OLD), readSecret(env.RECEIPTS_ANTHROPIC_KEY),
  ])
  if (!clientId || !clientSecret || !keyCurrent || !apiKey) return { code: 'secrets_missing', watermarkAt: null }

  // Decrypt (AAD = connection id). A token that will not decrypt is a reconnect, never a retry loop.
  let refreshToken: string
  try {
    const enc = { token_ct: conn.tokenCt, token_iv: conn.tokenIv, key_id: conn.keyId ?? '' }
    const d = await decryptToken(enc, connectionId, { current: keyCurrent, old: keyOld })
    refreshToken = d.plaintext
    if (d.usedOldKey) {
      try {
        const n = await reencryptToken(refreshToken, connectionId, keyCurrent)
        await db.prepare(REKEY_SQL).bind(connectionId, conn.tokenCt, n.token_ct, n.token_iv, n.key_id, clock().toISOString()).run()
      } catch {
        // The next run tries again; the old key still works.
      }
    }
  } catch (e) {
    if (e instanceof TokenCryptoError && e.code === 'decrypt_failed') {
      await S.setConnectionStatus(db, connectionId, 'needs_reconnect', 'decrypt_failed', clock(), conn.tokenCt)
      return { code: 'decrypt_failed', watermarkAt: null }
    }
    return { code: 'key_invalid', watermarkAt: null }
  }

  const histKv = env.RECEIPT_IMAGES_KV
  const nowDate = clock()
  let histState = env.RECEIPTS_HISTORY === '1' && histKv ? await readHistoryState(histKv, connectionId) : null
  let histAllowance = historyAllowance(env, histKv, histState, nowDate)
  const maxPerRun = Math.max(0, Math.floor(intVar(env.RECEIPTS_MAX_PER_RUN, 60)))
  // The history pass has its own daily cap, so its calls are not charged against the live cap.
  const histToday = histState && histState.day === nowDate.toISOString().slice(0, 10) ? histState.used : 0
  const remaining = S.capRemaining(intVar(env.RECEIPTS_DAILY_CAP, 150), Math.max(0, (await S.modelCallsToday(db, connectionId, nowDate)) - histToday))
  let budget = Math.min(maxPerRun, remaining)
  if (budget === 0 && histAllowance === 0) return { code: 'daily_cap', watermarkAt: null }

  const gmail = createGmailClient({ clientId, clientSecret, refreshToken, fetch: doFetch })
  const model = env.RECEIPTS_MODEL?.trim() || 'claude-haiku-5-5'
  const categoryIds = (await db.prepare(CATEGORIES_SQL).all<{ id: string }>()).results.map((c) => c.id)
  const timeUp = (): boolean => deps.budgetMs !== undefined && clock().getTime() - startedMs >= deps.budgetMs
  let code: string | null = null
  let handledMs = 0 // internalDate of the message the last handle() stored (0 when it stored none)
  let wmMs = 0 // the watermark this run may move to (see the slice loop)

  /** Keep the sanitized original of a just-stored receipt (lightbox plan section 2). Retention counts from the email's own date
   *  (`emailDate`, the message's internalDate), so mail already past the retention gets no copy and history mail expires on its own
   *  schedule. Never throws and never changes the receipt. */
  const keepOriginal = async (receiptId: string, gmailMsgId: string, payload: GmailPart, emailDate: string): Promise<void> => {
    try {
      const createdAtIso = `${emailDate}T00:00:00.000Z` // the retention start (the argument keeps its old name)
      const outcome = await ingestOriginal(env, gmail, { connectionId, receiptId, gmailMsgId, createdAtIso, payload, canWrite: () => S.connectionIsActive(db, connectionId) }, clock().getTime())
      // One fixed event per stored copy (no ids), so a systematic "nothing readable" shows up in the logs instead of hiding behind the marker.
      if (outcome === 'stored' || outcome === 'marker' || outcome === 'nothing') log(`original_${outcome === 'nothing' ? 'none' : outcome}`)
    } catch {
      log('original_failed', {}, 'store_failed')
    }
  }

  /** Get, extract and store (or complete) one message. Returns a run-ending code, or null to go on.
   *  Every path claims the id in receipt_lookup_seen just before the model call, and a message already claimed is not sent again.
   *  `look` (the related-email lookup only) is filled in as the message goes through. */
  const handle = async (gmailId: string, retry: { id: string } | null, look?: LookIngest): Promise<string | null> => {
    // A disconnect (pause, revoke, purge) while this run is going ends it before the next message is read or paid for.
    if (runId !== null && !(await db.prepare(RUN_ACTIVE_SQL).bind(runId, connectionId).first())) return 'not_active'
    let msg
    try {
      msg = await gmail.getMessage(gmailId)
    } catch (e) {
      if (e instanceof GmailError && (e.code === 'needs_reconnect' || RETRY_NEXT_RUN.has(e.code))) throw e
      const failure = e instanceof GmailError ? e.code : 'client_error'
      // Lookup mode writes nothing: a pending stub would reach the retry list and send a message the lookup found (SF-A1).
      if (look) return null
      if (retry) await S.recordFailure(db, retry.id, failure, clock())
      else await S.insertReceipt(db, { connectionId, gmailMsgId: gmailId, emailDate: clock().toISOString().slice(0, 10), extracted: null, failureCode: failure }, clock())
      return null
    }
    counts.fetched++
    const emailDate = new Date(msg.internalDateMs).toISOString().slice(0, 10)
    const text = extractBodyText(msg.payload)
    let receipt: ExtractedReceipt | null = null
    if (text === '') {
      receipt = SKIPPED
    } else {
      // Claim BEFORE the paid call, on every path (live scan, history, retry, lookup; Mike 2026-12-04: a message goes to the model at
      // most once, ever). changes() = 0 means it was sent before (or an overlapping run is sending it now): make no call.
      const claim = await db.prepare(S.SEEN_CLAIM_SQL).bind(connectionId, gmailId, clock().toISOString()).run()
      if ((claim.meta?.changes ?? 0) === 0) {
        if (look) look.seenBefore = true
        // A stored row would stay pending forever (the retry list skips seen ids): close it with a clear code.
        if (retry) await S.markFinal(db, retry.id, 'already_sent', clock())
        return null
      }
      if (look) look.claimed = true
      const r = await extractReceipt({ text, emailDate, categoryIds }, { apiKey, model }, doFetch)
      if (r.usage) { counts.modelInTokens += r.usage.inputTokens; counts.modelOutTokens += r.usage.outputTokens }
      // Charge what the API reported; when the model may have read the message but no usage came back, charge the high fallback.
      if (look) look.usage = r.usage ?? (r.ok || !r.unread ? FALLBACK_USAGE : null)
      // Only a non-2xx answer gives the claim back: the model did not read the message and nothing is billed. A fetch throw, a body
      // timeout, max_tokens or bad JSON may all have been read (and billed), so those keep it.
      if (!r.ok && r.unread) {
        await db.prepare(S.SEEN_RELEASE_SQL).bind(connectionId, gmailId).run()
        if (look) look.released = true
      }
      if (!r.ok) {
        if (r.code === 'extract_invalid') {
          // Final on every path (SF-F1): the message was paid for once and its claim stays, so no retry list may pick the row up again;
          // a pending row would show "Being read" forever.
          if (retry) await S.markFinal(db, retry.id, 'extract_invalid', clock())
          else {
            const ins = await S.insertReceipt(db, { connectionId, gmailMsgId: gmailId, emailDate, extracted: null, failureCode: 'extract_invalid', senderDomain: senderDomain(msg.payload), final: true }, clock())
            if (look) look.stored = ins.inserted
          }
          return null
        }
        // A call that may have been billed but gave no answer (a fetch throw, a body timeout after a 2xx) keeps its claim, so no run will
        // send it again: store a final error row so the receipt shows as "Could not be read" (SF-F2). Lookup stores nothing (SF-A1).
        if (!r.unread && !look) {
          if (retry) await S.markFinal(db, retry.id, 'model_no_answer', clock())
          else await S.insertReceipt(db, { connectionId, gmailMsgId: gmailId, emailDate, extracted: null, failureCode: 'model_no_answer', senderDomain: senderDomain(msg.payload), final: true }, clock())
        }
        return r.reason ?? 'api_unavailable' // stop_run or auth_failed: no attempt used
      }
      receipt = r.receipt
    }
    const domain = senderDomain(msg.payload)
    const insertedAt = clock()
    let receiptId = retry?.id ?? ''
    let stored: boolean
    if (retry) {
      stored = await S.completeReceipt(db, retry.id, receipt, model, domain, insertedAt)
    } else {
      const ins = await S.insertReceipt(db, { connectionId, gmailMsgId: gmailId, emailDate, extracted: receipt, senderDomain: domain, model }, insertedAt)
      stored = ins.inserted
      receiptId = ins.id
    }
    if (look) {
      look.stored = stored
      look.amountHit = stored && receipt.status === 'ok' &&
        (Math.abs(receipt.totalCents ?? -1) === look.amountCents || receipt.charges.some((c) => Math.abs(c.amountCents) === look.amountCents))
    }
    if (stored) {
      if (receipt.status !== 'skipped' && conn.consentVersion >= COPY_CONSENT_VERSION) await keepOriginal(receiptId, gmailId, msg.payload, emailDate)
      if (receipt.status === 'skipped') counts.skipped++
      else counts.extracted++
      // Only a stored message counts as handled: one the insert guard dropped (a disconnect landed) must not move the watermark.
      handledMs = msg.internalDateMs
    }
    return null
  }

  /** The live scan's lower bound (watermark minus 2 days, or now minus the backfill on the first run): the history pass starts just below it. */
  const liveFloorSec = afterBound(S.watermarkMs(conn), clock().getTime(), intVar(env.RECEIPTS_BACKFILL_DAYS, 14))
  let queriesCache: Awaited<ReturnType<typeof S.loadReceiptQueries>> | null = null
  const getQueries = async () => (queriesCache ??= await S.loadReceiptQueries(db))

  /** The related-email lookup: after the history pass, for purchases waiting on review (lookup.ts). Cron runs only, consent v3+, flag on and
   *  every price/cap var valid; otherwise it makes no Gmail call. Every message it sends to the model goes through `handle`, which stores a
   *  receipts row for it (skipped, no_total and extract_invalid included): that row is what stops a message being sent twice.
   *  Logs counts and codes only. Returns a run-ending code or null. */
  let lookupTouched: string[] = []
  const lookupPass = async (): Promise<string | null> => {
    if (trigger !== 'cron' || env.RECEIPTS_LOOKUP !== '1' || conn.consentVersion < LOOKUP_MIN_CONSENT) return null
    const parsed = parseLookupConfig(env as unknown as Record<string, string | undefined>)
    if (!parsed.ok) { log('lookup_pass', {}, parsed.code); return null }
    const left = (deps.budgetMs ?? CRON_BUDGET_MS) - (clock().getTime() - startedMs)
    const deadlineMs = clock().getTime() + lookupBudgetMs(left)
    let stopCode: string | null = null
    const r = await runLookupPass({
      db,
      connection: { id: connectionId, consentVersion: conn.consentVersion },
      gmail,
      kv: env.RECEIPT_IMAGES_KV ?? null,
      now: clock,
      // A run-ending code from handle (api down, disconnect) ends the pass: the deadline collapses so no further row or message starts.
      get deadlineMs() { return stopCode ? 0 : deadlineMs },
      cfg: parsed.cfg,
      async ingest(gmailId: string, amountCents: number): Promise<IngestOutcome> {
        const look: LookIngest = { amountCents, claimed: false, seenBefore: false, released: false, usage: null, stored: false, amountHit: false }
        let c: string | null = null
        try {
          c = await handle(gmailId, null, look) // may throw GmailError (needs_reconnect, RETRY_NEXT_RUN codes) before the claim
        } catch (e) {
          // A throw AFTER the claim (the insert failed, say) happened after a paid call: the spend must still be recorded, so report it as billed.
          if (!look.claimed || look.released) throw e
          look.usage = look.usage ?? FALLBACK_USAGE
          c = 'ingest_error'
        }
        if (c === 'not_active' || c === 'auth_failed') stopCode = c
        const billed = look.claimed && !look.released
        return {
          modelCalled: billed, inTokens: billed ? (look.usage?.inputTokens ?? 0) : 0, outTokens: billed ? (look.usage?.outputTokens ?? 0) : 0,
          stored: look.stored, amountHit: look.amountHit, seenBefore: look.seenBefore, code: c,
        }
      },
    })
    lookupTouched = r.touchedTxnIds
    log('lookup_pass', { rows: r.rowsSearched, ingested: r.ingested, model_calls: r.modelCalls, touched: r.touchedTxnIds.length, fresh_served: r.freshServed ? 1 : 0 }, r.code ?? stopCode ?? r.stopped)
    return stopCode === 'not_active' || stopCode === 'auth_failed' ? stopCode : r.code === 'needs_reconnect' ? 'needs_reconnect' : null
  }

  /** The history pass: after the live scan, older mail newest first in date slices, from the cursor down to the floor. Same query, dedupe,
   *  parsing and consent gates as the live scan (it calls the same `handle`); its own per-run and daily caps; the live watermark is untouched.
   *  The cursor moves past a slice only when the slice was listed and handled completely. Logs counts only. Returns a run-ending code or null. */
  const historyPass = async (): Promise<string | null> => {
    const floor = historyFloorSec(env.RECEIPTS_HISTORY_FLOOR)
    if (!histKv || floor === null || histAllowance <= 0) return null
    const now = clock()
    const today = now.toISOString().slice(0, 10)
    const state: HistoryState = histState && !histState.done
      ? { ...histState, ...(histState.day === today ? {} : { day: today, used: 0 }) }
      : { v: 1, before: liveFloorSec, day: today, used: 0, done: false }
    const maxLists = deps.maxLists ?? MAX_LISTS_PER_RUN
    let len = HISTORY_SLICE_S
    let lists = 0
    let handled = 0
    let struck = 0
    let skipped = 0
    let hcode: string | null = null
    try {
      while (lists < maxLists && histAllowance > 0 && !timeUp()) {
        if (state.before <= floor) { state.done = true; break }
        const start = Math.max(floor, state.before - len)
        const listed = await gmail.listMessageIds(buildReceiptQuery(await getQueries(), start, state.before), { pageSize: 100, maxPages: 2 })
        lists++
        if (listed.more && len > MIN_SLICE_S) {
          len = Math.max(MIN_SLICE_S, Math.floor(len / 2))
          continue
        }
        counts.listed += listed.ids.length
        const { fresh } = await S.filterNewMessageIds(db, connectionId, listed.ids)
        let complete = true
        for (const gid of fresh) { // newest first, as Gmail lists
          if ((state.strikes?.[gid] ?? 0) >= HISTORY_MAX_STRIKES) continue // a poison message: skipped, the slice goes on without it
          if (histAllowance <= 0 || timeUp()) { complete = false; break }
          histAllowance--
          state.used++
          handled++
          let c: string | null
          try {
            c = await handle(gid, null)
          } catch (e) {
            if (e instanceof GmailError && e.code === 'needs_reconnect') throw e
            c = e instanceof GmailError ? e.code : 'run_failed'
          }
          if (!c) continue
          if (!HISTORY_STRIKE_CODES.has(c)) { hcode = c; complete = false; break } // not_active, auth_failed: the whole run ends
          // A per-message or passing failure: it is not the run's error (live scanning is fine). Strike the message and stop the pass for
          // this run with the cursor in place; at HISTORY_MAX_STRIKES the message is skipped on later runs.
          const strikes = (state.strikes ??= {})
          if (!(gid in strikes) && Object.keys(strikes).length >= HISTORY_MAX_STRIKE_ENTRIES) strikes[gid] = HISTORY_MAX_STRIKES
          else strikes[gid] = (strikes[gid] ?? 0) + 1
          struck++
          log('history_message_failed', { strikes: strikes[gid] }, c)
          if (strikes[gid] >= HISTORY_MAX_STRIKES) { skipped++; continue } // the last strike skips it now rather than a run later
          complete = false
          break
        }
        if (!complete) break
        delete state.strikes
        // A slice at the shortest length that still has more pages lost its oldest messages (listing is newest first, cut at 2 pages); one
        // hour with over 200 matching messages does not happen in a mailbox, so the cursor moves on rather than re-list the same 200.
        state.before = start
        if (state.before <= floor) { state.done = true; break }
        len = Math.min(HISTORY_SLICE_S, len * 2)
      }
    } finally {
      // Never leave a cursor behind for a connection that was disconnected meanwhile.
      try {
        if (await S.connectionIsActive(db, connectionId)) await histKv.put(historyKey(connectionId), JSON.stringify(state))
      } catch {
        // The next run re-lists from the old cursor; stored ids are skipped.
      }
      histState = state
      log('history_pass', { slices: lists, handled, struck, skipped, done: state.done ? 1 : 0 }, hcode)
    }
    return hcode
  }

  try {
    // One token refresh up front: a token-endpoint failure (invalid_client, bad answer) is a run code, never a charge
    // against a message's attempts.
    await gmail.refreshAccessToken()
    // Retries first (pending or error rows under the attempt limit), then new messages oldest first.
    const retries = await S.loadRetryReceipts(db, connectionId, budget)
    for (const rr of retries) {
      if (budget <= 0 || timeUp()) break
      budget--
      code = await handle(rr.gmailMsgId, { id: rr.id })
      if (code) break
    }
    if (!code && budget > 0 && !timeUp()) {
      // New messages in oldest-first time slices. Gmail lists newest first and a list is capped (2 pages), so a slice that
      // still has more pages is halved until it fits; the watermark moves to a slice's end only when that slice was listed
      // completely and every fresh message in it was handled, otherwise only to the newest message handled (a prefix).
      const queries = await getQueries()
      const nowMs = clock().getTime()
      const nowSec = Math.floor(nowMs / 1000)
      let cursor = liveFloorSec
      let len = SLICE_S
      const maxLists = deps.maxLists ?? MAX_LISTS_PER_RUN
      for (let lists = 0; lists < maxLists && cursor <= nowSec && budget > 0 && !timeUp();) {
        const end = cursor + len
        const open = end > nowSec // the last slice has no upper bound
        const listed = await gmail.listMessageIds(buildReceiptQuery(queries, cursor, open ? undefined : end), { pageSize: 100, maxPages: 2 })
        lists++
        if (listed.more && len > MIN_SLICE_S) {
          len = Math.max(MIN_SLICE_S, Math.floor(len / 2))
          continue
        }
        counts.listed += listed.ids.length
        const { fresh } = await S.filterNewMessageIds(db, connectionId, listed.ids)
        let complete = true
        let sliceNewest = 0
        for (const gid of fresh.reverse()) {
          if (budget <= 0 || timeUp()) {
            complete = false
            break
          }
          budget--
          handledMs = 0
          code = await handle(gid, null)
          sliceNewest = Math.max(sliceNewest, handledMs)
          if (code) {
            complete = false
            break
          }
        }
        // A slice already at the shortest length that still has more pages was listed newest first and cut: its oldest
        // messages were never seen, so it is not complete and the watermark stays at the newest message handled.
        if (!complete || listed.more) {
          wmMs = Math.max(wmMs, sliceNewest)
          break
        }
        wmMs = Math.max(wmMs, open ? sliceNewest : end * 1000)
        if (open) break
        cursor = end - 1 // one second of overlap; stored ids are skipped
        len = Math.min(SLICE_S, len * 2) // a slice that fit says the mail is thinner here: grow back toward a week
      }
    }
    if (!code && histAllowance > 0 && !timeUp()) code = await historyPass()
    if (!code && !timeUp()) code = await lookupPass()
  } catch (e) {
    if (e instanceof GmailError) {
      code = e.code
      if (e.code === 'needs_reconnect') await S.setConnectionStatus(db, connectionId, 'needs_reconnect', 'needs_reconnect', clock(), conn.tokenCt)
    } else {
      code = 'run_failed'
    }
  }

  // Re-match open receipts, mark stale, then auto-apply (off unless RECEIPTS_AUTO_APPLY is "1"). Runs after a stop too,
  // but not after a disconnect (not_active): nothing is suggested or applied for a person who has left.
  if (code !== 'needs_reconnect' && code !== 'not_active') {
    try {
      await rematch(env, { kind: 'connection', connectionId }, clock(), counts)
    } catch {
      code = code ?? 'match_failed'
    }
    // Settle the rows the lookup touched now that their receipts are matched (the post-loop settle in index.ts only covers its own tier window).
    if (lookupTouched.length > 0 && reviewAutoApplyEnabled(env.RECEIPTS_REVIEW_AUTO_APPLY)) {
      try {
        await resolveReviewMatches(env, clock(), { txnIds: lookupTouched })
      } catch {
        log('settle_failed')
      }
    }
    // Only now (a match exists) may a lookup row become `found`: an applied match, or a suggested one scoring 90 or more. Never the lookup itself.
    if (lookupTouched.length > 0) {
      try {
        await markFound(db, connectionId, lookupTouched, clock())
      } catch {
        log('lookup_found_failed')
      }
    }
  }
  return { code, watermarkAt: wmMs > 0 ? new Date(wmMs).toISOString() : null }
}


/**
 * Re-match one scope's open receipts (an email connection's, or one person's uploads), mark stale, then auto-apply.
 * Auto-apply only ever runs for an email connection and only when RECEIPTS_AUTO_APPLY is "1": an upload is
 * never auto-applied (the SQL also holds source = 'email'). Fills `counts` as it goes when given.
 */
export async function rematch(env: Env, scope: S.ReceiptScope, now: Date, counts?: S.RunCounts, opts: { suggestOnly?: boolean } = {}): Promise<{ suggested: number; autoApplied: number }> {
  const db = env.BUDGET_DB
  // suggestOnly (the bare re-match paths: /rematch, a needs_reconnect connection) turns auto-apply off whatever RECEIPTS_AUTO_APPLY says.
  const enabled = scope.kind === 'connection' && !opts.suggestOnly && S.autoApplyEnabled(env.RECEIPTS_AUTO_APPLY)
  const minScore = intVar(env.RECEIPTS_AUTO_MIN_SCORE, 90)
  const open = await S.loadOpenReceipts(db, scope, now)
  const { rows, takenTxnIds } = await S.loadCandidateRows(db, open)
  const appliedSiblings = await S.loadAppliedSiblings(db, scope, open)
  const results = matchReceipts(open, rows, { autoApply: enabled, autoMinScore: minScore }, { takenTxnIds, appliedSiblings })
  const written = await S.writeMatchResults(db, results, now)
  if (counts) counts.matched = written.suggested
  await S.markStale(db, scope, now)
  const autoApplied = await S.autoApplyMatches(db, written.proposals, now, { enabled, minScore })
  if (counts) counts.autoApplied = autoApplied
  return { suggested: written.suggested, autoApplied }
}

export interface RematchAllResult { suggested: number; scopes: number; failed: number }

/**
 * Re-match without a Gmail read, suggestions only (never auto-applied). Connections in `statuses` whose owner is on the allowlist, and
 * with no open run (the running job re-matches its own connection at its end, so this scope is skipped, never raced); with
 * `uploads`, every allowlisted uploader's open uploads too. One query lists the connections, one lists the uploaders; each scope then
 * costs what `rematch` costs. Returns null when the allowlist is unavailable. A scope that fails is counted and the rest go on.
 * Overlap with a run that starts a moment after the listing is harmless: the writes are idempotent upserts guarded by status, and
 * this path writes no category and applies nothing.
 */
export async function rematchScopes(env: Env, statuses: readonly string[], uploads: boolean, now: Date): Promise<RematchAllResult | null> {
  const db = env.BUDGET_DB
  const allowed = await allowedEmails(env)
  if (allowed === null) return null
  const out: RematchAllResult = { suggested: 0, scopes: 0, failed: 0 }
  const scopes: S.ReceiptScope[] = (await S.loadRematchConnections(db, statuses, now))
    .filter((c) => allowed.has(c.ownerEmail.trim().toLowerCase())).map((c) => ({ kind: 'connection', connectionId: c.id }))
  if (uploads) for (const email of await S.loadOpenUploaders(db)) if (allowed.has(email)) scopes.push({ kind: 'upload', email })
  for (const scope of scopes) {
    try {
      out.suggested += (await rematch(env, scope, now, undefined, { suggestOnly: true })).suggested
      out.scopes++
    } catch {
      out.failed++
    }
  }
  return out
}

// ---------- photo uploads ----------

export type UploadReadOutcome = 'read' | 'failed' | 'stop'
export interface UploadReadResult { outcome: UploadReadOutcome; code: string | null }

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/**
 * Read one stored upload with the model and fill its row. A model answer that does not validate, or an image that is gone,
 * costs one attempt (3 and the row is 'error'). An API stop (limit, outage, rejected, bad key) costs nothing and ends the
 * caller's loop: the next run tries again. Never throws on a model or store failure.
 */
export async function readUpload(env: Env, row: S.UploadRow, ctx: { apiKey: string; categoryIds: readonly string[]; fetch: typeof fetch; now: () => Date }): Promise<UploadReadResult> {
  const db = env.BUDGET_DB
  const store = selectImageStore(env)
  if (!store) return { outcome: 'stop', code: 'store_missing' }
  let bytes: Uint8Array | null = null
  if (row.imageKey) {
    try { bytes = await store.get(row.imageKey) } catch { return { outcome: 'stop', code: 'store_failed' } }
  }
  if (!bytes) {
    await S.recordFailure(db, row.id, 'image_missing', ctx.now())
    return { outcome: 'failed', code: 'image_missing' }
  }
  const model = env.RECEIPTS_MODEL?.trim() || 'claude-haiku-5-5'
  const r = await extractReceiptImage({ jpegB64: toBase64(bytes), uploadDate: row.emailDate, categoryIds: ctx.categoryIds }, { apiKey: ctx.apiKey, model }, ctx.fetch)
  if (!r.ok) {
    if (r.code === 'extract_invalid') {
      const code = r.reason === 'max_tokens' ? 'max_tokens' : 'extract_invalid'
      await S.recordFailure(db, row.id, code, ctx.now())
      return { outcome: 'failed', code }
    }
    // A 400 on an image is likely this image (the sanitizer checks structure, not decodability): it costs an attempt so the row
    // ends as could-not-read and the queue moves on. The pass still stops, so a global fault (a bad model name) ends it too.
    if (r.reason === 'api_rejected') await S.recordFailure(db, row.id, 'api_rejected', ctx.now())
    return { outcome: 'stop', code: r.reason ?? 'api_unavailable' }
  }
  await S.completeReceipt(db, row.id, r.receipt, r.model, null, ctx.now())
  return { outcome: 'read', code: null }
}

export interface UploadRunResult { read: number; failed: number; matched: number; code: string | null }

/** Most uploads one cron pass retries (a retry is one model call; attempts are capped at 3 per row). */
const UPLOAD_RETRY_BATCH = 10

/**
 * Cron retry of uploads that are pending or errored (under 3 attempts), then a re-match for each person whose upload was read.
 * Never auto-applies. Uploaders no longer on the allowlist are left alone. Never throws.
 */
export async function runUploads(env: Env, deps: RunDeps = {}): Promise<UploadRunResult> {
  const clock = deps.now ?? (() => new Date())
  const db = env.BUDGET_DB
  const out: UploadRunResult = { read: 0, failed: 0, matched: 0, code: null }
  try {
    if (!selectImageStore(env)) return out // uploads are not set up: nothing stored, nothing to retry
    const [apiKey, allowed] = await Promise.all([readSecret(env.RECEIPTS_ANTHROPIC_KEY), allowedEmails(env)])
    if (allowed === null) { out.code = 'secrets_missing'; return out }
    const rows = await S.loadUploadRetries(db, Math.min(UPLOAD_RETRY_BATCH, Math.max(1, Math.floor(intVar(env.RECEIPTS_MAX_PER_RUN, 60)))))
    if (rows.length > 0 && !apiKey) out.code = 'secrets_missing'
    if (apiKey && rows.length > 0) {
      const categoryIds = (await db.prepare(CATEGORIES_SQL).all<{ id: string }>()).results.map((c) => c.id)
      const startedMs = clock().getTime()
      for (const row of rows) {
        if (deps.budgetMs !== undefined && clock().getTime() - startedMs >= deps.budgetMs) break
        if (!allowed.has(row.uploaderEmail)) continue
        const r = await readUpload(env, row, { apiKey, categoryIds, fetch: deps.fetch ?? fetch, now: clock })
        if (r.outcome === 'stop') { out.code = r.code; break }
        if (r.outcome === 'read') out.read++
        else out.failed++
      }
    }
    // Re-match every person's open uploads, read now or earlier: a bank row that posts days after the photo is still
    // suggested, and the stale sweep covers uploads too. The set read is idx_rcpt_up_open (open uploads only).
    for (const email of await S.loadOpenUploaders(db)) {
      if (!allowed.has(email)) continue
      try { out.matched += (await rematch(env, { kind: 'upload', email }, clock())).suggested } catch { out.code = out.code ?? 'match_failed' }
    }
  } catch {
    out.code = out.code ?? 'run_failed'
  }
  log('uploads_done', { read: out.read, failed: out.failed, matched: out.matched }, out.code)
  return out
}

/** Most images one sweep deletes; the rest go in the next day's sweep. */
const SWEEP_BATCH = 50

/**
 * Daily retention: delete stored images older than RECEIPTS_IMAGE_KEEP_DAYS and clear the row's image_key. The row, its facts,
 * its matches and its hash stay. An image whose delete failed keeps its key and is tried again next time. Never throws.
 */
export async function sweepImages(env: Env, deps: RunDeps = {}): Promise<{ swept: number; code: string | null }> {
  const clock = deps.now ?? (() => new Date())
  let swept = 0
  let code: string | null = null
  try {
    const store = selectImageStore(env)
    if (!store) return { swept, code }
    const now = clock()
    const cutoff = new Date(now.getTime() - keepDays(env.RECEIPTS_IMAGE_KEEP_DAYS) * 86_400_000)
    const allowed = await allowedEmails(env)
    if (allowed === null) return { swept, code: 'secrets_missing' }
    const expired: S.ExpiredImage[] = []
    for (const email of allowed) {
      if (expired.length >= SWEEP_BATCH) break
      expired.push(...(await S.loadExpiredImages(env.BUDGET_DB, email, cutoff, SWEEP_BATCH - expired.length)))
    }
    for (const img of expired) {
      try {
        await store.delete(img.imageKey)
        await S.clearImageKey(env.BUDGET_DB, img.id, now)
        swept++
      } catch {
        code = 'sweep_partial'
      }
    }
  } catch {
    code = 'sweep_failed'
  }
  log('image_sweep', { swept }, code)
  return { swept, code }
}
