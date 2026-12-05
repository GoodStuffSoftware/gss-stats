import { solveWithdrawCents } from './taxEstimate'

// The Compare panel's what-if model (docs: assets plan 9.1 and 9.2). Pure, no I/O, integer cents at every edge.
//
// One asset against one or more debts, from the person's own assumptions. Monthly steps m = 0..12Y, with
// i = (1+r)^(1/12) - 1 for the yearly return r, and N = W x (1 - tax - penalty) the cash in hand from taking W out.
//   Keep both:      the asset stays at B and grows at i; each debt starts at its balance.
//   Use the asset:  the asset is B - W and grows at i; N pays the debts in the order given, and any excess starts S.
// Each month a debt adds balance x APR/12 interest and takes min(its payment, balance + interest). Whatever a payment
// does not use (a debt that has reached $0, or the last part-month) goes into savings S, which grows at i.
// A typed payment is the same cash out every month on both paths. An empty payment (null) means "the balance stays the
// same": each month the debt pays exactly that month's interest on its own current balance, so its balance stays level
// (a debt the cash has partly cleared pays interest on what is left; a debt at $0 pays nothing). Each path pays that
// interest out of pocket, and the interest Use-the-asset does not have to pay, against what Keep-both pays on the full
// balance, is kept as cash in Use's value (not invested, no growth). So the lines, years table, crossing and break-even
// count the same money the interest sentence does.
// Shown value of a path at a month: asset x (1 - tax and penalty later) - gains tax later on the asset's growth + S + kept - the debts still owed.
// Internal steps stay in unrounded cents; every figure that leaves this file is rounded to a whole cent.
// No tax on S's growth, a fixed APR and return, monthly compounding, no new borrowing.

export const MAX_YEARS = 30
/** Break-even search range for the yearly return, in percent. */
export const RETURN_MIN = -20
export const RETURN_MAX = 30

export interface DebtInput {
  label: string
  balanceCents: number
  /** APR in basis points (1999 = 19.99%). */
  aprBp: number
  /** The payment each month, in cents; null = empty = "the balance stays the same" (interest only). */
  paymentCents: number | null
}

export interface CompareInput {
  assetBalanceCents: number
  withdrawCents: number
  /** Percent values: 22 means 22%. */
  federalPct: number
  statePct: number
  penaltyPct: number
  returnPct: number
  taxLaterPct: number
  /** Penalty later, percent (default 0). Charged on the whole asset at the horizon end. */
  penaltyLaterPct?: number
  /** 'all': tax and penalty later on the whole asset (retirement, HSA). 'growth': gains tax on the asset's growth since month 0, penalty on the whole (taxable investment). Default 'all'. */
  laterBase?: 'all' | 'growth'
  years: number
  /** In payoff order: the cash pays the first one first. */
  debts: DebtInput[]
}

const finite = (n: number) => typeof n === 'number' && Number.isFinite(n)

/** Tax and penalty later as two shares of the asset's value: `all` of the whole value, `gain` of its growth since the path's start. */
function laterShares(inp: CompareInput): { all: number; gain: number } {
  const penalty = (inp.penaltyLaterPct ?? 0) / 100
  const tax = inp.taxLaterPct / 100
  return (inp.laterBase ?? 'all') === 'growth' ? { all: penalty, gain: tax } : { all: tax + penalty, gain: 0 }
}

/** The reason an input can't be run, or null. Negative values, a return of -100% or less, and more than 30 years are refused. */
export function validateInput(inp: CompareInput): string | null {
  const nums = [inp.assetBalanceCents, inp.withdrawCents, inp.federalPct, inp.statePct, inp.penaltyPct, inp.returnPct, inp.taxLaterPct, inp.penaltyLaterPct ?? 0, inp.years]
  if (!nums.every(finite)) return 'Every number must be a number.'
  if (!Number.isInteger(inp.years) || inp.years < 1 || inp.years > MAX_YEARS) return `Years must be a whole number from 1 to ${MAX_YEARS}.`
  if (inp.assetBalanceCents < 0 || inp.withdrawCents < 0) return 'Amounts cannot be negative.'
  if (inp.federalPct < 0 || inp.statePct < 0 || inp.penaltyPct < 0 || inp.taxLaterPct < 0 || (inp.penaltyLaterPct ?? 0) < 0) return 'Tax rates and the penalty cannot be negative.'
  if (inp.federalPct + inp.statePct + inp.penaltyPct > 100) return 'Tax and penalty cannot add up to more than 100%.'
  if (inp.taxLaterPct > 100) return 'The tax rate later cannot be more than 100%.'
  if (inp.taxLaterPct + (inp.penaltyLaterPct ?? 0) > 100) return 'Tax and penalty later cannot add up to more than 100%.'
  if (inp.returnPct <= -100) return 'The yearly return must be more than -100%.'
  if (inp.withdrawCents > inp.assetBalanceCents) return 'The amount taken out cannot be more than the balance.'
  for (const d of inp.debts) {
    if (!finite(d.balanceCents) || !finite(d.aprBp) || d.balanceCents < 0 || d.aprBp < 0) return `${d.label}: the balance and rate cannot be negative.`
    if (d.paymentCents !== null && (!finite(d.paymentCents) || d.paymentCents < 0)) return `${d.label}: the payment cannot be negative.`
  }
  return null
}

const monthlyRate = (aprBp: number) => aprBp / 120000
const growth = (returnPct: number) => Math.pow(1 + returnPct / 100, 1 / 12) - 1

/** What taking W out costs, each part rounded to the cent; `inHandCents` is W minus the three so the parts always add up. */
export function withdrawalBreakdown(withdrawCents: number, federalPct: number, statePct: number, penaltyPct: number) {
  const federalCents = Math.round((withdrawCents * federalPct) / 100)
  const stateCents = Math.round((withdrawCents * statePct) / 100)
  const penaltyCents = Math.round((withdrawCents * penaltyPct) / 100)
  return { federalCents, stateCents, penaltyCents, inHandCents: withdrawCents - federalCents - stateCents - penaltyCents }
}

/** The default amount to take out: the smallest whose cash in hand, after the three parts each rounded to the cent, covers the debts;
 * capped at the balance. Null if tax and penalty take it all. The same solver as the federal-rate amount (taxEstimate.solveWithdrawCents),
 * here at the flat federal rate shown, so the box and its breakdown agree with it. */
export function defaultWithdrawCents(debtTotalCents: number, assetBalanceCents: number, federalPct: number, statePct: number, penaltyPct: number): number | null {
  return solveWithdrawCents(debtTotalCents, assetBalanceCents, (w) => Math.round((w * federalPct) / 100), statePct, penaltyPct, federalPct)
}

export interface PathResult {
  /** Shown value (cents, unrounded) at each month 0..12Y. */
  value: number[]
  /** Interest added over the whole run, per debt (unrounded cents). */
  interest: number[]
  /** First month the debt's balance reaches $0, per debt (0 = from the start); null if it does not within the run. */
  zeroMonth: Array<number | null>
  /** True when the payment does not cover the first month's interest (the balance grows). */
  growing: boolean[]
}

/** One path, month by month. `useAsset` = take W out and put the cash in hand toward the debts, in order. */
export function simulatePath(inp: CompareInput, useAsset: boolean): PathResult {
  const months = inp.years * 12
  const i = growth(inp.returnPct)
  const { inHandCents } = withdrawalBreakdown(inp.withdrawCents, inp.federalPct, inp.statePct, inp.penaltyPct)
  const later = laterShares(inp)
  let asset = useAsset ? inp.assetBalanceCents - inp.withdrawCents : inp.assetBalanceCents
  const asset0 = asset
  let cash = useAsset ? inHandCents : 0
  const pay = inp.debts.map((d) => d.paymentCents)
  const bal = inp.debts.map((d) => {
    const used = Math.min(cash, d.balanceCents)
    cash -= used
    return d.balanceCents - used
  })
  let s = cash
  let kept = 0 // empty-payment interest Use does not pay, as plain cash (no growth)
  const interest = inp.debts.map(() => 0)
  const zeroMonth: Array<number | null> = bal.map((b) => (b <= 0 ? 0 : null))
  const growing = inp.debts.map((d, k) => pay[k] !== null && (pay[k] as number) < d.balanceCents * monthlyRate(d.aprBp) - 1e-9)
  const owed = () => bal.reduce((a, b) => a + b, 0)
  const shown = () => asset * (1 - later.all) - later.gain * Math.max(0, asset - asset0) + s + kept - owed()
  const value = [shown()]
  for (let m = 1; m <= months; m++) {
    asset *= 1 + i
    s *= 1 + i
    for (let k = 0; k < bal.length; k++) {
      const fixed = pay[k]
      if (bal[k] <= 0) {
        if (fixed !== null) s += fixed
        else if (useAsset) kept += inp.debts[k].balanceCents * monthlyRate(inp.debts[k].aprBp) // Leave's level interest, no longer paid
        continue
      }
      const add = bal[k] * monthlyRate(inp.debts[k].aprBp)
      interest[k] += add
      if (fixed === null) { // interest only: the balance stays level
        if (useAsset) kept += inp.debts[k].balanceCents * monthlyRate(inp.debts[k].aprBp) - add
        continue
      }
      const owe = bal[k] + add
      const paid = Math.min(fixed, owe)
      bal[k] = owe - paid
      s += fixed - paid
      if (bal[k] <= 0 && zeroMonth[k] === null) zeroMonth[k] = m
    }
    value.push(shown())
  }
  return { value, interest, zeroMonth, growing }
}

/** Shown value of Use-the-asset minus Keep-both at the end of the run, at a given yearly return (percent). */
function endGap(inp: CompareInput, returnPct: number): number {
  const x = { ...inp, returnPct }
  const keep = simulatePath(x, false).value
  const use = simulatePath(x, true).value
  return use[use.length - 1] - keep[keep.length - 1]
}

/** The yearly return (percent, one decimal) at which the two paths end equal, found by bisection over -20% to +30%; null if none in that range. */
export function breakEvenReturnPct(inp: CompareInput): number | null {
  let lo = RETURN_MIN
  let hi = RETURN_MAX
  if (inp.withdrawCents === 0 || inp.debts.length === 0) return null // nothing to compare: the paths are equal at every return
  const fLo = endGap(inp, lo)
  const fHi = endGap(inp, hi)
  if (Math.abs(fLo) < 0.5 && Math.abs(fHi) < 0.5) return null // equal at every return: no single break-even
  if (Math.abs(fLo) < 0.5) return lo
  if (Math.abs(fHi) < 0.5) return hi
  if (Math.sign(fLo) === Math.sign(fHi)) return null
  for (let n = 0; n < 60; n++) {
    const mid = (lo + hi) / 2
    const f = endGap(inp, mid)
    if (Math.sign(f) === Math.sign(fLo)) lo = mid
    else hi = mid
  }
  return Math.round(((lo + hi) / 2) * 10) / 10
}

export interface WhatIfResult {
  /** Interest over the run on Keep both, per debt and in total (whole cents). */
  keepInterestCents: number[]
  keepInterestTotalCents: number
  /** Interest over the run once the cash in hand is applied, per debt and in total. */
  useInterestCents: number[]
  useInterestTotalCents: number
  /** Per debt on Keep both: the month its balance reaches $0, or null. */
  keepZeroMonth: Array<number | null>
  /** Per debt: the payment does not cover the interest, so the balance grows. */
  growing: boolean[]
  breakdown: ReturnType<typeof withdrawalBreakdown>
  /** The withdrawn amount if left in the asset, grown at the return: before and after the tax later. */
  grownCents: number
  grownAfterTaxCents: number
  /** Shown values at each year-end, year 0..Y. */
  keepByYear: number[]
  useByYear: number[]
  /** Cover-now minus leave-it at the horizon end, and its five parts. */
  net: NetParts
  /** The years table: years 1, 5, 10 and Y that fit in Y. */
  table: Array<{ year: number; keepCents: number; useCents: number }>
  /** The first month the Use-the-asset value moves from one side of Keep both to the other (and the year it falls in), or null. */
  crossing: { month: number; year: number } | null
  /** Yearly return at which the paths end equal; null = none in -20% to +30%. */
  breakEvenPct: number | null
}

export interface NetParts {
  netCents: number
  interestSavedCents: number
  taxNowCents: number
  growthGivenCents: number
  laterAvoidedCents: number
  freedGrowthCents: number
  coveredCents: number
  debtCents: number
}

function netFrom(inp: CompareInput, keep: PathResult, use: PathResult): NetParts {
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
  const end = keep.value.length - 1
  const netCents = Math.round(use.value[end] - keep.value[end])
  const interestSavedCents = Math.round(sum(keep.interest)) - Math.round(sum(use.interest))
  const b = withdrawalBreakdown(inp.withdrawCents, inp.federalPct, inp.statePct, inp.penaltyPct)
  const taxNowCents = b.federalCents + b.stateCents + b.penaltyCents
  const g = Math.pow(1 + inp.returnPct / 100, inp.years)
  const w = inp.withdrawCents
  const later = laterShares(inp)
  const growthGivenCents = Math.round(w * (g - 1))
  const laterAvoidedCents = Math.round(later.all * w * g + later.gain * w * Math.max(0, g - 1))
  const freedGrowthCents = netCents - (interestSavedCents - taxNowCents - growthGivenCents + laterAvoidedCents)
  const debtCents = inp.debts.reduce((a, d) => a + d.balanceCents, 0)
  return { netCents, interestSavedCents, taxNowCents, growthGivenCents, laterAvoidedCents, freedGrowthCents, coveredCents: Math.min(b.inHandCents, debtCents), debtCents }
}

/** Cover-now minus leave-it at the horizon end, and its five parts (whole cents; freedGrowth is the rest, so they add up). Throws on an invalid input. */
export function netParts(inp: CompareInput): NetParts {
  const why = validateInput(inp)
  if (why) throw new Error(why)
  return netFrom(inp, simulatePath(inp, false), simulatePath(inp, true))
}

/** Everything the panel shows, from a valid input. Throws on an invalid one (call `validateInput` first). */
export function runWhatIf(inp: CompareInput): WhatIfResult {
  const why = validateInput(inp)
  if (why) throw new Error(why)
  const keep = simulatePath(inp, false)
  const use = simulatePath(inp, true)
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
  const keepInterestCents = keep.interest.map(Math.round)
  const useInterestCents = use.interest.map(Math.round)
  const at = (p: PathResult, y: number) => Math.round(p.value[y * 12])
  const years = [...new Set([1, 5, 10, inp.years].filter((y) => y <= inp.years))].sort((a, b) => a - b)
  let crossing: WhatIfResult['crossing'] = null
  let prev = Math.sign(Math.round(use.value[0] - keep.value[0]))
  const comparable = inp.withdrawCents > 0 && inp.debts.length > 0
  for (let m = 1; comparable && m < keep.value.length && !crossing; m++) {
    const d = Math.sign(Math.round(use.value[m] - keep.value[m]))
    if (d === 0) { if (prev !== 0) crossing = { month: m, year: Math.ceil(m / 12) }; continue }
    if (prev !== 0 && d !== prev) crossing = { month: m, year: Math.ceil(m / 12) }
    prev = d
  }
  const grown = inp.withdrawCents * Math.pow(1 + inp.returnPct / 100, inp.years)
  const later = laterShares(inp)
  return {
    keepInterestCents,
    keepInterestTotalCents: Math.round(sum(keep.interest)),
    useInterestCents,
    useInterestTotalCents: Math.round(sum(use.interest)),
    keepZeroMonth: keep.zeroMonth,
    growing: keep.growing,
    breakdown: withdrawalBreakdown(inp.withdrawCents, inp.federalPct, inp.statePct, inp.penaltyPct),
    grownCents: Math.round(grown),
    grownAfterTaxCents: Math.round(grown * (1 - later.all) - later.gain * Math.max(0, grown - inp.withdrawCents)),
    keepByYear: Array.from({ length: inp.years + 1 }, (_, y) => at(keep, y)),
    useByYear: Array.from({ length: inp.years + 1 }, (_, y) => at(use, y)),
    table: years.map((year) => ({ year, keepCents: at(keep, year), useCents: at(use, year) })),
    net: netFrom(inp, keep, use),
    crossing,
    breakEvenPct: breakEvenReturnPct(inp),
  }
}
