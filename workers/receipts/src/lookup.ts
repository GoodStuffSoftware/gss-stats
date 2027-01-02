// The lookup pass: for Needs-review rows with no receipt yet, search the mailbox for a related email (stage 3a-2).
// Email content is data only: nothing in a message chooses a tool, an action or a query. The query is built from the bank row.
// Rules (Mike 2026-12-04): only rows still unfilled; a message id reaches the model at most once, ever (the receipts table is the
// looked-at record); every message looked at is within +-3 days of the row's posted date (hard filter on metadata, before any
// full fetch, model call, match or score). Spend is capped from D1 (receipt_lookup_spend), per day, with a fresh-row reserve.
import { GmailError, authPass, buildLookupQuery, inLookupWindow, type GmailMessageMeta, type ListResult } from './gmail'
import type { ExtractUsage } from './extract'
import { SETTLE_REASON_SQL } from './settle'
import { filterNewMessageIds } from './store'
import { log } from './log'

/** Consent version that covers the lookup (D2). */
export const LOOKUP_MIN_CONSENT = 3
/** Tries per row (plan K = 3). */
export const LOOKUP_MAX_TRIES = 3
/** Messages ingested per row per try. */
export const LOOKUP_MSGS_PER_ROW = 3
const FRESH_DAYS = 3
const BACKLOG_DAYS = 365
const DAY_MS = 86_400_000

/** N4: the pass's own wall budget, given the time left in the cron run. */
export const lookupBudgetMs = (leftMs: number): number => Math.min(leftMs - 60_000, 180_000)

export interface LookupConfig {
  enabled: boolean
  dailyUsd: number
  dailyCap: number
  freshReserve: number
  rowsPerRun: number
  msgsPerRun: number
  usdPerMtokIn: number
  usdPerMtokOut: number
}

type Vars = Record<string, string | undefined>
const num = (v: string | undefined, d: number): number => (v === undefined || v.trim() === '' ? d : Number(v))
const posInt = (v: string | undefined, d: number): number => {
  const n = num(v, d)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : d
}

/** S6: a missing, non-finite or <= 0 price (or daily USD cap) is "cap reached": the pass is skipped with `lookup_price_unset`. */
export function parseLookupConfig(env: Vars): { ok: true; cfg: LookupConfig } | { ok: false; code: 'lookup_price_unset' } {
  const enabled = env.RECEIPTS_LOOKUP === '1'
  if (!enabled) return { ok: true, cfg: { enabled, dailyUsd: 0, dailyCap: 0, freshReserve: 0, rowsPerRun: 0, msgsPerRun: 0, usdPerMtokIn: 0, usdPerMtokOut: 0 } }
  const priceIn = num(env.LOOKUP_USD_PER_MTOK_IN, NaN)
  const priceOut = num(env.LOOKUP_USD_PER_MTOK_OUT, NaN)
  const dailyUsd = num(env.LOOKUP_DAILY_USD, NaN)
  const dailyCap = num(env.LOOKUP_DAILY_CAP, 120)
  const ok = [priceIn, priceOut, dailyUsd, dailyCap].every((n) => Number.isFinite(n) && n > 0)
  if (!ok) return { ok: false, code: 'lookup_price_unset' }
  return {
    ok: true,
    cfg: {
      enabled, dailyUsd, dailyCap: Math.floor(dailyCap), freshReserve: posInt(env.LOOKUP_FRESH_RESERVE, 30),
      rowsPerRun: posInt(env.LOOKUP_ROWS_PER_RUN, 30), msgsPerRun: posInt(env.LOOKUP_MSGS_PER_RUN, 45), usdPerMtokIn: priceIn, usdPerMtokOut: priceOut,
    },
  }
}

/** Filled in by run.ts `handle` as one message goes through in lookup mode (the claim, the usage to charge, what was stored). */
export interface LookIngest {
  /** abs of the lookup row's amount. */
  amountCents: number
  /** The seen row was written by this call. */
  claimed: boolean
  /** The claim found the id already seen: no model call was made. */
  seenBefore: boolean
  /** The claim was given back (the API refused before reading). */
  released: boolean
  /** Tokens to charge: real usage, or FALLBACK_USAGE. */
  usage: ExtractUsage | null
  /** A receipts row now exists for the id. */
  stored: boolean
  /** The stored receipt's total or one of its charges equals amountCents. */
  amountHit: boolean
}

/** What one ingest (run.ts `handle` in lookup mode) reports back. `modelCalled` = the claim was written and not given back, so the message
 *  was billed (inTokens/outTokens are the real usage or FALLBACK_USAGE); `seenBefore` = the id was already claimed, no call was made. */
export interface IngestOutcome {
  modelCalled: boolean
  inTokens: number
  outTokens: number
  /** A receipts row now exists for the id. */
  stored: boolean
  /** The stored receipt's total or one of its charges equals the row's amount. */
  amountHit: boolean
  seenBefore: boolean
  /** A run-ending code from handle (not_active, auth_failed, api_limited, api_unavailable, api_rejected), else null. */
  code: string | null
}

export interface LookupContext {
  db: D1Database
  connection: { id: string; consentVersion: number }
  gmail: { listMessageIds(q: string, o?: { pageSize?: number; maxPages?: number }): Promise<ListResult>; getMessageMeta(id: string): Promise<GmailMessageMeta> }
  /** Fetch, extract (one model call) and store one message. `run.ts` wraps `handle()` in lookup mode, which claims the id first. */
  ingest(gmailId: string, amountCents: number): Promise<IngestOutcome>
  now(): Date
  /** KV for the backlog marker (`look/<connection>`); null = no binding, so the backlog tier never runs. */
  kv: KVNamespace | null
  /** Epoch ms after which no new row or message starts. */
  deadlineMs: number
  cfg: LookupConfig
}

export interface LookupResult {
  /** Why the pass did not run or stopped for an error; null when it ran. */
  code: 'lookup_off' | 'consent' | 'lookup_price_unset' | 'needs_reconnect' | null
  stopped: 'done' | 'deadline' | 'cap' | 'msgs' | 'needs_reconnect' | 'gmail_error' | 'api_error' | 'run_end' | null
  rowsSearched: number
  ingested: number
  modelCalls: number
  touchedTxnIds: string[]
  /** True when every due fresh row (possibly none) was served or capped: the caller then writes the heartbeat (done here too). */
  freshServed: boolean
}

export interface DiscoveredRow { id: string; postedDate: string; amountCents: number; merchantName: string | null; tries: number; tier: 'fresh' | 'backlog' }

/** ?1 connection, ?2 since date, ?3 before date (exclusive; '9999' for none), ?4 now ISO, ?5 limit. */
export const DISCOVER_SQL = `SELECT t.id AS id, t.posted_date AS posted_date, t.amount_cents AS amount_cents, t.merchant_name AS merchant_name, coalesce(l.tries, 0) AS tries
FROM transactions t INDEXED BY idx_txn_review
LEFT JOIN txn_email_lookups l ON l.txn_id = t.id AND l.connection_id = ?1
WHERE t.needs_review = 1 AND t.posted_date >= ?2 AND t.posted_date < ?3
  AND t.kind IN ('spend','fee','refund') AND t.kind_source <> 'manual' AND t.category_source <> 'manual'
  AND ${SETTLE_REASON_SQL}
  AND NOT EXISTS (SELECT 1 FROM receipt_matches m WHERE m.txn_id = t.id AND m.status IN ('suggested','applied'))
  AND NOT EXISTS (SELECT 1 FROM receipt_review_applies u WHERE u.txn_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM txn_email_lookups o WHERE o.txn_id = t.id AND o.state = 'closed')
  AND (l.txn_id IS NULL OR (l.state IN ('pending','found') AND l.next_at <= ?4 AND l.tries < ${LOOKUP_MAX_TRIES}))
ORDER BY t.posted_date DESC LIMIT ?5`

/** Claim (before any Gmail call): tries + 1, next try per the schedule, and the day's rows_searched. ?1 txn ?2 conn ?3 now ?4 next ?5 day ?6 tier. */
export const CLAIM_SQL = `INSERT INTO txn_email_lookups (txn_id, connection_id, state, tries, strikes, next_at, created_at, updated_at)
VALUES (?1, ?2, 'pending', 1, 0, ?4, ?3, ?3)
ON CONFLICT(txn_id, connection_id) DO UPDATE SET tries = tries + 1, next_at = ?4, updated_at = ?3`
export const SPEND_ROW_SQL = `INSERT INTO receipt_lookup_spend (day, connection_id, tier, rows_searched, model_calls, in_tokens, out_tokens, usd_micros, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
ON CONFLICT(day, connection_id, tier) DO UPDATE SET rows_searched = rows_searched + excluded.rows_searched, model_calls = model_calls + excluded.model_calls,
  in_tokens = in_tokens + excluded.in_tokens, out_tokens = out_tokens + excluded.out_tokens, usd_micros = usd_micros + excluded.usd_micros, updated_at = excluded.updated_at`
export const SPEND_READ_SQL = `SELECT coalesce(sum(usd_micros), 0) AS usd, coalesce(sum(CASE WHEN connection_id = ?2 THEN model_calls END), 0) AS calls FROM receipt_lookup_spend WHERE day = ?1`
const COUNTERS_SQL = `UPDATE txn_email_lookups SET ingested = ingested + ?7, model_calls = model_calls + ?3, in_tokens = in_tokens + ?4, out_tokens = out_tokens + ?5, updated_at = ?6
WHERE txn_id = ?1 AND connection_id = ?2`
const FINISH_SQL = `UPDATE txn_email_lookups SET state = ?3, listed = listed + ?4, last_code = ?5, strikes = ?6, tries = ?7, first_done_at = coalesce(first_done_at, ?8), updated_at = ?8, next_at = ?9
WHERE txn_id = ?1 AND connection_id = ?2`
const CAPPED_SQL = `INSERT INTO txn_email_lookups (txn_id, connection_id, state, tries, strikes, next_at, first_done_at, last_code, created_at, updated_at)
VALUES (?1, ?2, 'pending', 0, 0, ?3, ?3, 'capped', ?3, ?3)
ON CONFLICT(txn_id, connection_id) DO UPDATE SET first_done_at = coalesce(first_done_at, ?3), last_code = 'capped', updated_at = ?3`
/** Setting `found` (after rematch, run.ts): only for a row whose match is applied, or suggested and Strong (score >= 90 = AUTO_MIN_SCORE).
 *  The lookup pass itself never sets it. ?1 connection ?2 JSON txn ids ?3 now ISO. */
export const FOUND_SQL = `UPDATE txn_email_lookups SET state = 'found', updated_at = ?3
WHERE connection_id = ?1 AND txn_id IN (SELECT value FROM json_each(?2)) AND state IN ('pending','none','ambiguous')
  AND EXISTS (SELECT 1 FROM receipt_matches m WHERE m.txn_id = txn_email_lookups.txn_id
              AND (m.status = 'applied' OR (m.status = 'suggested' AND m.score >= 90)))`
export async function markFound(db: D1Database, connectionId: string, txnIds: readonly string[], now: Date): Promise<number> {
  if (txnIds.length === 0) return 0
  const r = await db.prepare(FOUND_SQL).bind(connectionId, JSON.stringify(txnIds), now.toISOString()).run()
  return r.meta?.changes ?? 0
}
/** N-B2: a given-back row is due again at the next mail run (24 hours away): its next_at only has to be past by then, so this short gap never skips one. */
const GIVE_BACK_MS = 50 * 60_000
const API_FAIL_STOP = 3
const BEAT_SQL = `INSERT INTO receipt_lookup_beat (id, beat_at) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET beat_at = excluded.beat_at`

const isoDay = (d: Date): string => d.toISOString().slice(0, 10)
const daysAgo = (d: Date, n: number): string => isoDay(new Date(d.getTime() - n * DAY_MS))
const TRANSIENT = new Set(['rate_limited', 'server_error', 'network_error'])
const API_CODES = new Set(['api_limited', 'api_unavailable', 'api_rejected'])
const codeOf = (e: unknown): string => (e instanceof GmailError ? e.code : 'ingest_error')

/** Next try per the plan: try 2 one day after the first, try 3 three days after the first (approximated: 1 day, then 2 more).
 *  Due at 00:00 UTC of that day: mail is read once a day, so a time of day would slip a day when the next read starts a few seconds earlier. */
function nextAt(now: Date, triesAfterClaim: number): string {
  const days = triesAfterClaim === 2 ? 2 : 1
  return `${isoDay(new Date(now.getTime() + days * DAY_MS))}T00:00:00.000Z`
}

/** The backlog tier's marker, one KV value per connection: the backlog (365 days) runs at most once per UTC day, plus again while `more`. */
export const LOOK_KV_PREFIX = 'look/'
export interface LookState { v: 1; day: string; more: boolean }
export async function readLookState(kv: KVNamespace, connId: string): Promise<LookState | null> {
  const raw = await kv.get(LOOK_KV_PREFIX + connId, 'text') // a KV failure propagates: the caller skips the backlog rather than scan on every tick
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Partial<LookState> | null
    if (!o || typeof o !== 'object' || typeof o.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.day)) return null
    return { v: 1, day: o.day, more: o.more === true }
  } catch {
    return null
  }
}
export async function writeLookState(kv: KVNamespace, connId: string, state: LookState): Promise<void> {
  await kv.put(LOOK_KV_PREFIX + connId, JSON.stringify(state))
}

interface Discovered { rows: DiscoveredRow[]; backlogRan: boolean; backlogLimit: number; noKv: boolean }

export async function discoverDue(ctx: LookupContext, limit: number): Promise<DiscoveredRow[]> {
  return (await discoverTiers(ctx, limit)).rows
}

async function discoverTiers(ctx: LookupContext, limit: number): Promise<Discovered> {
  const now = ctx.now()
  const nowIso = now.toISOString()
  const freshSince = daysAgo(now, FRESH_DAYS)
  const map = (tier: DiscoveredRow['tier']) => (r: Record<string, unknown>): DiscoveredRow => ({
    id: String(r.id), postedDate: String(r.posted_date), amountCents: Number(r.amount_cents), merchantName: r.merchant_name === null ? null : String(r.merchant_name), tries: Number(r.tries), tier,
  })
  const q = (since: string, before: string, n: number) => ctx.db.prepare(DISCOVER_SQL).bind(ctx.connection.id, since, before, nowIso, n).all<Record<string, unknown>>()
  const fresh = (await q(freshSince, '9999-12-31', limit)).results.map(map('fresh'))
  const none = { backlogRan: false, backlogLimit: 0, noKv: false }
  if (fresh.length >= limit) return { rows: fresh, ...none }
  if (ctx.kv === null) return { rows: fresh, ...none, noKv: true }
  if (now.getTime() >= ctx.deadlineMs) return { rows: fresh, ...none } // N-B1: no time for the backlog, so no scan and no marker
  let run = false
  try {
    const st = await readLookState(ctx.kv, ctx.connection.id)
    run = st === null || st.day !== isoDay(now) || st.more
  } catch {
    run = false
    log('lookup_backlog', {}, 'lookup_kv_read') // N-B4: say so; the backlog waits for a readable marker
  }
  if (!run) return { rows: fresh, ...none }
  const backlogLimit = limit - fresh.length
  const backlog = (await q(daysAgo(now, BACKLOG_DAYS), freshSince, backlogLimit)).results.map(map('backlog'))
  return { rows: [...fresh, ...backlog], backlogRan: true, backlogLimit, noKv: false }
}

export async function runLookupPass(ctx: LookupContext): Promise<LookupResult> {
  const out: LookupResult = { code: null, stopped: null, rowsSearched: 0, ingested: 0, modelCalls: 0, touchedTxnIds: [], freshServed: false }
  const { cfg, db, gmail } = ctx
  if (!cfg.enabled) return { ...out, code: 'lookup_off' }
  if (ctx.connection.consentVersion < LOOKUP_MIN_CONSENT) return { ...out, code: 'consent' }
  const prices = [cfg.usdPerMtokIn, cfg.usdPerMtokOut, cfg.dailyUsd, cfg.dailyCap]
  if (!prices.every((n) => Number.isFinite(n) && n > 0)) return { ...out, code: 'lookup_price_unset' }

  const connId = ctx.connection.id
  const timeUp = (): boolean => ctx.now().getTime() >= ctx.deadlineMs
  const usdCapMicros = cfg.dailyUsd * 1e6
  const reserveFrac = Math.min(1, cfg.freshReserve / cfg.dailyCap)

  /** B5: today's spend from D1. Backlog stops early by the fresh reserve (calls and the same share of USD). */
  const capped = async (tier: 'fresh' | 'backlog'): Promise<boolean> => {
    const r = await db.prepare(SPEND_READ_SQL).bind(isoDay(ctx.now()), connId).first<{ usd: number; calls: number }>()
    const usd = Number(r?.usd ?? 0)
    const calls = Number(r?.calls ?? 0)
    const callLimit = tier === 'fresh' ? cfg.dailyCap : cfg.dailyCap - cfg.freshReserve
    const usdLimit = tier === 'fresh' ? usdCapMicros : usdCapMicros * (1 - reserveFrac)
    return calls >= callLimit || usd >= usdLimit
  }

  const found = await discoverTiers(ctx, cfg.rowsPerRun)
  const rows = found.rows
  if (found.noKv) log('lookup_backlog', {}, 'lookup_no_kv')
  const freshDue = rows.filter((r) => r.tier === 'fresh').length
  let freshDone = 0
  let msgsLeft = cfg.msgsPerRun
  let stop: LookupResult['stopped'] = null
  let apiFails = 0
  let backlogClaimed = 0
  const deferred: { id: string; prev: number; tries: number; now: Date; spent: boolean }[] = []

  for (const row of rows) {
    if (stop) break
    if (timeUp()) { stop = 'deadline'; break }
    if (msgsLeft <= 0) { stop = 'msgs'; break }
    if (await capped(row.tier)) {
      if (row.tier === 'fresh') {
        // S7: a capped fresh row releases the hold (first_done_at) and says why.
        await db.prepare(CAPPED_SQL).bind(row.id, connId, ctx.now().toISOString()).run()
        freshDone += 1
        out.touchedTxnIds.push(row.id)
        continue
      }
      stop = 'cap'
      break
    }

    // Claim first: a run that dies after this point does not pay twice.
    const now = ctx.now()
    const tries = row.tries + 1
    await db.batch([
      db.prepare(CLAIM_SQL).bind(row.id, connId, now.toISOString(), nextAt(now, tries)),
      db.prepare(SPEND_ROW_SQL).bind(isoDay(now), connId, row.tier, 1, 0, 0, 0, 0, now.toISOString()),
    ])
    out.rowsSearched += 1
    out.touchedTxnIds.push(row.id)

    let listed = 0
    let ingested = 0
    let code: string | null = null
    let transient = false
    let rowCapped = false
    let interrupted = false
    let amountHit = false
    let reconnect = false
    let apiRow = false // an API refusal: strike deferred to the end of the pass (SF-B2)
    let endRow = false // not_active / auth_failed: account-wide, never a strike
    try {
      const q = buildLookupQuery({ amount: row.amountCents / 100, merchant: row.merchantName, postedDate: row.postedDate })
      if (q === null) code = 'no_query'
      else {
        const list = await gmail.listMessageIds(q, { pageSize: 10, maxPages: 1 })
        const { fresh } = await filterNewMessageIds(db, connId, list.ids)
        listed = list.ids.length
        const abs = Math.abs(row.amountCents)
        {
          for (let i = 0; i < fresh.length; i++) {
            const id = fresh[i]
            if (ingested >= LOOKUP_MSGS_PER_ROW || msgsLeft <= 0 || timeUp()) { interrupted = true; break }
            try {
              const meta = await gmail.getMessageMeta(id)
              if (!inLookupWindow(meta.internalDate, row.postedDate)) { code = code ?? 'outside_window'; continue }
              if (!authPass(meta)) { code = 'unauthenticated'; continue } // S5: stores nothing, is not "looked at"
            } catch (e) {
              if (e instanceof GmailError && e.code === 'needs_reconnect') throw e
              const c = codeOf(e)
              if (TRANSIENT.has(c)) { transient = true; code = c; stop = stop ?? 'gmail_error'; break }
              code = code ?? c // not_found, bad_response, client_error: this message only (SF4)
              continue
            }
            if (await capped(row.tier)) { rowCapped = true; break }
            msgsLeft -= 1
            let o: IngestOutcome
            try {
              o = await ctx.ingest(id, abs)
            } catch (e) {
              if (e instanceof GmailError && e.code === 'needs_reconnect') throw e
              const c = codeOf(e)
              if (TRANSIENT.has(c)) { transient = true; code = c; stop = stop ?? 'gmail_error'; break }
              code = code ?? 'ingest_error' // D1 or other failure on this message only (SF4)
              continue
            }
            const apiFail = o.code !== null && API_CODES.has(o.code)
            const runEnd = o.code === 'not_active' || o.code === 'auth_failed'
            // A real look: the message was read and stored (or judged), whatever the model said. A seen or failed one is not a look.
            const realLook = !o.seenBefore && !apiFail && !runEnd
            if (o.modelCalled || realLook) await recordSpend(o, row, realLook)
            if (o.seenBefore) continue
            if (runEnd) { endRow = true; code = o.code; stop = 'run_end'; break }
            if (apiFail) { apiRow = true; code = o.code; apiFails += 1; break }
            ingested += 1
            out.ingested += 1
            // No early stop on an amount hit (SF-B1): that mail may be another row's or a PayPal "you paid" note, so the seller's own receipt
            // would never be read. Each extra look costs about $0.0004; stored ids are filtered, so later tries read only the rest.
            if (o.amountHit) amountHit = true
          }
        }
      }
    } catch (e) {
      if (e instanceof GmailError && e.code === 'needs_reconnect') { out.code = 'needs_reconnect'; stop = 'needs_reconnect'; reconnect = true; code = 'needs_reconnect' }
      else {
        code = codeOf(e)
        // A Gmail transient is a gmail_error stop; any other throw is a D1 or internal failure, also transient (N-B3): try back with a strike.
        transient = !(e instanceof GmailError) || TRANSIENT.has(code)
        if (transient && e instanceof GmailError) stop = stop ?? 'gmail_error'
      }
    }

    // Outcome (plan 2.2). Only a real look counts as a try. A transient failure adds a strike and gives the try back (three in a row use it
    // up); a capped, interrupted or reconnecting row gets the try back with no strike. Never `found` here: run.ts sets it after rematch.
    const prev = (await db.prepare(`SELECT strikes FROM txn_email_lookups WHERE txn_id = ?1 AND connection_id = ?2`).bind(row.id, connId).first<{ strikes: number }>())?.strikes ?? 0
    let strikes = 0
    let giveBack = false
    if (transient) {
      strikes = prev + 1
      if (strikes >= 3) strikes = 0
      else giveBack = true
    } else if (rowCapped || reconnect || apiRow || endRow || (interrupted && ingested === 0 && !amountHit)) {
      giveBack = true
      strikes = prev
    }
    if (rowCapped) code = 'capped'
    else if (giveBack && !transient && !reconnect && !apiRow && !endRow) code = 'interrupted'
    const stamp = ctx.now()
    let finalTries = tries
    let state = 'pending'
    let next = nextAt(now, tries)
    if (giveBack) {
      finalTries = tries - 1
      next = new Date(stamp.getTime() + GIVE_BACK_MS).toISOString()
    } else if (finalTries >= LOOKUP_MAX_TRIES) {
      state = listed > 0 || ingested > 0 || amountHit ? 'ambiguous' : 'none'
    }
    await db.prepare(FINISH_SQL).bind(row.id, connId, state, listed, code, strikes, finalTries, stamp.toISOString(), next).run()
    if (apiRow) deferred.push({ id: row.id, prev, tries, now, spent: listed > 0 || ingested > 0 || amountHit })
    if (row.tier === 'fresh') freshDone += 1
    if (row.tier === 'backlog') backlogClaimed += 1
    if (apiFails >= API_FAIL_STOP) stop = 'api_error'
  }

  /** After each billed call: the day's spend row (calls and tokens). The row's own counters get the same, and `ingested` only for a real look. */
  async function recordSpend(r: IngestOutcome, row: DiscoveredRow, realLook: boolean): Promise<void> {
    const now = ctx.now().toISOString()
    const stmts: D1PreparedStatement[] = []
    if (r.modelCalled) {
      const micros = Math.round(r.inTokens * cfg.usdPerMtokIn + r.outTokens * cfg.usdPerMtokOut)
      out.modelCalls += 1
      stmts.push(db.prepare(SPEND_ROW_SQL).bind(now.slice(0, 10), connId, row.tier, 0, 1, r.inTokens, r.outTokens, micros, now))
    }
    stmts.push(db.prepare(COUNTERS_SQL).bind(row.id, connId, r.modelCalled ? 1 : 0, r.modelCalled ? r.inTokens : 0, r.modelCalled ? r.outTokens : 0, now, realLook ? 1 : 0))
    await db.batch(stmts)
  }

  // SF-B2: an API refusal is a strike only when the API worked for someone else in this pass (a message-specific 400). When the pass ended
  // with api_error / run_end, or nothing was ingested at all, it is account-wide (credit gone, key revoked): no strike, the try stays given back.
  const systemic = stop === 'api_error' || stop === 'run_end' || out.ingested === 0
  if (!systemic) {
    for (const d of deferred) {
      const strikes = d.prev + 1
      if (strikes < 3) {
        await db.prepare(`UPDATE txn_email_lookups SET strikes = ?3 WHERE txn_id = ?1 AND connection_id = ?2`).bind(d.id, connId, strikes).run()
      } else {
        // Three strikes use the try, as for a Gmail transient.
        const state = d.tries >= LOOKUP_MAX_TRIES ? (d.spent ? 'ambiguous' : 'none') : 'pending'
        await db.prepare(`UPDATE txn_email_lookups SET strikes = 0, tries = ?3, state = ?4, next_at = ?5 WHERE txn_id = ?1 AND connection_id = ?2`)
          .bind(d.id, connId, d.tries, state, nextAt(d.now, d.tries)).run()
      }
    }
  }

  // SF1: the backlog ran this pass, so record the day. `more` = it filled its limit or ran out of time or messages (rows remain); a capped or
  // failing pass waits for tomorrow's first tick instead of retrying every tick.
  if (found.backlogRan && ctx.kv !== null) {
    const backlogRows = rows.filter((r) => r.tier === 'backlog').length
    // N-B1: `more` only when backlog rows were actually claimed this pass; with no progress the day is done (no discovery on every tick).
    const more = backlogClaimed > 0 && (backlogRows >= found.backlogLimit || stop === 'deadline' || stop === 'msgs') && stop !== 'cap' && stop !== 'api_error' && stop !== 'run_end'
    try { await writeLookState(ctx.kv, connId, { v: 1, day: isoDay(ctx.now()), more }) } catch { /* the next tick reads the old marker and tries again */ }
  }
  out.stopped = stop ?? 'done'
  // Heartbeat: every due fresh row (possibly none) was served or capped, on a connection past the consent gate.
  out.freshServed = freshDone >= freshDue && out.code === null
  if (out.freshServed) await db.prepare(BEAT_SQL).bind(ctx.now().toISOString()).run()
  return out
}
