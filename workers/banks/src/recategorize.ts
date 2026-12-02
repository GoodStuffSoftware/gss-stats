// The re-categorize pass (stage 1 of the sync categorization fix): give the bank-inserted rows that landed uncategorized, or in
// Needs review for want of a category, the category the shared classifier (classifyRow: rules, then the person's history) would
// give them today. It is the backfill for rows synced before the history layer existed, and it keeps working: a new rule or a new
// hand-categorized purchase reaches the older rows on the next pass.
//
// Whose rows: (1) synced rows: bank_txns.role 'inserted', live, in THIS Worker's Plaid environment (so a Worker that is off for an
// environment never writes that environment's rows), a spending kind, and either no category or a review for low_confidence or
// hidden_merchant. (2) statement rows (statement-imports-use-past-purchases): a transaction with no bank_txns row, or a 'matched' one
// (a statement row the bank confirmed), under the same kind and review conditions. Statement rows are included only when
// `opts.statements` is true AND the Worker's environment is RECAT_STMT_ENV ('production'): the caller passes statementsDue(now), the
// hourly slot (UTC minute under 10), never a pass that runs only because a sync inserted rows or a backfill filled some; and a
// sandbox Worker pointed at the shared database never writes real statement rows. Same order for both kinds (rules, then unambiguous
// manual/rule-filed history, then keywords, then Needs review); Plaid's category is a synced row's hint only, never a statement row's,
// not even a 'matched' row's stored pfc_*.
// Never: possible_duplicate, transfer_to_unknown_account or any other review reason (those wait for a person), and never a row a
// person touched (CANDIDATES below, repeated in the UPDATE). A person's manual edit always wins: the write is compare-and-set on
// updated_at with every guard repeated, so an edit made after the read makes the UPDATE match 0 rows.
// Review: a row leaves Needs review only when the fresh classification no longer raises one (a history, rule or Plaid hit lifts the
// confidence past the low_confidence line, or a rule names a hidden merchant). While the fresh classification still raises a review
// the row keeps it, with that reason. The pass never invents a reason it is not resolving: it skips a row whose fresh reason is a
// person-only one. Nothing here can set possible_duplicate: the same-day set is empty, because the candidates are only a slice of
// the day's rows (two genuine identical purchases synced apart must not be flagged by the order they happen to be read in).
//
// Plaid's category (stage 2): CANDIDATES also reads the stored pfc_* of the mapping (the join it already makes, no extra read). It is
// the hint after the rules and the history, before the keyword map, for synced rows only; a row it categorizes is saved 'auto'
// (PFC_CONFIDENCE), so it is never history evidence. All the guards, the compare-and-set and the caps below are unchanged by it.
//
// Cost: ONE read when there is nothing to do (the candidate read). That read is driven by the partial index idx_txn_recat
// (migration 0007), so it reads rows in proportion to the UNSETTLED rows, not to the size of the transactions table; the statement
// rows are already in that index, so including them adds the keyed bank_txns probe and the history read for their merchants, once an
// hour. With candidates: accounts + rules (parallel), one history read,
// one categories read (only when a synced candidate has a usable Plaid category), and one batch per RECAT_BATCH writes, at most RECAT_MAX_WRITES writes per pass (the rest wait for the next pass). RECAT_MAX_QUERIES
// is the worst case and is pinned by a test against the tick's reserve. Idempotent: a row whose new classification equals its
// stored one is not written, and a written row leaves the candidate set (or is re-read and left alone).
// Stuck rows (no category from rules or history) stay candidates, so the read is bounded: at most RECAT_READ_LIMIT newest rows.
import type { Account, MerchantRule } from '../../../src/lib/budget/types'
import { SPENDING_KINDS } from '../../../src/lib/budget/types'
import { classifyRow } from '../../../src/lib/budget/classifyRow'
import { pfcCategoryName, resolvePfcCategory } from '../../../src/lib/budget/plaidCategory'
import { SQL, accountsOf, loadHistory, nextStamp, pfcOf, readsOf, rulesOf, type QueryBudget } from './apply'
import { log } from './log'

/** The one Worker environment whose statement rows the pass may write (a sandbox Worker on the shared database never does). */
export const RECAT_STMT_ENV = 'production'
/** The hourly slot: the cron ticks whose UTC minute is under 10. Statement rows ride this slot only (not insert- or backfill-only passes). */
export const statementsDue = (now: Date): boolean => now.getUTCMinutes() < 10

export const RECAT_READ_LIMIT = 2000
export const RECAT_BATCH = 100
export const RECAT_MAX_WRITES = 500
/** Candidate read + accounts + rules + history + categories + ceil(RECAT_MAX_WRITES / RECAT_BATCH) batches. */
export const RECAT_MAX_QUERIES = 1 + 2 + 1 + 1 + RECAT_MAX_WRITES / RECAT_BATCH

const KINDS = SPENDING_KINDS.map((k) => `'${k}'`).join(',')
/** The review reasons a category settles. Every other reason (possible_duplicate, transfer_to_unknown_account, ...) waits for a person. */
const SETTLED_BY_CATEGORY = ['low_confidence', 'hidden_merchant']
const REASONS = SETTLED_BY_CATEGORY.map((r) => `'${r}'`).join(',')

/** The row `t` is one no person has touched and may still be re-categorized (used by the read and, with p = the id parameter, the write). */
export const RECAT_GUARD = (t: string, p: string): string => `${t}category_source IN ('none','auto') AND ${t}kind_source <> 'manual'
  AND instr(${t}updated_by,'@') = 0 AND ${t}note IS NULL AND ${t}included = 1 AND ${t}kind IN (${KINDS})
  AND (${t}needs_review = 0 OR ${t}review_reason IN (${REASONS}))
  AND NOT EXISTS (SELECT 1 FROM category_edits e WHERE e.txn_id = ${p})
  AND NOT EXISTS (SELECT 1 FROM receipt_matches m WHERE m.txn_id = ${p})`

/**
 * The unsettled rows. The partial index idx_txn_recat (migration 0007) holds exactly the rows the first two WHERE terms select (same
 * kinds, same expression), so the read is proportional to them, not to the table. `INDEXED BY` + `LEFT JOIN` pin the plan
 * (SQLite never reorders a LEFT JOIN): transactions is the outer table, driven by that index, then one keyed lookup of bank_txns by
 * txn_id; the environment's accounts (a few rows) are read once as a list, not once per candidate. Whatever the planner statistics say.
 * ?1 = the Worker's environment; ?2 = 1 to include statement rows (no bank_txns row, or a role other than 'inserted'), else 0. A database without the index fails
 * the read loudly (the pass is wrapped in its own try/catch: the sync is not affected).
 */
export const CANDIDATES = `SELECT t.id, t.account_id, t.posted_date, t.amount_cents, t.description, t.kind, t.category_id, t.category_source,
    t.rule_id, t.confidence, t.needs_review, t.review_reason, t.updated_at, b.role AS bank_role,
    b.pfc_primary, b.pfc_detailed, b.pfc_confidence, b.pfc_version
  FROM transactions t INDEXED BY idx_txn_recat LEFT JOIN bank_txns b ON b.txn_id = t.id
  WHERE t.kind IN (${KINDS}) AND (t.category_id IS NULL OR (t.needs_review = 1 AND t.review_reason IN (${REASONS})))
    AND ((b.role = 'inserted' AND b.state = 'live'
          AND b.bank_account_id IN (SELECT a.id FROM bank_accounts a JOIN bank_items i ON i.id = a.item_id WHERE i.environment = ?1))
      OR (?2 = 1 AND (b.txn_id IS NULL OR b.role <> 'inserted')))
    AND ${RECAT_GUARD('t.', 't.id')}
  ORDER BY t.posted_date DESC, t.id LIMIT ${RECAT_READ_LIMIT}`

/** Who the pass stamps on a row it wrote (no '@', so RECAT_GUARD still treats the row as nobody's edit). */
export const RECAT_WRITER = 'sync:recategorize'

/** Compare-and-set: ?2 = the updated_at read. Sets only the category, its review fields and the stamp, never a person-owned column. */
export const RECAT_UPDATE = `UPDATE transactions SET category_id = ?3, category_source = ?4, rule_id = ?5, confidence = ?6, needs_review = ?7,
    review_reason = ?8, updated_at = ?9, updated_by = '${RECAT_WRITER}'
  WHERE id = ?1 AND updated_at = ?2 AND kind = ?10 AND ${RECAT_GUARD('', '?1')}`

type Row = Record<string, unknown>
const str = (v: unknown): string => String(v)

/** Re-categorize this Worker's candidate rows (and, with opts.statements in the production environment, statement rows). Returns the number of rows written. */
export async function recategorize(db: D1Database, environment: string, now: Date, budget: QueryBudget = { used: 0 }, opts: { statements?: boolean } = {}): Promise<number> {
  const stmt = opts.statements === true && environment === RECAT_STMT_ENV
  const cand0 = await db.prepare(CANDIDATES).bind(environment, stmt ? 1 : 0).all<Row>()
  const cand = cand0.results ?? []
  budget.used += 1
  let rowsRead = readsOf(cand0)
  if (cand.length === 0) return 0
  const [ac, ru] = await Promise.all([db.prepare(SQL.accounts).all<Row>(), db.prepare(SQL.rules).all<Row>()])
  rowsRead += readsOf(ac) + readsOf(ru)
  const accounts: Account[] = accountsOf(ac.results ?? [])
  const rules: MerchantRule[] = rulesOf(ru.results ?? [])
  const h = await loadHistory(db, cand.map((r) => str(r.description)), rules)
  budget.used += 2 + h.queries
  rowsRead += h.rowsRead
  // Plaid's category as stored on each candidate's mapping (the same join, no extra read): the hint after rules and history. The
  // categories it resolves against are read once, and only when some SYNCED candidate has a category the classifier may use. A statement
  // row never uses Plaid's category (even a 'matched' one's stored pfc_*), so it neither asks for nor receives the hint.
  const synced = (r: Row): boolean => r.bank_role === 'inserted'
  let categories: Array<{ id: string; label: string }> = []
  if (cand.some((r) => synced(r) && pfcCategoryName(pfcOf(r)) !== null)) {
    const cr = await db.prepare(SQL.categories).all<Row>()
    rowsRead += readsOf(cr)
    categories = (cr.results ?? []).map((x) => ({ id: str(x.id), label: str(x.label) }))
    budget.used += 1
  }
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const stmts: D1PreparedStatement[] = []
  const at = now.getTime()
  for (const r of cand) {
    if (stmts.length >= RECAT_MAX_WRITES) break
    const acct = byId.get(str(r.account_id))
    if (!acct) continue
    // An empty same-day set: the candidates are a slice of the day's rows, so a "duplicate" found among them would be an artifact of
    // the read order, and possible_duplicate is a reason only a person clears.
    const c = classifyRow({ description: str(r.description), amountCents: Number(r.amount_cents), postedDate: str(r.posted_date) },
      acct, accounts, rules, new Set<string>(), { history: h.history, plaidCategoryId: synced(r) ? resolvePfcCategory(pfcOf(r), categories) : null })
    // A different kind means the classifier's view of the row changed (a rule now sets a kind): that is not this pass's call.
    if (c.cat.kind !== str(r.kind) || !c.cat.categoryId) continue
    // The review follows the fresh classification: kept, with its reason, while it still raises one; cleared only when it no longer does.
    const reason = c.flags.needsReview ? c.flags.reason : null
    const stored = r.review_reason === null || r.review_reason === undefined ? null : str(r.review_reason)
    if (reason !== null && !SETTLED_BY_CATEGORY.includes(reason) && reason !== stored) continue // a reason this pass does not resolve: leave the row
    const review = reason !== null
    const unchanged = c.cat.categoryId === (r.category_id === null ? null : str(r.category_id)) && c.cat.categorySource === str(r.category_source)
      && Number(r.needs_review) === (review ? 1 : 0) && stored === reason
    if (unchanged) continue
    stmts.push(db.prepare(RECAT_UPDATE).bind(str(r.id), str(r.updated_at), c.cat.categoryId, c.cat.categorySource, c.cat.ruleId, c.confidence,
      review ? 1 : 0, reason, nextStamp(str(r.updated_at), at), str(r.kind)))
  }
  let written = 0
  for (let i = 0; i < stmts.length; i += RECAT_BATCH) {
    const res = await db.batch(stmts.slice(i, i + RECAT_BATCH))
    budget.used += 1
    for (const x of res) { written += x.meta?.changes ?? 0; rowsRead += readsOf(x) }
  }
  // Counts only. rows_read: the D1 rows this pass read (meta.rows_read summed over its queries).
  log('recategorize', { candidates: cand.length, statements: cand.filter((r) => !synced(r)).length, planned: stmts.length, written, rows_read: rowsRead })
  return written
}
