import { describe, expect, it } from 'vitest'
import { ESTIMATE_NOTE, MAX_MOVES, moveType, shapeBusinessYear, yearLines, yearRange, type YearMoveRow } from './businessYtd'

const CATEGORIES = [
  { id: 'fuel', label: 'Fuel', taxLine: null },
  { id: 'sc-advertising', label: 'Advertising', taxLine: '8' },
  { id: 'sc-office', label: 'Office expense', taxLine: '18' },
  { id: 'bu-flyers', label: 'Flyers', taxLine: null },
]
const move = (n: number, amountCents: number, pairPurpose: string | null): YearMoveRow => ({
  id: String(n), date: '2026-11-01', amountCents, label: 'Move', accountId: 'biz-a', pairAccountId: pairPurpose ? 'other' : null, pairPurpose, unlinked: false, returned: false,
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

  it('a returned payment comes off the side it reverses', () => {
    expect(moveType(500, null, true)).toBe('draw')
    expect(moveType(-500, null, true)).toBe('contribution')
    const y = shape([move(1, -900, null), { ...move(2, 400, null), returned: true }, move(3, 700, 'personal'), { ...move(4, -100, null), returned: true }])
    expect(y.moves.map((m) => [m.type, m.returned])).toEqual([['draw', false], ['draw', true], ['contribution', false], ['contribution', true]])
    expect([y.drawsCents, y.contributionsCents]).toEqual([500, 600])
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
