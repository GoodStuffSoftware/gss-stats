// What the Assets what-if starts each field with, and the plain note that says where it came from (the cp-note under the
// field). Pure: no I/O. Only facts the data already holds (the asset's type and tax type, the debt's payment source, the typed W-2
// boxes, the cited tax tables and the long-run market figure); a field that needs a tax rate or a return we do not have returns
// null and stays blank. Every tax figure is an estimate, not tax advice, and says so. See ComparePanel.vue.

import { LONG_RUN_RETURN } from './marketAverages'
import { federalCents, incrementalRatePct, penaltyFromBirthYear, solveWithdrawCents, tableForNow, type Household } from './taxEstimate'
import type { FilingStatus } from './taxTables'
import type { AssetRow, MinPaymentSource } from './types'

export interface AutoValue { text: string; label: string }

const isCashLike = (a: AssetRow) => a.assetType === 'cash' || a.assetType === 'savings'
const isRetirement = (a: AssetRow) => a.taxType === 'retirement'
/** A health savings account: a savings asset with the retirement tax type (assets.ts assetDefaults gives that pair to the bank's hsa subtype only). */
export const isHsa = (a: AssetRow) => a.assetType === 'savings' && a.taxType === 'retirement'

/**
 * The early-withdrawal penalty: 10 for a retirement tax type, 20 for a health savings account (a non-medical withdrawal before 65), otherwise 0.
 * With a birth year on file (and `now`), a retirement account follows the 59½ rule and an HSA the age-65 rule (by year, so 65 itself is "around now").
 */
export function penaltyAuto(a: AssetRow, hh?: Household | null, now?: Date): AutoValue {
  if (isHsa(a)) {
    if (hh && hh.birthYear !== null && now) {
      const age = now.getFullYear() - hh.birthYear
      if (age >= 66) return { text: '0', label: 'health savings account: no 20% penalty from age 65, from your birth year; an estimate, not tax advice' }
      if (age === 65) return { text: '20', label: 'health savings account: 20% penalty on a non-medical withdrawal before 65; turns 65 around now, depends on the birth date; an estimate, not tax advice' }
    }
    return { text: '20', label: 'health savings account: 20% penalty on a non-medical withdrawal before 65; an estimate, not tax advice' }
  }
  if (isRetirement(a) && hh && hh.birthYear !== null && now) {
    const p = penaltyFromBirthYear(hh.birthYear, now)
    return { text: String(p.pct), label: `${p.pct}% early-withdrawal penalty: ${p.label}; an estimate, not tax advice` }
  }
  if (isRetirement(a)) return { text: '10', label: 'retirement account: 10% early-withdrawal penalty' }
  if (isCashLike(a)) return { text: '0', label: 'no penalty on cash or savings' }
  if (a.assetType === 'property') return { text: '0', label: 'no penalty on property' }
  return { text: '0', label: 'no penalty on a taxable account' }
}

/** Federal and state tax now: 0 only for taxable cash or savings (the money is already after tax); every other asset waits for a typed rate. */
export function taxNowAuto(a: AssetRow): AutoValue | null {
  if (a.taxType === 'taxable' && isCashLike(a)) return { text: '0', label: 'cash or savings: no income tax to take it out' }
  return null
}

/** Tax rate later: blank for a retirement tax type (a typed rate); 0 for the rest, with the reason. */
export function taxLaterAuto(a: AssetRow): AutoValue | null {
  if (isRetirement(a)) return null
  if (isCashLike(a)) return { text: '0', label: 'cash or savings: no tax later' }
  if (a.assetType === 'property') return { text: '0', label: 'tax on a sale is not counted' }
  return { text: '0', label: 'tax on gains is not counted' }
}

/** The note under a prefilled payment, by where the server took it from (budgetDb.ts mapMinPayment). */
export const PAY_LABEL: Record<MinPaymentSource, string> = {
  payments: 'from your last 3 months of payments',
  bank_min: 'minimum payment from the bank',
  bank_monthly: 'monthly payment from the bank',
  statement: 'minimum due on your last statement',
  terms: 'from loan terms',
  bank_last: 'your last payment, from the bank',
}

/** The note under an amount to withdraw the panel worked out itself. */
export const withdrawAutoLabel = (): string => 'covers the ticked debts after tax and penalty, up to the balance'

// ── Tax estimate and long-run return (from the typed W-2 boxes, the cited tables and the market figure) ──────────────────

const STATUS_WORD: Record<FilingStatus, string> = { single: 'single', mfj: 'married filing jointly', mfs: 'married filing separately', hoh: 'head of household' }
/** A rate as the box text: at most 2 decimals, no trailing zeros. */
const rateText = (n: number) => String(Number(n.toFixed(2)))
/** The withdrawal the federal estimate is worked out at when no debt is ticked and no amount is typed (cents). */
export const DEFAULT_W_CENTS = 10_000

/**
 * The withdrawal (cents) the federal rate is worked out at. A typed amount counts as typed (`typedCents` given; null = empty, taken
 * as 0). Untouched: the amount that covers the ticked debts after federal, state and penalty (a solve, taxEstimate.ts), or
 * DEFAULT_W_CENTS when no debt is ticked or a rate is not available yet.
 */
export function federalBasisCents(a: AssetRow, hh: Household | null, now: Date, o: { typedCents?: number | null; debtCents: number; statePct: number | null; penaltyPct: number | null }): number {
  if (o.typedCents !== undefined) return o.typedCents ?? 0
  const { statePct, penaltyPct } = o
  if (!hh || o.debtCents <= 0 || statePct === null || penaltyPct === null || Number.isNaN(statePct) || Number.isNaN(penaltyPct)) return DEFAULT_W_CENTS
  const { table } = tableForNow(now)
  const w = solveWithdrawCents(o.debtCents, a.balanceCents ?? 0, (x) => federalCents(table, hh.status, hh.grossCents, x), statePct, penaltyPct)
  return w === null || w <= 0 ? DEFAULT_W_CENTS : w
}

/**
 * Federal tax now. Taxable cash or savings: 0. A retirement withdrawal with a tax profile: the extra federal tax the withdrawal adds
 * on top of the household's W-2 wages, as a percent of the withdrawal `wCents` (taxEstimate.ts). Everything else: null (blank).
 */
export function federalAuto(a: AssetRow, hh: Household | null, wCents: number, now: Date): AutoValue | null {
  const zero = taxNowAuto(a)
  if (zero) return zero
  if (!isRetirement(a) || a.assetType === 'property' || !hh) return null
  const { table, exact } = tableForNow(now)
  const text = rateText(incrementalRatePct(table, hh.status, hh.grossCents, wCents))
  let label = `federal estimate from your ${hh.w2Year} W-2 and ${table.year} brackets, ${STATUS_WORD[hh.status]}, standard deduction, withdrawal counted as income; an estimate, not tax advice`
  if (hh.onlyOneW2) label += '; only one W-2 counted'
  if (!exact) label += `; ${now.getFullYear()} brackets not loaded, ${table.year} used`
  return { text, label }
}

/** State tax now: 0 for taxable cash or savings; a retirement withdrawal with W-2 state boxes: the average withholding rate (Box 17 / Box 16). Else null. */
export function stateAuto(a: AssetRow, hh: Household | null): AutoValue | null {
  const zero = taxNowAuto(a)
  if (zero) return zero
  if (!isRetirement(a) || a.assetType === 'property' || !hh || hh.stateRatePct === null) return null
  return { text: rateText(hh.stateRatePct), label: `state estimate from W-2 withholding (Box 17 / Box 16), ${hh.w2Year}; an average rate, not your bracket; an estimate, not tax advice` }
}

/** Expected yearly return: the long-run US stock average for an investment or retirement asset; blank for the rest. */
export function returnAuto(a: AssetRow): AutoValue | null {
  if (a.assetType !== 'investment' && a.assetType !== 'retirement') return null
  return { text: rateText(LONG_RUN_RETURN.pct), label: `long-run US stock average ${LONG_RUN_RETURN.span} (Damodaran, NYU Stern), compounded; not your account and not a forecast` }
}

/** Fixed text under the rates of a retirement asset that has no tax profile yet. */
export const TAX_PROFILE_HINT = 'Add W-2 boxes under Tax estimate details to fill these in.'
