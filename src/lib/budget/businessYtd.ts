// The Business page's year to date (ADR 0015): totals per Schedule C line, and owner draws and contributions read off the
// business side of each transfer and of each debt, card or loan payment. Debt accounts are never business, so money paid
// from a business account to a debt is a draw. Pure shaping; the reads are functions/_lib/budgetDb.ts runBusinessYear.
import { isLineId } from './business'
import { storeNameKey } from './merchant'
import { normalizeDescription } from './normalize'
import { sellerIdentity } from './receiptResolve'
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
 *  (a draw) or into it (a contribution). An unpaired transfer counts as one of the last two. */
export const moveType = (amountCents: number, pairPurpose: string | null): BusinessMoveType =>
  pairPurpose === 'business' ? 'between_business' : amountCents < 0 ? 'draw' : 'contribution'

/** A payment back of the same amount this many days after the first one, at most, reverses it. */
export const RETURN_WINDOW_DAYS = 30
export const returnLookbackFrom = (from: IsoDate): IsoDate => new Date(Date.parse(from) - RETURN_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10)

const TRANSFER_KINDS: readonly string[] = ['transfer', 'transfer_external']
/** Money back that the classifier does not call a payment. It can only reverse a draw to the same name; on its own it is in no bucket. */
const MONEY_BACK_KINDS: readonly string[] = ['refund', 'income']

/** A row's name (merchant, else description) as a money-back match compares it; '' when there is none, or when it names no one
 *  merchant: a payment service (the name is Zelle or Venmo, never the payee) or Unknown. */
const nameKey = (label: string): string => (sellerIdentity(label) ? storeNameKey(normalizeDescription(label).clean) : '')

/**
 * The rows that count, each with its type. A transfer always counts. A row (the read gives only those with a household or no
 * other side) that reverses an earlier payment (same account, opposite amount, within RETURN_WINDOW_DAYS, no other debt
 * named) is a return: it takes that row's type, so it comes off that total, and each payment is reversed once. A refund or
 * income row can be the return of a draw only, and only to the same name, so client pay and shop refunds of the same amount
 * stay what they are. Otherwise money out is a draw, a card or loan payment in from a household
 * account is a contribution, and anything else (a loan advance, a refund, income, money in with no source) is in no bucket.
 */
export function typedMoves(rows: readonly YearMoveRow[]): Array<YearMoveRow & { type: BusinessMoveType; returned: boolean }> {
  const typed = new Map<string, { type: BusinessMoveType; returned: boolean }>()
  const open: Array<YearMoveRow & { type: BusinessMoveType }> = []
  const other = (r: YearMoveRow) => r.pairAccountId ?? r.debtAccountId
  // Oldest first; on one day money out comes first, as a return follows its payment.
  for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.amountCents - b.amountCents)) {
    if (TRANSFER_KINDS.includes(r.kind)) {
      typed.set(r.id, { type: moveType(r.amountCents, r.pairPurpose), returned: false })
      continue
    }
    const since = returnLookbackFrom(r.date)
    const moneyBack = MONEY_BACK_KINDS.includes(r.kind)
    const name = moneyBack ? nameKey(r.label) : ''
    const i = open.findLastIndex((o) => o.accountId === r.accountId && o.amountCents === -r.amountCents && o.date >= since &&
      (!moneyBack || (o.type === 'draw' && name !== '' && nameKey(o.label) === name)) && (other(o) === null || other(r) === null || other(o) === other(r)))
    if (i >= 0) {
      typed.set(r.id, { type: open[i].type, returned: true })
      open.splice(i, 1)
      continue
    }
    const isPayment = !moneyBack && r.kind !== 'loan_advance'
    const fromHome = (r.kind === 'card_payment' || r.kind === 'loan_payment') && r.pairPurpose === 'personal'
    if (!isPayment || (r.amountCents > 0 && !fromHome)) continue
    const type = moveType(r.amountCents, r.pairPurpose)
    typed.set(r.id, { type, returned: false })
    open.push({ ...r, type })
  }
  return rows.flatMap((r) => {
    const t = typed.get(r.id)
    return t ? [{ ...r, ...t }] : []
  })
}

export interface YearLineRow { key: string | null; netCents: number; count: number }
export interface YearCategory { id: string; label: string; taxLine: string | null }
export interface YearMoveRow { id: string; date: IsoDate; amountCents: number; label: string; accountId: string; pairAccountId: string | null; pairPurpose: string | null; unlinked: boolean; kind: string; debtAccountId: string | null; lineKey: string | null }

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

/** The line totals without these refunds: each one is counted as a returned draw, so it no longer lowers spending. */
function withoutRefunds(rows: readonly YearLineRow[], refunds: readonly YearMoveRow[]): YearLineRow[] {
  const byKey = new Map(rows.map((r) => [r.key, { ...r }]))
  for (const f of refunds) {
    const line = byKey.get(f.lineKey)
    if (line) { line.netCents += f.amountCents; line.count -= 1 }
  }
  return [...byKey.values()].filter((r) => r.count > 0)
}

export function shapeBusinessYear(input: {
  year: number
  from: IsoDate
  to: IsoDate
  lineRows: readonly YearLineRow[]
  categories: readonly YearCategory[]
  grossReceiptsCents: number
  /** Transfer, payment and money-back rows of the business accounts from returnLookbackFrom(from) on (see typedMoves), newest first. */
  moveRows: readonly YearMoveRow[]
}): BusinessYearResponse {
  const counted = typedMoves(input.moveRows).filter((r) => r.date >= input.from)
  // Money back that reversed a draw counts there only: it comes out of gross receipts and the spending lines it was summed into.
  const back = counted.filter((r) => r.returned && MONEY_BACK_KINDS.includes(r.kind))
  const grossReceiptsCents = back.reduce((s, r) => (r.kind === 'income' ? s - r.amountCents : s), input.grossReceiptsCents)
  const lines = yearLines(withoutRefunds(input.lineRows, back.filter((r) => r.kind === 'refund')), input.categories)
  const moves: BusinessMove[] = counted.map((r) => ({
    id: r.id, date: r.date, accountId: r.accountId, pairAccountId: r.pairAccountId, label: r.label, amountCents: r.amountCents,
    type: r.type, unlinked: r.unlinked, returned: r.returned,
  }))
  // Draws are money out, contributions money in; a returned payment has the other sign, so it comes off its total.
  const total = (type: 'draw' | 'contribution') => moves.reduce((s, m) => (m.type === type ? s + (type === 'draw' ? -m.amountCents : m.amountCents) : s), 0)
  return {
    year: input.year, from: input.from, to: input.to, note: ESTIMATE_NOTE,
    lines, totalCents: lines.reduce((s, l) => s + l.netCents, 0), grossReceiptsCents,
    moves: moves.slice(0, MAX_MOVES), movesCount: moves.length, drawsCents: total('draw'), contributionsCents: total('contribution'),
  }
}
