// The Transactions table's search, filters and sort (Budget Overview toolbar). Pure logic: it narrows and orders the rows
// the table has loaded (the pies and totals never see it). The same `TxnViewPrefs` shape is what is remembered per login
// (lib/budget/txnPrefsStore.ts on the client, functions/api/budget/prefs.ts on the server, which validates with
// `parseTxnViewPrefs(raw, true)`), so the schema lives here once. Nothing from it ever goes in the URL.
import type { Account, Category, Person, Txn, TxnFacets } from './types'
import { isLineId } from './business'
import { storeNameKey } from './merchant'
import { defaultColumnPrefs, normalizeColumns, parseColumnsStrict, type TxnColumnPrefs } from './txnColumns'
import { UNCATEGORIZED } from './types'

export const TXN_SORT_KEYS = ['date', 'merchant', 'category', 'account', 'amount'] as const
export type TxnSortKey = (typeof TXN_SORT_KEYS)[number]
export type TxnSortDir = 'asc' | 'desc'

export interface TxnViewPrefs {
  search: string
  /** Merchant keys (`Txn.merchantKey`). Empty = every merchant. */
  merchants: string[]
  /** Category ids; UNCATEGORIZED ('__none__') for a row with none. Empty = every category. */
  categories: string[]
  accounts: string[]
  /** Person ids (the person who owns the row's account). */
  people: string[]
  /** YYYY-MM-DD or '' (no limit). */
  from: string
  to: string
  sortKey: TxnSortKey
  sortDir: TxnSortDir
  /** "Same amount only" in the similar-purchases dialog, as last chosen per merchant key (true = on). A capped map, oldest dropped first;
   *  not a filter of the table, so it never counts as "something active". An old saved blob without it reads as {}. */
  sameAmount: Record<string, boolean>
  /** Which table columns show and in what order (lib/budget/txnColumns.ts). Not a filter: it never counts as "something active", and Clear keeps it.
   *  An old saved blob without it reads as the default (every column, the default order). */
  columns: TxnColumnPrefs
}

export const SEARCH_MAX = 100
export const LIST_MAX = 100
export const ITEM_MAX = 120
/** The most merchants whose "same amount only" choice is kept, and the longest key: 30 x ~90 bytes keeps the blob well under the 4 KB cap. */
export const SAME_AMOUNT_MAX = 30
export const SAME_AMOUNT_KEY_MAX = 80
/** The server keeps one blob per login and refuses a body over this (functions/api/budget/prefs.ts). The per-field caps alone
 *  allow more, so a valid blob must also serialise within it: the strict parse enforces it, and the toolbar uses `fitPrefs`. */
export const TXN_PREFS_MAX_BYTES = 4096

/** Bytes of the PUT body for these prefs. */
export function txnPrefsBytes(p: TxnViewPrefs): number {
  return new TextEncoder().encode(JSON.stringify({ txnView: p })).length
}

/** The prefs trimmed to fit the cap (the oldest "same amount" choices go first), or null when the filters alone do not fit. */
export function fitPrefs(p: TxnViewPrefs): TxnViewPrefs | null {
  let cur = p
  while (txnPrefsBytes(cur) > TXN_PREFS_MAX_BYTES) {
    const keys = Object.keys(cur.sameAmount ?? {})
    if (!keys.length) return null
    cur = { ...cur, sameAmount: Object.fromEntries(Object.entries(cur.sameAmount).slice(1)) }
  }
  return cur
}

export function defaultTxnViewPrefs(): TxnViewPrefs {
  return { search: '', merchants: [], categories: [], accounts: [], people: [], from: '', to: '', sortKey: 'date', sortDir: 'desc', sameAmount: {}, columns: defaultColumnPrefs() }
}

/** True when the sort differs from the default (newest first, which is the order the server pages in). */
export function sortChanged(p: TxnViewPrefs): boolean {
  return p.sortKey !== 'date' || p.sortDir !== 'desc'
}

/** Anything narrowing the rows (the sort alone does not count). */
export function filtersActive(p: TxnViewPrefs): boolean {
  return !!p.search.trim() || p.merchants.length > 0 || p.categories.length > 0 || p.accounts.length > 0 || p.people.length > 0 || !!p.from || !!p.to
}

export function anythingActive(p: TxnViewPrefs): boolean {
  return filtersActive(p) || sortChanged(p)
}

const ISO = /^\d{4}-\d{2}-\d{2}$/
const FIELDS: readonly string[] = ['search', 'merchants', 'categories', 'accounts', 'people', 'from', 'to', 'sortKey', 'sortDir', 'sameAmount', 'columns']

function strList(v: unknown, strict: boolean): string[] | null {
  if (!Array.isArray(v)) return strict ? null : []
  if (strict && v.length > LIST_MAX) return null
  const out: string[] = []
  for (const s of v.slice(0, LIST_MAX)) {
    if (typeof s !== 'string' || s.length > ITEM_MAX) {
      if (strict) return null
      continue
    }
    if (!out.includes(s)) out.push(s)
  }
  return out
}

function sameAmountMap(v: unknown, strict: boolean): Record<string, boolean> | null {
  if (v === undefined) return {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return strict ? null : {}
  const entries = Object.entries(v as Record<string, unknown>)
  if (strict && entries.length > SAME_AMOUNT_MAX) return null
  const out: Record<string, boolean> = {}
  for (const [k, on] of entries) {
    if (k.length === 0 || k.length > SAME_AMOUNT_KEY_MAX || typeof on !== 'boolean') {
      if (strict) return null
      continue
    }
    if (Object.keys(out).length < SAME_AMOUNT_MAX) out[k] = on
  }
  return out
}

/** The remembered choice for a merchant key, or undefined (none yet: the dialog's own default applies). */
export function sameAmountChoice(p: Pick<TxnViewPrefs, 'sameAmount'>, merchantKey: string): boolean | undefined {
  return p.sameAmount && Object.prototype.hasOwnProperty.call(p.sameAmount, merchantKey) ? p.sameAmount[merchantKey] : undefined
}

/** Prefs with one merchant's choice set (moved to the newest end); past SAME_AMOUNT_MAX the oldest entries go. A key too long to keep is not stored. */
export function withSameAmount(p: TxnViewPrefs, merchantKey: string, on: boolean): TxnViewPrefs {
  if (!merchantKey || merchantKey.length > SAME_AMOUNT_KEY_MAX) return p
  const next = Object.entries(p.sameAmount ?? {}).filter(([k]) => k !== merchantKey)
  next.push([merchantKey, on])
  return { ...p, sameAmount: Object.fromEntries(next.slice(-SAME_AMOUNT_MAX)) }
}

/** Reads a saved or posted value. `strict` (the server): every field present and exactly right, no unknown field, else null.
 *  Not strict (the browser cache): anything wrong falls back to that field's default; null only when it is not an object. */
export function parseTxnViewPrefs(raw: unknown, strict = false): TxnViewPrefs | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (strict && Object.keys(o).some((k) => !FIELDS.includes(k))) return null
  const d = defaultTxnViewPrefs()
  const lists = (['merchants', 'categories', 'accounts', 'people'] as const).map((k) => strList(o[k], strict))
  if (strict && lists.some((l) => l === null)) return null
  const sameAmount = sameAmountMap(o.sameAmount, strict)
  if (strict && sameAmount === null) return null
  // `columns` is optional even strictly: a page loaded before it existed still saves its filters (and so stores the default columns).
  const columns = o.columns === undefined ? defaultColumnPrefs() : strict ? parseColumnsStrict(o.columns) : normalizeColumns(o.columns)
  if (strict && columns === null) return null
  const searchOk = typeof o.search === 'string' && o.search.length <= SEARCH_MAX
  const fromOk = typeof o.from === 'string' && (o.from === '' || ISO.test(o.from))
  const toOk = typeof o.to === 'string' && (o.to === '' || ISO.test(o.to))
  const keyOk = typeof o.sortKey === 'string' && (TXN_SORT_KEYS as readonly string[]).includes(o.sortKey)
  const dirOk = o.sortDir === 'asc' || o.sortDir === 'desc'
  if (strict && !(searchOk && fromOk && toOk && keyOk && dirOk)) return null
  const out: TxnViewPrefs = {
    search: searchOk ? (o.search as string) : d.search,
    merchants: lists[0] ?? [],
    categories: lists[1] ?? [],
    accounts: lists[2] ?? [],
    people: lists[3] ?? [],
    from: fromOk ? (o.from as string) : '',
    to: toOk ? (o.to as string) : '',
    sortKey: keyOk ? (o.sortKey as TxnSortKey) : d.sortKey,
    sortDir: dirOk ? (o.sortDir as TxnSortDir) : d.sortDir,
    sameAmount: sameAmount ?? {},
    columns: columns ?? defaultColumnPrefs(),
  }
  if (strict && txnPrefsBytes(out) > TXN_PREFS_MAX_BYTES) return null
  return out
}

export function samePrefs(a: TxnViewPrefs, b: TxnViewPrefs): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export interface TxnViewContext {
  categories: Category[]
  accounts: Account[]
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true })
const merchantLabel = (t: Txn) => t.merchantName || t.description
/** What the Merchant filter matches on: the shown name with case and spacing folded (one name can sit on several merchant keys). */
const merchantValue = (t: Txn) => storeNameKey(merchantLabel(t))
const categoryValue = (t: Txn) => t.categoryId ?? UNCATEGORIZED
/** Child category id to its Schedule C line: picking a line keeps the rows filed under it too. */
const lineParents = (categories: readonly Category[]) => new Map(categories.flatMap((c) => (c.parentId && isLineId(c.parentId) ? [[c.id, c.parentId] as const] : [])))

function categoryLabelOf(ctx: TxnViewContext, id: string): string {
  if (id === UNCATEGORIZED) return 'Uncategorized'
  return ctx.categories.find((c) => c.id === id)?.label ?? id
}
export function categoryText(ctx: TxnViewContext, t: Txn): string {
  return categoryLabelOf(ctx, categoryValue(t))
}

/** Case-insensitive match over the merchant, the raw description and the note; every word typed must be found. */
export function matchesSearch(t: Txn, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = `${t.merchantName ?? ''}\n${t.description ?? ''}\n${t.note ?? ''}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}

export function filterTxns(rows: readonly Txn[], p: TxnViewPrefs, ctx: TxnViewContext): Txn[] {
  const personOf = new Map(ctx.accounts.map((a) => [a.id, a.personId ?? null]))
  // A pick is a shown name; a merchant key saved by an earlier version becomes the name its loaded row shows, so it
  // keeps every row of that name, as its chip says.
  const picked = new Set(p.merchants.length ? canonMerchantPicks(p.merchants, rows) : [])
  const lineOf = lineParents(ctx.categories)
  return rows.filter((t) => {
    if (p.merchants.length && !picked.has(merchantValue(t))) return false
    if (p.categories.length && !p.categories.includes(categoryValue(t)) && !p.categories.includes(lineOf.get(categoryValue(t)) ?? '')) return false
    if (p.accounts.length && !p.accounts.includes(t.accountId)) return false
    if (p.people.length) {
      const who = personOf.get(t.accountId)
      if (!who || !p.people.includes(who)) return false
    }
    if (p.from && t.postedDate < p.from) return false
    if (p.to && t.postedDate > p.to) return false
    return matchesSearch(t, p.search)
  })
}

export function sortTxns(rows: readonly Txn[], p: TxnViewPrefs, ctx: TxnViewContext): Txn[] {
  const accountLabel = (t: Txn) => ctx.accounts.find((a) => a.id === t.accountId)?.label ?? ''
  const dir = p.sortDir === 'asc' ? 1 : -1
  const cmp = (a: Txn, b: Txn): number => {
    switch (p.sortKey) {
      case 'date':
        return a.postedDate < b.postedDate ? -1 : a.postedDate > b.postedDate ? 1 : 0
      case 'merchant':
        return collator.compare(merchantLabel(a), merchantLabel(b))
      case 'category':
        return collator.compare(categoryText(ctx, a), categoryText(ctx, b))
      case 'account':
        return collator.compare(accountLabel(a), accountLabel(b))
      case 'amount':
        return a.amountCents - b.amountCents
    }
  }
  // Array.prototype.sort is stable, so equal rows keep the order the server sent them in.
  return [...rows].sort((a, b) => cmp(a, b) * dir)
}

/** What the table shows: the filtered rows in the chosen order. */
export function applyTxnView(rows: readonly Txn[], p: TxnViewPrefs, ctx: TxnViewContext): Txn[] {
  const filtered = filtersActive(p) ? filterTxns(rows, p, ctx) : [...rows]
  return sortChanged(p) ? sortTxns(filtered, p, ctx) : filtered
}

export interface Choice { value: string; label: string }

const byLabel = (a: Choice, b: Choice) => collator.compare(a.label, b.label)
/** The rows the Filters dates keep (the dates narrow the loaded rows; the server's range is the page's period). */
function inFilterDates(rows: readonly Txn[], p: Pick<TxnViewPrefs, 'from' | 'to'>): readonly Txn[] {
  return p.from || p.to ? rows.filter((t) => (!p.from || t.postedDate >= p.from) && (!p.to || t.postedDate <= p.to)) : rows
}
/** Picks that are no longer among the choices (a changed range) stay listed, so their chips can still be removed. */
function withPicks(choices: Choice[], picks: readonly string[], labelOf: (v: string) => string): Choice[] {
  const have = new Set(choices.map((c) => c.value))
  const extra = picks.filter((v) => !have.has(v)).map((value) => ({ value, label: labelOf(value) }))
  return extra.length ? [...choices, ...extra].sort(byLabel) : choices
}

/** Saved merchant picks as shown-name values: a merchant key from an earlier version becomes its name (when a loaded row has it); repeats go. */
export function canonMerchantPicks(picks: readonly string[], rows: readonly Txn[]): string[] {
  const byKey = new Map<string, string>()
  for (const t of rows) if (!byKey.has(t.merchantKey)) byKey.set(t.merchantKey, merchantValue(t))
  return [...new Set(picks.map((v) => byKey.get(v) ?? v))]
}
/**
 * The Merchant filter's choices: every store name in the table's range, person, scope and drill (`facets`, from the server's
 * first page, or its answer for the Filters dates when those are set: the caller passes the one that matches the range), not just
 * the pages loaded so far; the loaded rows (inside the Filters dates, when set) stand in until the facets arrive. The picks and the search never narrow the list, and
 * neither does Needs review. One option per shown name, whatever merchant keys sit under it: picking it keeps every row that shows it.
 */
export function merchantOptions(rows: readonly Txn[], facets: TxnFacets | null | undefined, p: Pick<TxnViewPrefs, 'from' | 'to' | 'merchants'>): Choice[] {
  const seen = new Map<string, string>()
  const add = (label: string) => {
    const key = storeNameKey(label)
    if (key && !seen.has(key)) seen.set(key, label.replace(/\s+/g, ' ').trim())
  }
  if (facets) for (const m of facets.merchants) add(m.label)
  for (const t of inFilterDates(rows, p)) add(merchantLabel(t))
  const base = [...seen].map(([value, label]) => ({ value, label })).sort(byLabel)
  const loaded = new Map(rows.map((t) => [merchantValue(t), merchantLabel(t)]))
  return withPicks(base, canonMerchantPicks(p.merchants, rows), (v) => loaded.get(v) ?? v)
}
/** The Category filter's choices, the same way: every category with a row in the range and drill, 'Uncategorized' included,
 * plus the Schedule C line of any business child among them. */
export function categoryOptions(rows: readonly Txn[], facets: TxnFacets | null | undefined, ctx: TxnViewContext, p: Pick<TxnViewPrefs, 'from' | 'to' | 'categories'>): Choice[] {
  const ids = new Set<string>()
  if (facets) for (const id of facets.categories) ids.add(id)
  for (const t of inFilterDates(rows, p)) ids.add(categoryValue(t))
  const lineOf = lineParents(ctx.categories)
  for (const id of [...ids]) {
    const line = lineOf.get(id)
    if (line) ids.add(line)
  }
  const base = [...ids].map((value) => ({ value, label: categoryLabelOf(ctx, value) })).sort(byLabel)
  return withPicks(base, p.categories, (v) => categoryLabelOf(ctx, v))
}
export function accountChoices(rows: readonly Txn[], ctx: TxnViewContext): Choice[] {
  const ids = new Set(rows.map((t) => t.accountId))
  return ctx.accounts.filter((a) => ids.has(a.id)).map((a) => ({ value: a.id, label: a.label })).sort((a, b) => collator.compare(a.label, b.label))
}
export function personChoices(rows: readonly Txn[], ctx: TxnViewContext, people: readonly Person[]): Choice[] {
  const ids = new Set(rows.map((t) => ctx.accounts.find((a) => a.id === t.accountId)?.personId).filter(Boolean))
  return people.filter((p) => ids.has(p.id)).map((p) => ({ value: p.id, label: p.label }))
}
