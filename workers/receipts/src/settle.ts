// Settling Needs-review rows (plan: receipts-email-first, section 2; review B2, B3, B4, S1, S4, N2).
// The one place the receipts Worker writes `transactions` besides autoApplyMatches. It reads STORED suggestions (it never re-runs the matcher),
// decides with the pure rules in src/lib/budget/receiptResolve.ts, and writes one D1 batch per row, compare-and-set on the row's updated_at.
// Rules this file keeps:
//  - Only a Strong, unique, email-sourced match on a settled-eligible, non-pending, not-manual review row; never possible_duplicate,
//    transfer_to_unknown_account or the literal 'rule'; an opted-in rule admits only a row carrying that rule's own message.
//  - Never overwrites a manual category or a person's edit (AUTO_ROW_GUARD + the stamp compare). `category_source` becomes 'auto', so history
//    never counts a settle as evidence and recategorize skips the row (any receipt_matches row excludes it).
//  - A row that was ever settled and undone is never settled again (receipt_review_applies).
//  - D1 read budget: one candidate read for both purposes (idx_txn_review, then idx_match_txn), one receipts read, one items read, and the
//    rules and history reads only when a household candidate needs them. At most MAX_SETTLES household settles and, on their own,
//    MAX_BUSINESS_SETTLES business settles per call; stops at the caller's deadline.
//  - No private data in logs: counts and fixed codes only.
import { HINT_MIN_SHARE, SETTLE_MIN_SCORE, SETTLE_REASONS, NEVER_SETTLE_REASONS, chooseSettleCategory, isSettleEligible, sellerIdentity, type OptInRules, type SettleCandidate, type SettleChoice } from '../../../src/lib/budget/receiptResolve'
import { BUSINESS_CAT_SQL, HINT_TO_LINE, businessHint, isBusinessCategory, purposeFits } from '../../../src/lib/budget/business'
import { AUTO_MIN_SCORE, hintShare, type ReceiptItem } from '../../../src/lib/budget/receiptMatch'
import { HISTORY_SQL, RULES_SQL, historyArgs, historyFromRows, rulesOf } from '../../../src/lib/budget/historyRead'
import { addDays } from '../../../src/lib/budget/dates'
import { emptyHistory, type History } from '../../../src/lib/budget/history'
import type { MerchantRule } from '../../../src/lib/budget/types'
import { log } from './log'
import { ACTOR, AUTO_ROW_GUARD, ITEMS_SQL, nextStamp } from './store'

/** RECEIPTS_REVIEW_AUTO_APPLY: only the string "1" turns the settle on. */
export const reviewAutoApplyEnabled = (v: string | undefined | null): boolean => v === '1'
/** Most household settles one call makes. */
export const MAX_SETTLES = 50
/** Most business settles one call makes, counted apart from the household ones. */
export const MAX_BUSINESS_SETTLES = 50
/** Most household candidates one call reads (the rest wait for the next call). */
export const MAX_CANDIDATES = 200
/** Business rows have their own share of the read, so they never take a household row's place. More than one call settles, so an overflow shows as `capped`. */
export const MAX_BUSINESS_CANDIDATES = 200
/** Posted-date windows of the two tiers (days back). */
export const TICK_DAYS = 14
export const DAILY_DAYS = 365
/** KV key (RECEIPT_IMAGES_KV) holding the UTC day the daily tier last finished. */
export const SETTLE_DAY_KEY = 'settle/day'

type Db = D1Database
type Row = Record<string, unknown>
const s = (v: unknown): string => String(v)
const sn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))

const qs = (list: readonly string[]): string => list.map((r) => `'${r}'`).join(',')

/**
 * The review-reason test, in SQL (B2): a plain reason, or an opted-in rule that still asks for review AND whose own message is the row's
 * reason; never the listed reasons. `t` is the transactions alias.
 */
export const SETTLE_REASON_SQL = `(t.review_reason IN (${qs(SETTLE_REASONS)})
       OR EXISTS (SELECT 1 FROM receipt_settle_rules s JOIN merchant_rules mr ON mr.id = s.rule_id
                  WHERE s.rule_id = t.rule_id AND mr.review = 1 AND mr.active = 1 AND mr.review_reason IS NOT NULL AND t.review_reason = mr.review_reason))
  AND coalesce(t.review_reason, '') NOT IN (${qs(NEVER_SETTLE_REASONS)})`

/** The opted-in rules that still flag rows, with their own message (one small read; `receipt_settle_rules` is empty until the landing data write). */
export const OPT_IN_SQL = `SELECT s.rule_id AS rule_id, mr.review_reason AS review_reason FROM receipt_settle_rules s JOIN merchant_rules mr ON mr.id = s.rule_id
WHERE mr.review = 1 AND mr.active = 1`

const ITEM_CENTS = 'abs(coalesce(amount_cents, 0))'
/**
 * businessChoice's test in SQL, so a business row its receipt cannot file takes no business candidate slot: one hint that has a line
 * holds HINT_MIN_SHARE of the item amounts, and a business category already on the row is that line. receipt_items by primary key.
 */
const BUSINESS_LINE_SQL = `EXISTS (SELECT 1 FROM receipt_items i WHERE i.receipt_id = m.receipt_id GROUP BY i.category_hint
    HAVING i.category_hint IN (${qs(Object.keys(HINT_TO_LINE))}) AND sum(${ITEM_CENTS}) > 0
      AND sum(${ITEM_CENTS}) * 1.0 / (SELECT sum(${ITEM_CENTS}) FROM receipt_items WHERE receipt_id = m.receipt_id) >= ${HINT_MIN_SHARE}
      AND (coalesce(${BUSINESS_CAT_SQL('t.category_id')}, 0) = 0
        OR t.category_id = CASE i.category_hint ${Object.entries(HINT_TO_LINE).map(([h, l]) => `WHEN '${h}' THEN '${l}'`).join(' ')} END))`

/**
 * Candidates: a review row (not pending, not manual) with ONE open suggested match, to an email receipt, rule 'exact', Strong, whole amount, that
 * is also the receipt's only open match, and no earlier settle or undo of the row (S1). ?1 posted-date floor, ?2 JSON txn ids or NULL, ?3 min
 * score, ?4 household limit, ?5 business limit. idx_txn_review, then idx_match_txn; the receipt joins on its primary key. `business` = 1 marks a
 * business account's row: it settles on the receipt's Schedule C line only, never on household rules or history. Each side is numbered on its
 * own, newest first (rowid breaks a tie, the index's own order), and household rows come back first, so business rows never take a household
 * row's place in the read. A business row with no line to take is left out before the numbering.
 */
export const RESOLVE_CANDIDATES_SQL = `SELECT * FROM (SELECT t.id AS txn_id, t.account_id, t.amount_cents, t.kind, t.kind_source, t.category_id, t.category_source, t.rule_id, t.confidence,
       t.review_reason, t.updated_at, t.pending, t.needs_review, t.merchant_key, t.merchant_name,
       m.id AS match_id, m.receipt_id, m.score, m.rule AS match_rule, m.share_cents,
       r.merchant AS r_merchant, r.sender_domain AS r_sender_domain, r.source AS r_source,
       t.account_id IN (SELECT id FROM accounts WHERE purpose = 'business') AS business,
       row_number() OVER (PARTITION BY t.account_id IN (SELECT id FROM accounts WHERE purpose = 'business') ORDER BY t.posted_date DESC, t.rowid DESC) AS rn
FROM transactions t INDEXED BY idx_txn_review
JOIN receipt_matches m ON m.txn_id = t.id AND m.status = 'suggested'
JOIN receipts r ON r.id = m.receipt_id AND r.source = 'email' AND r.status IN ('unmatched','suggested')
WHERE t.needs_review = 1 AND t.pending = 0 AND t.posted_date >= ?1
  AND (?2 IS NULL OR t.id IN (SELECT value FROM json_each(?2)))
  AND t.kind IN ('spend','fee') AND t.kind_source <> 'manual' AND t.category_source <> 'manual'
  AND ${SETTLE_REASON_SQL}
  AND m.rule = 'exact' AND m.score >= ?3 AND m.share_cents = abs(t.amount_cents)
  AND NOT EXISTS (SELECT 1 FROM receipt_matches o WHERE o.txn_id = t.id AND o.status IN ('suggested','applied') AND o.id <> m.id)
  AND NOT EXISTS (SELECT 1 FROM receipt_matches o WHERE o.receipt_id = m.receipt_id AND o.status IN ('suggested','applied') AND o.id <> m.id)
  AND NOT EXISTS (SELECT 1 FROM receipt_review_applies u WHERE u.txn_id = t.id)
  AND (t.account_id NOT IN (SELECT id FROM accounts WHERE purpose = 'business') OR ${BUSINESS_LINE_SQL}))
WHERE rn <= CASE business WHEN 1 THEN ?5 ELSE ?4 END
ORDER BY business, rn`

/**
 * The settle batch, one row. Every statement after the first is guarded by the row still carrying THIS settle's stamp and updated_by, so a
 * row that changed in between (or whose first statement did not match) gets none of them. ?1 txn, ?2 category, ?3 confidence (the score),
 * ?4 new stamp, ?5 the updated_at the read saw, ?6 match, ?7 receipt.
 */
export const SETTLE_TXN_SQL = `UPDATE transactions AS t SET category_id = ?2, category_source = 'auto', rule_id = NULL, confidence = ?3, needs_review = 0,
  review_reason = NULL, updated_at = ?4, updated_by = '${ACTOR}'
WHERE t.id = ?1 AND t.updated_at = ?5 AND t.needs_review = 1 AND t.pending = 0 AND ${AUTO_ROW_GUARD}
  AND (t.account_id IN (SELECT id FROM accounts WHERE purpose = 'business')) = ${BUSINESS_CAT_SQL('?2')}
  AND EXISTS (SELECT 1 FROM receipt_matches m WHERE m.id = ?6 AND m.status = 'suggested')
  AND EXISTS (SELECT 1 FROM receipts r WHERE r.id = ?7 AND r.source = 'email' AND r.status IN ('unmatched','suggested'))`
const STAMPED = `EXISTS (SELECT 1 FROM transactions x WHERE x.id = ?1 AND x.updated_at = ?4 AND x.updated_by = '${ACTOR}')`
export const SETTLE_MATCH_SQL = `UPDATE receipt_matches SET status = 'applied', decided_at = ?4, decided_by = '${ACTOR}'
WHERE id = ?6 AND status = 'suggested' AND ${STAMPED}`
export const SETTLE_RECEIPT_SQL = `UPDATE receipts SET status = 'applied', updated_at = ?4, updated_by = '${ACTOR}'
WHERE id = ?7 AND source = 'email' AND status IN ('unmatched','suggested') AND ${STAMPED}
  AND EXISTS (SELECT 1 FROM receipt_matches m WHERE m.id = ?6 AND m.status = 'applied' AND m.decided_by = '${ACTOR}')`
/** ?8 the previous category (the read's value: the UPDATE has already run). */
export const SETTLE_AUDIT_SQL = `INSERT INTO category_edits (txn_id, old_category_id, new_category_id, old_kind, new_kind, rule_id, edited_at, edited_by)
SELECT ?1, ?8, ?2, kind, kind, NULL, ?4, '${ACTOR}' FROM transactions WHERE id = ?1 AND updated_at = ?4 AND updated_by = '${ACTOR}'`
/** ?8 prev category, ?9 prev source, ?10 prev rule id, ?11 prev confidence, ?12 prev reason, ?13 basis. The undo stash (B1: undo does not test applied_stamp). */
export const SETTLE_STASH_SQL = `INSERT INTO receipt_review_applies (match_id, txn_id, receipt_id, prev_category_id, prev_category_source, prev_rule_id, prev_confidence,
  prev_review_reason, new_category_id, category_basis, applied_stamp, applied_at)
SELECT ?6, ?1, ?7, ?8, ?9, ?10, ?11, ?12, ?2, ?13, ?4, ?4
WHERE ${STAMPED} AND EXISTS (SELECT 1 FROM receipt_matches m WHERE m.id = ?6 AND m.status = 'applied' AND m.decided_by = '${ACTOR}')`
export const SETTLE_LOOKUP_SQL = `UPDATE txn_email_lookups SET state = 'found', updated_at = ?4 WHERE txn_id = ?1 AND state = 'pending' AND ${STAMPED}`

export interface SettleEnv {
  BUDGET_DB: Db
  RECEIPTS_AUTO_MIN_SCORE?: string
}
export interface SettleOptions {
  /** 'tick': rows posted in the last 14 days; 'daily': the last 365 days. Default 'tick'. */
  tier?: 'tick' | 'daily'
  /** Only these transactions (any age within a year), e.g. the rows the lookup pass touched. */
  txnIds?: readonly string[]
  /** Date.now() deadline: no new row is started after it. */
  deadlineMs?: number
  /** Replaces both per-call limits; household and business rows are still counted apart. */
  maxSettles?: number
}
export interface SettleResult {
  considered: number
  settled: number
  /** True when a settle limit or the deadline stopped the call with candidates left (the daily tier then runs again next tick). */
  capped: boolean
}

const minScoreOf = (env: SettleEnv): number => {
  const n = Number(env.RECEIPTS_AUTO_MIN_SCORE)
  return Number.isFinite(n) ? Math.max(SETTLE_MIN_SCORE, AUTO_MIN_SCORE, Math.floor(n)) : SETTLE_MIN_SCORE
}

/**
 * Settle every eligible review row (see the file header). Never throws on a row: a constraint or a changed row skips that row only. Returns
 * counts. With nothing to do it reads once and stops.
 */
export async function resolveReviewMatches(env: SettleEnv, now: Date, opts: SettleOptions = {}): Promise<SettleResult> {
  const db = env.BUDGET_DB
  const out: SettleResult = { considered: 0, settled: 0, capped: false }
  const ids = opts.txnIds ? [...new Set(opts.txnIds)].slice(0, 500) : null
  if (ids && ids.length === 0) return out
  const days = opts.txnIds || opts.tier === 'daily' ? DAILY_DAYS : TICK_DAYS
  const since = addDays(now.toISOString().slice(0, 10), -days)
  const minScore = minScoreOf(env)
  const cand = (await db.prepare(RESOLVE_CANDIDATES_SQL).bind(since, ids ? JSON.stringify(ids) : null, minScore, MAX_CANDIDATES, MAX_BUSINESS_CANDIDATES).all<Row>()).results
  out.considered = cand.length
  if (cand.length === 0) return out

  // The opt-in map only when a candidate got in by a rule (the reason test in SQL already pinned it; this mirrors it in isSettleEligible).
  const needRules = cand.some((c) => !SETTLE_REASONS.includes(sn(c.review_reason) ?? ''))
  const optIn: OptInRules = needRules
    ? new Map((await db.prepare(OPT_IN_SQL).all<Row>()).results.map((r) => [s(r.rule_id), sn(r.review_reason)] as const))
    : new Map()

  const eligible = cand.filter((c) => {
    const sc: SettleCandidate = {
      row: {
        kind: s(c.kind), kindSource: s(c.kind_source), categorySource: s(c.category_source), needsReview: Number(c.needs_review) === 1, pending: Number(c.pending) === 1,
        reviewReason: sn(c.review_reason), ruleId: sn(c.rule_id), merchantKey: s(c.merchant_key), merchantName: s(c.merchant_name),
      },
      match: { rule: s(c.match_rule), score: Number(c.score), shareCents: Number(c.share_cents), amountCents: Number(c.amount_cents), openOnRow: 1, openOnReceipt: 1 },
      receipt: { source: s(c.r_source), merchant: sn(c.r_merchant), senderDomain: sn(c.r_sender_domain) },
    }
    return isSettleEligible(sc, optIn, minScore)
  })
  if (eligible.length === 0) return out

  // Items for every eligible receipt, one read.
  const receiptIds = [...new Set(eligible.map((c) => s(c.receipt_id)))]
  const itemsBy = new Map<string, ReceiptItem[]>()
  for (const i of (await db.prepare(ITEMS_SQL).bind(JSON.stringify(receiptIds)).all<Row>()).results) {
    const k = s(i.receipt_id)
    itemsBy.set(k, [...(itemsBy.get(k) ?? []), {
      description: s(i.description), amountCents: i.amount_cents === null || i.amount_cents === undefined ? null : Number(i.amount_cents),
      quantity: i.quantity === null || i.quantity === undefined ? null : Number(i.quantity), categoryHint: sn(i.category_hint),
    }])
  }

  // Categories, then rules and seller history, once, and only now that something needs them.
  const categoryIds = new Set((await db.prepare(`SELECT id FROM categories WHERE archived = 0`).all<{ id: string }>()).results.map((r) => r.id))
  // Only household rows reach the chooser, so only personal rules do, and a call with business rows alone reads neither.
  const home = eligible.filter((c) => Number(c.business) !== 1)
  const rules: MerchantRule[] = home.length ? rulesOf((await db.prepare(RULES_SQL).all<Row>()).results).filter((r) => purposeFits(r.setCategoryId, 'personal')) : []
  let history: History = emptyHistory()
  const args = historyArgs(home.map((c) => sn(c.r_merchant)).filter((x) => sellerIdentity(x) !== null), rules)
  if (args) history = historyFromRows((await db.prepare(HISTORY_SQL).bind(JSON.stringify(args.keys), JSON.stringify(args.names)).all<Row>()).results)

  // Household first (the read's order), and each side has its own limit.
  const household = { left: opts.maxSettles ?? MAX_SETTLES }
  const business = { left: opts.maxSettles ?? MAX_BUSINESS_SETTLES }
  for (const c of eligible) {
    if (opts.deadlineMs !== undefined && Date.now() >= opts.deadlineMs) { out.capped = true; break }
    const side = Number(c.business) === 1 ? business : household
    if (side.left <= 0) { out.capped = true; continue }
    const items = itemsBy.get(s(c.receipt_id)) ?? []
    const choice = Number(c.business) === 1
      ? businessChoice(items, sn(c.category_id), categoryIds)
      : chooseSettleCategory({
        accountId: s(c.account_id), amountCents: Number(c.amount_cents), sellerName: sn(c.r_merchant), currentCategoryId: sn(c.category_id), items,
      }, { rules, history, categoryIds })
    if (!choice) continue
    const stamp = nextStamp(s(c.updated_at), now.getTime())
    const txn = s(c.txn_id)
    const b = (sql: string, n: number): D1PreparedStatement => db.prepare(sql).bind(...[txn, choice.categoryId, Number(c.score), stamp, s(c.updated_at), Number(c.match_id), s(c.receipt_id),
      sn(c.category_id), s(c.category_source), sn(c.rule_id), Number(c.confidence), sn(c.review_reason), choice.basis].slice(0, n))
    try {
      const res = await db.batch([
        b(SETTLE_TXN_SQL, 7), b(SETTLE_MATCH_SQL, 6), b(SETTLE_RECEIPT_SQL, 7), b(SETTLE_AUDIT_SQL, 8), b(SETTLE_STASH_SQL, 13), b(SETTLE_LOOKUP_SQL, 4),
      ])
      if ((res[0].meta?.changes ?? 0) > 0) { out.settled++; side.left-- }
    } catch (e) {
      // A constraint (another receipt applied to the row meanwhile) rolls this row back; the rest go on. A missing table means migration 0013 is not applied.
      if (/no such (table|column)/i.test(e instanceof Error ? e.message : '')) log('settle_schema_old', {}, 'schema_old')
    }
  }
  if (out.settled > 0) log('settled', { settled: out.settled })
  return out
}

/** A business row's settle: the line of the receipt's dominant item hint, for a clear basket only. A business category already
 *  on the row (a rule's, history's) is never replaced: a different line leaves the row in review. */
function businessChoice(items: readonly ReceiptItem[], current: string | null, categoryIds: ReadonlySet<string>): SettleChoice | null {
  const { hint, share } = hintShare(items)
  const line = share >= HINT_MIN_SHARE ? businessHint(hint) : null
  if (!line || !categoryIds.has(line) || (isBusinessCategory(current) && current !== line)) return null
  return { categoryId: line, basis: line === current ? 'kept' : 'receipt_hint' }
}

/** Which tier this tick runs: 'daily' the first tick of each UTC day (KV `settle/day`; without KV, the 04:xx UTC tick), else 'tick'. */
export async function settleTier(kv: KVNamespace | undefined, now: Date): Promise<{ tier: 'tick' | 'daily'; day: string }> {
  const day = now.toISOString().slice(0, 10)
  if (!kv) return { tier: now.getUTCHours() === 4 ? 'daily' : 'tick', day }
  try {
    return { tier: (await kv.get(SETTLE_DAY_KEY)) === day ? 'tick' : 'daily', day }
  } catch {
    return { tier: 'tick', day }
  }
}

/** Record that the daily tier finished for `day` (only when it was not capped, so the next tick continues a long backlog). Best effort. */
export async function markSettleDay(kv: KVNamespace | undefined, day: string): Promise<void> {
  if (!kv) return
  try { await kv.put(SETTLE_DAY_KEY, day, { expirationTtl: 3 * 86_400 }) } catch { /* the daily tier just runs again */ }
}
