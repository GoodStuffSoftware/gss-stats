// The reads behind the history layer (history.ts), shared by the bank sync Worker (D1 binding, bound ?1/?2) and the local
// statement-load tool (wrangler, the same SQL with the two JSON arrays spliced in as literals). Pure and I/O-free: no D1 types here,
// the callers run the SQL. One text, so the two sources categorize a row from the same evidence in the same way.
import type { AccountPurpose, MerchantRule, ReviewReason, TxnKind } from './types'
import { SPENDING_KINDS } from './types'
import { buildHistory, emptyHistory, historyKeysFor, historyNamesFor, type History } from './history'
import { sqlStr } from './sqlFile'

type Row = Record<string, unknown>
const s = (v: unknown): string => String(v)
const sn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const nn = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

// `+kind`: the unary plus keeps SQLite from choosing idx_txn_kind (a seven-value IN over most rows) instead of the merchant indexes.
export const HISTORY_GUARD = `category_source IN ('manual','rule') AND category_id IS NOT NULL AND +kind IN (${SPENDING_KINDS.map((k) => `'${k}'`).join(',')})`

/**
 * The history evidence (history.ts): the person- and rule-categorized spending rows of the merchant keys given as one JSON array
 * in ?1 (idx_txn_merchant) OR whose shown name, as lower(merchant_name), is one of the names in the JSON array ?2 (idx_txn_mname,
 * migration 0007; the expression must be spelled exactly so for the index to apply), grouped, so the read returns a few rows per
 * merchant, not every purchase. by_key = the row was reached by its key (else by name only: it feeds the name tier only).
 * Used by the sync's decide, by the re-categorize pass and by the statement load tool. 'auto' rows are never evidence; the kinds are
 * the spending kinds. Two disjoint branches (an OR of the two lookups makes SQLite fall back to the kind index, so each lookup is its
 * own branch, the second excluding the keys the first already read, so no row counts twice).
 */
// The business accounts are listed once per statement (not looked up per evidence row): the rows read stay those of the evidence.
const PURPOSE = `CASE WHEN account_id IN (SELECT id FROM accounts WHERE purpose = 'business') THEN 'business' ELSE 'personal' END`
export const HISTORY_SQL = `SELECT merchant_key, merchant_name, category_id, category_source, purpose, by_key, COUNT(*) AS n FROM (
      SELECT merchant_key, merchant_name, category_id, category_source, ${PURPOSE} AS purpose, 1 AS by_key FROM transactions
        WHERE merchant_key IN (SELECT value FROM json_each(?1)) AND ${HISTORY_GUARD}
      UNION ALL
      SELECT merchant_key, merchant_name, category_id, category_source, ${PURPOSE} AS purpose, 0 AS by_key FROM transactions
        WHERE lower(merchant_name) IN (SELECT value FROM json_each(?2)) AND merchant_key NOT IN (SELECT value FROM json_each(?1)) AND ${HISTORY_GUARD}
    ) GROUP BY merchant_key, merchant_name, category_id, category_source, purpose, by_key`

/** The active rules, whole (a small config table). */
export const RULES_SQL = `SELECT id, merchant_key, store_no, account_id, amount_min_cents, amount_max_cents, set_category_id, set_kind, debt_account_id,
    display_name, confidence, review, review_reason, source, active FROM merchant_rules WHERE active = 1`

/** The rows of RULES_SQL as the classifier's type. */
export const rulesOf = (rows: Row[]): MerchantRule[] => rows.map((r) => ({
  id: s(r.id), merchantKey: s(r.merchant_key), storeNo: sn(r.store_no), accountId: sn(r.account_id), amountMinCents: nn(r.amount_min_cents),
  amountMaxCents: nn(r.amount_max_cents), setCategoryId: sn(r.set_category_id), setKind: sn(r.set_kind) as TxnKind | null,
  debtAccountId: sn(r.debt_account_id), displayName: sn(r.display_name), confidence: Number(r.confidence), review: Number(r.review) === 1,
  reviewReason: sn(r.review_reason) as ReviewReason | null, source: s(r.source) as MerchantRule['source'], active: Number(r.active) === 1,
}))

const purposeOf = (v: unknown): AccountPurpose => (v === 'business' ? 'business' : 'personal')

/** The rows of HISTORY_SQL as the history layer's evidence, from accounts of one purpose only (a row with none counts personal). */
export const historyFromRows = (rows: Row[], purpose: AccountPurpose = 'personal'): History => buildHistory(rows.filter((x) => purposeOf(x.purpose) === purpose).map((x) => ({
  merchantKey: s(x.merchant_key), merchantName: s(x.merchant_name), categoryId: s(x.category_id), source: s(x.category_source), count: Number(x.n),
  viaKey: Number(x.by_key) === 1,
})))

/**
 * STMT_EVIDENCE_SQL rows (workers/banks/src/recategorize.ts) -> History. Each row is one lookup (by_key = 1: merchant key v; else shown
 * name v) with lo and hi, JSON arrays of [rowid, category_id, category_source, account_id]: the first and the last entries of that lookup's evidence
 * index range. The tally is lo and hi together, deduplicated by rowid (a short range appears in both), with buildHistory's filters: only
 * 'manual' and 'rule' rows, never an empty category. A lookup with no evidence rows gets no tally (the next tier may then decide).
 * `cut`, when given, collects the lookups cut short (EDGE-S): both ends hold entries and share none, so the range has 60 or more entries
 * (exactly 60 counts as cut, the safe side) and the tally is a sample. A cut lookup that stays undecided is not a "no": see recategorize.ts.
 */
export interface CutLookups {
  byKey: Set<string>
  byName: Set<string>
  /** Cut lookups that also held entries of the other purpose: the purpose's own sample may be lopsided, so they decide nothing. */
  mixed?: { byKey: Set<string>; byName: Set<string> }
}
export function historyFromEnds(rows: Row[], cut?: CutLookups, purpose: AccountPurpose = 'personal', business: ReadonlySet<string> = new Set()): History {
  const h = emptyHistory()
  for (const x of rows) {
    const seen = new Set<string>()
    const tally = { total: 0, manual: 0, byCategory: new Map<string, number>() }
    const lists = [x.lo, x.hi].map((col) => {
      const l = typeof col === 'string' ? (JSON.parse(col) as unknown) : []
      return Array.isArray(l) ? (l as unknown[]) : []
    })
    const ridOf = (e: unknown): string => (Array.isArray(e) ? s((e as unknown[])[0]) : '')
    const otherPurpose = (e: unknown): boolean => Array.isArray(e) && (business.has(s((e as unknown[])[3])) ? 'business' : 'personal') !== purpose
    if (cut && lists[0].length > 0 && lists[1].length > 0 && !lists[1].some((e) => lists[0].some((f) => ridOf(f) === ridOf(e)))) {
      ;(Number(x.by_key) === 1 ? cut.byKey : cut.byName).add(s(x.v))
      if (cut.mixed && lists.some((l) => l.some(otherPurpose))) (Number(x.by_key) === 1 ? cut.mixed.byKey : cut.mixed.byName).add(s(x.v))
    }
    for (const list of lists) {
      for (const e of list) {
        if (!Array.isArray(e)) continue
        const [rid, cat, src] = e as [unknown, unknown, unknown]
        if (seen.has(s(rid))) continue
        seen.add(s(rid))
        if (otherPurpose(e)) continue
        if (src !== 'manual' && src !== 'rule') continue
        if (!cat) continue
        tally.total += 1
        if (src === 'manual') tally.manual += 1
        tally.byCategory.set(s(cat), (tally.byCategory.get(s(cat)) ?? 0) + 1)
      }
    }
    if (tally.total === 0 || s(x.v) === '') continue
    ;(Number(x.by_key) === 1 ? h.byKey : h.byName).set(s(x.v), tally)
  }
  return h
}

/** The two JSON arrays HISTORY_SQL needs for these texts (descriptions, Plaid merchant names), or null when no text has a merchant key (no read). */
export function historyArgs(texts: Iterable<string | null | undefined>, rules: readonly MerchantRule[]): { keys: string[]; names: string[] } | null {
  const list = [...texts]
  const keys = historyKeysFor(list, rules)
  if (keys.length === 0) return null
  return { keys, names: historyNamesFor(list) }
}

/**
 * Longest literal read the tool sends, measured AFTER Windows command-line quoting (windowsArgLength): wrangler's argv must fit one
 * CreateProcess command line (32,767 characters), and the other arguments plus the node and wrangler paths need room, so the cap is
 * 28,000 escaped characters. D1 itself takes at most 100 KB per statement.
 */
export const LITERAL_READ_MAX = 28_000

/** The length of `arg` once Node quotes it for CreateProcess: every `"` becomes `\"`, and backslashes just before a quote double. */
export function windowsArgLength(arg: string): number {
  let extra = 0
  let run = 0
  for (const ch of arg) {
    if (ch === '\\') run++
    else {
      if (ch === '"') extra += run + 1
      run = 0
    }
  }
  return arg.length + extra + 2 + run // +2 for the wrapping quotes; trailing backslashes double before the closing quote
}

/**
 * HISTORY_SQL with ?1 and ?2 replaced by the two arrays as quoted JSON text (for a read that cannot bind, `wrangler d1 execute
 * --command`). One pass, so text inside a key can never be mistaken for a placeholder. Throws above LITERAL_READ_MAX.
 */
export function historySqlLiteral(keys: readonly string[], names: readonly string[]): string {
  const k = sqlStr(JSON.stringify(keys))
  const n = sqlStr(JSON.stringify(names))
  const sql = HISTORY_SQL.replace(/\?([12])/g, (_m, d: string) => (d === '1' ? k : n))
  if (windowsArgLength(sql) > LITERAL_READ_MAX) throw new RangeError('history read too large for one literal query')
  return sql
}
