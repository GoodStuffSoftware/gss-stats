// Budget section view state: ONE object the pie, the crumbs, the filters and the table all read, mirrored
// to the address bar with replaceState (docs/adr/0007-budget-section.md). The table's TxnQuery and the
// pie's SummaryQuery are computed from it, so they cannot disagree.
//
// URL (`?section=budget` plus `b_*` params; every other param is left alone, see sectionLink.ts):
//   b_from, b_to (YYYY-MM-DD, always written), b_person (omitted = all), b_group=account (omitted = merchant),
//   b_review=1, b_tab=spending|debts|both (always written; absent reads as the width's default tab),
//   b_page=business|assets|loans|receipts|banks (Overview is the default and writes nothing; anything else reads as Overview).
// The drill path (category and store names) is NOT in the URL: the repo is public and URLs reach logs and synced
// history. It lives in history.state (drillHistory.ts), which also puts it back after a reload; an old link that
// still carries a `b_path` has it ignored and removed (searchWithoutPath). Likewise the open loan on the Loans
// page (an account id names an institution): a one-level step `{level:'loan', key}` in history.state, through its
// own createDrillHistory instance (own mark key), never in the URL. Likewise the debt open in place on Overview (a
// click on a slice of the debt pie shows that debt's balance line): `{level:'debt', key}`, own mark key, one more
// instance whose entries interleave with the spending drill's (both carry each other's marks).
// Everything read back is validated; anything malformed falls back to its default.
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { createDrillHistory, readMark, readSteps, type DrillHistory, type HistoryLike } from './drillHistory'
import { fitSavedView, VIEW_STEP_KEY_MAX, VIEW_STEP_LABEL_MAX, type SavedView } from './savedView'
import { BUDGET_PARAM_PREFIX, PAGE_PARAM, budgetPageOf, budgetSectionOpen, type BudgetPage } from './sectionLink'
import { isLineId } from './business'
import type { IsoDate, PersonFilter, SummaryQuery, TxnQuery } from './types'

export type BudgetTab = 'spending' | 'debts' | 'both'
export const BUDGET_TABS: readonly BudgetTab[] = ['spending', 'debts', 'both']
/** The tab shown when nothing says otherwise (no link, no history entry, nothing saved): both charts where they fit side
 * by side (1024 px and wider), Spending below that. */
export function defaultTabFor(wide: boolean): BudgetTab {
  return wide ? 'both' : 'spending'
}
export type GroupBy = 'merchant' | 'account'
export interface DrillStep { level: 'category' | 'merchant'; key: string; label: string }
/** Where the open loan was opened from: `drill` = the Overview debt drill's "Loan details" (that debt was open in place),
 * `debts` = a Details button of the Overview debt list; absent = the Loans page's own list. */
export type LoanFrom = 'drill' | 'debts'
export interface LoanStep { level: 'loan'; key: string; label: string; from?: LoanFrom }
export interface DebtStep { level: 'debt'; key: string; label: string }
export interface BudgetViewState {
  from: IsoDate
  to: IsoDate
  person: PersonFilter
  path: DrillStep[]
  groupBy: GroupBy
  reviewOnly: boolean
  tab: BudgetTab
  /** Overview (the default) or another of the section's pages (`b_page`). */
  page: BudgetPage
  /** The loan open on the Loans page (an account id): history.state only, never the URL. Null on Overview. */
  loan: string | null
  /** The debt open in place on Overview (an account id): history.state only, never the URL. Null = the debt pie. */
  debt: string | null
}

/** The server refuses a range longer than this (functions/api/budget/summary.ts). */
export const MAX_RANGE_DAYS = 400
/** The key of a drill step that is the pie's folded bucket ("9 smaller categories"): it shows the slices the bucket
 * holds, and asks the server for nothing of its own (the answer is its parent level's). Same as pieModel's OTHER_KEY. */
export const FOLD_STEP_KEY = '__other__'
/** The pages with a spending pie and the drill path behind it: Overview (household) and Business (ADR 0015). */
export type PiePage = 'overview' | 'business'
export const isPiePage = (page: BudgetPage): page is PiePage => page === 'overview' || page === 'business'
export const PATH_LEVELS: ReadonlyArray<DrillStep['level']> = ['category', 'merchant']
/** The path without its folded-bucket steps: the levels the server is asked about (a fold step is a view of its parent
 * level's answer, so it adds a crumb and a history entry but no level). */
export function realSteps(path: readonly DrillStep[]): DrillStep[] {
  return path.filter((s) => s.key !== FOLD_STEP_KEY)
}

// ── Dates (YYYY-MM-DD strings; UTC arithmetic on the calendar date, so no time zone or DST drift) ────────
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/
function dayNumber(s: string): number | null {
  if (!ISO_RE.test(s)) return null
  const [y, m, d] = s.split('-').map(Number)
  const t = Date.UTC(y, m - 1, d)
  const back = new Date(t)
  return back.getUTCFullYear() === y && back.getUTCMonth() === m - 1 && back.getUTCDate() === d ? Math.round(t / 86_400_000) : null
}
const pad = (n: number) => String(n).padStart(2, '0')
function ymd(y: number, m1: number, d: number): IsoDate {
  const t = new Date(Date.UTC(y, m1 - 1, d))
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}
/** Today's calendar date in the browser's own time zone. */
export function todayIso(now: Date = new Date()): IsoDate {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** A real range: both dates exist, from <= to, at most MAX_RANGE_DAYS days (inclusive). */
export function rangeValid(from: string, to: string): boolean {
  const a = dayNumber(from)
  const b = dayNumber(to)
  return a !== null && b !== null && a <= b && b - a + 1 <= MAX_RANGE_DAYS
}

export type RangePreset = 'this-month' | 'last-month' | '3-months' | 'ytd' | 'custom'
export const RANGE_PRESETS: ReadonlyArray<{ id: RangePreset; label: string }> = [
  { id: 'this-month', label: 'This month' },
  { id: 'last-month', label: 'Last month' },
  { id: '3-months', label: 'Last 3 months' },
  { id: 'ytd', label: 'Year to date' },
  { id: 'custom', label: 'Custom' },
]

/** The range a preset means on `today`; null for 'custom'. "3 months" = the 2 calendar months before this
 * one plus this month so far. */
export function rangeForPreset(preset: RangePreset, today: IsoDate): { from: IsoDate; to: IsoDate } | null {
  const [y, m] = today.split('-').map(Number)
  switch (preset) {
    case 'this-month': return { from: ymd(y, m, 1), to: today }
    case 'last-month': return { from: ymd(y, m - 1, 1), to: ymd(y, m, 0) }
    case '3-months': return { from: ymd(y, m - 2, 1), to: today }
    case 'ytd': return { from: ymd(y, 1, 1), to: today }
    default: return null
  }
}
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/**
 * The calendar months a range of whole days touches, as text: one month 'October 2026'; several 'Aug – Oct 2026'
 * (the year shown once when both ends share it, else 'Dec 2025 – Feb 2026'). `toDate` appends ' (to date)'.
 * Works on 'YYYY-MM-DD' or 'YYYY-MM' ends. '' when an end is not a date.
 */
export function monthsLabel(from: string, to: string, toDate = false): string {
  const a = /^(\d{4})-(\d{2})/.exec(from)
  const b = /^(\d{4})-(\d{2})/.exec(to)
  if (!a || !b) return ''
  const [y1, m1, y2, m2] = [Number(a[1]), Number(a[2]) - 1, Number(b[1]), Number(b[2]) - 1]
  if (m1 < 0 || m2 < 0 || m1 > 11 || m2 > 11) return ''
  const tail = toDate ? ' (to date)' : ''
  if (y1 === y2 && m1 === m2) return `${MONTH_LONG[m1]} ${y1}${tail}`
  if (y1 === y2) return `${MONTH_SHORT[m1]} – ${MONTH_SHORT[m2]} ${y1}${tail}`
  return `${MONTH_SHORT[m1]} ${y1} – ${MONTH_SHORT[m2]} ${y2}${tail}`
}
/** The months a picked range covers; 'to date' when it ends today (or later), i.e. its last month is still running. */
export function rangeMonths(from: string, to: string, today: IsoDate): string {
  return monthsLabel(from, to, to >= today)
}
/** Which preset a range is on `today`, else 'custom'. */
export function presetOf(from: string, to: string, today: IsoDate): RangePreset {
  for (const p of RANGE_PRESETS) {
    const r = rangeForPreset(p.id, today)
    if (r && r.from === from && r.to === to) return p.id
  }
  return 'custom'
}

// ── State <-> URL ─────────────────────────────────────────────────────────────────────────────────────────
export function defaultViewState(today: IsoDate = todayIso(), tab: BudgetTab = 'spending'): BudgetViewState {
  const r = rangeForPreset('this-month', today)!
  return { from: r.from, to: r.to, person: 'all', path: [], groupBy: 'merchant', reviewOnly: false, tab, page: 'overview', loan: null, debt: null }
}

const P = BUDGET_PARAM_PREFIX
const PERSON_RE = /^[a-z0-9][\w-]{0,23}$/
const STEP_TEXT_MAX = 120
const LOAN_ID_RE = /^[A-Za-z0-9][\w.-]{0,63}$/
/** history.state key of the loan step's own drillHistory instance (the drill path keeps drillHistory's MARK_KEY). */
export const LOAN_MARK_KEY = 'gssBudgetLoan'
/** history.state key of the in-place debt step's own drillHistory instance. */
export const DEBT_MARK_KEY = 'gssBudgetDebt'
/** history.state key of the pie page visit an entry belongs to (see `leaveVisit`). */
const VISIT_KEY = 'gssBudgetVisit'
const visitOf = (st: unknown): number => {
  const v = st && typeof st === 'object' ? (st as Record<string, unknown>)[VISIT_KEY] : undefined
  return typeof v === 'number' ? v : 0
}

/** The in-place debt step read back from history.state: none or exactly one `{level:'debt', key}` with a plain id, else null. */
export function parseDebtSteps(raw: unknown): DebtStep[] | null {
  if (!Array.isArray(raw) || raw.length > 1) return null
  if (raw.length === 0) return []
  const t = raw[0] as unknown
  if (!t || typeof t !== 'object') return null
  const { level, key } = t as Record<string, unknown>
  if (level !== 'debt' || typeof key !== 'string' || !LOAN_ID_RE.test(key)) return null
  return [{ level: 'debt', key, label: key }]
}

/** The loan step read back from history.state: none or exactly one `{level:'loan', key}` with a plain id, else null. */
export function parseLoanSteps(raw: unknown): LoanStep[] | null {
  if (!Array.isArray(raw) || raw.length > 1) return null
  if (raw.length === 0) return []
  const t = raw[0] as unknown
  if (!t || typeof t !== 'object') return null
  const { level, key, from } = t as Record<string, unknown>
  if (level !== 'loan' || typeof key !== 'string' || !LOAN_ID_RE.test(key)) return null
  if (from !== undefined && from !== 'drill' && from !== 'debts') return null
  return [from === undefined ? { level: 'loan', key, label: key } : { level: 'loan', key, label: key, from }]
}

/** Drill steps read back from history.state (anything can be in there): the steps when they are a valid path
 * (levels in order, at most PATH_LEVELS.length, plain strings), else null. */
export function parseDrillSteps(raw: unknown): DrillStep[] | null {
  if (!Array.isArray(raw) || raw.length > PATH_LEVELS.length * 2) return null
  const out: DrillStep[] = []
  let real = 0
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i] as unknown
    if (!t || typeof t !== 'object') return null
    const { level, key, label } = t as Record<string, unknown>
    const fold = key === FOLD_STEP_KEY
    if (real >= PATH_LEVELS.length || level !== PATH_LEVELS[real] || typeof key !== 'string' || !key || key.length > STEP_TEXT_MAX) return null
    if (fold && out[out.length - 1]?.key === FOLD_STEP_KEY) return null
    out.push({ level: PATH_LEVELS[real], key, label: typeof label === 'string' && label ? label.slice(0, STEP_TEXT_MAX) : key })
    if (!fold) real++
  }
  return out
}

/** `search` without the old `b_path` param (drill names do not ride in URLs); every other param kept. */
export function searchWithoutPath(search: string): string {
  const q = new URLSearchParams(search)
  if (!q.has(`${P}path`)) return search
  q.delete(`${P}path`)
  const s = q.toString()
  return s ? `?${s}` : ''
}

/** The view state a query string names; anything missing or malformed takes its default (`tab`: the width's default). */
export function stateFromSearch(search: string, today: IsoDate = todayIso(), tab: BudgetTab = 'spending'): BudgetViewState {
  const state = defaultViewState(today, tab)
  let q: URLSearchParams
  try {
    q = new URLSearchParams(search)
  } catch {
    return state
  }
  const from = q.get(`${P}from`)
  const to = q.get(`${P}to`)
  if (from && to && rangeValid(from, to)) {
    state.from = from
    state.to = to
  }
  const person = q.get(`${P}person`)
  if (person && (person === 'all' || PERSON_RE.test(person))) state.person = person
  state.groupBy = q.get(`${P}group`) === 'account' ? 'account' : 'merchant'
  state.reviewOnly = q.get(`${P}review`) === '1'
  const tabParam = q.get(`${P}tab`) as BudgetTab | null
  if (tabParam && BUDGET_TABS.includes(tabParam)) state.tab = tabParam
  state.page = budgetPageOf(search)
  return state
}

/** `search` with the state written into its `b_*` params (old ones replaced); other params untouched.
 * Defaults are left out except the range. Returns '' or a string starting with '?'. */
export function searchWithState(search: string, state: BudgetViewState): string {
  const q = new URLSearchParams(search)
  for (const k of Array.from(q.keys())) if (k.startsWith(P)) q.delete(k)
  q.set(`${P}from`, state.from)
  q.set(`${P}to`, state.to)
  if (state.person !== 'all') q.set(`${P}person`, state.person)
  if (state.groupBy === 'account') q.set(`${P}group`, 'account')
  if (state.reviewOnly) q.set(`${P}review`, '1')
  q.set(`${P}tab`, state.tab) // always written: the default depends on the width, so an omitted tab would not survive a reload
  if (state.page !== 'overview') q.set(PAGE_PARAM, state.page)
  const s = q.toString()
  return s ? `?${s}` : ''
}

// ── The saved view (where the person left off, per login: lib/budget/savedView.ts) ───────────────────────────
/** True when the address or the history entry already says what to show: any `b_*` param other than the page (a link, a
 * reload: writeUrl always stamps b_from/b_to) or a drill, loan or debt mark in history.state (Back/Forward, a reload).
 * Then the saved view must not be applied: a link or Back/Forward always wins. */
export function hasExplicitViewState(search: string, historyState: unknown): boolean {
  try {
    for (const k of new URLSearchParams(search).keys()) if (k.startsWith(P) && k !== PAGE_PARAM) return true
  } catch {
    // an unreadable query string names nothing
  }
  return !!(readMark(historyState) || readMark(historyState, LOAN_MARK_KEY) || readMark(historyState, DEBT_MARK_KEY))
}

/** The state as a saved view. A path that cannot be saved (a key over the cap) is dropped; the whole block is kept under
 * the byte cap. */
export function savedViewOfState(state: BudgetViewState, today: IsoDate, pathPage: PiePage = state.page === 'business' ? 'business' : 'overview'): SavedView {
  const steps = realSteps(state.path).slice(0, PATH_LEVELS.length)
  // a Business drill path is saved only with the Business page: under any other page it would come back onto the Overview
  const pathOk = (state.page === 'business' || pathPage !== 'business') && steps.every((s) => s.key.length > 0 && s.key.length <= VIEW_STEP_KEY_MAX)
  const preset = presetOf(state.from, state.to, today)
  return fitSavedView({
    tab: state.tab,
    page: state.page === 'business' || state.page === 'loans' || state.page === 'assets' ? state.page : 'overview', // Receipts is not part of the saved view (the page is remembered by lastPage.ts)
    path: pathOk ? steps.map((s) => ({ level: s.level, key: s.key, label: s.label.slice(0, VIEW_STEP_LABEL_MAX) })) : [],
    groupBy: state.groupBy,
    review: false, // Needs review is never remembered per login: a review-only list that returns on its own looks like missing rows
    debt: state.debt,
    range: preset === 'custom' ? { preset, from: state.from, to: state.to } : { preset },
    person: state.person,
  })
}

/** What a saved view becomes on `today` against what exists now. Stale parts fall back, never error: a category that is gone
 * drops the whole drill (back to the top); a person that is gone is 'all'; a custom range the server would refuse, the
 * default; a preset is recomputed so "This month" is this month. The second drill step cannot be checked until the first
 * level's slices load: it is returned as `pendingStep`. A debt that is gone is checked by the section against the debts. */
export interface RestorePatch {
  from: IsoDate
  to: IsoDate
  person: PersonFilter
  groupBy: GroupBy
  reviewOnly: boolean
  tab: BudgetTab
  page: BudgetPage
  path: DrillStep[]
  pendingStep: DrillStep | null
  debt: string | null
}
export function restorePatch(view: SavedView, ctx: { today: IsoDate; categoryIds: ReadonlyArray<string>; personIds: ReadonlyArray<string> }): RestorePatch {
  const def = defaultViewState(ctx.today)
  const r = view.range.preset === 'custom'
    ? (view.range.from && view.range.to && rangeValid(view.range.from, view.range.to) ? { from: view.range.from, to: view.range.to } : null)
    : rangeForPreset(view.range.preset, ctx.today)
  const first = view.path[0]
  const categoryOk = !!first && first.level === 'category' && ctx.categoryIds.includes(first.key)
  const second = categoryOk ? view.path[1] : undefined
  return {
    from: r?.from ?? def.from,
    to: r?.to ?? def.to,
    person: view.person === 'all' || ctx.personIds.includes(view.person) ? view.person : 'all',
    groupBy: view.groupBy,
    reviewOnly: false, // an older saved block may carry review: true; the toggle starts off on every open
    tab: view.tab,
    page: view.page,
    path: categoryOk ? [{ level: 'category', key: first.key, label: first.label || first.key }] : [],
    pendingStep: second && second.level === 'merchant' ? { level: 'merchant', key: second.key, label: second.label || second.key } : null,
    debt: view.page === 'overview' ? view.debt : null,
  }
}

// ── Queries derived from the state ────────────────────────────────────────────────────────────────────────
// The second drill step's key is a merchant when slices are grouped by merchant and an account id when they
// are grouped by account. Each goes in its own field (`merchant` / `account`) of BOTH queries, so the pie
// and the table always show the same slice.
// On the Business page both queries say `purpose=business`, and under a Schedule C line the second step is a category
// (the line itself or one under it), sent as `sub`.
function levelKeys(state: BudgetViewState): { category?: string; merchant?: string; account?: string; sub?: string; purpose?: 'business' } {
  const steps = realSteps(state.path)
  const first = steps[0]?.key
  const second = steps[1]?.key
  const business = state.page === 'business'
  const underLine = business && !!first && isLineId(first)
  return {
    category: first,
    merchant: state.groupBy === 'merchant' && !underLine ? second : undefined,
    account: state.groupBy === 'account' ? second : undefined,
    sub: state.groupBy === 'merchant' && underLine ? second : undefined,
    purpose: business ? 'business' : undefined,
  }
}
export function summaryQueryOf(state: BudgetViewState): SummaryQuery {
  const { category, merchant, account, sub, purpose } = levelKeys(state)
  const q: SummaryQuery = { from: state.from, to: state.to, person: state.person }
  if (purpose) q.purpose = purpose
  if (category !== undefined) {
    q.category = category
    q.groupBy = state.groupBy
  }
  if (merchant !== undefined) q.merchant = merchant
  if (account !== undefined) q.account = account
  if (sub !== undefined) q.sub = sub
  return q
}
export function txnQueryOf(state: BudgetViewState): TxnQuery {
  const { category, merchant, account, sub, purpose } = levelKeys(state)
  // Review mode lists every flagged row, whatever its kind (the server ignores `scope` for it), like the count.
  const q: TxnQuery = { from: state.from, to: state.to, person: state.person, scope: state.reviewOnly ? 'all' : 'spending' }
  if (category !== undefined) q.category = category
  if (merchant !== undefined) q.merchant = merchant
  if (account !== undefined) q.account = account
  if (sub !== undefined) q.sub = sub
  if (purpose) q.purpose = purpose
  if (state.reviewOnly) q.review = true
  return q
}

// ── The loan trail's "close the debt too" intent (backToOverview) ────────────────────────────────────────────
// Kept in sessionStorage with a time stamp: a Back onto an entry of an earlier visit reloads the page, and a flag in
// memory would be lost. The time limit keeps a Back that never landed from reaching a later, unrelated one.
const LEAVE_KEY = 'gss-stats-budget-leave-debt'
const LEAVE_TTL_MS = 10_000
/** How long a second "back" click is ignored when the first one never lands (nothing to go back to). */
const LEAVE_LOCK_MS = 1_000
function markLeaveDebt(on: boolean) {
  try {
    if (on) globalThis.sessionStorage.setItem(LEAVE_KEY, String(Date.now()))
    else globalThis.sessionStorage.removeItem(LEAVE_KEY)
  } catch {
    // storage unavailable: the crumb still goes back, the debt just stays open on a full page load
  }
}
/** True once, and only within the time limit; always clears the mark. */
function takeLeaveDebt(): boolean {
  try {
    const at = Number(globalThis.sessionStorage.getItem(LEAVE_KEY))
    globalThis.sessionStorage.removeItem(LEAVE_KEY)
    return Number.isFinite(at) && at > 0 && Date.now() - at <= LEAVE_TTL_MS
  } catch {
    return false
  }
}

// ── The live state ────────────────────────────────────────────────────────────────────────────────────────
/** `defaultTab` names the tab for a link or entry that does not carry one (the width decides: `defaultTabFor`). */
export function useBudgetViewState(today: IsoDate = todayIso(), defaultTab: () => BudgetTab = () => 'spending') {
  const state = reactive<BudgetViewState>(stateFromSearch(globalThis.location?.search ?? '', today, defaultTab()))
  // Where the open loan was opened from (LoanFrom): travels with the loan step in history.state, so Back, Forward and a
  // reload keep the trail the page shows (components/budget/LoansPage.vue). Null on the Loans list's own detail.
  const loanFrom = ref<LoanFrom | null>(null)
  // Read before anything below (or writeUrl) stamps the address or history: does it already say what to show? Then the
  // saved view is never applied (restoreView).
  let explicit = true
  let keepPage = false
  try {
    explicit = hasExplicitViewState(globalThis.location?.search ?? '', globalThis.history?.state)
    keepPage = new URLSearchParams(globalThis.location?.search ?? '').has(PAGE_PARAM)
  } catch {
    // no location or history (tests, tools): nothing explicit, apply the saved view
    explicit = false
  }
  // The drill path is not in the URL. An old link may still carry one: drop it from the address bar. A reload (or
  // a Back onto an entry of an earlier visit) puts the path back from the entry's own history.state, when that
  // still parses; otherwise the section starts at the top.
  try {
    const loc = globalThis.location
    if (loc && budgetSectionOpen(loc.search)) {
      const clean = searchWithoutPath(loc.search)
      if (clean !== loc.search) globalThis.history.replaceState(globalThis.history.state, '', loc.pathname + clean + loc.hash)
      const kept = readSteps(globalThis.history?.state, parseDrillSteps)
      if (kept) state.path = kept
      if (state.page === 'loans') {
        const kept = readSteps(globalThis.history?.state, parseLoanSteps, LOAN_MARK_KEY)?.[0]
        state.loan = kept?.key ?? null
        loanFrom.value = kept?.from ?? null
      } else state.debt = readSteps(globalThis.history?.state, parseDebtSteps, DEBT_MARK_KEY)?.[0]?.key ?? null
    }
  } catch {
    // history unavailable or sandboxed: the section starts at the top
  }
  const summaryQuery = computed(() => summaryQueryOf(state))
  const txnQuery = computed(() => txnQueryOf(state))

  // replaceState, not pushState: this only rewrites the current entry (the drill's own entries are pushed by
  // drillHistory.ts, in history.state). Skipped once the section is no longer
  // the one in the address bar (App closed it), so a late write cannot bring `section=budget` back.
  function writeUrl() {
    try {
      const loc = globalThis.location
      if (!budgetSectionOpen(loc.search)) return
      // An entry of an earlier visit (after a reload, its history-step session is stale) was landed on: its path or
      // loan is being set from the entry's own state, and the browser fires popstate at the other listeners (readUrl
      // takes the page, range and person from the address) AFTER the reactive flush that would run this. Writing now
      // would stamp the page still on screen onto that entry's address, so Back would never leave it.
      if (drill?.settling || loanHist?.settling || debtHist?.settling) return
      const search = searchWithState(loc.search, state)
      if (search !== loc.search) globalThis.history.replaceState(globalThis.history.state, '', loc.pathname + search + loc.hash)
    } catch {
      // history unavailable or sandboxed: the link just isn't kept up to date
    }
  }
  watch(state, writeUrl, { deep: true })

  // Back/Forward over the drill levels (drillHistory.ts): one history entry per level, in history.state only.
  // Only inside a component; a bare call (tests, tools) touches no history.
  let drill: DrillHistory<DrillStep> | null = null
  let loanHist: DrillHistory<LoanStep> | null = null
  let debtHist: DrillHistory<DebtStep> | null = null
  let pageSwitching = false // setPage / a popstate is changing page and loan together: the loan step must not push
  // The pie page `state.path` belongs to: each keeps its own drill, so going to the other one never carries it over.
  let pathPage: PiePage = isPiePage(state.page) ? state.page : 'overview'
  const loanPath = (): LoanStep[] => (state.loan ? [loanFrom.value ? { level: 'loan', key: state.loan, label: state.loan, from: loanFrom.value } : { level: 'loan', key: state.loan, label: state.loan }] : [])
  const debtPath = (): DebtStep[] => (state.debt ? [{ level: 'debt', key: state.debt, label: state.debt }] : [])
  // The spending drill and the in-place debt drill push entries into the same history list, so a path cut of one that
  // goes back through history (go(-n)) must not run over entries the other pushed since. Each instance keeps the depth
  // the OTHER one stood at when it last pushed (-1: nothing in the way): a cut that stays at or above that depth only
  // crosses its own entries; a deeper one re-marks the entry the user is on instead (drillHistory.ts `canGoBack`).
  let drillBlock = -1 // the spending depth when the debt step last pushed
  let debtBlock = -1 // the debt depth (0 or 1) when a spending level last pushed
  // Each stay on a pie page is a "visit": what its entries allow going back through (the drill's base and the two blocks)
  // is kept when it is left and put back when Back or Forward returns to it. A visit's entries carry its number in
  // history.state (0, the one a section normally opens on, carries none).
  let visit = visitOf(globalThis.history?.state)
  let visits = visit
  const leftVisits = new Map<number, { base: number; drillBlock: number; debtBlock: number; groupBy: GroupBy }>()
  // The drill each pie page was last left with, for going back to it by the menu.
  const lastPaths = new Map<PiePage, { path: DrillStep[]; groupBy: GroupBy }>()
  const leaveVisit = () => {
    leftVisits.set(visit, { base: drill?.base ?? 0, drillBlock, debtBlock, groupBy: state.groupBy })
    lastPaths.set(pathPage, { path: state.path.map((x) => ({ ...x })), groupBy: state.groupBy })
  }
  // Group by is shared: a second level picked under the other grouping (a store, or an account) is dropped, as
  // setGroupBy drops it.
  const fitGroupBy = (steps: DrillStep[], groupBy: GroupBy) =>
    groupBy === state.groupBy ? steps : steps.slice(0, steps.findIndex((x) => x.key !== FOLD_STEP_KEY) + 1 || 1)
  const ownEntry = (st: unknown) => !!drill && readMark(st)?.s === drill.session
  /** An entry of this session from another visit (also of the same pie page, with other pages between): syncPage's to land. */
  const otherVisit = (st: unknown) => ownEntry(st) && visitOf(st) !== visit
  const tracked = (onPush: () => void): HistoryLike => ({
    get state() {
      return globalThis.history.state
    },
    pushState: (st, t) => {
      globalThis.history.pushState(st, t)
      onPush()
    },
    replaceState: (st, t) => globalThis.history.replaceState(st, t),
    go: (n) => globalThis.history.go(n),
  })
  if (getCurrentInstance() && globalThis.history && globalThis.window) {
    const copy = () => state.path.map((x) => ({ ...x }))
    const d = createDrillHistory<DrillStep>({
      history: tracked(() => void (debtBlock = state.page === 'overview' && state.debt ? 1 : 0)),
      drill: pushStep,
      popTo,
      path: copy,
      parseSteps: parseDrillSteps,
      landed: writeUrl,
      carry: true,
      canGoBack: (floor) => floor >= drillBlock,
    })
    drill = d
    // sync: the entry is pushed before writeUrl (later in the flush) stamps the new level on the address bar
    watch(() => state.path.length, () => {
      if (!pageSwitching) d.pathChanged(copy())
    }, { flush: 'sync' })
    // the steps kept for Forward mean nothing under another range, person, grouping or review filter
    watch(() => [state.from, state.to, state.person, state.groupBy, state.reviewOnly], () => d.forgetForward())
    // the drill path is a pie page's: elsewhere its entries are not acted on (the path stays as it was). Landing on the
    // OTHER pie page is syncPage's: it takes that entry's own path.
    const onPop = (e: PopStateEvent) => {
      const search = globalThis.location?.search ?? ''
      d.popped(e.state, budgetSectionOpen(search) && budgetPageOf(search) === pathPage && !otherVisit(e.state))
    }
    // The open loan: one level, own mark key, active on the Loans page only.
    const l = createDrillHistory<LoanStep>({
      history: globalThis.history,
      markKey: LOAN_MARK_KEY,
      drill: (step) => {
        loanFrom.value = step.from ?? null
        state.loan = step.key
      },
      popTo: (depth) => {
        if (depth < 1) {
          state.loan = null
          loanFrom.value = null
        }
      },
      path: loanPath,
      parseSteps: parseLoanSteps,
      landed: writeUrl,
    })
    loanHist = l
    watch(() => state.loan, () => {
      if (!state.loan) loanFrom.value = null
      if (!pageSwitching) l.pathChanged(loanPath())
    }, { flush: 'sync' })
    const onLoanPop = (e: PopStateEvent) => {
      const search = globalThis.location?.search ?? ''
      if (budgetSectionOpen(search) && budgetPageOf(search) === 'loans') l.popped(e.state, true)
    }
    // The debt open in place on Overview: one level, own mark key, active on Overview only.
    const b = createDrillHistory<DebtStep>({
      history: tracked(() => void (drillBlock = state.path.length)),
      markKey: DEBT_MARK_KEY,
      drill: (step) => void (state.debt = step.key),
      popTo: (depth) => void (depth < 1 && (state.debt = null)),
      path: debtPath,
      parseSteps: parseDebtSteps,
      landed: writeUrl,
      carry: true,
      canGoBack: (floor) => floor >= debtBlock,
    })
    debtHist = b
    watch(() => state.debt, () => b.pathChanged(debtPath()), { flush: 'sync' })
    // the steps kept for Forward mean nothing for another person's debts
    watch(() => state.person, () => b.forgetForward())
    const onDebtPop = (e: PopStateEvent) => {
      const search = globalThis.location?.search ?? ''
      if (budgetSectionOpen(search) && budgetPageOf(search) === 'overview') b.popped(e.state, true)
    }
    // registered before BudgetSection's own readUrl listener (its onMounted comes after this call), so a foreign
    // entry is flagged as settling before readUrl changes the path
    onMounted(() => {
      d.start()
      if (state.page === 'loans') l.start()
      else b.start()
      globalThis.addEventListener('popstate', onPop)
      globalThis.addEventListener('popstate', onLoanPop)
      globalThis.addEventListener('popstate', onDebtPop)
      // landed by a full page load (a Back onto an entry of an earlier visit): the crumb's intent is still waiting
      if (takeLeaveDebt() && state.page === 'overview') setTimeout(() => setDebt(null), 0)
    })
    onBeforeUnmount(() => {
      endLeaving()
      takeLeaveDebt()
      globalThis.removeEventListener('popstate', onPop)
      globalThis.removeEventListener('popstate', onLoanPop)
      globalThis.removeEventListener('popstate', onDebtPop)
      l.end()
      b.end()
      d.end() // the entry the user is on (a page the app moved to) keeps no drill state
    })
  }

  /** Re-read the address bar (back/forward). A popstate onto one of the drill entries this session pushed
   * (drillHistory.ts) is left alone: Back/Forward there only moves the drill path, and re-reading the older
   * entry's address would also roll back the range or person chosen since. */
  function readUrl(e?: PopStateEvent) {
    readAddress(e)
    endLeaving()
    // every popstate takes the intent: one that does not land on Overview drops it instead of leaving it for a later Back
    if (takeLeaveDebt() && state.page === 'overview') setTimeout(() => setDebt(null), 0)
  }
  function readAddress(e?: PopStateEvent) {
    syncPage(e ? e.state : globalThis.history?.state)
    if (e && drill && readMark(e.state)?.s === drill.session) return
    // a loan step of this session: Back/Forward only moves the open loan, the person and range stay as chosen
    if (e && loanHist && readMark(e.state, LOAN_MARK_KEY)?.s === loanHist.session) return
    // a debt step of this session: Back/Forward only moves the open debt
    if (e && debtHist && readMark(e.state, DEBT_MARK_KEY)?.s === debtHist.session) return
    // the address names no drill path: whatever is on screen stays (drillHistory.ts sets it from the entry)
    const { path: _path, page: _page, loan: _loan, debt: _debt, ...fromUrl } = stateFromSearch(globalThis.location?.search ?? '', today, defaultTab())
    Object.assign(state, fromUrl)
  }
  /** Back/Forward onto an entry of another page: take the page from the address and the open loan from the entry's
   * own state (one entry per page change, so this never pushes). */
  function syncPage(entryState: unknown) {
    const page = budgetPageOf(globalThis.location?.search ?? '')
    if (page === state.page && !(isPiePage(page) && otherVisit(entryState))) return
    let swapped: { base?: number } | null = null
    pageSwitching = true
    try {
      state.page = page
      if (isPiePage(page) && (page !== pathPage || otherVisit(entryState))) {
        leaveVisit()
        visit = visitOf(entryState)
        visits = Math.max(visits, visit)
        const kept = leftVisits.get(visit)
        drillBlock = kept?.drillBlock ?? -1
        debtBlock = kept?.debtBlock ?? -1
        pathPage = page
        let steps = readSteps(entryState, parseDrillSteps) ?? []
        // After a Group by cut, nothing behind this entry is gone back through.
        const fitted = ownEntry(entryState) && kept ? fitGroupBy(steps, kept.groupBy) : steps
        const cut = fitted.length < steps.length
        steps = fitted
        state.path = steps
        swapped = { base: cut ? undefined : kept?.base }
      }
      const kept = page === 'loans' ? readSteps(entryState, parseLoanSteps, LOAN_MARK_KEY)?.[0] : undefined
      loanFrom.value = kept?.from ?? null
      state.loan = kept?.key ?? null
    } finally {
      pageSwitching = false
    }
    if (swapped) drill?.resume(swapped.base)
    if (state.page === 'loans') loanHist?.start()
  }
  /** Go to a page. A page change pushes ONE history entry (Back returns to the page as it was); `loan` opens that
   * loan on the Loans page in the same entry. On the Loans page already, a loan opens or closes through its own
   * history step. Overview never holds a loan. */
  function setPage(page: BudgetPage, loan: string | null = null) {
    const open = page === 'loans' ? loan : null
    if (page === state.page) {
      if (page === 'loans' && open !== state.loan) state.loan = open
      return
    }
    // the other pie page starts a new visit, with nothing of the one left in the way of its cuts
    const swap = isPiePage(page) && page !== pathPage
    if (swap) {
      leaveVisit()
      visit = ++visits
      drillBlock = -1
      debtBlock = -1
    }
    pageSwitching = true
    try {
      // a loan opened from Overview remembers which debt view it came from, for the page's trail
      loanFrom.value = open && state.page === 'overview' ? (state.debt === open ? 'drill' : 'debts') : null
      const loc = globalThis.location
      if (loc && budgetSectionOpen(loc.search)) {
        const search = searchWithState(loc.search, { ...state, page })
        try {
          globalThis.history.pushState(visit ? { [VISIT_KEY]: visit } : null, '', loc.pathname + search + loc.hash)
        } catch {
          // history unavailable or sandboxed: the page still changes, the address just isn't kept up to date
        }
      }
      state.page = page
      state.loan = open
      if (swap) {
        pathPage = page as PiePage
        const last = lastPaths.get(pathPage)
        state.path = last ? fitGroupBy(last.path, last.groupBy) : []
      }
    } finally {
      pageSwitching = false
    }
    if (state.page === 'loans') loanHist?.start()
    // the new pie page entry carries no drill mark yet: mark it with the path still on screen, so crumbing to the top
    // re-marks instead of go(-1) onto the Loans entry, and Back onto it restores the drill
    if (isPiePage(state.page)) drill?.start()
    if (state.page === 'overview') debtHist?.start()
  }
  /** The trail of a loan opened from Overview (`loanFrom`): one step back to the Overview entry the loan came from (that
   * is browser Back), and with `clearDebt` also out of the open debt to the debt list. The open debt is closed after the
   * landing has been settled (drillHistory.ts adopts an entry of an earlier visit a tick later), through its own history
   * step, so Back afterwards goes where the crumb said. Without history to go back through, a new Overview entry. */
  let leaving: ReturnType<typeof setTimeout> | null = null // a back() is in flight: a second click must not go back again
  function endLeaving() {
    if (leaving !== null) clearTimeout(leaving)
    leaving = null
  }
  function backToOverview(clearDebt: boolean) {
    const h = globalThis.history
    if (!h || !globalThis.window) {
      setPage('overview')
      if (clearDebt) setDebt(null)
      return
    }
    if (leaving !== null) return // a double click: the first back() has not landed yet
    // The intent to close the debt lives in sessionStorage, not in memory: a traversal onto an entry of an earlier visit
    // is a full page load (the flag would be lost). Any popstate and every start takes it, so it never outlives one Back.
    markLeaveDebt(clearDebt)
    // no popstate when there is nothing to go back to: do not stay locked
    leaving = setTimeout(endLeaving, LEAVE_LOCK_MS)
    h.back()
  }
  /** False (and nothing changes) for a range the server would refuse. */
  function setRange(from: IsoDate, to: IsoDate): boolean {
    if (!rangeValid(from, to)) return false
    state.from = from
    state.to = to
    return true
  }
  function setPerson(person: PersonFilter) {
    state.person = person
  }
  /** Drill one level down; ignored at the bottom (purchases are not drillable) or for the wrong level. */
  function pushStep(step: DrillStep) {
    const last = state.path[state.path.length - 1]
    // a folded bucket stays in the path (crumb and Back step); the slice picked inside it goes on after it
    const depth = realSteps(state.path).length
    if (depth >= PATH_LEVELS.length || step.level !== PATH_LEVELS[depth] || (last?.key === FOLD_STEP_KEY && step.key === FOLD_STEP_KEY)) return
    state.path.push({ level: step.level, key: step.key, label: step.label })
  }
  /** Back to `depth` steps (0 = the top). */
  function popTo(depth: number) {
    if (depth < state.path.length) state.path.splice(Math.max(0, depth))
  }
  /** Open a debt in place on Overview (an account id) or close it (null). Its own history step: Back closes it. */
  function setDebt(id: string | null) {
    state.debt = id !== null && LOAN_ID_RE.test(id) ? id : null
  }
  /** Changing what the second level groups by makes a chosen second step meaningless, so it is dropped. */
  function setGroupBy(g: GroupBy) {
    if (state.groupBy === g) return
    state.groupBy = g
    // keep down to the first real level (a fold step before it stays); the store/account level below it goes
    popTo(state.path.findIndex((x) => x.key !== FOLD_STEP_KEY) + 1 || 1)
  }
  function setReviewOnly(on: boolean) {
    state.reviewOnly = on
  }
  function setTab(tab: BudgetTab) {
    state.tab = tab
  }
  /** Put the saved view on screen, once and only when the address and history said nothing (a link or Back/Forward
   * always wins; `b_page` alone does not count, it just keeps the page the link names). Returns the second drill step to
   * check once the first level's slices have loaded, or null; `applied` is false when the view was not used. The drill
   * and the open debt are set through the same state the clicks use, so their history entries are pushed as usual. */
  let restored = false
  function restoreView(view: SavedView, ctx: { categoryIds: ReadonlyArray<string>; personIds: ReadonlyArray<string> }): { applied: boolean; pendingStep: DrillStep | null } {
    if (explicit || restored) return { applied: false, pendingStep: null }
    restored = true
    const p = restorePatch(view, { today, ...ctx })
    Object.assign(state, { from: p.from, to: p.to, person: p.person, groupBy: p.groupBy, reviewOnly: p.reviewOnly, tab: p.tab })
    const page = keepPage ? state.page : p.page
    if (page !== state.page) {
      state.page = page
      if (page === 'loans') loanHist?.start()
    }
    state.debt = state.page === 'overview' ? p.debt : null
    // a saved drill goes back only onto its own side: a link can name the other pie page
    const drillFits = isPiePage(state.page) && (state.page === 'business') === (p.page === 'business')
    if (drillFits) {
      pathPage = state.page as PiePage
      state.path = p.path
    }
    return { applied: true, pendingStep: drillFits ? p.pendingStep : null }
  }
  /** The tab a pre-0.83.0 browser left behind (lib/budget/panelVisibility.ts `migrateLegacyTab`), used when the address and
   * history said nothing, and (unless `overSaved`) only when the server holds no view: same precedence as the saved view.
   * `overSaved` is for a 0.82.0 saved view that hid nothing, whose tab was only the phone tab. */
  function applyLegacyTab(tab: BudgetTab, overSaved = false): boolean {
    if (explicit || (restored && !overSaved)) return false
    state.tab = tab
    return true
  }
  /** The pie page `state.path` belongs to (for the saved view). */
  const pathOwner = (): PiePage => pathPage
  return { state, pathOwner, loanFrom, backToOverview, summaryQuery, txnQuery, readUrl, setRange, setPerson, pushStep, popTo, setGroupBy, setReviewOnly, setTab, setPage, setDebt, restoreView, applyLegacyTab, today }
}
