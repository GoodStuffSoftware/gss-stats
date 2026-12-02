// Budget data -> slices for the generic DrillPie (components/charts/DrillPie.vue): the spending pie (category,
// then merchant or account, then purchase) and the debt pie. Colours come from colors.ts, the same function the
// table's category dots use. More than MAX_SLICES slices fold into one bucket ("6 smaller categories": never
// the word "Other", which is a real category's name); picking the bucket lists what it holds.
import type { ChartConfiguration } from 'chart.js'
import type { PieSlice } from '../../components/charts/DrillPie.vue'
import { CATEGORY_PALETTE, categoryColor, OTHER_COLOR, shadeOf } from './colors'
import { formatAmount } from './tableModel'
import type { Category, DebtSlice, SummaryResponse, SummarySlice } from './types'
import type { DrillStep } from './viewState'

export const MAX_SLICES = 12
/** The bucket's slice key. */
export const OTHER_KEY = '__other__'

/** Keep the biggest `max - 1` slices and fold the rest into one bucket slice, "N smaller <noun>", that holds
 * them as `members` (only when there are more than `max`). Input order is kept for the slices that stay; the
 * bucket is appended last. */
export function foldSlices(slices: PieSlice[], max = MAX_SLICES, noun = 'slices'): PieSlice[] {
  if (slices.length <= max) return slices
  const keepKeys = new Set(
    [...slices]
      .sort((a, b) => b.value - a.value)
      .slice(0, max - 1)
      .map((s) => s.key),
  )
  const kept = slices.filter((s) => keepKeys.has(s.key))
  const rest = slices.filter((s) => !keepKeys.has(s.key))
  const value = rest.reduce((n, s) => n + s.value, 0)
  const members = [...rest].sort((a, b) => b.value - a.value || a.key.localeCompare(b.key))
  return [...kept, { key: OTHER_KEY, label: `${rest.length} smaller ${noun}`, value, color: OTHER_COLOR, members }]
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "Aug 11" for 2026-08-11 ("Aug 11, 2025" when the year is not `thisYear`); anything not an ISO date comes back as is. */
export function shortDate(iso: string, thisYear = new Date().getFullYear()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m || +m[2] < 1 || +m[2] > 12) return iso
  const day = `${MONTHS[+m[2] - 1]} ${+m[3]}`
  return +m[1] === thisYear ? day : `${day}, ${m[1]}`
}

/** A purchase's legend label: its short date, then the store only when the breadcrumb does not already name
 * it (the pie grouped by account), e.g. "Aug 11" or "Aug 11 · Maple Mart". Falls back to the server's label. */
export function purchaseLabel(s: SummarySlice, withStore: boolean, thisYear?: number): string {
  if (!s.date) return s.label
  const day = shortDate(s.date, thisYear)
  return withStore && s.merchant ? `${day} · ${s.merchant}` : day
}

/**
 * The slices of one /summary answer. Only a positive net is drawn (refunds that exceed the spend are left to
 * the table). At the category level each slice has its category's colour; deeper down every slice is a shade
 * of the colour of the category being looked into, so the pie says where you are. `categories` is the list
 * from /meta; `path` the current drill steps.
 */
export function spendingSlices(
  summary: SummaryResponse,
  categories: Category[],
  path: DrillStep[],
  max = MAX_SLICES,
  groupBy: 'merchant' | 'account' = 'merchant',
): PieSlice[] {
  const positive = summary.slices.filter((s) => s.netCents > 0).sort((a, b) => b.netCents - a.netCents || a.key.localeCompare(b.key))
  const parent = categoryColor(categories, path[0]?.key)
  const slices: PieSlice[] = positive.map((s, i) => ({
    key: s.key,
    label: summary.level === 'purchase' ? purchaseLabel(s, groupBy === 'account') : s.label,
    value: s.netCents,
    color: summary.level === 'category' ? categoryColor(categories, s.key) : shadeOf(parent, i),
    detail: summary.level === 'purchase' ? undefined : plural(s.count, 'purchase', 'purchases'),
  }))
  const noun = summary.level === 'category' ? 'categories' : summary.level === 'purchase' ? 'purchases' : groupBy === 'account' ? 'accounts' : 'stores'
  return foldSlices(slices, max, noun)
}

/** "19.99%" for an APR in basis points. */
export function formatApr(aprBp: number): string {
  return `${(aprBp / 100).toFixed(2)}%`
}

/**
 * The debt pie: one slice per debt that has a balance above zero, in the colour of its place in `debts` (so a
 * debt keeps its colour when another is paid off). `noBalance` are the debts with no balance known yet
 * (listed under the pie with "Add balance"); `settled` are those at zero; `cosigned` (with a balance) are kept out
 * of the pie and the total and listed apart.
 */
export function debtSlices(debts: DebtSlice[], max = MAX_SLICES): { slices: PieSlice[]; noBalance: DebtSlice[]; settled: DebtSlice[]; cosigned: DebtSlice[] } {
  const slices: PieSlice[] = []
  const noBalance: DebtSlice[] = []
  const settled: DebtSlice[] = []
  const cosigned: DebtSlice[] = []
  debts.forEach((d, i) => {
    if (d.balanceCents === null) noBalance.push(d)
    else if (d.balanceCents <= 0) settled.push(d)
    else if (d.cosigned) cosigned.push(d) // listed beside the pie, not in it (the Loans page's rule)
    else {
      const detail = [d.last4 ? `••${d.last4}` : null, d.aprBp !== null ? `${formatApr(d.aprBp)} APR` : null].filter(Boolean).join(' · ')
      slices.push({
        key: d.accountId,
        label: d.label,
        value: d.balanceCents,
        color: CATEGORY_PALETTE[i % CATEGORY_PALETTE.length],
        detail: detail || undefined,
      })
    }
  })
  slices.sort((a, b) => b.value - a.value || a.key.localeCompare(b.key))
  return { slices: foldSlices(slices, max, 'debts'), noBalance, settled, cosigned }
}

/** The "Yearly interest by type" bar chart (Assets page): one bar per entry. Pure: data in, Chart.js config out. */
export function interestBarConfig(bars: Array<{ label: string; cents: number }>, dark: boolean): ChartConfiguration {
  const ink = dark ? '#A89F92' : '#8A8278'
  const grid = dark ? 'rgba(255,255,255,0.08)' : '#E7E2D7'
  return {
    type: 'bar',
    data: { labels: bars.map((b) => b.label), datasets: [{ data: bars.map((b) => b.cents / 100), backgroundColor: '#E0722C', borderRadius: 3 }] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => formatAmount(Math.round(Number(ctx.raw) * 100)) } } },
      scales: {
        x: { ticks: { color: ink }, grid: { display: false } },
        y: { beginAtZero: true, ticks: { color: ink, callback: (v) => formatAmount(Math.round(Number(v) * 100)) }, grid: { color: grid } },
      },
    },
  } as ChartConfiguration
}
