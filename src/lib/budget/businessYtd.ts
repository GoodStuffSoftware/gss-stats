// The Business page's year to date (ADR 0015): totals per Schedule C line, and owner draws and contributions read off the
// business side of each transfer and of each debt, card or loan payment. Debt accounts are never business, so money paid
// from a business account to a debt is a draw. Pure shaping; the reads are functions/_lib/budgetDb.ts runBusinessYear.
import { isLineId } from './business'
import { UNCATEGORIZED, type BusinessLine, type BusinessMove, type BusinessMoveType, type BusinessYearResponse, type IsoDate } from './types'

/** Goes with every tax figure this page shows. */
export const ESTIMATE_NOTE = 'An estimate, not tax advice.'
/** The most moves one answer lists; the totals always cover all of them. */
export const MAX_MOVES = 500

/** January 1 of the year to its end, or to today while the year is running (never before January 1). */
export function yearRange(year: number, today: IsoDate): { from: IsoDate; to: IsoDate } {
  const end = `${year}-12-31`
  const from = `${year}-01-01`
  return { from, to: end < today ? end : today < from ? from : today }
}

/** A transfer on a business account: to or from another business account (its pair is there), else money out of the business
 *  (a draw) or into it (a contribution). An unpaired transfer counts as one of the last two. A payment reaches this only when
 *  its pair is on a household account or it has none (the read leaves the others out). A `returned` payment belongs to the
 *  side it reverses: money back in is a draw (a negative one), money back out is a contribution. */
export const moveType = (amountCents: number, pairPurpose: string | null, returned = false): BusinessMoveType =>
  pairPurpose === 'business' ? 'between_business' : (amountCents < 0) !== returned ? 'draw' : 'contribution'

export interface YearLineRow { key: string | null; netCents: number; count: number }
export interface YearCategory { id: string; label: string; taxLine: string | null }
export interface YearMoveRow { id: string; date: IsoDate; amountCents: number; label: string; accountId: string; pairAccountId: string | null; pairPurpose: string | null; unlinked: boolean; returned: boolean }

/**
 * Every Schedule C line in the order the categories are given, zero when none; then any category that is not a line but holds
 * business spending (a household category filed by hand on a business row, so the total agrees with the pie); Uncategorized last.
 * `rows` is spending grouped by line (a category under a line already counts in its line).
 */
export function yearLines(rows: readonly YearLineRow[], categories: readonly YearCategory[]): BusinessLine[] {
  const byKey = new Map(rows.map((r) => [r.key ?? UNCATEGORIZED, r]))
  const line = (id: string, label: string, taxLine: string | null): BusinessLine =>
    ({ id, label, taxLine, netCents: byKey.get(id)?.netCents ?? 0, count: byKey.get(id)?.count ?? 0 })
  const lines = categories.filter((c) => isLineId(c.id)).map((c) => line(c.id, c.label, c.taxLine))
  const others = categories.filter((c) => !isLineId(c.id) && byKey.has(c.id)).map((c) => line(c.id, c.label, null))
  return [...lines, ...others, line(UNCATEGORIZED, 'Uncategorized', null)]
}

export function shapeBusinessYear(input: {
  year: number
  from: IsoDate
  to: IsoDate
  lineRows: readonly YearLineRow[]
  categories: readonly YearCategory[]
  grossReceiptsCents: number
  /** Every move of the range on a business account (see moveType), newest first. */
  moveRows: readonly YearMoveRow[]
}): BusinessYearResponse {
  const lines = yearLines(input.lineRows, input.categories)
  const moves: BusinessMove[] = input.moveRows.map((r) => ({
    id: r.id, date: r.date, accountId: r.accountId, pairAccountId: r.pairAccountId, label: r.label, amountCents: r.amountCents,
    type: moveType(r.amountCents, r.pairPurpose, r.returned), unlinked: r.unlinked, returned: r.returned,
  }))
  // Draws are money out, contributions money in; a returned payment has the other sign, so it comes off its total.
  const total = (type: 'draw' | 'contribution') => moves.reduce((s, m) => (m.type === type ? s + (type === 'draw' ? -m.amountCents : m.amountCents) : s), 0)
  return {
    year: input.year, from: input.from, to: input.to, note: ESTIMATE_NOTE,
    lines, totalCents: lines.reduce((s, l) => s + l.netCents, 0), grossReceiptsCents: input.grossReceiptsCents,
    moves: moves.slice(0, MAX_MOVES), movesCount: moves.length, drawsCents: total('draw'), contributionsCents: total('contribution'),
  }
}
