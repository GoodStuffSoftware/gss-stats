// The tax estimate's math on made-up figures (dollars written as cents). Every expected figure was worked out by hand from the
// bracket tables in taxTables.ts; the working is in the comment above each group.
import { describe, expect, it } from 'vitest'
import { defaultWithdrawCents } from './whatIf'
import { federalCents, householdFor, incrementalRatePct, penaltyFromBirthYear, solveWithdrawCents, stateRatePct, taxCents, type TaxProfile } from './taxEstimate'
import { TAX_TABLES, tableFor, topRatePct } from './taxTables'
import { LONG_RUN_RETURN } from './marketAverages'

const T26 = tableFor(2026).table
const T27 = tableFor(2027).table
const GUARD = /should|recommend|pay off|paid off|consider|better|makes sense|worth it|winner/i

const profile = (o: Partial<TaxProfile> & { personId: string }): TaxProfile => ({
  w2Year: 2025, filingStatus: 'single', wagesCents: 6_000_000, stateWagesCents: null, stateTaxCents: null, spouseId: null, birthYear: null, updatedAt: '2026-12-01T00:00:00.000Z', ...o,
})

describe('tax tables', () => {
  it('every year has a source, url and read date; brackets ascend from 0; the rates run 10 to 37', () => {
    expect(TAX_TABLES.map((t) => t.year)).toEqual([...TAX_TABLES.map((t) => t.year)].sort())
    for (const t of TAX_TABLES) {
      expect(t.source && t.url && t.asOf, String(t.year)).toBeTruthy()
      expect(t.url).toMatch(/^https:\/\/www\.irs\.gov\//)
      for (const s of ['single', 'mfj', 'mfs', 'hoh'] as const) {
        const b = t.brackets[s]
        expect(b[0].overCents, `${t.year} ${s}`).toBe(0)
        expect(b.map((x) => x.ratePct)).toEqual([10, 12, 22, 24, 32, 35, 37])
        b.slice(1).forEach((x, i) => expect(x.overCents).toBeGreaterThan(b[i].overCents))
        expect(t.stdDeductionCents[s]).toBeGreaterThan(0)
      }
      expect(t.brackets.mfs[6].overCents).toBeLessThan(t.brackets.single[6].overCents)
    }
  })
  it('tableFor: the exact year, else the newest year below it (not exact), else the oldest', () => {
    expect(tableFor(2026)).toMatchObject({ exact: true, table: { year: 2026 } })
    expect(tableFor(2028)).toMatchObject({ exact: false, table: { year: 2027 } })
    expect(tableFor(2020)).toMatchObject({ exact: false, table: { year: 2026 } })
  })
  it('the long-run return carries its derivation facts and source', () => {
    expect(LONG_RUN_RETURN).toMatchObject({ pct: 10.02, span: '1928-2025' })
    expect(LONG_RUN_RETURN.url).toMatch(/^https:\/\/pages\.stern\.nyu\.edu\//)
    // 98 years from $100 to $1,157,598.95 compounds to 10.02% a year.
    expect(Math.round((Math.pow(1_157_598.95 / 100, 1 / 98) - 1) * 10_000) / 100).toBe(LONG_RUN_RETURN.pct)
  })
})

describe('federal estimate', () => {
  // single 2026, standard deduction $16,100. G $60,000, W $10,000: taxable $43,900 -> $53,900.
  // Tax on $43,900 = 10% x 12,400 + 12% x 31,500 = 1,240 + 3,780 = $5,020. Tax on $53,900 = 1,240 + 12% x 38,000 + 22% x 3,500 = 1,240 + 4,560 + 770 = $6,570.
  // Difference $1,550 = 155,000 cents; 15.5%.
  it('single: G 60,000 and W 10,000 add $1,550 (15.5%); married filing separately is the same', () => {
    expect(taxCents(T26, 'single', 4_390_000)).toBe(502_000)
    expect(taxCents(T26, 'single', 5_390_000)).toBe(657_000)
    expect(federalCents(T26, 'single', 6_000_000, 1_000_000)).toBe(155_000)
    expect(incrementalRatePct(T26, 'single', 6_000_000, 1_000_000)).toBe(15.5)
    expect(federalCents(T26, 'mfs', 6_000_000, 1_000_000)).toBe(155_000)
    expect(incrementalRatePct(T26, 'mfs', 6_000_000, 1_000_000)).toBe(15.5)
  })
  // hoh 2026, deduction $24,150: taxable $35,850 -> $45,850, both inside the 12% bracket (above $17,700, below $67,450): 12% x 10,000 = $1,200.
  it('head of household: the same $10,000 stays in the 12% bracket', () => {
    expect(federalCents(T26, 'hoh', 6_000_000, 1_000_000)).toBe(120_000)
    expect(incrementalRatePct(T26, 'hoh', 6_000_000, 1_000_000)).toBe(12)
  })
  // mfj 2026, deduction $32,200. G $100,000, W $40,000: taxable $67,800 -> $107,800.
  // Before: 10% x 24,800 + 12% x 43,000 = 2,480 + 5,160 = 7,640. After: 2,480 + 12% x 76,000 + 22% x 7,000 = 2,480 + 9,120 + 1,540 = 13,140. Difference $5,500; 13.75%.
  it('married filing jointly: G 100,000 and W 40,000 add $5,500 (13.75%)', () => {
    expect(federalCents(T26, 'mfj', 10_000_000, 4_000_000)).toBe(550_000)
    expect(incrementalRatePct(T26, 'mfj', 10_000_000, 4_000_000)).toBe(13.75)
  })
  // single 2026, G $10,000 is under the $16,100 deduction: taxable before 0; after $20,000 - 16,100 = $3,900 -> 10% = $390; 3.9%.
  it('wages below the deduction: only the part of W above the unused deduction is taxed', () => {
    expect(federalCents(T26, 'single', 1_000_000, 1_000_000)).toBe(39_000)
    expect(incrementalRatePct(T26, 'single', 1_000_000, 1_000_000)).toBe(3.9)
  })
  // single 2027, deduction $16,600, G $60,000, W $10,000: taxable $43,400 -> $53,400.
  // Before: 10% x 12,800 + 12% x 30,600 = 1,280 + 3,672 = 4,952. After: 1,280 + 12% x 39,225 + 22% x 1,375 = 1,280 + 4,707 + 302.50 = 6,289.50. Difference $1,337.50; 13.375% -> 13.38.
  it('2027 table: G 60,000 and W 10,000 add $1,337.50 (13.38%); at W 0 the marginal rate is 12', () => {
    expect(federalCents(T27, 'single', 6_000_000, 1_000_000)).toBe(133_750)
    expect(incrementalRatePct(T27, 'single', 6_000_000, 1_000_000)).toBe(13.38)
    expect(incrementalRatePct(T27, 'single', 6_000_000, 0)).toBe(12)
  })
  it('zero taxable income is zero tax; the marginal rate at nothing is the first bracket', () => {
    expect(taxCents(T26, 'single', 0)).toBe(0)
    expect(federalCents(T26, 'single', 0, 0)).toBe(0)
    expect(incrementalRatePct(T26, 'single', 0, 0)).toBe(10)
  })
})

describe('household and state rate', () => {
  const alex = profile({ personId: 'alex', filingStatus: 'mfj', spouseId: 'sam', wagesCents: 6_000_000, stateWagesCents: 6_000_000, stateTaxCents: 240_000, birthYear: 1970 })
  const sam = profile({ personId: 'sam', filingStatus: 'mfj', spouseId: 'alex', wagesCents: 4_000_000, stateWagesCents: 4_000_000, stateTaxCents: 160_000 })
  it('joint with the spouse row: wages add, two W-2s, state boxes add', () => {
    expect(householdFor('alex', [alex, sam])).toEqual({ status: 'mfj', grossCents: 10_000_000, w2Count: 2, stateRatePct: 4, w2Year: 2025, birthYear: 1970, onlyOneW2: false })
  })
  it('joint with the spouse not named or with no row: own wages only, one W-2 counted', () => {
    expect(householdFor('alex', [alex])).toMatchObject({ grossCents: 6_000_000, w2Count: 1, onlyOneW2: true, stateRatePct: 4 })
    expect(householdFor('alex', [{ ...alex, spouseId: null }, sam])).toMatchObject({ grossCents: 6_000_000, onlyOneW2: true })
  })
  it('the spouse link holds both ways: a spouse who files single, names someone else, or has no row adds nothing', () => {
    const only = { grossCents: 6_000_000, w2Count: 1, onlyOneW2: true }
    expect(householdFor('alex', [alex, { ...sam, filingStatus: 'single', spouseId: null }])).toMatchObject(only)
    expect(householdFor('alex', [alex, { ...sam, spouseId: 'kim' }])).toMatchObject(only)
    expect(householdFor('alex', [alex, { ...sam, spouseId: null }])).toMatchObject(only)
    expect(householdFor('alex', [alex])).toMatchObject(only)
  })
  it('married filing separately and single never combine and never say one W-2', () => {
    const mfs = profile({ personId: 'alex', filingStatus: 'mfs' })
    expect(householdFor('alex', [mfs, profile({ personId: 'sam', filingStatus: 'mfs' })])).toMatchObject({ status: 'mfs', grossCents: 6_000_000, w2Count: 1, onlyOneW2: false })
    expect(householdFor('sam', [profile({ personId: 'sam' })])).toMatchObject({ status: 'single', onlyOneW2: false })
  })
  it('a shared asset uses the first profile; a person with no profile, or no profiles at all, gives null', () => {
    expect(householdFor(null, [sam, alex])?.grossCents).toBe(10_000_000)
    expect(householdFor('kim', [alex, sam])).toBeNull()
    expect(householdFor(null, [])).toBeNull()
  })
  it('stateRatePct: Box 17 over Box 16; joint sums both rows; no boxes -> null', () => {
    expect(stateRatePct([alex])).toBe(4)
    expect(stateRatePct([alex, sam])).toBe(4)
    expect(stateRatePct([profile({ personId: 'alex' })])).toBeNull()
    expect(stateRatePct([])).toBeNull()
    expect(stateRatePct([profile({ personId: 'alex', stateWagesCents: 3_000_000, stateTaxCents: 100_000 })])).toBe(3.33)
  })
  it('a joint return where only one row has state boxes uses the rows that have both', () => {
    expect(householdFor('alex', [alex, { ...sam, stateWagesCents: null, stateTaxCents: null }])?.stateRatePct).toBe(4)
  })
})

describe('withdraw gross-up', () => {
  // single 2026 G $60,000 (taxable $43,900, 12% bracket ends at $50,400), debt $5,000, state 4%, penalty 10%.
  // Above $6,500 of W the tax is 22%: federal(W) = 12% x 650,000 + 22% x (W - 650,000) cents, less the $5,020 tax already due on the wages.
  // inHand = W - 0.22W + 65,000 - 0.04W - 0.10W = 0.64W + 65,000 (cents). 0.64W + 65,000 = 500,000 -> W = 679,687.5.
  // At W = 679,687: federal = round(586,531.14) - 502,000 = 84,531; state = round(27,187.48) = 27,187; penalty = round(67,968.7) = 67,969; in hand = 500,000.
  // At W = 679,686: the same federal, state and penalty rounding give 499,999.
  const f = (w: number) => federalCents(T26, 'single', 6_000_000, w)
  const inHand = (w: number) => w - f(w) - Math.round(w * 0.04) - Math.round(w * 0.1)
  it('finds the smallest withdrawal whose cash in hand covers the debt', () => {
    expect(inHand(679_686)).toBe(499_999)
    expect(inHand(679_687)).toBe(500_000)
    expect(solveWithdrawCents(500_000, 10_000_000, f, 4, 10)).toBe(679_687)
  })
  it('the federal rate is 12.44 at the solved amount; the box follows that shown rate, and the rate there is 12.44 too', () => {
    expect(incrementalRatePct(T26, 'single', 6_000_000, 679_687)).toBe(12.44)
    expect(defaultWithdrawCents(500_000, 10_000_000, 12.44, 4, 10)).toBe(679_718)
    expect(incrementalRatePct(T26, 'single', 6_000_000, 679_718)).toBe(12.44)
  })
  it('the solve is the smallest covering amount on the bracket table too (brute force)', () => {
    const f = (w: number) => federalCents(T26, 'single', 6_000_000, w)
    const inHand = (w: number) => w - f(w) - Math.round((w * 4) / 100) - Math.round((w * 10) / 100)
    const MAXD = 600_000
    const minW: number[] = []
    for (let w = 0; minW.length <= MAXD; w++) {
      const got = inHand(w)
      while (minW.length <= MAXD && got >= minW.length) minW.push(w)
    }
    const bad: number[] = []
    for (let d = 1; d <= MAXD; d += 97) if (solveWithdrawCents(d, 10_000_000, f, 4, 10) !== minW[d]) bad.push(d)
    expect(bad).toEqual([])
  })
  it('a balance that cannot cover the debt gives the whole balance; tax and penalty that take everything give null', () => {
    expect(solveWithdrawCents(500_000, 300_000, f, 4, 10)).toBe(300_000)
    expect(solveWithdrawCents(500_000, 10_000_000, f, 60, 10)).toBeNull()
    // the guard follows the table's top rate: 37 today, so 37 + 53 + 10 = 100 gives null and 37 + 52 + 10 does not
    expect(topRatePct()).toBe(37)
    expect(solveWithdrawCents(500_000, 10_000_000, f, 53, 10)).toBeNull()
    expect(solveWithdrawCents(500_000, 10_000_000, f, 52, 10)).not.toBeNull()
    expect(solveWithdrawCents(500_000, 10_000_000, f, 40, 10, 50)).toBeNull()
  })
  it('a zero or negative debt total gives a zero withdrawal', () => {
    expect(solveWithdrawCents(0, 10_000_000, f, 4, 10)).toBe(0)
    expect(solveWithdrawCents(-500, 10_000_000, f, 4, 10)).toBe(0)
  })
})

describe('penaltyFromBirthYear', () => {
  it('59½ falls between July 1 of year+59 and June 30 of year+60', () => {
    expect(penaltyFromBirthYear(1970, new Date(2029, 5, 30))).toEqual({ pct: 10, label: 'under 59½, from your birth year' })
    expect(penaltyFromBirthYear(1970, new Date(2029, 6, 1))).toEqual({ pct: 10, label: 'turns 59½ around now; depends on the birth date' })
    expect(penaltyFromBirthYear(1970, new Date(2030, 5, 29)).pct).toBe(10)
    expect(penaltyFromBirthYear(1970, new Date(2030, 5, 30))).toEqual({ pct: 0, label: 'over 59½, from your birth year' })
  })
  it('at a later date the label speaks of then (the what-if horizon end)', () => {
    // Born 1969: 59½ falls between 2028-07-01 and 2029-06-30.
    expect(penaltyFromBirthYear(1969, new Date(2027, 11, 2), 'then')).toEqual({ pct: 10, label: 'still under 59½ then, from your birth year' })
    expect(penaltyFromBirthYear(1969, new Date(2031, 11, 2), 'then')).toEqual({ pct: 0, label: 'over 59½ by then, from your birth year' })
    expect(penaltyFromBirthYear(1969, new Date(2028, 11, 2), 'then')).toEqual({ pct: 10, label: 'turns 59½ around then; depends on the birth date' })
  })
})

describe('wording', () => {
  it('no label in the tables or the market figure matches the banned words', () => {
    for (const t of TAX_TABLES) expect(`${t.source} ${t.url}`).not.toMatch(GUARD)
    expect(`${LONG_RUN_RETURN.kind} ${LONG_RUN_RETURN.source}`).not.toMatch(GUARD)
    for (const l of [penaltyFromBirthYear(1970, new Date(2020, 0, 1)).label, penaltyFromBirthYear(1970, new Date(2029, 8, 1)).label, penaltyFromBirthYear(1970, new Date(2031, 0, 1)).label]) expect(l).not.toMatch(GUARD)
  })
})
