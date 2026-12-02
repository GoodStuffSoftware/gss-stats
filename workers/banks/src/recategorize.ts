// The re-categorize pass (stage 1 of the sync categorization fix): give the bank-inserted rows that landed uncategorized, or in
// Needs review for want of a category, the category the shared classifier (classifyRow: rules, then the person's history) would
// give them today. It is the backfill for rows synced before the history layer existed, and it keeps working: a new rule or a new
// hand-categorized purchase reaches the older rows on the next pass.
//
// Whose rows: bank_txns.role 'inserted', live, in THIS Worker's Plaid environment (so a Worker that is off for an environment never
// writes that environment's rows), a spending kind, and either no category or a review for low_confidence or hidden_merchant.
// Never: possible_duplicate, transfer_to_unknown_account or any other review reason (those wait for a person), and never a row a
// person touched (CANDIDATES below, repeated in the UPDATE). A person's manual edit always wins: the write is compare-and-set on
// updated_at with every guard repeated, so an edit made after the read makes the UPDATE match 0 rows.
//
// Plaid's category (stage 2): CANDIDATES also reads the stored pfc_* of the mapping (the join it already makes, no extra read). It is
// the hint after the rules and the history, before the keyword map; a row it categorizes is saved 'auto' (PFC_CONFIDENCE), so it is
// never history evidence. All the guards, the compare-and-set and the caps below are unchanged by it.
//
// Cost: ONE read when there is nothing to do (the candidate read). With candidates: accounts + rules (parallel), one history read,
// one categories read (only when a candidate has a usable Plaid category), and one batch per RECAT_BATCH writes, at most RECAT_MAX_WRITES writes per pass (the rest wait for the next pass). RECAT_MAX_QUERIES
// is the worst case and is pinned by a test against the tick's reserve. Idempotent: a row whose new classification equals its
// stored one is not written, and a written row leaves the candidate set (or is re-read and left alone).
// Stuck rows (no category from rules or history) cost only the read, so the read is bounded: at most RECAT_READ_LIMIT newest rows.
import type { Account, MerchantRule } from '../../../src/lib/budget/types'
import { SPENDING_KINDS } from '../../../src/lib/budget/types'
import { classifyRow } from '../../../src/lib/budget/classifyRow'
import { pfcCategoryName, resolvePfcCategory } from '../../../src/lib/budget/plaidCategory'
import { sameDayKey } from '../../../src/lib/budget/review'
import { SQL, accountsOf, loadHistory, nextStamp, pfcOf, rulesOf, type QueryBudget } from './apply'
import { log } from './log'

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

export const CANDIDATES = `SELECT t.id, t.account_id, t.posted_date, t.amount_cents, t.description, t.kind, t.category_id, t.category_source,
    t.rule_id, t.confidence, t.needs_review, t.review_reason, t.updated_at, b.pfc_primary, b.pfc_detailed, b.pfc_confidence, b.pfc_version
  FROM bank_txns b JOIN bank_accounts a ON a.id = b.bank_account_id JOIN bank_items i ON i.id = a.item_id JOIN transactions t ON t.id = b.txn_id
  WHERE b.role = 'inserted' AND b.state = 'live' AND i.environment = ?1
    AND (t.category_id IS NULL OR (t.needs_review = 1 AND t.review_reason IN (${REASONS})))
    AND ${RECAT_GUARD('t.', 't.id')}
  ORDER BY t.posted_date DESC, t.id LIMIT ${RECAT_READ_LIMIT}`

/** Compare-and-set: ?2 = the updated_at read. Sets only the category and its review fields, never a person-owned column. */
export const RECAT_UPDATE = `UPDATE transactions SET category_id = ?3, category_source = ?4, rule_id = ?5, confidence = ?6, needs_review = ?7,
    review_reason = ?8, updated_at = ?9
  WHERE id = ?1 AND updated_at = ?2 AND kind = ?10 AND ${RECAT_GUARD('', '?1')}`

type Row = Record<string, unknown>
const str = (v: unknown): string => String(v)

/** Re-categorize this Worker's candidate rows. Returns the number of rows written. */
export async function recategorize(db: D1Database, environment: string, now: Date, budget: QueryBudget = { used: 0 }): Promise<number> {
  const cand = (await db.prepare(CANDIDATES).bind(environment).all<Row>()).results ?? []
  budget.used += 1
  if (cand.length === 0) return 0
  const [ac, ru] = await Promise.all([db.prepare(SQL.accounts).all<Row>(), db.prepare(SQL.rules).all<Row>()])
  const accounts: Account[] = accountsOf(ac.results ?? [])
  const rules: MerchantRule[] = rulesOf(ru.results ?? [])
  const h = await loadHistory(db, cand.map((r) => str(r.description)), rules)
  budget.used += 2 + h.queries
  // Plaid's category as stored on each candidate's mapping (the same join, no extra read): the hint after rules and history. The
  // categories it resolves against are read once, and only when some candidate has a category the classifier may use.
  let categories: Array<{ id: string; label: string }> = []
  if (cand.some((r) => pfcCategoryName(pfcOf(r)) !== null)) {
    categories = ((await db.prepare(SQL.categories).all<Row>()).results ?? []).map((x) => ({ id: str(x.id), label: str(x.label) }))
    budget.used += 1
  }
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const stmts: D1PreparedStatement[] = []
  const seen = new Set<string>()
  const at = now.getTime()
  for (const r of cand) {
    if (stmts.length >= RECAT_MAX_WRITES) break
    const acct = byId.get(str(r.account_id))
    if (!acct) continue
    const c = classifyRow({ description: str(r.description), amountCents: Number(r.amount_cents), postedDate: str(r.posted_date) },
      acct, accounts, rules, seen, { history: h.history, plaidCategoryId: resolvePfcCategory(pfcOf(r), categories) })
    seen.add(sameDayKey(acct.id, str(r.posted_date), Number(r.amount_cents)))
    // A different kind means the classifier's view of the row changed (a rule now sets a kind): that is not this pass's call.
    if (c.cat.kind !== str(r.kind) || !c.cat.categoryId) continue
    const stillReview = c.flags.needsReview && !SETTLED_BY_CATEGORY.includes(c.flags.reason ?? '')
    const reason = stillReview ? c.flags.reason : null
    const unchanged = c.cat.categoryId === (r.category_id === null ? null : str(r.category_id)) && c.cat.categorySource === str(r.category_source)
      && Number(r.needs_review) === (stillReview ? 1 : 0) && (r.review_reason === null ? null : str(r.review_reason)) === reason
    if (unchanged) continue
    stmts.push(db.prepare(RECAT_UPDATE).bind(str(r.id), str(r.updated_at), c.cat.categoryId, c.cat.categorySource, c.cat.ruleId, c.confidence,
      stillReview ? 1 : 0, reason, nextStamp(str(r.updated_at), at), str(r.kind)))
  }
  let written = 0
  for (let i = 0; i < stmts.length; i += RECAT_BATCH) {
    const res = await db.batch(stmts.slice(i, i + RECAT_BATCH))
    budget.used += 1
    for (const x of res) written += x.meta?.changes ?? 0
  }
  log('recategorize', { candidates: cand.length, planned: stmts.length, written })
  return written
}
