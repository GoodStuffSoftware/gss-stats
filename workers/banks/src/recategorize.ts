// The re-categorize pass (stage 1 of the sync categorization fix): give the bank-inserted rows that landed uncategorized, or in
// Needs review for want of a category, the category the shared classifier (classifyRow: rules, then the person's history) would
// give them today. It is the backfill for rows synced before the history layer existed, and it keeps working: a new rule or a new
// hand-categorized purchase reaches the older rows on the next pass.
//
// Two parts, each with a hard cap on the D1 rows it reads (D1 bills rows read; the free read limit once took the site down):
// (1) `recategorize`: synced rows: bank_txns.role 'inserted', live, in THIS Worker's Plaid environment (so a Worker that is off for an
// environment never writes that environment's rows), a spending kind, and either no category or a review for low_confidence or
// hidden_merchant. The synced candidate read walks idx_txn_recat_sync_acct (migration 0018) for personal accounts only; an
// uncategorized business row is never a synced candidate, so the read does not grow with business rows. The index holds only rows
// with statement_end NULL (what the sync inserts), so it never walks statement rows.
// (2) `recategorizeStatements`: statement rows (statement_end set; no bank_txns row, or a 'matched' one the bank confirmed). Only in the
// RECAT_STMT_ENV ('production') Worker, only on the hourly slot (statementsDue: UTC minute under 10; 24 runs a day), never a pass that
// runs just because a sync inserted rows. It handles ONE window of STMT_WINDOW rows a run, from a cursor in recat_state (migrations 0010, 0019)
// along idx_txn_recat_stmt, newest first, and wraps to the newest when the window comes back short; so every stuck row is retried, the
// older ones too, within the cycle bound in docs/adr/0009 (U/40 to U/12 runs for U stuck rows), and one run reads at most STMT_ROWS_READ_MAX
// rows (stmtRowsReadMax). Every merchant gets the full order, whatever its size: STMT_EVIDENCE_SQL reads only the first and last
// STMT_EVIDENCE_ENDS entries of its history in idx_txn_evid_key_acct (migration 0017) / idx_txn_evid_name (0010). That is exact for a merchant with fewer
// than 2 x STMT_EVIDENCE_ENDS history rows and never gives a category the full history would not give; for a big merchant whose other
// categories are many (EDGE-S in the ADR) it gives none, and a row whose lookup was cut short and stayed undecided is left as it is (no keyword
// guess HISTORY_SQL might override; a rule still speaks; counted as cut_short in the log). One case it cannot read
// exactly (EDGE-N: an active rule of another key whose display name is not in the form SQLite's lower() gives) it does not guess either: see nameUnreadable.
// A sandbox Worker pointed at the shared database never writes real statement rows. Plaid's category is a synced row's hint only,
// never a statement row's, not even a 'matched' row's stored pfc_*.
//
// The business backlog walk (inside part 1): the business accounts' unsettled synced rows that were already waiting are walked once,
// newest to oldest, BACKLOG_WINDOW rows a day, only at the daily slot (dailySlotDue) of the RECAT_STMT_ENV Worker. One account at a time,
// along idx_txn_recat_sync_acct, from a cursor per account in recat_state (migration 0019: name BACKLOG_PREFIX + the account id,
// posted_date + rid = the last row handled, or BACKLOG_DONE). No row = not started; a window that comes back short marks the account done.
// The cursor also passes the rows the walk may not touch and the rows left unfiled, so each is read once. A row synced later is classified
// at insert, so the walk ends. Its rows join the synced candidates, ahead of them so RECAT_MAX_WRITES never drops one, and share the
// accounts, rules, history and categories reads. Besides those it reads at most BACKLOG_ROWS_READ_MAX rows a day; once every account is
// done, only the cursor read, which reads every business account (about 4 rows each) and sorts only those.
//
// Same order for both kinds (rules, then unambiguous manual/rule-filed history, then keywords, then Needs review).
// Never: possible_duplicate, transfer_to_unknown_account or any other review reason (those wait for a person), and never a row a
// person touched (RECAT_GUARD, in the reads and repeated in the UPDATE). A person's manual edit always wins: the write is compare-and-set
// on updated_at with every guard repeated, so an edit made after the read makes the UPDATE match 0 rows.
// Review: a row leaves Needs review only when the fresh classification no longer raises one. While it still raises one the row keeps it,
// with that reason. The pass never invents a reason it is not resolving: it skips a row whose fresh reason is a person-only one. Nothing
// here can set possible_duplicate: the same-day set is empty (the candidates are only a slice of the day's rows).
//
// Cost of the synced part: ONE read when there is nothing to do, two at the daily slot with the backlog's cursor read (the candidate read, proportional to the personal accounts' unsettled
// synced rows, not the table; the daily misfiled check adds the business rows of the last MISFILED_DAYS days). With candidates: accounts + rules (parallel), one history read, one categories read (only when a candidate has a usable
// Plaid category), one batch per RECAT_BATCH writes, at most RECAT_MAX_WRITES per pass. RECAT_MAX_QUERIES is the worst case and is
// pinned by a test against the tick's reserve. Idempotent: a row whose new classification equals its stored one is not written.
import type { Account, MerchantRule } from '../../../src/lib/budget/types'
import { SPENDING_KINDS } from '../../../src/lib/budget/types'
import { classifyRow } from '../../../src/lib/budget/classifyRow'
import { emptyHistory, lookupOf, unambiguous, type History } from '../../../src/lib/budget/history'
import { STORE_NAME_KEY_MAX, storeNameKey } from '../../../src/lib/budget/merchant'
import { pfcUsable, resolvePfcFor } from '../../../src/lib/budget/plaidCategory'
import { BUSINESS_CAT_SQL, purposeFits } from '../../../src/lib/budget/business'
import { RULES_SQL, historyFromEnds, type CutLookups } from '../../../src/lib/budget/historyRead'
import { SQL, accountsOf, loadHistory, nextStamp, pfcOf, readsOf, rulesOf, type QueryBudget } from './apply'
import { log } from './log'
import { OTHER_TICK_QUERIES, dailySlotDue } from './sync'

/** The one Worker environment whose statement rows the pass may write (a sandbox Worker on the shared database never does). */
export const RECAT_STMT_ENV = 'production'
/** The hourly slot: the cron ticks whose UTC minute is under 10. Statement rows ride this slot only (not insert- or backfill-only passes). */
export const statementsDue = (now: Date): boolean => now.getUTCMinutes() < 10

export const RECAT_READ_LIMIT = 2000
export const RECAT_BATCH = 100
export const RECAT_MAX_WRITES = 500
/** Candidate read + accounts + rules + history + categories + the backlog's cursor read, window and cursor write + ceil(RECAT_MAX_WRITES / RECAT_BATCH) batches. */
export const RECAT_MAX_QUERIES = 1 + 2 + 1 + 1 + 3 + RECAT_MAX_WRITES / RECAT_BATCH

/** Backlog walk caps (see the header and docs/adr/0009); each is test-pinned. */
export const BACKLOG_WINDOW = 50 // rows a day
export const BACKLOG_ACCOUNTS_MAX = 5 // business accounts the cost figure counts; the walk has no limit, each one more adds 4 rows a day
export const BACKLOG_ITEMS_COUNTED = 10 // linked banks the figure counts: Plaid's free plan allows 10 production Items (ADR 0009)
export const BACKLOG_BANK_ACCOUNTS_COUNTED = 40 // bank accounts under them the figure counts; nothing caps them, each one more adds 2 rows a day
export const BACKLOG_PREFIX = 'business_backlog:' // + accounts.id = the recat_state name (migration 0019's CHECK)
/** The (posted_date, rid) of a finished account: 0019 allows a backlog row no NULL position and no rid 0. */
export const BACKLOG_DONE: readonly [string, number] = ['0000-00-00', 1]
/**
 * Rows read per day at the counted sizes, beyond the shared reads. Cursor read: 4 per business account (index entry, account row, cursor
 * index entry, cursor row). Window: 2 x (BACKLOG_WINDOW + 1) index entries, each with its table row (the index does not cover the
 * unsettled terms), and 5 per row; its list of the environment's bank accounts: 1 per linked bank, 2 per bank account. Cursor write 2.
 * 3 per guarded UPDATE.
 */
export const backlogRowsReadMax = (): number => 4 * BACKLOG_ACCOUNTS_MAX + 4 * (BACKLOG_WINDOW + 1) + 5 * BACKLOG_WINDOW
  + (BACKLOG_ITEMS_COUNTED + 2 * BACKLOG_BANK_ACCOUNTS_COUNTED) + 2 + 3 * BACKLOG_WINDOW
export const BACKLOG_ROWS_READ_MAX = 716

/** Statement part caps (see the header and docs/adr/0009 "Amended 0.94.0"); each is test-pinned. */
export const STMT_WINDOW = 40 // statement candidates per run
export const STMT_ACCOUNTS_MAX = 100 // accounts read cap (LIMIT +1; more => skip the statement part)
export const STMT_RULES_MAX = 400 // active rules read cap (LIMIT +1; more => skip)
export const STMT_KEY_LOOKUPS_MAX = 12 // distinct merchant-key history lookups per run
export const STMT_NAME_LOOKUPS_MAX = 12 // distinct shown-name history lookups per run
export const STMT_EVIDENCE_ENDS = 30 // evidence entries read at each end of a lookup's index range (first and last), so 2 x this at most
export const STMT_START: readonly [string, number] = ['9999-99-99', 0] // the cursor "before the newest"
/** Queries one statement run makes at most: cursor, window, accounts + rules, evidence, cursor write, batch. */
export const STMT_MAX_QUERIES = 7
/** Rows read per run, worst case, from the caps (index entry 1, table row 1, an empty probe 1; see ADR 0009): cursor 2; window 80 index entries + 5 per row; accounts, rules (2 per rule); evidence: per key lookup 2 ends x (ENDS + 1) covering index entries of idx_txn_evid_key_acct (it holds account_id) + 1 json_each row, per name lookup twice that (each entry's table row, for account_id). */
export const stmtRowsReadMax = (): number => 2 + (2 * STMT_WINDOW + 5 * STMT_WINDOW + 1) + (STMT_ACCOUNTS_MAX + 1) + 2 * (STMT_RULES_MAX + 1)
  + STMT_KEY_LOOKUPS_MAX * (2 * (STMT_EVIDENCE_ENDS + 1) + 1) + STMT_NAME_LOOKUPS_MAX * (4 * (STMT_EVIDENCE_ENDS + 1) + 1) + 2 + 6 * STMT_WINDOW
export const STMT_ROWS_READ_MAX = 3684

const KINDS = SPENDING_KINDS.map((k) => `'${k}'`).join(',')
/** The review reasons a category settles. Every other reason (possible_duplicate, transfer_to_unknown_account, ...) waits for a person. */
const SETTLED_BY_CATEGORY = ['low_confidence', 'hidden_merchant']
const REASONS = SETTLED_BY_CATEGORY.map((r) => `'${r}'`).join(',')
/** The unsettled-row terms: the same text as the WHERE of idx_txn_recat, idx_txn_recat_sync, idx_txn_recat_stmt and idx_txn_recat_sync_acct (migrations 0007, 0010, 0018). */
const UNSETTLED = (t: string): string => `${t}kind IN (${KINDS}) AND (${t}category_id IS NULL OR (${t}needs_review = 1 AND ${t}review_reason IN (${REASONS})))`

/** The row `t` is one no person has touched and may still be re-categorized (used by the read and, with p = the id parameter, the write). */
export const RECAT_GUARD = (t: string, p: string): string => `${t}category_source IN ('none','auto') AND ${t}kind_source <> 'manual'
  AND instr(${t}updated_by,'@') = 0 AND ${t}note IS NULL AND ${t}included = 1 AND ${t}kind IN (${KINDS})
  AND (${t}needs_review = 0 OR ${t}review_reason IN (${REASONS}))
  AND NOT EXISTS (SELECT 1 FROM category_edits e WHERE e.txn_id = ${p})
  AND NOT EXISTS (SELECT 1 FROM receipt_matches m WHERE m.txn_id = ${p})`

/** The evidence terms (history.ts: a spending row a person or a rule filed): the same text as the WHERE of idx_txn_evid_key and idx_txn_evid_name (migration 0010). */
export const EVIDENCE = (t: string): string => `${t}category_source IN ('manual','rule') AND ${t}category_id IS NOT NULL AND ${t}kind IN (${KINDS})`

/**
 * The unsettled SYNCED rows of personal accounts. The partial index idx_txn_recat_sync_acct (migration 0018: idx_txn_recat_sync led by
 * account_id) holds exactly the rows the transactions WHERE terms select (statement_end NULL, same kinds, same expression), so the read
 * is proportional to those rows on personal accounts, not to the table, and never walks a statement row or a business row.
 * `INDEXED BY` + `CROSS JOIN` pin the plan: the few accounts, then each one's range of that index, then one keyed lookup of bank_txns
 * by txn_id; the environment's accounts (a few rows) are read once as a list. ?1 = the Worker's environment. The statement_end term is
 * implied by the role term for every row that can match (the sync inserts statement_end NULL, nothing sets it later): it is there so the
 * query implies the partial index's WHERE. The output set equals 0.93.0's (workers/banks/test/recategorize.test.ts parity). A database
 * without the index fails the read loudly (the pass is wrapped in its own try/catch: the sync is not affected).
 */
const CANDIDATE_COLS = `t.id, t.account_id, t.posted_date, t.amount_cents, t.description, t.kind, t.category_id, t.category_source,
    t.rule_id, t.confidence, t.needs_review, t.review_reason, t.updated_at,
    b.pfc_primary, b.pfc_detailed, b.pfc_confidence, b.pfc_version`
const envAccounts = (p: string): string => `b.bank_account_id IN (SELECT a.id FROM bank_accounts a JOIN bank_items i ON i.id = a.item_id WHERE i.environment = ${p})`
const ENV_ACCOUNTS = envAccounts('?1')
/** How far back a pass outside the daily slot looks for a just-marked account: a day, so an account with more rows than RECAT_MAX_WRITES finishes at the following hourly slots. */
export const MISFILED_RECENT_MS = 24 * 3_600_000
export const MISFILED_DAYS = 45 // the daily misfiled check looks at business rows posted in this many days
/**
 * The rows of business accounts, synced or statement-loaded, that hold a household category the pass may take back (the unsettled ones are
 * in the first branch or the statement window). ?2 = 1 at the daily slot (every business account); otherwise only accounts marked Business
 * since ?3 (now - MISFILED_RECENT_MS), so a flip is handled at the next hourly slot and an idle run reads only the business rows of
 * accounts. At the daily slot only rows posted since ?4 (today minus MISFILED_DAYS); an account marked Business since ?3 is read whole.
 * A statement row belongs to the production Worker. Plaid's fields come from the row's own sync mapping only.
 */
const MISFILED = `SELECT ${CANDIDATE_COLS.replace(/b\.(pfc_\w+)/g, "CASE WHEN b.role = 'inserted' THEN b.$1 END AS $1")}
  FROM accounts p CROSS JOIN transactions t INDEXED BY idx_txn_account ON t.account_id = p.id LEFT JOIN bank_txns b ON b.txn_id = t.id
  WHERE p.purpose = 'business' AND (?2 = 1 OR p.purpose_at >= ?3)
    AND t.posted_date >= CASE WHEN p.purpose_at >= ?3 THEN '0000-01-01' ELSE ?4 END AND t.category_id IS NOT NULL AND NOT ${BUSINESS_CAT_SQL('t.category_id')}
    AND NOT (t.needs_review = 1 AND COALESCE(t.review_reason, '') IN (${REASONS}))
    AND ((t.statement_end IS NULL AND b.role = 'inserted' AND b.state = 'live' AND ${ENV_ACCOUNTS})
      OR (t.statement_end IS NOT NULL AND ?1 = '${RECAT_STMT_ENV}'))
    AND ${RECAT_GUARD('t.', 't.id')}`
export const CANDIDATES = `SELECT * FROM (SELECT ${CANDIDATE_COLS}
  FROM accounts p CROSS JOIN transactions t INDEXED BY idx_txn_recat_sync_acct ON t.account_id = p.id CROSS JOIN bank_txns b ON b.txn_id = t.id
  WHERE p.purpose = 'personal' AND t.statement_end IS NULL AND ${UNSETTLED('t.')}
    AND b.role = 'inserted' AND b.state = 'live'
    AND ${ENV_ACCOUNTS}
    AND ${RECAT_GUARD('t.', 't.id')}
  UNION ALL ${MISFILED})
  ORDER BY posted_date DESC, id LIMIT ${RECAT_READ_LIMIT}`

/** Who the pass stamps on a row it wrote (no '@', so RECAT_GUARD still treats the row as nobody's edit). */
export const RECAT_WRITER = 'sync:recategorize'

/** Compare-and-set: ?2 = the updated_at read. Sets only the category, its review fields and the stamp, never a person-owned column. */
export const RECAT_UPDATE = `UPDATE transactions SET category_id = ?3, category_source = ?4, rule_id = ?5, confidence = ?6, needs_review = ?7,
    review_reason = ?8, updated_at = ?9, updated_by = '${RECAT_WRITER}'
  WHERE id = ?1 AND updated_at = ?2 AND kind = ?10 AND ${RECAT_GUARD('', '?1')}`

// ---- the statement part's queries (each names its index; every LIMIT is a bound on rows read) ---------------------------------------
/** The cursor: one row, by primary key. */
export const STMT_CURSOR_SQL = `SELECT posted_date, rid FROM recat_state WHERE name = 'statements'`
/** The cursor write (NULL, NULL = wrap to the newest). */
export const STMT_CURSOR_WRITE = `INSERT INTO recat_state (name, posted_date, rid, updated_at) VALUES ('statements', ?1, ?2, ?3)
  ON CONFLICT(name) DO UPDATE SET posted_date = excluded.posted_date, rid = excluded.rid, updated_at = excluded.updated_at`
const STMT_WALK = (extra: string, order: string): string => `SELECT t.rowid AS rid, t.posted_date AS posted_date FROM transactions t INDEXED BY idx_txn_recat_stmt
      WHERE t.statement_end IS NOT NULL AND ${UNSETTLED('t.')} AND ${extra} ORDER BY ${order} LIMIT ${STMT_WINDOW}`
/**
 * One window of statement candidates strictly older than the cursor (?1 posted_date, ?2 rowid; STMT_START = from the newest), newest
 * first. Two index-served branches (the row-value form `(posted_date, rowid) < (?, ?)` would walk and discard the cursor's own day), each
 * LIMIT STMT_WINDOW over the covering partial index, then the outer LIMIT STMT_WINDOW before any table row, bank_txns or guard probe is read.
 * `eligible` = a statement row (no bank_txns row, or a role other than 'inserted') that RECAT_GUARD allows; an ineligible row is only
 * passed over (the cursor moves on). The role term never excludes a row today; it keeps a matched statement row a statement row.
 */
export const STMT_WINDOW_SQL = `SELECT w.rid, t.id, t.account_id, t.posted_date, t.amount_cents, t.description, t.kind, t.category_id, t.category_source,
    t.rule_id, t.confidence, t.needs_review, t.review_reason, t.updated_at,
    CASE WHEN (b.txn_id IS NULL OR b.role <> 'inserted') AND ${RECAT_GUARD('t.', 't.id')} THEN 1 ELSE 0 END AS eligible
  FROM (SELECT rid, posted_date FROM (${STMT_WALK('t.posted_date = ?1 AND t.rowid < ?2', 't.rowid DESC')})
        UNION ALL SELECT rid, posted_date FROM (${STMT_WALK('t.posted_date < ?1', 't.posted_date DESC, t.rowid DESC')})
        ORDER BY posted_date DESC, rid DESC LIMIT ${STMT_WINDOW}) w
  JOIN transactions t ON t.rowid = w.rid LEFT JOIN bank_txns b ON b.txn_id = t.id
  ORDER BY w.posted_date DESC, w.rid DESC`
/** The accounts for the statement part: SQL.accounts with a cap (no WHERE, so the scan stops at the LIMIT). More than STMT_ACCOUNTS_MAX rows skips the part. */
export const STMT_ACCOUNTS_SQL = `${SQL.accounts} LIMIT ${STMT_ACCOUNTS_MAX + 1}`
/** The active rules for the statement part: RULES_SQL walking the partial index of active rules, capped. More than STMT_RULES_MAX rows skips the part. */
export const STMT_RULES_SQL = `${RULES_SQL.replace('FROM merchant_rules WHERE', 'FROM merchant_rules INDEXED BY idx_rules_merchant WHERE')} LIMIT ${STMT_RULES_MAX + 1}`
/** One end of a lookup's evidence range: its first (dir '') or last (' DESC') STMT_EVIDENCE_ENDS entries, in the evidence index's column order (so no sort; acct: idx_txn_evid_key_acct's order includes account_id), as a JSON array of [rowid, category_id, category_source, account_id]. */
const ENDS = (idx: string, match: string, dir: '' | ' DESC', acct: boolean): string => `(SELECT json_group_array(json_array(e.rid, e.category_id, e.category_source, e.account_id))
    FROM (SELECT x.rowid AS rid, x.category_id, x.category_source, x.account_id FROM transactions x INDEXED BY ${idx}
      WHERE ${match} AND ${EVIDENCE('x.')}
      ORDER BY x.category_id${dir}, x.category_source${dir}, x.kind${dir}, ${acct ? `x.account_id${dir}, ` : ''}x.rowid${dir} LIMIT ${STMT_EVIDENCE_ENDS}) e)`
/**
 * The history evidence for the statement pass: per lookup (?1 = JSON array of merchant keys, ?2 = JSON array of shown names in
 * storeNameKey form), the first and the last STMT_EVIDENCE_ENDS entries of its range in idx_txn_evid_key_acct (key, migration 0017) /
 * idx_txn_evid_name (name, 0010), so the read per lookup is bounded however many rows the merchant has. historyFromEnds tallies lo + hi; see ADR 0009 "Amended 0.94.0"
 * for when that equals HISTORY_SQL's tally (a merchant with fewer than 2 x STMT_EVIDENCE_ENDS evidence rows: always; else the decision is
 * never a category HISTORY_SQL would not give, and a split merchant may stay undecided).
 */
export const STMT_EVIDENCE_SQL = `SELECT 1 AS by_key, k.value AS v, ${ENDS('idx_txn_evid_key_acct', 'x.merchant_key = k.value', '', true)} AS lo,
    ${ENDS('idx_txn_evid_key_acct', 'x.merchant_key = k.value', ' DESC', true)} AS hi FROM json_each(?1) k
  UNION ALL
  SELECT 0, m.value, ${ENDS('idx_txn_evid_name', 'lower(x.merchant_name) = m.value', '', false)},
    ${ENDS('idx_txn_evid_name', 'lower(x.merchant_name) = m.value', ' DESC', false)} FROM json_each(?2) m`

// ---- the backlog walk's queries ------------------------------------------------------------------------------------------------------
/** The first business account (by id) not finished, and its cursor (NULLs = not started). Finished accounts drop out before the LIMIT. It reads every business account and sorts only those. */
export const BACKLOG_CURSOR_SQL = `SELECT p.id AS account_id, s.posted_date, s.rid FROM accounts p INDEXED BY idx_accounts_purpose LEFT JOIN recat_state s ON s.name = '${BACKLOG_PREFIX}' || p.id
  WHERE p.purpose = 'business' AND s.posted_date IS NOT '${BACKLOG_DONE[0]}' ORDER BY p.id LIMIT 1`
/** STMT_CURSOR_WRITE with the name bound (?1). */
export const BACKLOG_CURSOR_WRITE = `INSERT INTO recat_state (name, posted_date, rid, updated_at) VALUES (?1, ?2, ?3, ?4)
  ON CONFLICT(name) DO UPDATE SET posted_date = excluded.posted_date, rid = excluded.rid, updated_at = excluded.updated_at`
const BACKLOG_BRANCH = (extra: string, order: string): string => `SELECT t.rowid AS rid, t.posted_date AS posted_date FROM transactions t INDEXED BY idx_txn_recat_sync_acct
      WHERE t.account_id = ?3 AND t.statement_end IS NULL AND ${UNSETTLED('t.')} AND ${extra} ORDER BY ${order} LIMIT ${BACKLOG_WINDOW}`
/**
 * One window of account ?3's unsettled synced rows strictly older than the cursor (?1 posted_date, ?2 rowid), newest first, in the shape of
 * STMT_WINDOW_SQL. `eligible` = a live bank-inserted row of the Worker's environment (?4) that RECAT_GUARD allows; any other is only passed over.
 */
export const BACKLOG_WALK_SQL = `SELECT w.rid, ${CANDIDATE_COLS},
    CASE WHEN b.role = 'inserted' AND b.state = 'live' AND ${envAccounts('?4')} AND ${RECAT_GUARD('t.', 't.id')} THEN 1 ELSE 0 END AS eligible
  FROM (SELECT rid, posted_date FROM (${BACKLOG_BRANCH('t.posted_date = ?1 AND t.rowid < ?2', 't.rowid DESC')})
        UNION ALL SELECT rid, posted_date FROM (${BACKLOG_BRANCH('t.posted_date < ?1', 't.posted_date DESC, t.rowid DESC')})
        ORDER BY posted_date DESC, rid DESC LIMIT ${BACKLOG_WINDOW}) w
  JOIN transactions t ON t.rowid = w.rid LEFT JOIN bank_txns b ON b.txn_id = t.id
  ORDER BY w.posted_date DESC, w.rid DESC`

type Row = Record<string, unknown>
const str = (v: unknown): string => String(v)

/** SQLite's lower() folds ASCII letters only (storeNameKey folds every script). */
const sqlLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase())
/**
 * EDGE-N. HISTORY_SQL reaches a row a rule filed through that rule's key and counts it under storeNameKey(its stored merchant_name), which is the
 * rule's display name. The statement pass's name range is lower(merchant_name) = the shown name, so it finds such a row only when SQLite's
 * lower() of the stored name already equals storeNameKey of it. Otherwise (a double or edge space, a non-ASCII character) the pass
 * would tally a subset of what HISTORY_SQL tallies and could name another category. Per shown name (storeNameKey form): the keys of the active
 * rules whose display name folds to it and is not already in that form. A shown name with a non-ASCII character, or as long as the key limit,
 * counts as not in that form for every such rule (a row of the rule's key may carry the name in another case or cut). Memory only, no read.
 */
export function nameUnreadable(rules: readonly MerchantRule[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const r of rules) {
    if (!r.active || !r.displayName) continue
    const n = storeNameKey(r.displayName)
    if (n === '' || (sqlLower(r.displayName) === n && /^[\x20-\x7e]*$/.test(n) && n.length < STORE_NAME_KEY_MAX)) continue
    out.set(n, (out.get(n) ?? new Set<string>()).add(r.merchantKey))
  }
  return out
}

/** cut (statement pass only): the lookups whose evidence read was cut short (EDGE-S); held counts the rows that left for it. */
interface Ctx { accounts: Account[]; byId: Map<string, Account>; rules: MerchantRule[]; at: number; history: History | null; categories: Array<{ id: string; label: string }>; plaid: boolean
  cut?: CutLookups; held?: { n: number }
  /** The business accounts' evidence and its cut lookups; `history` and `cut` are the personal ones. */
  businessHistory: History; businessCut?: CutLookups }

/** The guarded compare-and-set UPDATE for one candidate row, or null when the fresh classification would not change it (or is not this pass's call). */
function planUpdate(db: D1Database, r: Row, c: Ctx, keyOnly = false): D1PreparedStatement | null {
  const acct = c.byId.get(str(r.account_id))
  if (!acct) return null
  const purpose = acct.purpose ?? 'personal'
  const history = purpose === 'business' ? c.businessHistory : c.history
  const cut = purpose === 'business' ? c.businessCut : c.cut
  const current = r.category_id === null || r.category_id === undefined ? null : str(r.category_id)
  // A stored category of the other purpose (a household one on a business row) has to go, with or without a replacement.
  const misfiled = !purposeFits(current, purpose)
  /** Take the misfiled category off and leave the row in Needs review. */
  const unfile = (): D1PreparedStatement | null => (misfiled
    ? db.prepare(RECAT_UPDATE).bind(str(r.id), str(r.updated_at), null, 'none', null, 30, 1, 'low_confidence', nextStamp(str(r.updated_at), c.at), str(r.kind))
    : null)
  // An empty same-day set: the candidates are a slice of the day's rows, so a "duplicate" found among them would be an artifact of
  // the read order, and possible_duplicate is a reason only a person clears.
  const k = classifyRow({ description: str(r.description), amountCents: Number(r.amount_cents), postedDate: str(r.posted_date) },
    acct, c.accounts, c.rules, new Set<string>(), { history, plaidCategoryId: c.plaid ? resolvePfcFor(purpose, pfcOf(r), c.categories) : null })
  // A different kind means the classifier's view of the row changed (a rule now sets a kind): that is not this pass's call.
  if (k.cat.kind !== str(r.kind)) return unfile()
  if (!k.cat.categoryId) return unfile()
  // keyOnly (EDGE-N): the shown-name history is not readable exactly for this row, so only a rule, or the row's own key's evidence (decided or not: it
  // is exact and stops the lookup there), may speak. A keyword guess that the exact history would have overridden is left unsaid; the row stays as it is.
  if (keyOnly && k.cat.categorySource !== 'rule' && !(k.mk.key !== '' && history?.byKey.has(k.mk.key))) return unfile()
  // EDGE-S: the lookup the history tier stops at (the row's own key's tally, else the shown name's) was cut short and is undecided: HISTORY_SQL, which
  // reads the whole range, might decide it, so a keyword guess could differ from it. The row stays as it is; a rule (above) still speaks.
  if (cut && k.cat.categorySource !== 'rule' && SPENDING_KINDS.includes(k.cat.kind) && !k.mk.aggregator) {
    const byKey = k.mk.key !== '' ? history?.byKey.get(k.mk.key) : undefined
    const name = storeNameKey(k.mk.name)
    const t = byKey ?? history?.byName.get(name)
    const lopsided = cut.mixed?.byKey.has(k.mk.key) || (!byKey && cut.mixed?.byName.has(name))
    if (lopsided || (t && (byKey ? cut.byKey.has(k.mk.key) : cut.byName.has(name)) && unambiguous(t) === null)) { if (c.held) c.held.n += 1; return unfile() }
  }
  // The review follows the fresh classification: kept, with its reason, while it still raises one; cleared only when it no longer does.
  const reason = k.flags.needsReview ? k.flags.reason : null
  const stored = r.review_reason === null || r.review_reason === undefined ? null : str(r.review_reason)
  if (reason !== null && !SETTLED_BY_CATEGORY.includes(reason) && reason !== stored) return unfile() // a reason this pass does not resolve: leave the row
  const review = reason !== null
  const unchanged = k.cat.categoryId === (r.category_id === null ? null : str(r.category_id)) && k.cat.categorySource === str(r.category_source)
    && Number(r.needs_review) === (review ? 1 : 0) && stored === reason
  if (unchanged) return null
  return db.prepare(RECAT_UPDATE).bind(str(r.id), str(r.updated_at), k.cat.categoryId, k.cat.categorySource, k.cat.ruleId, k.confidence,
    review ? 1 : 0, reason, nextStamp(str(r.updated_at), c.at), str(r.kind))
}

/** One day of the backlog walk: the rows it may file, and `save`, which moves the account's cursor once they are written. */
interface Backlog { rows: Row[]; rowsRead: number; save: () => Promise<void> }

const backlogCode = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e)
  // state_check: 0019 not applied; no_index: an index the walk names (INDEXED BY) is gone
  return /CHECK constraint failed/.test(m) ? 'state_check' : /no such table/i.test(m) ? 'no_state' : /no such index/i.test(m) ? 'no_index' : 'error'
}

/** The next window of the backlog walk (see the header). Never throws: a failed read or cursor write is logged and the synced part goes on. */
async function readBacklog(db: D1Database, environment: string, now: Date, budget: QueryBudget): Promise<Backlog> {
  const out: Backlog = { rows: [], rowsRead: 0, save: async () => undefined }
  try {
    budget.used += 1
    const c0 = await db.prepare(BACKLOG_CURSOR_SQL).all<Row>()
    out.rowsRead += readsOf(c0)
    const at = (c0.results ?? [])[0]
    if (!at) return out // no business account left to walk
    const [cd, cr] = at.posted_date === null || at.posted_date === undefined ? STMT_START : [str(at.posted_date), Number(at.rid)]
    budget.used += 1
    const w0 = await db.prepare(BACKLOG_WALK_SQL).bind(cd, cr, str(at.account_id), environment).all<Row>()
    out.rowsRead += readsOf(w0)
    const win = w0.results ?? []
    const done = win.length < BACKLOG_WINDOW
    const [date, rid] = done ? BACKLOG_DONE : [str(win[win.length - 1]!.posted_date), Number(win[win.length - 1]!.rid)]
    out.rows = win.filter((r) => Number(r.eligible) === 1)
    const counts = { window: win.length, eligible: out.rows.length, done: done ? 1 : 0 }
    out.save = async () => {
      try {
        budget.used += 1
        const res = await db.prepare(BACKLOG_CURSOR_WRITE).bind(BACKLOG_PREFIX + str(at.account_id), date, rid, now.toISOString()).run()
        // rows_read: the walk's own three queries (the guarded UPDATEs and shared reads are in the pass's figure)
        log('recategorize_backlog', { ...counts, rows_read: out.rowsRead + readsOf(res) })
      } catch (e) {
        log('recategorize_backlog', { ...counts, rows_read: out.rowsRead }, backlogCode(e))
      }
    }
  } catch (e) {
    log('recategorize_backlog', {}, backlogCode(e))
  }
  return out
}

/** Re-categorize this Worker's synced candidate rows, and the misfiled business rows: the last MISFILED_DAYS once a day, a just-flipped account whole at any run; at the daily slot in production also one window of the business backlog. Returns the number of rows written. The unsettled statement rows are `recategorizeStatements`'. */
export async function recategorize(db: D1Database, environment: string, now: Date, budget: QueryBudget = { used: 0 }): Promise<number> {
  const cand0 = await db.prepare(CANDIDATES).bind(environment, dailySlotDue(now) ? 1 : 0, new Date(now.getTime() - MISFILED_RECENT_MS).toISOString(),
    new Date(now.getTime() - MISFILED_DAYS * 86_400_000).toISOString().slice(0, 10)).all<Row>()
  const synced = cand0.results ?? []
  budget.used += 1
  let rowsRead = readsOf(cand0)
  const walk = environment === RECAT_STMT_ENV && dailySlotDue(now) ? await readBacklog(db, environment, now, budget) : null
  // The walk's rows go first: each is read once, so none may fall behind RECAT_MAX_WRITES. A synced row that does comes back next pass.
  const have = new Set(synced.map((r) => str(r.id)))
  const cand = [...(walk?.rows ?? []).filter((r) => !have.has(str(r.id))), ...synced]
  rowsRead += walk?.rowsRead ?? 0
  if (cand.length === 0) { await walk?.save(); return 0 }
  const [ac, ru] = await Promise.all([db.prepare(SQL.accounts).all<Row>(), db.prepare(SQL.rules).all<Row>()])
  rowsRead += readsOf(ac) + readsOf(ru)
  const accounts: Account[] = accountsOf(ac.results ?? [])
  const rules: MerchantRule[] = rulesOf(ru.results ?? [])
  const h = await loadHistory(db, cand.map((r) => str(r.description)), rules)
  budget.used += 2 + h.queries
  rowsRead += h.rowsRead
  // Plaid's category as stored on each candidate's mapping (the same join, no extra read): the hint after rules and history. The
  // categories it resolves against are read once, and only when some candidate has a category the classifier may use.
  let categories: Array<{ id: string; label: string }> = []
  if (cand.some((r) => pfcUsable(pfcOf(r)))) {
    const cr = await db.prepare(SQL.categories).all<Row>()
    rowsRead += readsOf(cr)
    categories = (cr.results ?? []).map((x) => ({ id: str(x.id), label: str(x.label) }))
    budget.used += 1
  }
  const ctx: Ctx = { accounts, byId: new Map(accounts.map((a) => [a.id, a])), rules, at: now.getTime(), history: h.history, businessHistory: h.businessHistory, categories, plaid: true }
  const stmts: D1PreparedStatement[] = []
  for (const r of cand) {
    if (stmts.length >= RECAT_MAX_WRITES) break
    const u = planUpdate(db, r, ctx)
    if (u) stmts.push(u)
  }
  let written = 0
  for (let i = 0; i < stmts.length; i += RECAT_BATCH) {
    const res = await db.batch(stmts.slice(i, i + RECAT_BATCH))
    budget.used += 1
    for (const x of res) { const c = x.meta?.changes ?? 0; written += c; budget.written = (budget.written ?? 0) + c; rowsRead += readsOf(x) }
  }
  await walk?.save() // after the writes: a failed batch leaves the cursor, and the window is read again the next day
  // Counts only. rows_read: the D1 rows this pass read (meta.rows_read summed over its queries).
  log('recategorize', { candidates: cand.length, planned: stmts.length, written, rows_read: rowsRead })
  return written
}

const skip = (code: string, counts: Record<string, number> = {}): number => { log('recategorize_statements', { skipped: 1, ...counts }, code); return 0 }

/**
 * The statement part: one window of statement rows from the cursor (see the header). `writesLeft` = what the synced pass left of
 * RECAT_MAX_WRITES (the caller reads budget.written, which the synced pass adds to per batch, so a throw after a batch still counts). Production Worker only. Never throws for a missing recat_state table (migration 0010 not applied yet): it skips and logs.
 * Returns the number of rows written.
 */
export async function recategorizeStatements(db: D1Database, environment: string, now: Date, budget: QueryBudget = { used: 0 }, writesLeft = RECAT_MAX_WRITES): Promise<number> {
  if (environment !== RECAT_STMT_ENV) return 0
  if (writesLeft < STMT_WINDOW + 1) return skip('writes')
  if (budget.used + STMT_MAX_QUERIES > 1000 - OTHER_TICK_QUERIES) return skip('queries')
  let rowsRead = 0
  // 1. the cursor
  let cursor: [string, number] | null = null
  try {
    const c0 = await db.prepare(STMT_CURSOR_SQL).all<Row>()
    budget.used += 1
    rowsRead += readsOf(c0)
    const c = (c0.results ?? [])[0]
    if (c && c.posted_date !== null && c.posted_date !== undefined && c.rid !== null && c.rid !== undefined) cursor = [str(c.posted_date), Number(c.rid)]
  } catch (e) {
    if (/no such table/i.test(e instanceof Error ? e.message : String(e))) return skip('no_state') // migration 0010 not applied yet
    throw e
  }
  const [cd, cr] = cursor ?? STMT_START
  const saveCursor = async (to: [string, number] | null): Promise<void> => {
    if (to === null && cursor === null) return // already at the start: nothing to write
    await db.prepare(STMT_CURSOR_WRITE).bind(to === null ? null : to[0], to === null ? null : to[1], now.toISOString()).run()
    budget.used += 1
  }
  // 2. the window
  const w0 = await db.prepare(STMT_WINDOW_SQL).bind(cd, cr).all<Row>()
  budget.used += 1
  rowsRead += readsOf(w0)
  const win = w0.results ?? []
  if (win.length === 0) { await saveCursor(null); log('recategorize_statements', { window: 0, wrapped: cursor === null ? 0 : 1, rows_read: rowsRead }); return 0 }
  // 3. accounts and rules, capped: more than the caps skips the part, the cursor stays
  const [ac, ru] = await Promise.all([db.prepare(STMT_ACCOUNTS_SQL).all<Row>(), db.prepare(STMT_RULES_SQL).all<Row>()])
  budget.used += 2
  rowsRead += readsOf(ac) + readsOf(ru)
  if ((ac.results ?? []).length > STMT_ACCOUNTS_MAX) return skip('accounts_cap', { rows_read: rowsRead })
  if ((ru.results ?? []).length > STMT_RULES_MAX) return skip('rules_cap', { rows_read: rowsRead })
  const accounts = accountsOf(ac.results ?? [])
  const rules = rulesOf(ru.results ?? [])
  // 4. which rows this run takes, in window order: an ineligible row only passes; an eligible row is taken while the run's distinct history
  // lookups stay within STMT_KEY_LOOKUPS_MAX keys and STMT_NAME_LOOKUPS_MAX shown names (else the run stops here). Every taken row gets the full
  // order: rules, then history, then keywords, then Needs review, whatever the merchant's size.
  const keys = new Set<string>()
  const names = new Set<string>()
  const unreadable = nameUnreadable(rules)
  const keyOnly = new Set<string>() // ids of taken rows whose shown-name history the evidence cannot give exactly (EDGE-N)
  const taken: Row[] = []
  let stopped = false
  for (const r of win) {
    if (Number(r.eligible) !== 1) { taken.push(r); continue }
    const text = str(r.description)
    const m0 = text ? lookupOf(text) : null
    const mk = m0 && !m0.aggregator ? m0 : null
    const k = mk && mk.key !== '' ? mk.key : null
    const n0 = mk ? storeNameKey(mk.name) : ''
    const risky = mk !== null && n0 !== '' && [...(unreadable.get(n0) ?? [])].some((rk) => rk !== mk.key)
    const n = risky ? '' : n0 // a risky row looks nothing up by name
    if (risky) keyOnly.add(str(r.id))
    if (keys.size + (k !== null && !keys.has(k) ? 1 : 0) > STMT_KEY_LOOKUPS_MAX || names.size + (n !== '' && !names.has(n) ? 1 : 0) > STMT_NAME_LOOKUPS_MAX) { keyOnly.delete(str(r.id)); stopped = true; break }
    if (k !== null) keys.add(k)
    if (n !== '') names.add(n)
    taken.push(r)
  }
  // 5. the evidence: one read, the first and last STMT_EVIDENCE_ENDS entries of each lookup's range
  let history = emptyHistory()
  let businessHistory = emptyHistory()
  const newCut = () => ({ byKey: new Set<string>(), byName: new Set<string>(), mixed: { byKey: new Set<string>(), byName: new Set<string>() } })
  const cut = newCut()
  const businessCut = newCut()
  const held = { n: 0 }
  if (keys.size + names.size > 0) {
    const e0 = await db.prepare(STMT_EVIDENCE_SQL).bind(JSON.stringify([...keys]), JSON.stringify([...names])).all<Row>()
    budget.used += 1
    rowsRead += readsOf(e0)
    const business = new Set(accounts.filter((a) => a.purpose === 'business').map((a) => a.id))
    history = historyFromEnds(e0.results ?? [], cut, 'personal', business)
    businessHistory = historyFromEnds(e0.results ?? [], businessCut, 'business', business)
  }
  // 6. classify as the synced pass does (no Plaid category, ever)
  const ctx: Ctx = { accounts, byId: new Map(accounts.map((a) => [a.id, a])), rules, at: now.getTime(), history, categories: [], plaid: false, cut, held, businessHistory, businessCut }
  const ctxKeyOnly: Ctx = { ...ctx, history: { byKey: history.byKey, byName: new Map() }, businessHistory: { byKey: businessHistory.byKey, byName: new Map() } }
  const stmts: D1PreparedStatement[] = []
  for (const r of taken) {
    if (Number(r.eligible) !== 1) continue
    const only = keyOnly.has(str(r.id))
    const u = planUpdate(db, r, only ? ctxKeyOnly : ctx, only)
    if (u) stmts.push(u)
  }
  // 7. the cursor moves BEFORE the writes (a row that cannot be written cannot hold the walk): to the last row taken, or back to the newest when the window was short
  const last = taken[taken.length - 1]
  const atEnd = !stopped && win.length < STMT_WINDOW
  const wrapped = cursor !== null && atEnd // the log says wrapped only for a walk that came back round (a short window from the start is the whole table, not a wrap)
  await saveCursor(atEnd || !last ? null : [str(last.posted_date), Number(last.rid)])
  let written = 0
  if (stmts.length > 0) {
    const res = await db.batch(stmts)
    budget.used += 1
    for (const x of res) { const c = x.meta?.changes ?? 0; written += c; budget.written = (budget.written ?? 0) + c; rowsRead += readsOf(x) }
  }
  log('recategorize_statements', { window: win.length, taken: taken.length, stopped: stopped ? 1 : 0, key_lookups: keys.size, name_lookups: names.size, key_only: keyOnly.size, cut_short: held.n, planned: stmts.length, written, wrapped: wrapped ? 1 : 0, rows_read: rowsRead })
  return written
}
