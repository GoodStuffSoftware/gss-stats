import { describe, expect, it } from 'vitest'
import { ESTIMATE_NOTE, MAX_MOVES, moveType, shapeBusinessYear, yearLines, yearRange, type YearMoveRow } from './businessYtd'

const CATEGORIES = [
  { id: 'fuel', label: 'Fuel', taxLine: null },
  { id: 'sc-advertising', label: 'Advertising', taxLine: '8' },
  { id: 'sc-office', label: 'Office expense', taxLine: '18' },
  { id: 'bu-flyers', label: 'Flyers', taxLine: null },
]
const move = (n: number, amountCents: number, pairPurpose: string | null): YearMoveRow => ({
  id: String(n), date: '2026-11-01', amountCents, label: 'Move', accountId: 'biz-a', pairAccountId: pairPurpose ? 'other' : null, pairPurpose, unlinked: false, kind: 'transfer', debtAccountId: null, lineKey: null,
})
const shape = (moveRows: YearMoveRow[]) => shapeBusinessYear({
  year: 2026, from: '2026-01-01', to: '2026-12-31', lineRows: [], categories: CATEGORIES, grossReceiptsCents: 0, moveRows,
})

describe('business year to date', () => {
  it('draw, contribution and between-business typing', () => {
    expect(moveType(-500, 'personal')).toBe('draw')
    expect(moveType(500, 'personal')).toBe('contribution')
    expect(moveType(-500, 'business')).toBe('between_business')
    expect(moveType(500, 'business')).toBe('between_business')
    const y = shape([move(1, -900, 'personal'), move(2, 400, 'personal'), move(3, -7_000, 'business'), move(4, 7_000, 'business')])
    expect(y.moves.map((m) => m.type)).toEqual(['draw', 'contribution', 'between_business', 'between_business'])
    expect([y.drawsCents, y.contributionsCents]).toEqual([900, 400]) // a move between business accounts is in neither
  })

  it('unpaired transfer counts as draw or contribution', () => {
    const y = shape([move(1, -250, null), move(2, 125, null)])
    expect(y.moves.map((m) => m.type)).toEqual(['draw', 'contribution'])
    expect([y.drawsCents, y.contributionsCents]).toEqual([250, 125])
  })

  it('a payment back comes off the side it reverses, once, within the window', () => {
    const pay = (n: number, date: string, amountCents: number, extra: Partial<YearMoveRow> = {}): YearMoveRow =>
      ({ ...move(n, amountCents, null), date, kind: 'loan_payment', ...extra })
    const y = shape([
      pay(1, '2026-03-01', -400, { debtAccountId: 'loan-a' }), pay(2, '2026-03-03', 400, { kind: 'loan_advance' }), // bounced
      pay(3, '2026-03-04', 400, { kind: 'loan_advance' }), // the payment is already reversed: a plain advance
      pay(4, '2026-04-01', -400), pay(5, '2026-05-15', 400, { kind: 'loan_advance' }), // too late
      pay(6, '2026-06-01', -70, { debtAccountId: 'loan-a' }), pay(7, '2026-06-02', 70, { kind: 'loan_advance', debtAccountId: 'loan-b' }), // another debt
      pay(8, '2026-07-01', 900, { kind: 'card_payment', pairAccountId: 'card', pairPurpose: 'personal' }), // advance from a household card
      pay(9, '2026-07-02', 55, { kind: 'card_payment' }), // money in with no source
    ])
    expect(y.moves.map((m) => [m.id, m.type, m.returned])).toEqual([
      ['1', 'draw', false], ['2', 'draw', true], ['4', 'draw', false], ['6', 'draw', false], ['8', 'contribution', false],
    ])
    expect([y.drawsCents, y.contributionsCents]).toEqual([470, 900])
  })

  it('a return early in the year finds last year\'s payment, which is not listed', () => {
    const y = shape([
      { ...move(2, 400, null), date: '2026-01-03', kind: 'loan_advance' },
      { ...move(1, -400, null), date: '2025-12-29', kind: 'loan_payment' },
    ])
    expect(y.moves.map((m) => [m.id, m.type, m.returned])).toEqual([['2', 'draw', true]])
    expect(y.drawsCents).toBe(-400)
  })

  it('a refund or income row reverses a draw, never a contribution, and counts nowhere on its own', () => {
    const row = (n: number, date: string, amountCents: number, kind: string, extra: Partial<YearMoveRow> = {}): YearMoveRow =>
      ({ ...move(n, amountCents, null), date, kind, ...extra })
    const y = shape([
      row(1, '2026-03-01', -400, 'loan_payment'), row(2, '2026-03-03', 400, 'refund'),
      row(3, '2026-04-01', -600, 'debt_payment'), row(4, '2026-04-03', 600, 'income'),
      row(5, '2026-04-04', 600, 'income'), // the payment is already reversed
      row(6, '2026-05-01', 900, 'card_payment', { pairAccountId: 'card', pairPurpose: 'personal' }),
      row(7, '2026-05-02', -900, 'refund'), // not a return of a contribution
      row(8, '2026-06-01', 70, 'refund'), // nothing to reverse
    ])
    expect(y.moves.map((m) => [m.id, m.type, m.returned])).toEqual([
      ['1', 'draw', false], ['2', 'draw', true], ['3', 'draw', false], ['4', 'draw', true], ['6', 'contribution', false],
    ])
    expect([y.drawsCents, y.contributionsCents]).toEqual([0, 900])
  })

  it('a return counts 30 days after its payment and not 31, for every kind of money back', () => {
    for (const kind of ['loan_advance', 'card_payment', 'refund', 'income']) {
      const back = (date: string) => shape([
        { ...move(1, -400, null), date: '2026-03-01', kind: 'loan_payment' },
        { ...move(2, 400, null), date, kind },
      ])
      expect([back('2026-03-31').drawsCents, back('2026-03-31').movesCount], kind).toEqual([0, 2])
      expect([back('2026-04-01').drawsCents, back('2026-04-01').movesCount], kind).toEqual([400, 1])
    }
  })

  it('a refund or income row returns a draw only under the same name, whatever its case and spacing', () => {
    const back = (paid: string, got: string) => shape([
      { ...move(1, -400, null), date: '2026-03-01', kind: 'loan_payment', label: paid },
      { ...move(2, 400, null), date: '2026-03-02', kind: 'income', label: got },
    ]).drawsCents
    expect(back('Example Card', '  EXAMPLE   card ')).toBe(0)
    expect(back('Example Card', 'Example Client')).toBe(400)
    expect(back('', '')).toBe(400)
    expect(back('Example Card', '')).toBe(400)
    // A payment service or Unknown names no one payee, so client pay by the same service stays client pay.
    for (const name of ['Zelle', 'Venmo', 'Cash App', 'Paypal', 'Unknown']) expect(back(name, name), name).toBe(400)
  })

  it('carries the unlinked mark onto the move', () => {
    const y = shape([{ ...move(1, -250, null), unlinked: true }, move(2, -100, 'personal')])
    expect(y.moves.map((m) => [m.type, m.unlinked])).toEqual([['draw', true], ['draw', false]])
    expect(y.drawsCents).toBe(350)
  })

  it('every line present with zero, Uncategorized last', () => {
    expect(yearLines([], CATEGORIES)).toEqual([
      { id: 'sc-advertising', label: 'Advertising', taxLine: '8', netCents: 0, count: 0 },
      { id: 'sc-office', label: 'Office expense', taxLine: '18', netCents: 0, count: 0 },
      { id: '__none__', label: 'Uncategorized', taxLine: null, netCents: 0, count: 0 },
    ])
  })

  it('a household category on business spending keeps its own row, so the total is the whole spending', () => {
    const lines = yearLines([{ key: 'sc-office', netCents: 300, count: 1 }, { key: 'fuel', netCents: 70, count: 2 }, { key: null, netCents: -5, count: 1 }], CATEGORIES)
    expect(lines.map((l) => [l.id, l.netCents])).toEqual([['sc-advertising', 0], ['sc-office', 300], ['fuel', 70], ['__none__', -5]])
    const y = shapeBusinessYear({ year: 2026, from: 'a', to: 'b', lineRows: [{ key: 'fuel', netCents: 70, count: 2 }], categories: CATEGORIES, grossReceiptsCents: 12, moveRows: [] })
    expect([y.totalCents, y.grossReceiptsCents, y.note]).toEqual([70, 12, ESTIMATE_NOTE])
  })

  it('lists at most MAX_MOVES and totals all of them', () => {
    const y = shape(Array.from({ length: MAX_MOVES + 3 }, (_, i) => move(i, -100, 'personal')))
    expect([y.moves.length, y.movesCount, y.drawsCents]).toEqual([MAX_MOVES, MAX_MOVES + 3, (MAX_MOVES + 3) * 100])
  })

  it('the year runs from January 1 to its end, or to today while it is running', () => {
    expect(yearRange(2026, '2027-03-04')).toEqual({ from: '2026-01-01', to: '2026-12-31' })
    expect(yearRange(2027, '2027-03-04')).toEqual({ from: '2027-01-01', to: '2027-03-04' })
    expect(yearRange(2026, '2026-12-31')).toEqual({ from: '2026-01-01', to: '2026-12-31' })
    expect(yearRange(2027, '2026-12-31')).toEqual({ from: '2027-01-01', to: '2027-01-01' })
  })
})
