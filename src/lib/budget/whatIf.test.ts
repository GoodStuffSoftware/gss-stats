import { describe, expect, it } from 'vitest'
import { breakEvenReturnPct, defaultWithdrawCents, runWhatIf, validateInput, withdrawalBreakdown, type CompareInput, type DebtInput } from './whatIf'

// All numbers are made up. Cents everywhere. The worked values are in the comments; every figure was done by hand first.
const card = (o: Partial<DebtInput> = {}): DebtInput => ({ label: 'Card A', balanceCents: 100_000, aprBp: 1200, paymentCents: 10_000, ...o })
const base = (o: Partial<CompareInput> = {}): CompareInput => ({
  assetBalanceCents: 1_000_000, withdrawCents: 200_000, federalPct: 20, statePct: 5, penaltyPct: 10, returnPct: 0, taxLaterPct: 0, years: 1, debts: [card()], ...o,
})

describe('withdrawal breakdown', () => {
  it('splits W into federal, state, penalty and what is in hand', () => {
    // $2,000 at 20% / 5% / 10%: $400 + $100 + $200 = $700 out, $1,300 in hand.
    expect(withdrawalBreakdown(200_000, 20, 5, 10)).toEqual({ federalCents: 40_000, stateCents: 10_000, penaltyCents: 20_000, inHandCents: 130_000 })
  })
  it('default amount covers the debts after tax and penalty, capped at the balance', () => {
    // $1,000 owed, 35% out: 1000 / 0.65 = 1538.46..., rounded up to the cent = $1,538.47.
    expect(defaultWithdrawCents(100_000, 1_000_000, 20, 5, 10)).toBe(153_847)
    expect(defaultWithdrawCents(100_000, 100_000, 20, 5, 10)).toBe(100_000) // capped at the balance
    expect(defaultWithdrawCents(100_000, 100_000, 60, 30, 10)).toBeNull() // tax and penalty take it all
  })
})

describe('the four sentences', () => {
  // Card: $1,000 at 12% (1% a month), $100 a month, Y = 1, return 0.
  // Keep both, balance by month: 1000 -> 910 -> 819.10 -> 727.291 -> 634.56391 -> 540.9095491 -> 446.318645 -> 350.781831 -> 254.289649
  //   -> 156.832546 -> 58.400871 -> month 11: interest 0.584009, owes 58.984880, pays all of it (leftover 41.01512 goes to savings).
  // Interest over the year = 10 + 9.10 + 8.191 + 7.27291 + 6.345639 + 5.409095 + 4.463186 + 3.507818 + 2.542896 + 1.568325 + 0.584009 = 58.98488.
  // (Check: paid 10 x $100 + $58.98488 = $1,058.98488 for a $1,000 balance.)
  it('1: interest the debt costs over Y years, and the month its balance reaches $0', () => {
    const r = runWhatIf(base())
    expect(r.keepInterestCents).toEqual([5898])
    expect(r.keepInterestTotalCents).toBe(5898)
    expect(r.keepZeroMonth).toEqual([11])
    expect(r.growing).toEqual([false])
  })
  it('2: the withdrawal split', () => {
    expect(runWhatIf(base()).breakdown).toEqual({ federalCents: 40_000, stateCents: 10_000, penaltyCents: 20_000, inHandCents: 130_000 })
  })
  it('3: what W would have grown to, before and after the tax later', () => {
    // $2,000 for 5 years at 10%: 2000 x 1.1^5 = 2000 x 1.61051 = $3,221.02; after 20% tax later: $2,576.816 -> $2,576.82.
    const r = runWhatIf(base({ returnPct: 10, taxLaterPct: 20, years: 5 }))
    expect(r.grownCents).toBe(322_102)
    expect(r.grownAfterTaxCents).toBe(257_682)
    // One year at 10%: $2,200.00, and $1,760.00 after 20%.
    const one = runWhatIf(base({ returnPct: 10, taxLaterPct: 20 }))
    expect([one.grownCents, one.grownAfterTaxCents]).toEqual([220_000, 176_000])
  })
  it('4: interest left once the cash in hand is put toward the debt', () => {
    // N = $1,300 is more than the $1,000 owed: the debt is $0 from the start, so no interest, and $300 starts savings.
    const r = runWhatIf(base())
    expect(r.useInterestCents).toEqual([0])
    expect(r.useInterestTotalCents).toBe(0)
    expect(r.keepInterestTotalCents - r.useInterestTotalCents).toBe(5898)
  })
  it('the years table at year 1 with no growth: both values by hand', () => {
    // Keep: asset $10,000 + savings (41.01512 left over in month 11, plus $100 in month 12 = 141.01512) = $10,141.01512 -> 1,014,102 cents.
    // Use: asset $8,000 + savings ($300 + 12 x $100 = $1,500) = $9,500.00 -> 950,000 cents.
    const r = runWhatIf(base())
    expect(r.table).toEqual([{ year: 1, keepCents: 1_014_102, useCents: 950_000 }])
    expect(r.keepByYear).toHaveLength(2)
    expect(r.crossing).toBeNull() // Keep stays ahead the whole way
  })
})

describe('years at the edges', () => {
  it('Y = 1 gives one table row', () => {
    expect(runWhatIf(base({ years: 1 })).table.map((t) => t.year)).toEqual([1])
  })
  it('Y = 30 gives rows at 1, 5, 10 and 30, and 31 yearly points', () => {
    // Keep at month 360: asset $10,000 + savings 41.01512 + 349 x $100 = $34,941.01512 -> $44,941.01512 -> 4,494,102 cents.
    // Use: $8,000 + $300 + 360 x $100 = $44,300.00 -> 4,430,000 cents.
    const r = runWhatIf(base({ years: 30 }))
    expect(r.table.map((t) => t.year)).toEqual([1, 5, 10, 30])
    expect(r.table[3]).toEqual({ year: 30, keepCents: 4_494_102, useCents: 4_430_000 })
    expect(r.keepByYear).toHaveLength(31)
  })
  it('Y = 7 gives 1, 5, 7', () => {
    expect(runWhatIf(base({ years: 7 })).table.map((t) => t.year)).toEqual([1, 5, 7])
  })
})

describe('several debts, in the order given', () => {
  // $1,000 asset, W = $600 with no tax or penalty: N = $600.
  // A: $500 at 12% (1% a month); B: $500 at 24% (2% a month); each paid $500 a month; no return, Y = 1.
  const A = card({ label: 'A', balanceCents: 50_000, aprBp: 1200, paymentCents: 50_000 })
  const B = card({ label: 'B', balanceCents: 50_000, aprBp: 2400, paymentCents: 50_000 })
  const mk = (debts: DebtInput[]) => base({ assetBalanceCents: 100_000, withdrawCents: 60_000, federalPct: 0, statePct: 0, penaltyPct: 0, debts })
  it('Keep both: A costs 5.00 + 0.05, B costs 10.00 + 0.20', () => {
    // A: month 1 interest 5.00, owes 505, pays 500 -> 5; month 2 interest 0.05, owes 5.05, pays it. 5.05 total.
    // B: month 1 interest 10.00, owes 510, pays 500 -> 10; month 2 interest 0.20 -> 10.20 total.
    const r = runWhatIf(mk([A, B]))
    expect(r.keepInterestCents).toEqual([505, 1020])
    expect(r.keepInterestTotalCents).toBe(1525)
    expect(r.keepZeroMonth).toEqual([2, 2])
  })
  it('the cash pays the first debt first: [A, B] leaves B at $400, [B, A] leaves A at $400', () => {
    // [A, B]: A gets $500 (-> 0), B gets $100 (-> $400). Month 1 interest on B: 2% of 400 = 8.00, then the $500 payment clears it: $8.00.
    expect(runWhatIf(mk([A, B])).useInterestCents).toEqual([0, 800])
    // [B, A]: B gets $500 (-> 0), A gets $100 (-> $400). Month 1 interest on A: 1% of 400 = 4.00, then cleared: $4.00.
    expect(runWhatIf(mk([B, A])).useInterestCents).toEqual([0, 400])
  })
})

describe('an empty payment', () => {
  it('means the balance stays the same: interest only', () => {
    // $1,200 at 1% a month, payment empty -> $12.00 a month, balance stays $1,200 all year: 12 x $12.00 = $144.00.
    const r = runWhatIf(base({ withdrawCents: 0, debts: [card({ balanceCents: 120_000, paymentCents: null })] }))
    expect(r.keepInterestCents).toEqual([14_400])
    expect(r.keepZeroMonth).toEqual([null])
    expect(r.growing).toEqual([false])
    // Value: asset $10,000 - $1,200 owed + nothing saved = $8,800 -> 880,000 cents, same on both paths with W = 0.
    expect(r.table).toEqual([{ year: 1, keepCents: 880_000, useCents: 880_000 }])
  })
  it('a payment below the interest makes the debt grow', () => {
    // $5 against $12.00 of first-month interest.
    expect(runWhatIf(base({ withdrawCents: 0, debts: [card({ balanceCents: 120_000, paymentCents: 500 })] })).growing).toEqual([true])
  })
})

describe('the crossing year', () => {
  // Same card, but a 5% penalty only: W = $1,000, N = $950, so $50 stays owed; the $50 given up is paid back by interest saved.
  // Use minus Keep, by month (cents/100): m1 -40.50, m2 -31.40, m3 -23.209, m4 -15.936, m5 -9.590, m6 -4.181, m7 +0.282.
  // So the lines cross in month 7, which is year 1.
  it('finds the month the lines swap, and its year', () => {
    const r = runWhatIf(base({ withdrawCents: 100_000, federalPct: 0, statePct: 0, penaltyPct: 5 }))
    expect(r.crossing).toEqual({ month: 7, year: 1 })
    // Year 1 ends: Use = $9,000 + savings (49.5 + 11 x 100 = 1,149.50) = $10,149.50; Keep = $10,141.02 (see above).
    expect(r.table).toEqual([{ year: 1, keepCents: 1_014_102, useCents: 1_014_950 }])
  })
  it('is none when the lines never cross (10% penalty: $100 given up, only $57.97 of interest saved)', () => {
    expect(runWhatIf(base({ withdrawCents: 100_000, federalPct: 0, statePct: 0, penaltyPct: 10 })).crossing).toBeNull()
  })
})

describe('break-even return', () => {
  // W = B = $1,000, no tax, debt $1,000 at 12% with the payment empty ($10.00 a month on both paths), Y = 1.
  // Keep: asset 1000(1+r), debt stays 1000, savings 0 -> value 1000 r.
  // Use: asset 0, debt 0, savings = 10 x sum of (1+i)^j, j = 0..11 = 10 r / i, with i = (1+r)^(1/12) - 1.
  // Equal when 10 / i = 1000, so i = 0.01 and r = 1.01^12 - 1 = 12.6825...%, shown as 12.7.
  const inside = base({ assetBalanceCents: 100_000, withdrawCents: 100_000, federalPct: 0, statePct: 0, penaltyPct: 0, debts: [card({ paymentCents: null })] })
  it('inside the range: found by bisection', () => {
    expect(breakEvenReturnPct(inside)).toBe(12.7)
    expect(runWhatIf(inside).breakEvenPct).toBe(12.7)
  })
  it('the values match the hand formulas at 10% (Use ahead by 10r/i - 1000r)', () => {
    const r = runWhatIf({ ...inside, returnPct: 10 })
    const i = Math.pow(1.1, 1 / 12) - 1
    expect(r.table[0].keepCents).toBe(Math.round(1000 * 0.1 * 100))
    expect(r.table[0].useCents).toBe(Math.round(((10 * 0.1) / i) * 100))
  })
  it('outside the range: none (the 10% penalty case never ends equal between -20% and +30%)', () => {
    expect(breakEvenReturnPct(base())).toBeNull()
    expect(runWhatIf(base()).breakEvenPct).toBeNull()
  })
})

describe('guards', () => {
  const bad = (o: Partial<CompareInput>) => validateInput(base(o))
  it('accepts a normal input', () => expect(validateInput(base())).toBeNull())
  it('refuses negatives', () => {
    expect(bad({ withdrawCents: -1 })).toMatch(/negative/)
    expect(bad({ federalPct: -5 })).toMatch(/negative/)
    expect(bad({ assetBalanceCents: -1 })).toMatch(/negative/)
    expect(bad({ debts: [card({ paymentCents: -100 })] })).toMatch(/payment/)
    expect(bad({ debts: [card({ balanceCents: -100 })] })).toMatch(/negative/)
  })
  it('refuses a return of -100% or less', () => {
    expect(bad({ returnPct: -100 })).toMatch(/-100%/)
    expect(bad({ returnPct: -150 })).toMatch(/-100%/)
    expect(bad({ returnPct: -99.9 })).toBeNull()
  })
  it('refuses more than 30 years, fewer than 1, and a part year', () => {
    expect(bad({ years: 31 })).toMatch(/1 to 30/)
    expect(bad({ years: 0 })).toMatch(/1 to 30/)
    expect(bad({ years: 2.5 })).toMatch(/whole/)
    expect(bad({ years: 30 })).toBeNull()
  })
  it('refuses W above the balance, and tax plus penalty above 100%', () => {
    expect(bad({ withdrawCents: 1_000_001 })).toMatch(/more than the balance/)
    expect(bad({ federalPct: 70, statePct: 20, penaltyPct: 20 })).toMatch(/100%/)
  })
  it('runWhatIf throws on a bad input instead of returning numbers', () => {
    expect(() => runWhatIf(base({ years: 31 }))).toThrow()
  })
})

describe('two debts, both payments empty, in the order given (the sentence 4 check)', () => {
  // Auto loan $12,000 at 6.49% and card $6,000 at 23.99%, both "balance stays the same", Y = 5.
  // Asset $12,000, W = $10,000, 22% + 5% + 10%, N = $6,300; return 7%, tax later 15%. Auto loan first (Balance order).
  // An empty payment is the first month's interest, FIXED for the run: auto 12,000 x 0.0649 / 12 = $64.90, card 6,000 x 0.2399 / 12 = $119.95.
  // Sentence 1: the auto loan stays at $12,000, so 64.90 x 60 = $3,894.00; the card 119.95 x 60 = $7,197.00; together $11,091.00.
  // Sentence 4: N pays the auto loan to $5,700, but the $64.90 payment stays. With r = 0.0649/12 the balance after n months is
  //   12,000 - 6,300 x (1 + r)^n, so after 60 months (1 + r)^60 = 1.382131 and it is 12,000 - 8,707.42 = $3,292.58.
  //   Auto interest = payments - principal repaid = 3,894.00 - (5,700 - 3,292.58) = $1,486.58. The card is untouched: $7,197.00.
  //   Total $8,683.58. A hand count that holds the auto balance at $5,700 (9,046.65) misses that the fixed $64.90 payment
  //   exceeds the interest on the smaller balance, so the balance falls. Card first (3,796.65 by the same shortcut) is likewise lower in the code,
  //   because the card clears and the auto loan, at $11,700, also pays down a little: its interest is under $3,894.00 - $97.35.
  // Years table at year 5, with 1.07^5 = 1.402552 and (1 - 0.15) x 1.402552 = 1.192169:
  //   Keep both: 12,000 x 1.192169 - 18,000 = 14,306.03 - 18,000 = -$3,693.97
  //   Use the asset: 2,000 x 1.192169 - (3,292.58 + 6,000) = 2,384.34 - 9,292.58 = -$6,908.24
  const auto = card({ label: 'Auto loan', balanceCents: 1_200_000, aprBp: 649, paymentCents: null })
  const cc = card({ label: 'Card', balanceCents: 600_000, aprBp: 2399, paymentCents: null })
  const mk = (debts: DebtInput[]) => base({ assetBalanceCents: 1_200_000, withdrawCents: 1_000_000, federalPct: 22, statePct: 5, penaltyPct: 10, returnPct: 7, taxLaterPct: 15, years: 5, debts })
  it('sentence 1: the auto loan costs $3,894.00 over 5 years, the card $7,197.00', () => {
    const r = runWhatIf(mk([auto, cc]))
    expect(r.keepInterestCents).toEqual([389_400, 719_700])
    expect(r.keepInterestTotalCents).toBe(1_109_100)
  })
  it('sentence 4: $6,300 in hand, auto loan paid first, leaves $8,683.58 in interest', () => {
    const r = runWhatIf(mk([auto, cc]))
    expect(r.breakdown.inHandCents).toBe(630_000)
    expect(r.useInterestCents[1]).toBe(719_700)
    expect(Math.abs(r.useInterestCents[0] - 148_658)).toBeLessThanOrEqual(1)
    expect(Math.abs(r.useInterestTotalCents - 868_358)).toBeLessThanOrEqual(1)
  })
  it('years table at year 5: Keep both -$3,693.97, Use the asset -$6,908.24', () => {
    const row = runWhatIf(mk([auto, cc])).table.find((t) => t.year === 5)!
    expect(Math.abs(row.keepCents - -369_397)).toBeLessThanOrEqual(1)
    expect(Math.abs(row.useCents - -690_824)).toBeLessThanOrEqual(1)
  })
  it('the order is the payoff order: the card first clears the card, and the auto loan costs under $3,796.65', () => {
    const r = runWhatIf(mk([cc, auto]))
    expect(r.useInterestCents[0]).toBe(0)
    expect(r.useInterestCents[1]).toBeLessThan(379_665)
    expect(r.useInterestTotalCents).toBeLessThan(379_665 + 1)
  })
})
