// The Budget table's logic, apart from the screen: columns, the category choices (incl. "Not spending"), the
// optimistic edit with revert, the rule offer and cursor paging. BudgetTable.vue draws it; the tests drive it with
// fake calls. State is Vue refs so the component can read them directly.
import { nextTick, reactive, ref, shallowRef } from 'vue'
import type { EditableColumn, RowStatus, SelectOption } from '../../components/table/types'
import { BudgetApiError } from './clientEdit'
import { skipText, type ApplyResponse, type ApplyItem, type ReceiptData, type ReceiptLink, type ReceiptSuggestion } from './receiptsClient'
import { arrangeColumns, defaultColumnPrefs, isDefaultColumns, type TxnColumnPrefs } from './txnColumns'
import { isBusinessCategory, lineLabel } from './business'
import { takenNameText } from './categoryName'
import { categoryColor, NONE_COLOR } from './colors'
import {
  SPENDING_KINDS, UNCATEGORIZED,
  type Account, type AccountPurpose, type BudgetEditedEvent, type Category, type CategoryCreateResponse, type RuleFromEdit, type RuleResponse, type Txn, type TxnKind,
  type TxnFacets, type TxnPage, type TxnPatch, type TxnPatchResponse, type TxnQuery,
  type SimilarApply, type SimilarApplyResponse, type SimilarResponse,
} from './types'

// ---- display helpers ------------------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** 'YYYY-MM-DD' as "Nov 5" (the year is added when it is not this year). Plain string work: no time zones. */
export function formatDate(iso: string, thisYear = new Date().getFullYear()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return iso
  const mon = MONTHS[Number(m[2]) - 1]
  if (!mon) return iso
  return Number(m[1]) === thisYear ? `${mon} ${Number(m[3])}` : `${mon} ${Number(m[3])}, ${m[1]}`
}

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
/** Cents as dollars, sign kept (a purchase is negative, a refund positive). */
export function formatAmount(cents: number): string {
  return USD.format(cents / 100)
}

// ---- category choices ------------------------------------------------------------------------------------

/** "Not spending" choices: they set the row's kind and leave its category alone. */
export const NOT_SPENDING: ReadonlyArray<{ value: string; label: string; kind: TxnKind }> = [
  { value: 'kind:transfer', label: 'Transfer', kind: 'transfer' },
  { value: 'kind:income', label: 'Income', kind: 'income' },
]
export const NOT_SPENDING_GROUP = 'Not spending'
const UNCATEGORIZED_VALUE = ''

const KIND_CHOICE: Partial<Record<TxnKind, string>> = {
  income: 'kind:income', interest_earned: 'kind:income',
}
const kindWords = (k: string) => k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

/** The select's value for a row: its category id ('' = none) while it counts as spending, else a `kind:` choice. */
export function selectValueFor(t: Txn): string {
  if (SPENDING_KINDS.includes(t.kind)) return t.categoryId ?? UNCATEGORIZED_VALUE
  return KIND_CHOICE[t.kind] ?? `kind:${t.kind}`
}

/** Choices for one row: the categories of `purpose` (ADR 0015), "Uncategorized", then the "Not spending" group (plus the
 *  row's own kind when it is another non-spending one, e.g. a card payment, so the select can show it). A business list is
 *  each Schedule C line followed by its children (CategorySelect reads that order). The row's current category is listed
 *  even when it is of the other purpose, so the select can name it. */
export function categoryOptions(categories: Category[], row?: Txn, purpose: AccountPurpose = 'personal'): SelectOption[] {
  const cats = [...categories].sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label))
  const choice = (c: Category) => ({ value: c.id, label: c.label })
  const listed: SelectOption[] = purpose === 'business'
    ? cats.filter((c) => c.id.startsWith('sc-')).flatMap((line) => [
        { value: line.id, label: lineLabel(line.label, line.taxLine), name: line.label },
        ...cats.filter((c) => c.parentId === line.id).map((c) => ({ value: c.id, label: `${line.label} › ${c.label}`, name: c.label })),
      ])
    : cats.filter((c) => !isBusinessCategory(c.id)).map(choice)
  const current = cats.find((c) => c.id === row?.categoryId)
  if (current && !listed.some((o) => o.value === current.id)) listed.push(choice(current))
  const out: SelectOption[] = [
    ...listed,
    { value: UNCATEGORIZED_VALUE, label: 'Uncategorized' },
    ...NOT_SPENDING.map((n) => ({ value: n.value, label: n.label, group: NOT_SPENDING_GROUP })),
  ]
  if (row) {
    const v = selectValueFor(row)
    if (v.startsWith('kind:') && !out.some((o) => o.value === v)) {
      out.push({ value: v, label: kindWords(v.slice(5)), group: NOT_SPENDING_GROUP, disabled: true })
    }
  }
  return out
}

/** A select value as the patch it means: a category id, '' for none, or a "Not spending" kind. */
export function parseSelection(value: string): { categoryId?: string | null; kind?: TxnKind } {
  if (value.startsWith('kind:')) {
    const hit = NOT_SPENDING.find((n) => n.value === value)
    return hit ? { kind: hit.kind } : {}
  }
  return { categoryId: value === UNCATEGORIZED_VALUE ? null : value }
}

// The colour dot of a category is the SAME colour as its pie slice: lib/budget/colors.ts is the one place.

/** Row colour for the dot: category colour while it counts as spending, grey otherwise. */
export function rowDotColor(categories: Category[], t: Txn): string {
  return SPENDING_KINDS.includes(t.kind) ? categoryColor(categories, t.categoryId) : NONE_COLOR
}

export function categoryLabel(categories: Category[], t: Txn): string {
  const v = selectValueFor(t)
  const purpose = isBusinessCategory(t.categoryId) ? 'business' : 'personal'
  return categoryOptions(categories, t, purpose).find((o) => o.value === v)?.label ?? v
}

/** The purpose of the row's account; an account that is not in the list counts as personal. */
export const rowPurpose = (accounts: Account[], t: Txn): AccountPurpose => accounts.find((a) => a.id === t.accountId)?.purpose ?? 'personal'

/** A business row filed with a household category: it keeps it, and the table says so. Worked out from the row as it is
 *  now, so the chip goes when a business category is picked and stays after a note edit. */
export const hasHouseholdCategory = (accounts: Account[], t: Txn): boolean =>
  !!t.categoryId && !isBusinessCategory(t.categoryId) && rowPurpose(accounts, t) === 'business'

/** Why a row is flagged, as words: the engine's codes read plainly, and free text (a rule's own reason) shows as it is. */
const REVIEW_WORDS: Record<string, string> = {
  rule: 'A rule asks for a check',
  ambiguous_store: 'The store could fit more than one category',
  amount_out_of_band: 'The amount is unusual for this store',
  hidden_merchant: 'The real merchant is hidden behind a payment service',
  low_confidence: 'Not sure about this one',
  transfer_to_unknown_account: 'Transfer to an account that is not tracked',
}
export function reviewReasonText(reason: string | null | undefined): string | null {
  const r = reason?.trim()
  if (!r) return null
  return REVIEW_WORDS[r] ?? (/^[a-z]+(_[a-z]+)*$/.test(r) ? kindWords(r) : r)
}

// ---- columns ---------------------------------------------------------------------------------------------

/** How a phone shows the transactions: the card list, or the real table scrolled sideways. Kept per device. */
export type TxnView = 'cards' | 'table'
export const TXN_VIEW_KEY = 'gss-stats-budget-txn-view'
/** The saved choice; anything unreadable (storage blocked, another value) is the card list. */
export function loadTxnView(): TxnView {
  try {
    return window.localStorage.getItem(TXN_VIEW_KEY) === 'table' ? 'table' : 'cards'
  } catch {
    return 'cards'
  }
}
export function saveTxnView(v: TxnView): void {
  try {
    window.localStorage.setItem(TXN_VIEW_KEY, v)
  } catch {
    // Storage blocked or full: the choice just does not stay.
  }
}
/** The table's width on a phone in Table mode (fixed, wider than the column minimums so cells stay roomy); the page scrolls sideways past the screen. */
export const PHONE_TABLE_MIN_WIDTH = 880

// ---- receipt display (untrusted, email-derived text) ------------------------------------------------------

/** Bidi overrides and isolates, zero-width and other invisible format characters: removed, they can reorder or hide text. */
const INVISIBLE_RE = /[؜​-‏‪-‮⁠-⁯﻿]/g
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]+/g
/** Display-safe text from an email-derived value: not a string gives '', control and bidi characters go, whitespace
 *  collapses, and it is cut at `max` characters. The result is only ever drawn through Vue text interpolation. */
export function receiptText(v: unknown, max = 120): string {
  if (typeof v !== 'string') return ''
  const t = v.slice(0, max * 4).replace(INVISIBLE_RE, '').replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}
/** The id shape the Gmail link needs (the Worker stores Gmail's own hex message id). Anything else gets no link. */
const GMAIL_ID_RE = /^[0-9a-f]{8,32}$/
/** `https://mail.google.com/mail/#all/<id>` from a re-checked opaque id, or null. Never carries an address. */
export function gmailUrl(id: unknown): string | null {
  return typeof id === 'string' && GMAIL_ID_RE.test(id) ? `https://mail.google.com/mail/#all/${id}` : null
}
/** A money amount from cents ('' when not a finite number); another currency goes through Intl, an unknown code falls back to USD. */
export function receiptMoney(cents: unknown, currency?: unknown): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return ''
  const cur = typeof currency === 'string' && /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : 'USD'
  if (cur === 'USD') return formatAmount(cents)
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(cents / 100)
  } catch {
    return formatAmount(cents)
  }
}
/** The one muted line under the note: "Receipt: <store> · <total>". */
export function receiptSummary(link: ReceiptLink): string {
  const parts = [receiptText(link.merchant, 40), receiptMoney(link.totalCents, link.currency)].filter(Boolean)
  return parts.length ? `Receipt: ${parts.join(' · ')}` : 'Receipt'
}
/** At most this many ids go in one links request (the route's limit). */
export const LINK_BATCH = 200
const TXN_ID_RE = /^[0-9a-f]{32}$/

/** `phoneTable`: the phone Table view puts Amount right after Merchant, so it shows without scrolling sideways.
 *  `hasReceipt`: a note cell of a row with a receipt still peeks (opens the tip) when its note is empty. */
export function budgetColumns(
  categories: Category[],
  accounts: Account[],
  opts: { phoneTable?: boolean; hasReceipt?: (t: Txn) => boolean; columns?: TxnColumnPrefs } = {},
): EditableColumn<Txn>[] {
  const accountLabel = (t: Txn) => accounts.find((a) => a.id === t.accountId)?.label ?? ''
  const cols: EditableColumn<Txn>[] = [
    { key: 'postedDate', label: 'Date', editor: null, minWidth: 80, value: (t) => formatDate(t.postedDate) },
    { key: 'merchant', label: 'Merchant', editor: null, minWidth: 140, value: (t) => t.merchantName || t.description },
    // The note (short item descriptions, or what a person typed): text-editable; BudgetTable.vue draws it, clamped.
    { key: 'note', label: 'Note', editor: 'text', editGesture: 'hold', markdown: true, multiline: true, maxLength: NOTE_MAX, minWidth: 130, value: (t) => t.note ?? '', cardLine: 2, ...(opts.hasReceipt ? { hasPeek: opts.hasReceipt } : {}) },
    // The receipts of the row (applied, or suggested and waiting for Accept): BudgetTable.vue draws the cell.
    { key: 'receipts', label: 'Receipts', editor: null, minWidth: 190, value: () => '', cardLine: 2 },
    { key: 'account', label: 'Account', editor: null, minWidth: 100, value: accountLabel, cardLine: 2 },
    { key: 'category', label: 'Category', editor: 'select', minWidth: 150, value: selectValueFor, options: (t) => categoryOptions(categories, t, rowPurpose(accounts, t)) },
    { key: 'amountCents', label: 'Amount', editor: null, align: 'end', minWidth: 90, value: (t) => formatAmount(t.amountCents), cardLine: 1 },
    // Included is an on/off switch right of the amount (BudgetTable.vue draws it), not a category. On (the default) = the
    // purchase counts in every spending total, pie and trend.
    { key: 'included', label: 'Included', editor: null, minWidth: 80, value: (t) => (t.included === false ? 'Excluded' : 'Included'), cardLine: 1 },
  ]
  // The saved order and the hidden columns (lib/budget/txnColumns.ts); without prefs, every column in the default order.
  const prefs = opts.columns ?? defaultColumnPrefs()
  const shown = arrangeColumns(cols, prefs)
  if (!opts.phoneTable) return shown
  // The phone Table view puts Amount right after Merchant, so it shows without scrolling sideways, unless the person has put the
  // columns in an order of their own: that order is kept exactly (hidden columns are simply not there).
  if (isDefaultColumns({ order: prefs.order, hidden: [] })) {
    const amount = shown.findIndex((c) => c.key === 'amountCents')
    if (amount >= 0) {
      const [a] = shown.splice(amount, 1)
      const merchant = shown.findIndex((c) => c.key === 'merchant')
      shown.splice(merchant >= 0 ? merchant + 1 : Math.min(1, shown.length), 0, a)
    }
  }
  // Date, Merchant and Amount ask for their own width, so the wide (880px) table gives its slack to the other columns and
  // Amount is on screen at 390 px; the other columns scroll sideways.
  const ask: Record<string, number> = { postedDate: 84, merchant: 176, amountCents: 90 }
  return shown.map((c) => (ask[c.key] ? { ...c, width: ask[c.key] } : c))
}

// ---- the model -------------------------------------------------------------------------------------------

export interface TableDeps {
  fetchPage(q: TxnQuery): Promise<TxnPage>
  patch(id: string, p: TxnPatch): Promise<TxnPatchResponse>
  createRule(r: RuleFromEdit): Promise<RuleResponse>
  /** Makes a category (the server answers with the existing one when the name is taken). Absent = the table cannot add. */
  createCategory?(name: string, parentId?: string): Promise<CategoryCreateResponse>
  /** GET similar: the same merchant's other purchases (the dialog after a category change). Absent = no dialog. */
  fetchSimilar?(id: string): Promise<SimilarResponse>
  applySimilar?(req: SimilarApply): Promise<SimilarApplyResponse>
  /** The applied receipt of each given transaction id (at most LINK_BATCH per call). Absent = no receipt lines. */
  fetchLinks?(txnIds: string[]): Promise<Record<string, ReceiptLink>>
  /** Applied receipts AND suggested ones of the given ids in one request (preferred over `fetchLinks` when present). */
  fetchReceipts?(txnIds: string[]): Promise<ReceiptData>
  /** Accept (`items`) or dismiss (`reject`) suggested matches: the same call the Receipts page makes. Absent = the column cannot act. */
  applyReceipts?(items: ApplyItem[], reject?: number[]): Promise<ApplyResponse>
}

/** What the "Change similar purchases?" dialog shows: the row that was just changed, the category it got, and the server's list. */
export interface SimilarOffer {
  sourceId: string
  categoryId: string | null
  response: SimilarResponse
}

/** Why a row no longer belongs to the query, or null while it still does. Used to dim it ("moved to X"). */
export function leavesSlice(q: TxnQuery, t: Txn, categories: Category[]): string | null {
  if (q.scope === 'spending' && !SPENDING_KINDS.includes(t.kind)) return `Moved to ${categoryLabel(categories, t)}`
  if (q.category && (t.categoryId ?? UNCATEGORIZED) !== q.category) return `Moved to ${categoryLabel(categories, t)}`
  if (q.review && !t.needsReview) return 'Reviewed, so it leaves the review list'
  return null
}

/** The server's limit on a note (functions/api/budget/transactions/[id].ts). */
export const NOTE_MAX = 500
const NETWORK_MESSAGE = 'Couldn’t save. Check your connection and try again.'

/** `onCategoryAdded` hears of every category the table made (or found by name), so the owner can put it in the lists. */
export function createTxnTable(
  deps: TableDeps,
  getCategories: () => Category[],
  onEdited: (e: BudgetEditedEvent) => void,
  onCategoryAdded: (c: Category) => void = () => {},
) {
  const rows = ref<Txn[]>([])
  const nextCursor = ref<string | null>(null)
  /** Every store and category in the range (from the first page's answer), for the Filters choices; null until it arrives. */
  const facets = ref<TxnFacets | null>(null)
  const loading = ref(false)
  const loadingMore = ref(false)
  const loadError = ref<string | null>(null)
  const rowState = reactive<Record<string, RowStatus>>({})
  /** Text for the polite live region. */
  const status = ref('')
  /** The open "Change similar purchases?" dialog, or null. */
  const similar = ref<SimilarOffer | null>(null)
  let similarToken = 0 // a newer category change (or a close) makes an older answer stale

  let query: TxnQuery | null = null
  let token = 0 // a newer load makes older answers stale

  // Receipt links of the loaded rows, by transaction id. Each id is asked for once per load; a failure or an empty
  // answer (receipts off, or none applied) leaves the table exactly as it was, with no message.
  const links = shallowRef<Record<string, ReceiptLink>>({})
  // Suggested receipts of the rows that have no applied one, by transaction id (the Receipts column marks them as suggestions).
  const suggestions = shallowRef<Record<string, ReceiptSuggestion[]>>({})
  const askedLinks = new Set<string>()
  let linksToken = 0
  async function loadLinks(list: Txn[]) {
    const fetchLinks = deps.fetchLinks
    const fetchReceipts = deps.fetchReceipts
    if (!fetchLinks && !fetchReceipts) return
    const ids = list.map((r) => r.id).filter((id) => TXN_ID_RE.test(id) && !askedLinks.has(id))
    if (!ids.length) return
    const mine = linksToken
    for (const id of ids) askedLinks.add(id)
    for (let i = 0; i < ids.length; i += LINK_BATCH) {
      const chunk = ids.slice(i, i + LINK_BATCH)
      try {
        const data: ReceiptData = fetchReceipts ? await fetchReceipts(chunk) : { links: (await fetchLinks!(chunk)) ?? {}, suggestions: {} }
        if (mine !== linksToken) return
        const got = data?.links
        const next = { ...links.value }
        for (const id of chunk) {
          const l = got && Object.prototype.hasOwnProperty.call(got, id) ? got[id] : null
          if (l && typeof l === 'object' && !Array.isArray(l)) next[id] = l
        }
        links.value = next
        const sug = data?.suggestions
        if (sug && typeof sug === 'object') {
          const nextSug = { ...suggestions.value }
          for (const id of chunk) {
            const list = Object.prototype.hasOwnProperty.call(sug, id) ? sug[id] : null
            if (!Array.isArray(list) || id in next) continue
            const ok = list.filter((x) => x && typeof x === 'object' && typeof x.matchId === 'number' && x.link && typeof x.link === 'object')
            if (ok.length) nextSug[id] = ok
          }
          suggestions.value = nextSug
        }
      } catch {
        if (mine !== linksToken) return
      }
    }
  }
  /** The receipt of a row, or null. */
  const receiptOf = (id: string): ReceiptLink | null => (Object.prototype.hasOwnProperty.call(links.value, id) ? links.value[id] : null)
  /** The suggested receipts of a row (none when it has an applied one), best match first. */
  const suggestionsOf = (id: string): ReceiptSuggestion[] => (Object.prototype.hasOwnProperty.call(suggestions.value, id) ? suggestions.value[id] : [])
  const withoutSuggestion = (id: string, matchId?: number) => {
    const next = { ...suggestions.value }
    const left = matchId === undefined ? [] : (next[id] ?? []).filter((s) => s.matchId !== matchId)
    if (left.length) next[id] = left
    else delete next[id]
    suggestions.value = next
  }

  function clearStates() {
    for (const k of Object.keys(rowState)) delete rowState[k]
  }
  const indexOf = (id: string) => rows.value.findIndex((r) => r.id === id)
  const setState = (id: string, s: RowStatus | null) => {
    if (s) rowState[id] = s
    else delete rowState[id]
  }

  /** New query (or a refresh): paging starts over, row notes are dropped. */
  async function load(q: TxnQuery) {
    const mine = ++token
    query = { ...q, cursor: undefined }
    rows.value = []
    nextCursor.value = null
    facets.value = null
    linksToken++
    askedLinks.clear()
    links.value = {}
    suggestions.value = {}
    clearStates()
    loadError.value = null
    loadingMore.value = false
    loading.value = true
    try {
      const page = await deps.fetchPage({ ...query, facets: true })
      if (mine !== token) return
      rows.value = page.rows
      facets.value = page.facets ?? null
      nextCursor.value = page.nextCursor
      void loadLinks(page.rows)
    } catch (e) {
      if (mine !== token) return
      loadError.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (mine === token) loading.value = false
    }
  }

  /**
   * The Merchant and Category choices of a narrower range (the Filters dates): the same query, person, scope and drill, only from and
   * to changed, asked as a one-row first page so the server's facets answer comes back. Needs a loaded query; null on any failure.
   */
  async function loadFacets(from: string, to: string): Promise<TxnFacets | null> {
    if (!query) return null
    try {
      const page = await deps.fetchPage({ ...query, from, to, limit: 1, facets: true })
      return page.facets ?? null
    } catch {
      return null
    }
  }

  /** The next page of the same query, appended. */
  async function loadMore() {
    if (!query || !nextCursor.value || loading.value || loadingMore.value) return
    const mine = token
    loadingMore.value = true
    try {
      const page = await deps.fetchPage({ ...query, cursor: nextCursor.value })
      if (mine !== token) return
      const have = new Set(rows.value.map((r) => r.id))
      const fresh = page.rows.filter((r) => !have.has(r.id))
      rows.value = [...rows.value, ...fresh]
      nextCursor.value = page.nextCursor
      void loadLinks(fresh)
    } catch (e) {
      if (mine !== token) return
      loadError.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (mine === token) loadingMore.value = false
    }
  }

  function markIfMoved(t: Txn) {
    if (!query) return
    const why = leavesSlice(query, t, getCategories())
    if (why) setState(t.id, { ...rowState[t.id], dimmed: true, message: why })
  }

  /** The row changed from the category select: update it now, save, and revert if the save fails. */
  async function setSelection(id: string, value: string, confirm = false) {
    const i = indexOf(id)
    if (i < 0 || rowState[id]?.pending) return
    const before = rows.value[i]
    if (!confirm && parseSelection(value).categoryId !== undefined) closeSimilar()
    // Confirming a row that is not spending in a way the select can name (a card payment) saves its own kind.
    const sel = confirm && value.startsWith('kind:') && !NOT_SPENDING.some((n) => n.value === value) ? { kind: before.kind } : parseSelection(value)
    if (sel.categoryId === undefined && sel.kind === undefined) return
    const patch: TxnPatch = { expectedUpdatedAt: before.updatedAt }
    const optimistic: Txn = { ...before, needsReview: false, reviewReason: null }
    if (sel.categoryId !== undefined) {
      if (!confirm && selectValueFor(before) === value) return
      patch.categoryId = sel.categoryId
      optimistic.categoryId = sel.categoryId
      optimistic.categorySource = 'manual'
      // A row that was not spending comes back into spending when it is given a category.
      if (!SPENDING_KINDS.includes(before.kind)) {
        patch.kind = 'spend'
        optimistic.kind = 'spend'
        optimistic.kindSource = 'manual'
      }
    } else if (sel.kind !== undefined) {
      if (!confirm && before.kind === sel.kind) return
      patch.kind = sel.kind
      optimistic.kind = sel.kind
      optimistic.kindSource = 'manual'
    }
    rows.value[i] = optimistic
    setState(id, { pending: true })
    const cats = getCategories()
    try {
      const res = await deps.patch(id, patch)
      const j = indexOf(id)
      if (j >= 0) rows.value[j] = res.txn
      setState(id, null)
      markIfMoved(res.txn)
      // Only when a rule on this merchant key reaches just the merchant the label names (the server says so in ruleSafe).
      const offer = patch.categoryId != null && !!res.txn.merchantKey && res.txn.ruleSafe === true
      if (offer) setState(id, { ...rowState[id], action: { id: 'rule', label: `Use for all ${res.txn.merchantName || res.txn.merchantKey}` } })
      status.value = `Saved. ${res.txn.merchantName || 'Row'} is now ${categoryLabel(cats, res.txn)}.`
      const same = res.txn.categoryId === before.categoryId && res.txn.kind === before.kind && (res.txn.included !== false) === (before.included !== false)
      onEdited({ txnId: id, ruleApplied: false, reapplied: 0, postedDate: res.txn.postedDate, ...(same ? { figures: false } : {}) })
      if (!confirm && patch.categoryId !== undefined) void offerSimilar(id, patch.categoryId)
    } catch (e) {
      const j = indexOf(id)
      if (e instanceof BudgetApiError && e.status === 409) {
        const now = e.current
        if (j >= 0) rows.value[j] = now ?? before
        const shown = now ? categoryLabel(cats, now) : null
        const msg = shown ? `Changed by someone else. It is now ${shown}.` : 'Changed by someone else. Refresh to see it.'
        setState(id, { error: msg })
        status.value = msg
      } else {
        if (j >= 0) rows.value[j] = before
        const msg = e instanceof BudgetApiError ? `Couldn’t save (${e.status}). The row is back as it was.` : NETWORK_MESSAGE
        setState(id, { error: msg })
        status.value = msg
      }
    }
  }

  function closeSimilar() {
    similarToken++
    similar.value = null
  }

  /** After a category change: ask the server for the merchant's other purchases. Rows -> the dialog opens; none, or any failure ->
   *  nothing shows (the change itself is already saved). */
  async function offerSimilar(id: string, categoryId: string | null) {
    if (!deps.fetchSimilar) return
    const mine = ++similarToken
    try {
      const response = await deps.fetchSimilar(id)
      if (mine !== similarToken || !response?.source || !Array.isArray(response.rows) || response.rows.length === 0) return
      similar.value = { sourceId: id, categoryId, response }
    } catch {
      // The offer is a convenience: no dialog, no error.
    }
  }

  /** Apply the ticked rows: PATCH-like batch, then mirror it onto the loaded page (changed rows take the category, conflicting ones the
   *  server's current row) and say so plainly. Throws what the call throws, so the dialog can keep itself open. */
  async function applySimilar(items: Array<{ id: string; expectedUpdatedAt: string }>, makeRule: boolean): Promise<SimilarApplyResponse | null> {
    const offer = similar.value
    if (!offer || !deps.applySimilar || items.length === 0) return null
    const res = await deps.applySimilar({ sourceId: offer.sourceId, categoryId: offer.categoryId, items, ...(makeRule ? { makeRule: true } : {}) })
    const done = new Map(res.changed.map((c) => [c.id, c.updatedAt]))
    const cur = new Map(res.conflicts.filter((c) => c.current).map((c) => [c.id, c.current as Txn]))
    rows.value = rows.value.map((r) => {
      const at = done.get(r.id)
      let next = r
      if (at) next = { ...r, categoryId: offer.categoryId, categorySource: 'manual', updatedAt: at, needsReview: false, reviewReason: null }
      else if (cur.has(r.id)) next = cur.get(r.id) as Txn
      if (next !== r) markIfMoved(next)
      return next
    })
    const n = res.changed.length
    const k = res.conflicts.length
    const word = (x: number) => `${x} ${x === 1 ? 'purchase' : 'purchases'}`
    let msg = n === 0 ? 'No purchases were changed.' : `Changed ${word(n)}.`
    if (k) msg = n === 0 ? `${k} changed elsewhere; not updated.` : `Changed ${n}; ${k} changed elsewhere; not updated.`
    if (res.rule) msg += res.rule.created ? ' New purchases follow the rule after the next rules re-apply.' : ' The rule was already there.'
    status.value = msg
    similarToken++
    similar.value = null
    if (n > 0) onEdited({ txnId: offer.sourceId, ruleApplied: !!res.rule, reapplied: n })
    return res
  }

  /** The Included switch of a row: flip it now, save (PATCH `included`, a manual edit), revert if the save fails. Excluding a
   *  purchase takes it out of every spending total, pie and trend; the pie refetches through `onEdited`. */
  async function setIncluded(id: string, on: boolean) {
    const i = indexOf(id)
    if (i < 0 || rowState[id]?.pending) return
    const before = rows.value[i]
    if ((before.included !== false) === on) return
    rows.value[i] = { ...before, included: on }
    setState(id, { pending: true })
    const name = before.merchantName || before.description || 'Row'
    try {
      const res = await deps.patch(id, { included: on, expectedUpdatedAt: before.updatedAt })
      const j = indexOf(id)
      if (j >= 0) rows.value[j] = res.txn
      setState(id, null)
      status.value = on ? `Saved. ${name} counts in spending again.` : `Saved. ${name} is excluded from spending.`
      onEdited({ txnId: id, ruleApplied: false, reapplied: 0, postedDate: res.txn.postedDate })
    } catch (e) {
      const j = indexOf(id)
      if (e instanceof BudgetApiError && e.status === 409) {
        if (j >= 0) rows.value[j] = e.current ?? before
        const msg = 'Changed by someone else. Check it and try again.'
        setState(id, { error: msg })
        status.value = msg
      } else {
        if (j >= 0) rows.value[j] = before
        const msg = e instanceof BudgetApiError ? `Couldn’t save (${e.status}). The row is back as it was.` : NETWORK_MESSAGE
        setState(id, { error: msg })
        status.value = msg
      }
    }
  }

  /** The Note cell of a row: save the text now (PATCH `note`, a manual edit stamp; empty text clears it), revert if the save fails. */
  async function setNote(id: string, text: string) {
    const i = indexOf(id)
    if (i < 0 || rowState[id]?.pending) return
    const before = rows.value[i]
    const next = text.trim()
    if (next === (before.note ?? '')) return
    if (next.length > NOTE_MAX) {
      const msg = `The note is over ${NOTE_MAX} characters. It was not saved.`
      setState(id, { error: msg })
      status.value = msg
      return
    }
    const note = next === '' ? null : next
    rows.value[i] = { ...before, note }
    setState(id, { pending: true })
    try {
      const res = await deps.patch(id, { note, expectedUpdatedAt: before.updatedAt })
      const j = indexOf(id)
      if (j >= 0) rows.value[j] = res.txn
      setState(id, null)
      status.value = `Saved. The note on ${before.merchantName || before.description || 'the row'} is ${note === null ? 'cleared' : 'updated'}.`
    } catch (e) {
      const j = indexOf(id)
      if (e instanceof BudgetApiError && e.status === 409) {
        if (j >= 0) rows.value[j] = e.current ?? before
        const msg = 'Changed by someone else. Check it and try again.'
        setState(id, { error: msg })
        status.value = msg
      } else {
        if (j >= 0) rows.value[j] = before
        const msg = e instanceof BudgetApiError ? `Couldn’t save (${e.status}). The row is back as it was.` : NETWORK_MESSAGE
        setState(id, { error: msg })
        status.value = msg
      }
    }
  }

  /** `Add category "<name>"` on a row: make the category, show it in every list, then give it to the row as any other
   *  category edit (same PATCH, manual source, audit row). If making it fails the row is left as it was, with the reason. */
  async function addCategoryTo(id: string, name: string, parentId?: string) {
    if (!deps.createCategory || indexOf(id) < 0 || rowState[id]?.pending) return
    setState(id, { pending: true })
    let made: CategoryCreateResponse
    try {
      made = await (parentId ? deps.createCategory(name, parentId) : deps.createCategory(name))
    } catch (e) {
      const msg = e instanceof BudgetApiError ? `Couldn’t add the category (${e.status}).` : NETWORK_MESSAGE
      setState(id, { error: msg })
      status.value = msg
      return
    }
    onCategoryAdded(made.category)
    // A business name is one category whatever its line: one found under another line files nothing, and says where it is.
    if (parentId && !made.created && made.category.parentId !== parentId) {
      const line = getCategories().find((c) => c.id === made.category.parentId) ?? made.category
      const msg = takenNameText(lineLabel(line.label, line.taxLine))
      setState(id, { error: msg })
      status.value = msg
      return
    }
    // The owner's list is updated on the next tick; the edit below reads it for its confirmation text.
    await nextTick()
    setState(id, null)
    await setSelection(id, made.category.id)
  }

  /** "Looks right": save the row as it stands (its current category, or its kind when it is not spending) as a manual edit,
   *  which takes it off the review list. Picking the same option in the select again sends no change, hence this. */
  async function confirmReview(id: string) {
    const row = rows.value[indexOf(id)]
    if (row?.needsReview) await setSelection(id, selectValueFor(row), true)
  }

  /** "Use for all <merchant>": make the edit a rule, then show how many rows it changed. */
  async function useForAll(id: string) {
    const i = indexOf(id)
    if (i < 0) return
    const row = rows.value[i]
    const offer = rowState[id]?.action
    if (!offer || offer.busy) return
    setState(id, { ...rowState[id], error: undefined, action: { ...offer, busy: true } })
    try {
      const res = await deps.createRule({ txnId: id, scope: 'merchant' })
      const n = res.reapplied
      // Mirror what the server did to this page: its non-manual rows of the same merchant took the category.
      const to = res.rule.setCategoryId
      if (to) {
        rows.value = rows.value.map((r) => {
          if (r.id === id || r.merchantKey !== row.merchantKey || r.categorySource === 'manual') return r
          const next: Txn = { ...r, categoryId: to, categorySource: 'rule', ruleId: res.rule.id, needsReview: false, reviewReason: null }
          markIfMoved(next)
          return next
        })
      }
      const msg = n === 0 ? 'Rule saved. No other rows needed changing.' : `Rule saved. ${n} other ${n === 1 ? 'row' : 'rows'} changed.`
      setState(id, { ...rowState[id], action: undefined, message: msg, error: undefined })
      status.value = msg
      onEdited({ txnId: id, ruleApplied: true, reapplied: n, ...(n > 0 ? {} : { figures: false }) })
    } catch (e) {
      const msg = e instanceof BudgetApiError ? `Couldn’t save the rule (${e.status}).` : NETWORK_MESSAGE
      setState(id, { ...rowState[id], error: msg, action: { ...offer, busy: false } })
      status.value = msg
    }
  }

  /** Accept a suggested receipt for a row: the Receipts page's apply, for this one match. The row takes the category the match
   *  proposed when the server set it (a category a person chose is kept), and the receipt becomes the row's applied one. */
  async function acceptSuggestion(id: string, matchId: number) {
    const apply = deps.applyReceipts
    const i = indexOf(id)
    const s = suggestionsOf(id).find((x) => x.matchId === matchId)
    if (!apply || i < 0 || !s || rowState[id]?.pending) return
    const before = rows.value[i]
    setState(id, { pending: true })
    try {
      const res = await apply([{ matchId, expectedUpdatedAt: before.updatedAt }], [])
      const a = res.applied.find((x) => x.matchId === matchId)
      if (a) {
        links.value = { ...links.value, [id]: s.link }
        withoutSuggestion(id)
        const j = indexOf(id)
        if (j >= 0) {
          const cur = rows.value[j]
          rows.value[j] =
            a.categorySet && s.proposedCategoryId
              ? { ...cur, categoryId: s.proposedCategoryId, categorySource: 'manual', ruleId: null, needsReview: false, reviewReason: null, confidence: 100, updatedAt: a.updatedAt }
              : { ...cur, updatedAt: a.updatedAt }
          if (a.categorySet) markIfMoved(rows.value[j])
        }
        setState(id, null)
        const kept = a.categoryKept === 'manual' || a.categoryKept === 'person_edit'
        status.value = kept ? 'Receipt linked; your category was kept.' : a.categorySet ? 'Receipt linked, and the category was set.' : 'Receipt linked.'
        if (a.categorySet) onEdited({ txnId: id, ruleApplied: false, reapplied: 0 })
      } else {
        const why = res.skipped.find((x) => x.matchId === matchId)?.reason
        const msg = why ? skipText(why) : 'Could not link that receipt.'
        if (why === 'not_found' || why === 'not_suggested' || why === 'txn_linked') withoutSuggestion(id, matchId)
        setState(id, { error: msg })
        status.value = msg
      }
    } catch {
      setState(id, { error: NETWORK_MESSAGE })
      status.value = NETWORK_MESSAGE
    }
  }

  /** Dismiss a suggested receipt for a row (the Receipts page's Reject): the match goes, the receipt stays in the Receipts list. */
  async function dismissSuggestion(id: string, matchId: number) {
    const apply = deps.applyReceipts
    if (!apply || rowState[id]?.pending || !suggestionsOf(id).some((x) => x.matchId === matchId)) return
    setState(id, { pending: true })
    try {
      const res = await apply([], [matchId])
      if (res.rejected.includes(matchId)) {
        withoutSuggestion(id, matchId)
        setState(id, null)
        status.value = 'Suggestion dismissed.'
      } else {
        const why = res.skipped.find((x) => x.matchId === matchId)?.reason
        const msg = why ? skipText(why) : 'Could not dismiss that suggestion.'
        if (why === 'not_found' || why === 'not_suggested') withoutSuggestion(id, matchId)
        setState(id, { error: msg })
        status.value = msg
      }
    } catch {
      setState(id, { error: NETWORK_MESSAGE })
      status.value = NETWORK_MESSAGE
    }
  }

  return { rows, facets, loadFacets, links, receiptOf, suggestions, suggestionsOf, acceptSuggestion, dismissSuggestion, nextCursor, loading, loadingMore, loadError, rowState, status, similar, closeSimilar, applySimilar, load, loadMore, setSelection, setIncluded, setNote, addCategoryTo, confirmReview, useForAll }
}
