import { describe, expect, it } from 'vitest'
import { PAST_HEADING, returnEvidence } from './returnEvidence'
import type { AssetReturn, AssetRow } from './types'

// All figures are made up.
const R = (o: Partial<AssetReturn> = {}): AssetReturn => ({ bp: 1234, basis: 'per_year', period: '1y', from: null, to: null, asOf: null, method: 'time_weighted', source: 'Example performance page', readOn: '2026-12-12', ...o })
const asset = (o: Partial<AssetRow> = {}): AssetRow => ({
  ref: { kind: 'bank', id: 'b1' }, label: 'Example 401(k)', mask: null, assetType: 'retirement', taxType: 'retirement', propertyKind: null, personId: null,
  balanceCents: 1_000_000, asOf: '2026-12-01', stale: false, counted: true, canEdit: false, overridden: false, canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null, rateBp: null, apyBp: null, business: false, returns: [R()], ...o,
})
const GUARD = /\b(should|better|recommend|pay off|paid off|consider|makes sense|worth it|winner|best|highlight)\b/i
const words = (e: NonNullable<ReturnType<typeof returnEvidence>>) => [PAST_HEADING, ...e.rate, ...e.groups.flatMap((g) => [g.source, ...g.rows.flatMap((r) => [r.period, r.figure]), g.note ?? ''])].join('\n')

describe('returnEvidence', () => {
  it('is null with no returns', () => {
    expect(returnEvidence(asset({ returns: undefined }))).toBeNull()
    expect(returnEvidence(asset({ returns: [] }))).toBeNull()
  })

  it('long-run default: the rate, where it comes from and why', () => {
    expect(returnEvidence(asset())!.rate).toEqual([
      'Rate used now: 10.02% a year.',
      'Where it comes from: the average yearly growth of US stocks from 1928 to 2025, dividends included.',
      'Why this rate: it covers good and bad decades, not just recent years. It is a past average, not a forecast.',
    ])
  })

  it('saved rate', () => {
    expect(returnEvidence(asset({ rateBp: 750 }))!.rate).toEqual(['Rate used now: 7.5% a year.', 'Where it comes from: the rate saved for this account on the Assets page.'])
  })

  it('typed rate, and no rate lines for an empty or unusable box', () => {
    expect(returnEvidence(asset(), 6.25)!.rate).toEqual(['Rate used now: 6.25% a year.', 'Where it comes from: typed above for this what-if. It is not saved.'])
    expect(returnEvidence(asset(), null)!.rate).toEqual([])
    expect(returnEvidence(asset(), Number.NaN)!.rate).toEqual([])
    expect(returnEvidence(asset(), 99)!.rate).toEqual([])
    expect(returnEvidence(asset(), null)!.groups.length).toBe(1) // past returns still show
  })

  it('a source that prints no date, and one that does', () => {
    expect(returnEvidence(asset())!.groups[0].source).toBe('Source: Example performance page, read Dec 12, 2026. It prints no date for these figures.')
    expect(returnEvidence(asset({ returns: [R({ asOf: '2026-11-30' })] }))!.groups[0].source).toBe('Source: Example performance page, as of Nov 30, 2026, read Dec 12, 2026.')
  })

  it('rows, as printed and never converted; the method line comes once, after the last group', () => {
    const e = returnEvidence(asset({ returns: [
      R(), R({ bp: -70, period: 'since_inception' }),
      R({ bp: 1150, basis: 'total', period: 'range', from: '2024-01-01', to: '2024-12-31', source: 'Example statement' }),
    ] }))!
    expect(e.groups.map((g) => g.rows)).toEqual([
      [{ period: '1 year', figure: '12.34% a year' }, { period: 'Since the start', figure: '-0.70% a year' }],
      [{ period: 'Jan 1 – Dec 31, 2024', figure: '11.50% in total' }],
    ])
    expect(e.groups.map((g) => g.note)).toEqual([null, 'Money you put in or took out is not counted as a gain or a loss.'])
    expect(e.groups[1].source).toBe('Source: Example statement, read Dec 12, 2026.')
  })

  it('mixed methods each get their own line', () => {
    const e = returnEvidence(asset({ returns: [R(), R({ method: 'money_weighted', source: 'Example statement', bp: 900 }), R({ method: 'not_stated', source: 'Example summary', bp: 800 })] }))!
    expect(e.groups.map((g) => g.note)).toEqual([
      'Money you put in or took out is not counted as a gain or a loss.',
      'The timing of money you put in or took out affects these figures.',
      'The source does not say how money put in or taken out is counted.',
    ])
  })

  it('non-adjacent groups with one method each get a note after their own run', () => {
    const e = returnEvidence(asset({ returns: [R(), R({ method: 'money_weighted', source: 'B' }), R({ source: 'C' })] }))!
    expect(e.groups.map((g) => g.note)).toEqual(['Money you put in or took out is not counted as a gain or a loss.', 'The timing of money you put in or took out affects these figures.', 'Money you put in or took out is not counted as a gain or a loss.'])
  })

  it('neighbouring groups with one method share one note, after the last of the run', () => {
    const e = returnEvidence(asset({ returns: [R(), R({ source: 'B' }), R({ method: 'money_weighted', source: 'C' })] }))!
    expect(e.groups.map((g) => g.note)).toEqual([null, 'Money you put in or took out is not counted as a gain or a loss.', 'The timing of money you put in or took out affects these figures.'])
  })

  it('no banned word in any output', () => {
    const periods = ['1y', '3y', '5y', '10y', 'since_inception', 'month', 'quarter', 'ytd'] as const
    for (const a of [asset(), asset({ rateBp: 750 }), asset({ assetType: 'savings', taxType: 'taxable', apyBp: 425, business: false })]) {
      const e = returnEvidence({ ...a, returns: [...periods.map((p) => R({ period: p })), R({ period: 'range', from: '2024-01-01', to: '2024-12-31', method: 'money_weighted', source: 'S' }), R({ method: 'not_stated', source: 'N' })] }, undefined)!
      expect(words(e)).not.toMatch(GUARD)
      expect(words(returnEvidence(a, 5) ?? e)).not.toMatch(GUARD)
    }
  })
})
