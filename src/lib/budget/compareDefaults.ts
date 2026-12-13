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

/** Federal and state tax now: 0 for taxable cash or savings (the money is already after tax) and for a taxable investment (today's balance
 * is taken as the cost basis, so taking it out has no gain); every other asset waits for a typed rate. */
export function taxNowAuto(a: AssetRow): AutoValue | null {
  if (a.taxType === 'taxable' && isCashLike(a)) return { text: '0', label: 'cash or savings: no income tax to take it out' }
  if (a.taxType === 'taxable' && a.assetType === 'investment') return { text: '0', label: 'taxable account: today’s balance taken as the cost basis, so no gains tax to take it out; an estimate, not tax advice' }
  return null
}

/** Federal long-term capital gains rate, middle bracket (percent). A taxable account's gains are taxed at this plus the state rate. */
export const GAINS_RATE_PCT = 15

/**
 * Tax rate later. A retirement tax type (incl. an HSA): the federal + state rate now (`o`), null until both are known. A taxable investment:
 * the gains rate plus the W-2 state rate, on the growth only. Cash or savings: 0. Property and the rest: 0, not counted.
 */
export function taxLaterAuto(a: AssetRow, o: { federalPct: number | null; statePct: number | null; hh: Household | null }): AutoValue | null {
  if (isRetirement(a)) {
    const { federalPct, statePct } = o
    if (federalPct === null || statePct === null || Number.isNaN(federalPct) || Number.isNaN(statePct)) return null
    return { text: rateText(federalPct + statePct), label: 'federal + state rate now, taken from your current tax estimate; an estimate, not tax advice' }
  }
  if (isCashLike(a)) return { text: '0', label: 'cash or savings: no tax later' }
  if (a.assetType === 'property') return { text: '0', label: 'tax on a sale is not counted' }
  if (a.assetType === 'investment') {
    const s = o.hh?.stateRatePct ?? null
    if (s === null) return { text: rateText(GAINS_RATE_PCT), label: '15% federal long-term gains, on the growth only; no state rate on file; today’s balance taken as the cost basis; an estimate, not tax advice' }
    return { text: rateText(GAINS_RATE_PCT + s), label: `${rateText(GAINS_RATE_PCT + s)}%: 15% federal long-term gains + ${rateText(s)}% state from your W-2, on the growth only; today’s balance taken as the cost basis; an estimate, not tax advice` }
  }
  return { text: '0', label: 'tax on gains is not counted' }
}

/**
 * Penalty later: the penalty rule of `penaltyAuto` at the end of the what-if's years (`years` from `now`). No birth year on file: the
 * penalty now, taken as still due then.
 */
export function penaltyLaterAuto(a: AssetRow, hh: Household | null, now: Date, years: number): AutoValue {
  const then = new Date(now.getFullYear() + years, now.getMonth(), now.getDate())
  const hasBirth = !!hh && hh.birthYear !== null
  if (isHsa(a)) {
    if (hasBirth) {
      const age = then.getFullYear() - (hh as Household).birthYear!
      if (age >= 66) return { text: '0', label: 'health savings account: no 20% penalty from age 65 by then, from your birth year; an estimate, not tax advice' }
      if (age === 65) return { text: '20', label: 'health savings account: 20% penalty; turns 65 around then, depends on the birth date; an estimate, not tax advice' }
      return { text: '20', label: 'health savings account: 20% penalty later on a non-medical withdrawal before 65, from your birth year; an estimate, not tax advice' }
    }
    return { text: '20', label: 'health savings account: 20% penalty taken as still due then; no birth year on file' }
  }
  if (isRetirement(a)) {
    if (hasBirth) {
      const p = penaltyFromBirthYear((hh as Household).birthYear!, then, 'then')
      return { text: String(p.pct), label: `${p.pct}% penalty later: ${p.label}; an estimate, not tax advice` }
    }
    return { text: '10', label: 'retirement account: 10% penalty taken as still due then; no birth year on file' }
  }
  return { text: '0', label: 'no penalty later' }
}

/** What the tax later is charged on: the whole asset (retirement, HSA, cash), or only its growth from today (a taxable investment). */
export function laterBaseFor(a: AssetRow): 'all' | 'growth' {
  return a.taxType === 'taxable' && a.assetType === 'investment' ? 'growth' : 'all'
}

/** The note under a prefilled payment, by where the server took it from (budgetDb.ts mapMinPayment). */
export const PAY_LABEL: Record<MinPaymentSource, string> = {
  statement: 'minimum due on your last statement',
  statement_loan: 'scheduled payment on your last statement',
  bank_min: 'minimum payment from the bank',
  bank_monthly: 'monthly payment from the bank',
  terms: 'from loan terms',
  terms_biweekly: 'loan terms, paid every two weeks, as a monthly figure',
  terms_semimonthly: 'loan terms, paid twice a month, as a monthly figure',
  payments: 'from your last 3 months of payments',
  bank_last: 'your last payment, from the bank',
}
/** The note under a prefilled payment: where it came from, plus "less escrow" when the escrow was taken off. */
export const payNote = (source: MinPaymentSource, lessEscrow = false): string => (lessEscrow ? `${PAY_LABEL[source]}, less escrow` : PAY_LABEL[source])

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

const bpText = (bp: number) => rateText(bp / 100)

/**
 * The growth estimate for an investment or retirement asset with no saved rate. Today: the long-run US stock average for every fund.
 * The seam for a per-fund source (for example Plaid Investments holdings, which needs Mike's approval, ADR 0012 decision 7): return
 * its figure and a label naming it here, and fall back to the long-run average when it has none.
 */
export function fundGrowthAuto(_a: AssetRow): AutoValue {
  return { text: rateText(LONG_RUN_RETURN.pct), label: `long-run US stock average ${LONG_RUN_RETURN.span} (Damodaran, NYU Stern), compounded; not your account and not a forecast` }
}

/** Expected yearly return, first that applies: the rate saved for the asset; a cash-like asset's APY from the bank; an investment or
 * retirement asset's growth estimate (fundGrowthAuto); 0 for cash, savings or an HSA. Property: null. A rate typed in the panel wins over all of it. */
export function returnAuto(a: AssetRow): AutoValue | null {
  if (a.assetType === 'property') return null
  if (a.rateBp !== null) return { text: bpText(a.rateBp), label: `${bpText(a.rateBp)}% saved for this account on the Assets page` }
  if (isCashLike(a) && a.apyBp !== null) return { text: bpText(a.apyBp), label: `${bpText(a.apyBp)}% APY from the bank` }
  // A typed-in asset has no bank to take a rate from.
  const none = a.ref?.kind === 'bank' ? 'no rate from the bank' : 'no rate saved'
  if (isHsa(a)) return { text: '0', label: `HSA: 0%, ${none}; type one here` }
  if (isCashLike(a)) return { text: '0', label: `cash or savings: 0%, ${none}; type one here` }
  if (a.assetType !== 'investment' && a.assetType !== 'retirement') return null
  return fundGrowthAuto(a)
}

/** Fixed text under the rates of a retirement asset that has no tax profile yet. */
export const TAX_PROFILE_HINT = 'Add W-2 boxes under Tax estimate details to fill these in.'
