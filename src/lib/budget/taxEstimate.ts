// The Assets what-if's tax estimate. Pure, no I/O, integer cents at every edge. An estimate, not tax advice.
//
// Federal: the extra tax the withdrawal adds on top of the household's W-2 wages (last year's Box 1, taken as this year's), after
// the standard deduction, from the cited bracket table (taxTables.ts). The whole withdrawal counts as income (a Roth cannot be
// told apart). State: no table; the rate is the person's own withholding, Box 17 / Box 16, an average rate and not a bracket.
// Not counted: the age-65 or blind extra deduction, itemizing, credits, other income, the 0.9% Medicare surtax, the net
// investment income tax. Rules and figures: docs/adr/0012 (item "Tax estimate").

import { tableFor, topRatePct, type FilingStatus, type YearTable } from './taxTables'
import type { TaxProfile } from './types'

export type { TaxProfile }

export interface Household {
  status: FilingStatus
  /** Box 1 wages counted for the return, in cents. */
  grossCents: number
  w2Count: 1 | 2
  /** Average withholding rate (Box 17 / Box 16), 2 dp; null = no state boxes. */
  stateRatePct: number | null
  w2Year: number
  birthYear: number | null
  /** A joint return where only one W-2 is on file. */
  onlyOneW2: boolean
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** The household behind an asset: the asset's person, or (a shared asset) the first profile in the given order; none -> null. */
export function householdFor(personId: string | null, profiles: TaxProfile[]): Household | null {
  const own = personId === null ? profiles[0] : profiles.find((p) => p.personId === personId)
  if (!own) return null
  const counted: TaxProfile[] = [own]
  let onlyOneW2 = false
  if (own.filingStatus === 'mfj') {
    const spouse = own.spouseId !== null ? profiles.find((p) => p.personId === own.spouseId) : undefined
    // The link holds both ways: the spouse's own profile files jointly and names this person back.
    if (spouse && spouse.filingStatus === 'mfj' && spouse.spouseId === own.personId) counted.push(spouse)
    else onlyOneW2 = true
  }
  return {
    status: own.filingStatus,
    grossCents: counted.reduce((s, p) => s + p.wagesCents, 0),
    w2Count: counted.length === 2 ? 2 : 1,
    stateRatePct: stateRatePct(counted),
    w2Year: own.w2Year,
    birthYear: own.birthYear,
    onlyOneW2,
  }
}

/** Tax on a taxable income (cents), summed over the brackets and rounded once at the end. */
export function taxCents(table: YearTable, status: FilingStatus, taxableCents: number): number {
  const brackets = table.brackets[status]
  let scaled = 0 // cents x percent, kept whole until the final rounding
  for (let i = 0; i < brackets.length; i++) {
    const over = brackets[i].overCents
    const upper = i + 1 < brackets.length ? brackets[i + 1].overCents : Infinity
    const part = Math.min(taxableCents, upper) - over
    if (part > 0) scaled += part * brackets[i].ratePct
  }
  return Math.round(scaled / 100)
}

/** The federal tax a withdrawal of `wCents` adds: tax on (wages + W - standard deduction) minus tax on (wages - standard deduction). */
export function federalCents(table: YearTable, status: FilingStatus, grossCents: number, wCents: number): number {
  const sd = table.stdDeductionCents[status]
  return taxCents(table, status, Math.max(0, grossCents + wCents - sd)) - taxCents(table, status, Math.max(0, grossCents - sd))
}

/** federalCents / W as a percent (2 dp); at W = 0, the marginal rate where the wages leave off. */
export function incrementalRatePct(table: YearTable, status: FilingStatus, grossCents: number, wCents: number): number {
  if (wCents > 0) return round2((100 * federalCents(table, status, grossCents, wCents)) / wCents)
  const taxable = Math.max(0, grossCents - table.stdDeductionCents[status])
  const brackets = table.brackets[status]
  let rate = brackets[0].ratePct
  for (const b of brackets) if (taxable >= b.overCents) rate = b.ratePct
  return rate
}

/** Average state withholding over the profiles that have both boxes: sum(Box 17) / sum(Box 16), 2 dp; none -> null. */
export function stateRatePct(profiles: TaxProfile[]): number | null {
  let wages = 0
  let tax = 0
  for (const p of profiles) {
    if (p.stateWagesCents === null || p.stateTaxCents === null) continue
    wages += p.stateWagesCents
    tax += p.stateTaxCents
  }
  return wages > 0 ? round2((100 * tax) / wages) : null
}

/**
 * The smallest withdrawal W (cents, 0..balance) whose cash in hand (W minus federal, state and penalty, each rounded to the cent) covers the
 * debt; the balance when even that does not cover it; null when tax and penalty can take everything (the table's top federal rate + state +
 * penalty >= 100). Bisection on whole cents, then a check of the few cents below it: rounding each part on its own can leave a cent or two
 * less in hand for one more cent out, and no covering amount lies more than 3/keep cents below the bisection's (keep = the share left at the
 * top rate); exact while tax and penalty take under about 99.7%. `f(w)` is the federal tax on w.
 */
export function solveWithdrawCents(debtCents: number, balanceCents: number, f: (w: number) => number, statePct: number, penaltyPct: number, topPct: number = topRatePct()): number | null {
  if (topPct + statePct + penaltyPct >= 100) return null
  const inHand = (w: number) => w - f(w) - Math.round((w * statePct) / 100) - Math.round((w * penaltyPct) / 100)
  if (inHand(balanceCents) < debtCents) return balanceCents
  let lo = 0
  let hi = balanceCents
  for (let n = 0; hi - lo > 1 && n < 64; n++) {
    const mid = Math.floor((lo + hi) / 2)
    if (inHand(mid) >= debtCents) hi = mid
    else lo = mid
  }
  let w = inHand(lo) >= debtCents ? lo : hi
  const keep = (100 - topPct - statePct - penaltyPct) / 100
  const reach = Math.max(0, Math.min(w, Math.ceil(3 / keep) + 1, 1000))
  for (let x = w - reach; x < w; x++) {
    if (inHand(x) >= debtCents) {
      w = x
      break
    }
  }
  return w
}

/**
 * The early-withdrawal penalty from a birth year alone (no birth month): age 59 and a half falls between July 1 of year+59 and
 * June 30 of year+60. `at` is the date asked about; `when` only picks the label's tense ('then' = a date ahead, the what-if's horizon end).
 */
export function penaltyFromBirthYear(birthYear: number, at: Date, when: 'now' | 'then' = 'now'): { pct: 10 | 0; label: string } {
  const today = at.getFullYear() * 10000 + (at.getMonth() + 1) * 100 + at.getDate()
  const then = when === 'then'
  if (today < (birthYear + 59) * 10000 + 701) return { pct: 10, label: then ? 'still under 59½ then, from your birth year' : 'under 59½, from your birth year' }
  if (today >= (birthYear + 60) * 10000 + 630) return { pct: 0, label: then ? 'over 59½ by then, from your birth year' : 'over 59½, from your birth year' }
  return { pct: 10, label: then ? 'turns 59½ around then; depends on the birth date' : 'turns 59½ around now; depends on the birth date' }
}

/** The table for the year the estimate is made in (see tableFor). */
export const tableForNow = (now: Date) => tableFor(now.getFullYear())
