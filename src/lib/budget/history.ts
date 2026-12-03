// The history layer of the categorizer: "what did the person (or one of their rules) file this merchant under before?"
// Pure and I/O-free; the callers load the evidence: the statement load tool reads it once at build time (--context), the bank sync and
// the hourly re-categorize pass (statement rows included) by one indexed read. All three then run the same classifier.
//
// Order in classifyRow: the person's rules, then this layer, then Plaid's category hint (stage 2 slot), then the keyword
// map, then low confidence / Needs review.
//
// EVIDENCE is only a row a person or a rule categorized (category_source 'manual' or 'rule'). A row this layer (or the
// keyword map) categorized is 'auto' and never counts, otherwise one wrong guess would reinforce itself row after row.
//
// UNAMBIGUOUS means: one category holds at least HISTORY_MIN_SHARE (80%) of at least HISTORY_MIN_ROWS (2) evidence
// rows, or the evidence is a single manual pick. Why these numbers: with 2 rows the share forces both to agree (1 of 2
// is 50%); with 5 rows one stray row is tolerated (4 of 5 = 80%) but a 3-2 split is not. A lone rule row is not enough,
// because a rule can be broad; a lone manual pick is a deliberate choice by a person about this very merchant. Anything
// else is ambiguous and the row stays in Needs review: a wrong silent category costs more than one more row to look at.
//
// LOOKUP is by the row's merchant_key first, then by the shown merchant name (storeNameKey, the identity the Merchant
// filter uses). The first tier that has any evidence decides, even when that evidence is ambiguous (it does not fall
// through to a looser tier that could contradict it). A row with no visible merchant (aggregator) never uses history.
import type { MerchantRule } from './types'
import { merchantKey, storeNameKey, type MerchantKey } from './merchant'
import { normalizeDescription } from './normalize'

export const HISTORY_MIN_ROWS = 2
export const HISTORY_MIN_SHARE = 0.8

export interface HistoryRow {
  merchantKey: string
  merchantName: string
  categoryId: string
  /** Only 'manual' and 'rule' rows are evidence; others are ignored by buildHistory. */
  source: string
  /** How many rows this entry stands for (a grouped read); default 1. */
  count?: number
  /** False when the read returned this row only because its shown name matched (not its merchant key): it then feeds the name tier only. Default true. */
  viaKey?: boolean
}

export interface Tally { total: number; manual: number; byCategory: Map<string, number> }
export interface History { byKey: Map<string, Tally>; byName: Map<string, Tally> }

export const emptyHistory = (): History => ({ byKey: new Map(), byName: new Map() })

function add(m: Map<string, Tally>, k: string, categoryId: string, manual: boolean, n: number): void {
  if (k === '') return
  let t = m.get(k)
  if (!t) { t = { total: 0, manual: 0, byCategory: new Map() }; m.set(k, t) }
  t.total += n
  if (manual) t.manual += n
  t.byCategory.set(categoryId, (t.byCategory.get(categoryId) ?? 0) + n)
}

export function buildHistory(rows: Iterable<HistoryRow>): History {
  const h = emptyHistory()
  for (const r of rows) {
    if (r.source !== 'manual' && r.source !== 'rule') continue // 'auto' and 'none' are never evidence
    if (!r.categoryId) continue
    const n = r.count ?? 1
    if (r.viaKey !== false) add(h.byKey, r.merchantKey, r.categoryId, r.source === 'manual', n)
    add(h.byName, storeNameKey(r.merchantName), r.categoryId, r.source === 'manual', n)
  }
  return h
}

/** The one category the evidence agrees on, or null when it is thin or split (see the file comment). */
export function unambiguous(t: Tally): string | null {
  let best: string | null = null
  let bestN = 0
  for (const [c, n] of t.byCategory) if (n > bestN || (n === bestN && best !== null && c < best)) { best = c; bestN = n }
  if (best === null) return null
  if (t.total === 1) return t.manual === 1 ? best : null
  return t.total >= HISTORY_MIN_ROWS && bestN / t.total >= HISTORY_MIN_SHARE ? best : null
}

export type HistoryTier = 'key' | 'name'
export interface HistoryHit { categoryId: string; tier: HistoryTier }

/** `keys` and `names` are in order of preference (the row's own first, then Plaid's merchant_name); names are raw, folded here. */
export function lookupHistory(h: History | null | undefined, keys: readonly string[], names: readonly string[]): HistoryHit | null {
  if (!h) return null
  for (const k of keys) {
    const t = h.byKey.get(k)
    if (t) { const c = unambiguous(t); return c ? { categoryId: c, tier: 'key' } : null }
  }
  for (const n of names) {
    const t = h.byName.get(storeNameKey(n))
    if (t) { const c = unambiguous(t); return c ? { categoryId: c, tier: 'name' } : null }
  }
  return null
}

/** The merchant identity (key, shown name, aggregator flag) of a description or Plaid merchant name: the one derivation every history lookup uses. */
export const lookupOf = (text: string): MerchantKey => merchantKey(normalizeDescription(text).clean)

/**
 * The merchant keys the history read must cover for these texts (a description, a Plaid merchant name): each text's own key, plus
 * the key of every rule whose display name is the text's shown name (a statement row filed by that rule carries the display name
 * under the rule's key, which the text's own key does not reach). Capped, so one read stays small.
 */
export function historyKeysFor(texts: Iterable<string | null | undefined>, rules: readonly MerchantRule[], cap = 2000): string[] {
  const keys = new Set<string>()
  const byDisplay = new Map<string, string[]>()
  for (const r of rules) {
    if (!r.active || !r.displayName) continue
    const k = storeNameKey(r.displayName)
    byDisplay.set(k, [...(byDisplay.get(k) ?? []), r.merchantKey])
  }
  for (const text of texts) {
    if (!text) continue
    const mk = lookupOf(text)
    if (mk.aggregator) continue
    keys.add(mk.key)
    for (const k of byDisplay.get(storeNameKey(mk.name)) ?? []) keys.add(k)
    if (keys.size >= cap) break
  }
  return [...keys]
}

/**
 * The shown names (storeNameKey form, which is what SQL.history compares to lower(merchant_name)) the name tier of the history read
 * must cover: the same texts and the same derivation as historyKeysFor, so every name classifyRow will look up has its rows in the read.
 */
export function historyNamesFor(texts: Iterable<string | null | undefined>, cap = 2000): string[] {
  const names = new Set<string>()
  for (const text of texts) {
    if (!text) continue
    const mk = lookupOf(text)
    if (mk.aggregator) continue
    const n = storeNameKey(mk.name)
    if (n !== '') names.add(n)
    if (names.size >= cap) break
  }
  return [...names]
}
