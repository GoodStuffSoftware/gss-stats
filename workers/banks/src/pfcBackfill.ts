// The one-time Plaid category backfill (stage 2b of the sync categorization fix, release 0.93.0). Rows synced before migration 0007
// have no bank_txns.pfc_* (Plaid's personal_finance_category); stage 2a stores it on every new row, but the older rows can only get it
// from Plaid again. This reads it with /transactions/get (read-only, offset paging, newest first) and fills pfc_* on the EXISTING
// bank_txns rows that match by Plaid transaction id and still have none. It never inserts, deletes or re-categorizes anything and
// never touches transactions.category_*: the re-categorize pass (recategorize.ts, all its guards) reads the stored pfc_* through its
// candidate join, so a backfilled row is filed there on the same tick (handleScheduled runs the pass when this returns > 0).
//
// Per Item: bank_items.pfc_backfilled_at IS NULL = not done. It is set in the LAST write batch, only when the whole Item was covered
// (every page read, every row with a category written, nothing truncated): a failure (Plaid error, ITEM_LOGIN_REQUIRED, rate limit,
// bad answer, a D1 error) leaves it NULL and logs a fixed code only (never an id, an amount, a name or a token), and a later tick
// retries. Only 'active' Items of this Worker's PLAID_ENV are tried: a needs_reconnect Item has no working token until it is repaired.
// A failed or unfinished-without-progress attempt stamps bank_items.pfc_backfill_tried_at and the Item is not picked again until
// PFC_RETRY_MS has passed (the daily bound is on PFC_RETRY_MS below). The backfill never changes bank_items.status or last_error (the normal sync owns those) and never claims an Item, so it cannot
// delay or break the normal sync; its writes are idempotent (WHERE pfc is still all NULL), so an overlap with a sync is harmless.
//
// Cost per tick (the numbers are constants below and pinned by tests):
//   every Item done: ONE read (the pick), nothing else, no Plaid call.
//   an Item to do:   pick (1) + the Item's rows without a category (1) + pages (<= PFC_MAX_PAGES, 500 each, Plaid 30 req/min per
//                    Item) + write batches (<= ceil((PFC_MAX_WRITES + 1) / PFC_BATCH): the fills plus the one done or stamp statement) + 1 token reseal.
// At most ONE Item is backfilled per tick; the next candidates (PFC_PICK_LIMIT) are only tried when an earlier one failed, so one
// stuck Item cannot starve the others (a failed Item is in its backoff, so the next tick picks the others first). Plaid is reached only through the injected client; tests stub fetch.
import { parsePfc, type Pfc } from '../../../src/lib/budget/plaidCategory'
import { type QueryBudget } from './apply'
import { log } from './log'
import { PlaidError, PlaidTimeoutError, type PlaidClient } from './plaid'
import { OTHER_TICK_QUERIES } from './sync'
import { openAndRefreshToken, type ItemRow, type Keys } from './store'

export const PFC_PAGE_SIZE = 500 // /transactions/get count maximum
export const PFC_MAX_PAGES = 25 // one Item's pages in one tick (12,500 transactions), well under Plaid's 30 req/min per Item
export const PFC_PICK_LIMIT = 3 // Items tried in a tick while earlier ones fail
export const PFC_READ_LIMIT = 20_000 // the Item's rows without a category read at once
export const PFC_BATCH = 100 // statements per D1 batch
export const PFC_MAX_WRITES = 2_000 // category updates written in one tick (the rest wait: they stay NULL, so the next tick continues)
export const PFC_DATE_PAD_DAYS = 7 // the date range is the stored rows' posted dates widened by this, so a posted/pending date shift still falls inside
/**
 * Backoff for an Item that stays 'active' but whose backfill keeps failing (an error /transactions/get returns while /transactions/sync
 * still works, a bad answer, no usable dates, pages that shift under the read, a run that fills nothing and is not done): it is not
 * picked again for 6 hours, so at most ceil(24 h / 6 h) = 4 attempts a day. One attempt reads ROWS_SQL: the Item's N bank_txns rows
 * plus one transactions row each = 2N, plus the pick (a handful of bank_items rows) and the stamp's one row. For N = 2,000 synced
 * rows: 4 x (2 x 2,000 + 20) = 16,080 rows read a day, 0.32% of D1's 5,000,000 daily limit and under the 50,000 (1%) bound; three
 * such Items (PFC_PICK_LIMIT) stay under 50,000 too (pfcDailyRowsRead, pinned by a test). An attempt that made progress (wrote rows
 * and hit a page or write cap) is not stamped: it continues on the next tick, and each such tick shrinks the NULL set.
 */
export const PFC_RETRY_MS = 6 * 3_600_000
/** Rows one Item's attempts read in a day, worst case (every attempt fails after the rows read): attempts/day x (2N + 20). */
export const pfcDailyRowsRead = (n: number): number => Math.ceil(86_400_000 / PFC_RETRY_MS) * (2 * n + 20)
/** Worst case for one tick: pick + rows read + pages + write batches + token reseal. Checked against the tick's budget before an Item starts. */
export const PFC_MAX_QUERIES = 1 + 1 + PFC_MAX_PAGES + Math.ceil((PFC_MAX_WRITES + 1) / PFC_BATCH) + 1

/** Items to backfill: this environment, working token, not yet done, not in backoff. ?1 = environment, ?2 = now minus PFC_RETRY_MS (ISO). The row is the token row openAndRefreshToken takes. One read. */
export const PICK_SQL = `SELECT id, owner_email, environment, status, token_ct, token_iv, key_id FROM bank_items
  WHERE environment = ?1 AND status = 'active' AND pfc_backfilled_at IS NULL AND (pfc_backfill_tried_at IS NULL OR pfc_backfill_tried_at <= ?2)
  ORDER BY created_at, id LIMIT ${PFC_PICK_LIMIT}`
/** The Item's mapped rows that have no category yet (all four columns NULL), with the posted date the range comes from. ?1 = item id. */
export const ROWS_SQL = `SELECT b.plaid_txn_id AS id, t.posted_date AS posted_date FROM bank_txns b
  JOIN bank_accounts a ON a.id = b.bank_account_id JOIN transactions t ON t.id = b.txn_id
  WHERE a.item_id = ?1 AND b.pfc_primary IS NULL AND b.pfc_detailed IS NULL AND b.pfc_confidence IS NULL AND b.pfc_version IS NULL
  ORDER BY t.posted_date DESC LIMIT ${PFC_READ_LIMIT}`
/** Fills the category only while the row still has none (a sync that stored one in the meantime wins). ?1 = Plaid id, ?2-?5 = primary, detailed, confidence, version. */
export const FILL_SQL = `UPDATE bank_txns SET pfc_primary = ?2, pfc_detailed = ?3, pfc_confidence = ?4, pfc_version = ?5
  WHERE plaid_txn_id = ?1 AND pfc_primary IS NULL AND pfc_detailed IS NULL AND pfc_confidence IS NULL AND pfc_version IS NULL`
/** Starts an Item's backoff (a time, nothing else). ?1 = item id, ?2 = now (ISO). */
export const STAMP_SQL = `UPDATE bank_items SET pfc_backfill_tried_at = ?2 WHERE id = ?1`
export const DONE_SQL = `UPDATE bank_items SET pfc_backfilled_at = ?2 WHERE id = ?1 AND pfc_backfilled_at IS NULL`

type Row = Record<string, unknown>
const DAY = 86_400_000
const ymd = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

interface GetPage { transactions?: unknown; total_transactions?: unknown }

/** One Item's pass. Returns the rows written, or null when it failed (not done; the caller starts the backoff). */
async function backfillItem(db: D1Database, client: PlaidClient, keys: Keys, item: ItemRow, now: Date, budget: QueryBudget): Promise<number | null> {
  const rows = (await db.prepare(ROWS_SQL).bind(item.id).all<Row>()).results ?? []
  budget.used += 1
  const wanted = new Set(rows.map((r) => String(r.id)))
  const stmts: D1PreparedStatement[] = []
  let complete = rows.length < PFC_READ_LIMIT
  let shifted = false // the total changed between pages: a row may have been skipped
  if (wanted.size > 0) {
    const dates = rows.map((r) => String(r.posted_date)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()
    if (dates.length === 0) return null
    const lo = Date.parse(`${dates[0]}T00:00:00Z`) - PFC_DATE_PAD_DAYS * DAY
    const hi = Math.min(Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) + PFC_DATE_PAD_DAYS * DAY, now.getTime())
    const token = await openAndRefreshToken(db, item, keys)
    budget.used += 1 // the reseal, when the old key was used (counted either way)
    const found = new Map<string, Pfc>()
    let offset = 0
    let pages = 0
    let firstTotal: number | null = null
    for (;;) {
      if (pages >= PFC_MAX_PAGES) { complete = false; break }
      const res = await client.post<GetPage>('/transactions/get', {
        access_token: token, start_date: ymd(lo), end_date: ymd(hi), options: { count: PFC_PAGE_SIZE, offset },
      })
      pages++
      budget.used += 1
      const list = res.transactions
      const total = res.total_transactions
      if (!Array.isArray(list) || typeof total !== 'number' || !Number.isFinite(total)) throw new PlaidError('API_ERROR', 'BAD_RESPONSE')
      for (const t of list as Row[]) {
        const id = t && typeof t.transaction_id === 'string' ? t.transaction_id : null
        const pfc = id && wanted.has(id) ? parsePfc(t.personal_finance_category) : null
        if (id && pfc) found.set(id, pfc)
      }
      // /transactions/get is offset-paged: a transaction added or removed between two page calls shifts the rows after it, so a row at
      // a page edge can be skipped. A changed total is the signal: stop, keep what was read (the writes are by id and still right),
      // and do not mark the Item done; the backoff retries it later and re-reads only the rows still without a category.
      if (firstTotal === null) firstTotal = total
      else if (total !== firstTotal) { shifted = true; complete = false; break }
      offset += list.length
      if (list.length === 0 || offset >= total) break
    }
    for (const [id, p] of found) {
      if (stmts.length >= PFC_MAX_WRITES) { complete = false; break }
      stmts.push(db.prepare(FILL_SQL).bind(id, p.primary, p.detailed, p.confidence, p.version))
    }
  }
  const filled = stmts.length
  if (complete) stmts.push(db.prepare(DONE_SQL).bind(item.id, now.toISOString()))
  // Not done and no progress (or the pages shifted): back off, in the same batch as the fills. A capped run that wrote rows continues next tick.
  else if (shifted || filled === 0) stmts.push(db.prepare(STAMP_SQL).bind(item.id, now.toISOString()))
  for (let i = 0; i < stmts.length; i += PFC_BATCH) {
    await db.batch(stmts.slice(i, i + PFC_BATCH))
    budget.used += 1
  }
  log('pfc_backfill', { rows: wanted.size, filled, done: complete ? 1 : 0, shifted: shifted ? 1 : 0 })
  return filled
}

/** Starts the Item's backoff after a failure. A D1 error here only means the next tick tries again (never throws). */
async function backOff(db: D1Database, item: ItemRow, now: Date, budget: QueryBudget): Promise<void> {
  try {
    await db.prepare(STAMP_SQL).bind(item.id, now.toISOString()).run()
  } catch {
    log('pfc_backfill_failed', {}, 'stamp')
  } finally {
    budget.used += 1
  }
}

/**
 * The backfill half of a tick: at most one Item completes per tick. Returns the number of rows that got a category (> 0 makes the
 * caller run the re-categorize pass). Never throws: a failure is logged as a code and the Item stays NULL for a later tick.
 */
export async function pfcBackfillTick(db: D1Database, client: PlaidClient, keys: Keys, environment: string, now: Date, budget: QueryBudget, limit = 1000 - OTHER_TICK_QUERIES): Promise<number> {
  if (budget.used + PFC_MAX_QUERIES > limit) { log('pfc_backfill_skip', { used: budget.used }, 'budget'); return 0 }
  let items: ItemRow[]
  try {
    items = (await db.prepare(PICK_SQL).bind(environment, new Date(now.getTime() - PFC_RETRY_MS).toISOString()).all<ItemRow>()).results ?? []
  } catch {
    log('pfc_backfill_failed', {}, 'pick')
    return 0
  } finally {
    budget.used += 1
  }
  for (const item of items) {
    // Each Item may cost up to PFC_MAX_QUERIES; one that fails late leaves less room for the next (the gate above checked only the first).
    if (budget.used + PFC_MAX_QUERIES > limit) { log('pfc_backfill_skip', { used: budget.used }, 'budget'); break }
    try {
      const n = await backfillItem(db, client, keys, item, now, budget)
      if (n !== null) return n // one Item per tick, done or capped-and-continuing
      log('pfc_backfill_failed', {}, 'no_dates')
      await backOff(db, item, now, budget)
    } catch (e) {
      if (e instanceof PlaidError) log('pfc_backfill_failed', {}, 'plaid_error', { type: e.type, code: e.code })
      else if (e instanceof PlaidTimeoutError) log('pfc_backfill_failed', {}, 'plaid_timeout')
      else log('pfc_backfill_failed', {}, e instanceof Error && e.message === 'decrypt_failed' ? 'token_unreadable' : 'internal_error')
      await backOff(db, item, now, budget)
    }
  }
  return 0
}
