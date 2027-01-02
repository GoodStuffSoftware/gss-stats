// The Assets model: pure functions, no I/O. Shapes are in ./types.ts; the reads that feed these are in functions/_lib/assetsDb.ts.
import { totalOwed } from './loanMath'
import type { AccountKind, AssetRow, AssetType, AssetsResponse, AssetTrendResponse, TaxType } from './types'

export type MoneyAssetType = Exclude<AssetType, 'property'>
export interface AssetDefault { assetType: MoneyAssetType; taxType: TaxType }

/**
 * Plaid account type/subtype values: https://plaid.com/docs/api/accounts/#account-type-schema (fetched 2026-12-02).
 * Plaid spells some subtypes in mixed case ("403B"), so every comparison lower-cases.
 * depository: cash management, cd, checking, ebt, hsa, limited purpose checking, money market, paypal, prepaid, savings.
 * Tax-advantaged investment subtypes (retirement, education, health and annuity wrappers) are the RETIREMENT set; every
 * other investment subtype (brokerage, mutual fund, crypto exchange, non-taxable brokerage account, trust, ugma, utma,
 * stock plan, isa, ...) is investment / taxable.
 */
const RETIREMENT_SUBTYPES = new Set([
  '401a', '401k', '403b', '457b', '529', '530a', 'education savings account', 'fhsa', 'fixed annuity',
  'health reimbursement arrangement', 'hsa', 'ira', 'keogh', 'lif', 'lira', 'lrif', 'lrsp', 'other annuity', 'pension',
  'prif', 'profit sharing plan', 'rdsp', 'resp', 'retirement', 'rlif', 'roth', 'roth 401k', 'roth 403b', 'roth 457b',
  'roth pension', 'roth profit sharing plan', 'roth thrift savings plan', 'rrif', 'rrsp', 'sarsep', 'sep ira',
  'simple ira', 'sipp', 'tfsa', 'thrift savings plan', 'variable annuity',
])
const SAVINGS_SUBTYPES = new Set(['savings', 'money market', 'cd', 'hsa'])

/** Generic account-name words for money that pays out only for one purpose: a retiree health or health reimbursement account, a charitable, donor-advised or giving fund. */
const HEALTH_WORDS = /\b(rha|hra|health reimbursement|retiree health)\b/i
const GIVING_WORDS = /\b(giving fund|giving account|charitable|donor[- ]advised|daf)\b/i
/** The automatic can't-withdraw reason from Plaid's subtype and the account's names, or null (can withdraw). */
export function noWithdrawDefault(subtype: string | null, names: Array<string | null>): 'health' | 'giving' | null {
  if ((subtype ?? '').toLowerCase() === 'health reimbursement arrangement') return 'health'
  const text = names.filter((n): n is string => !!n).join(' ')
  if (HEALTH_WORDS.test(text)) return 'health'
  if (GIVING_WORDS.test(text)) return 'giving'
  return null
}
export type NoWithdrawWhy = 'health' | 'giving' | 'set'
/** Why an asset can't be withdrawn now, or null when it can. */
export const noWithdrawWhy = (a: Pick<AssetRow, 'canWithdraw' | 'withdrawSet' | 'withdrawAutoWhy'>): NoWithdrawWhy | null =>
  a.canWithdraw ? null : a.withdrawSet === false ? 'set' : a.withdrawAutoWhy
export const NO_WITHDRAW_TEXT: Record<NoWithdrawWhy, string> = {
  health: 'a health reimbursement account pays only for medical costs',
  giving: 'a giving fund pays out only as grants to charities',
  set: 'marked can’t withdraw on the Assets page',
}

/**
 * The default asset and tax type of a linked account, or null when it is not an asset (credit, loan, other, an investment
 * line of credit, or a Budget kind that is a debt). A Budget kind of checking or savings (the person's own choice) wins
 * over Plaid's subtype.
 */
export function assetDefaults(type: string | null, subtype: string | null, budgetKind: AccountKind | null): AssetDefault | null {
  const t = (type ?? '').toLowerCase()
  const s = (subtype ?? '').toLowerCase()
  if (t === 'credit' || t === 'loan' || t === 'other') return null
  if (t === 'investment') {
    if (s === 'line of credit') return null
    return RETIREMENT_SUBTYPES.has(s) ? { assetType: 'retirement', taxType: 'retirement' }
      : { assetType: 'investment', taxType: 'taxable' }
  }
  if (t !== 'depository' && budgetKind !== 'checking' && budgetKind !== 'savings') return null
  if (budgetKind === 'checking') return { assetType: 'cash', taxType: 'taxable' }
  if (budgetKind === 'savings') return { assetType: 'savings', taxType: s === 'hsa' ? 'retirement' : 'taxable' }
  if (budgetKind != null) return null
  const tax: TaxType = s === 'hsa' ? 'retirement' : 'taxable'
  return { assetType: SAVINGS_SUBTYPES.has(s) ? 'savings' : 'cash', taxType: tax }
}

/**
 * A linked account's effective person: its Budget account's person when it is mapped (null there = shared), else the
 * asset row's own person, else shared (null).
 */
export function resolvePerson(a: { mapped: boolean; budgetPerson: string | null; assetPerson: string | null }): string | null {
  return a.mapped ? a.budgetPerson : (a.assetPerson ?? null)
}

/** The person filter, the debts' rule: the person's own rows plus shared rows. No person = everything. */
export function filterByPerson<T extends { personId: string | null }>(rows: T[], person: string | null | undefined): T[] {
  if (!person) return rows
  return rows.filter(r => r.personId == null || r.personId === person)
}

export interface DebtInput { balanceCents: number | null; cosigned?: boolean }
export type AssetTotals = Pick<AssetsResponse, 'assetsCents' | 'debtsCents' | 'netWorthCents' | 'cosignedCents' | 'byType' | 'byTax'>

export const ASSET_TYPES: AssetType[] = ['cash', 'savings', 'investment', 'retirement', 'property']

/** Debts as the DebtPanel owes them: each balance clamped at 0, then `totalOwed` (cosigned kept out of the total). */
export function debtTotals(debts: DebtInput[]): { totalCents: number; cosignedCents: number } {
  const { totalCents, cosignedCents } = totalOwed(
    debts.map(d => ({ balanceCents: d.balanceCents == null ? null : Math.max(0, d.balanceCents), cosigned: !!d.cosigned })))
  return { totalCents, cosignedCents }
}

/**
 * Totals and net worth. Only `counted` assets with a balance add up; an overdraft (negative cash) counts negative.
 * byType lists the types that have at least one counted personal row, in ASSET_TYPES order, then one 'business' entry for counted
 * business rows (ADR 0015); byTax puts property in its own bucket and includes business rows.
 */
export function computeTotals(assets: AssetRow[], debts: DebtInput[]): AssetTotals {
  const by = new Map<AssetType, { cents: number; count: number }>()
  const byTax = { taxable: 0, retirement: 0, property: 0 }
  let assetsCents = 0
  const biz = { cents: 0, count: 0 }
  for (const a of assets) {
    if (!a.counted || a.balanceCents == null) continue
    assetsCents += a.balanceCents
    const e = a.business ? biz : (by.get(a.assetType) ?? { cents: 0, count: 0 })
    e.cents += a.balanceCents; e.count++
    if (!a.business) by.set(a.assetType, e)
    if (a.assetType === 'property' || a.taxType == null) byTax.property += a.balanceCents
    else byTax[a.taxType] += a.balanceCents
  }
  const { totalCents, cosignedCents } = debtTotals(debts)
  return {
    assetsCents, debtsCents: totalCents, netWorthCents: assetsCents - totalCents, cosignedCents,
    byType: [...ASSET_TYPES.filter(t => by.has(t)).map(t => ({ type: t, ...by.get(t)! })), ...(biz.count ? [{ type: 'business' as const, ...biz }] : [])],
    byTax,
  }
}

// ---- Trend shaping ---------------------------------------------------------------------------------------------

/** Days of history before `from` that seed a series' carried value. */
export const LOOKBACK_DAYS = 31
/** A range longer than this many days is thinned to one point a week. */
export const WEEKLY_AFTER_DAYS = 120

export interface TrendSeries {
  /** An asset type, or 'debt'. */
  kind: AssetType | 'debt'
  cosigned?: boolean
  /** Sparse dated balances (a daily snapshot or a typed value), any order. */
  points: Array<{ day: string; cents: number }>
}

const DAY_MS = 86_400_000
const dayNum = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY_MS
const dayStr = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10)

function emptyByType(): Record<AssetType, number> {
  return { cash: 0, savings: 0, investment: 0, retirement: 0, property: 0 }
}

/**
 * Daily net-worth points for from..to (inclusive ISO dates). Each series carries its last known value forward: a value
 * dated up to LOOKBACK_DAYS before `from` seeds the window, and a series with no value yet contributes nothing (no
 * backfill). Debt points are clamped at 0; cosigned debts are left out. The trend starts at the earliest dated value of
 * any series (firstDay); days before it are dropped. A range over WEEKLY_AFTER_DAYS is thinned weekly.
 */
export function shapeTrend(series: TrendSeries[], from: string, to: string): AssetTrendResponse {
  let firstDay: string | null = null
  for (const s of series) for (const p of s.points) if (firstDay == null || p.day < firstDay) firstDay = p.day
  const f = dayNum(from), t = dayNum(to)
  if (firstDay == null) return { from, to, firstDay, points: [] }
  const start = Math.max(f, dayNum(firstDay))
  const prepared = series.filter(s => !(s.kind === 'debt' && s.cosigned)).map(s => {
    const sorted = [...s.points].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
    return { kind: s.kind, sorted, i: 0, cur: null as number | null }
  })
  const lookFrom = f - LOOKBACK_DAYS
  const out: AssetTrendResponse['points'] = []
  // Seed: advance each series to the last point on or before the window start, if it is inside the lookback.
  for (const s of prepared) {
    while (s.i < s.sorted.length && dayNum(s.sorted[s.i].day) <= f) {
      if (dayNum(s.sorted[s.i].day) >= lookFrom) s.cur = s.sorted[s.i].cents
      s.i++
    }
  }
  for (let d = f; d <= t; d++) {
    const day = dayStr(d)
    if (d > f) {
      for (const s of prepared) {
        while (s.i < s.sorted.length && s.sorted[s.i].day <= day) { s.cur = s.sorted[s.i].cents; s.i++ }
      }
    }
    if (d < start) continue
    const byType = emptyByType()
    let assetsCents = 0, debtsCents = 0
    for (const s of prepared) {
      if (s.cur == null) continue
      if (s.kind === 'debt') debtsCents += Math.max(0, s.cur)
      else { byType[s.kind] += s.cur; assetsCents += s.cur }
    }
    out.push({ day, assetsCents, debtsCents, netWorthCents: assetsCents - debtsCents, byType })
  }
  return { from, to, firstDay, points: t - f + 1 > WEEKLY_AFTER_DAYS ? downsampleWeekly(out) : out }
}

/** Every 7th point from the first, and always the last, so the chart's right edge is today. */
export function downsampleWeekly<T>(points: T[]): T[] {
  const out = points.filter((_, i) => i % 7 === 0)
  const last = points[points.length - 1]
  if (points.length > 0 && out[out.length - 1] !== last) out.push(last)
  return out
}
