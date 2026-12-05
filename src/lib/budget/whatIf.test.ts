import { describe, expect, it } from 'vitest'
import { breakEvenReturnPct, defaultWithdrawCents, netParts, runWhatIf, validateInput, withdrawalBreakdown, type CompareInput, type DebtInput } from './whatIf'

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
    // $1,000 owed at 20 / 5 / 10: at $1,538.46 the parts $307.69 + $76.92 + $153.85 leave exactly $1,000.00 (a plain ceil gave a cent more).
    expect(defaultWithdrawCents(100_000, 1_000_000, 20, 5, 10)).toBe(153_846)
    expect(defaultWithdrawCents(100_000, 100_000, 20, 5, 10)).toBe(100_000) // capped at the balance
    expect(defaultWithdrawCents(100_000, 100_000, 60, 30, 10)).toBeNull() // tax and penalty take it all
  })
  it('a zero or negative debt total needs no withdrawal', () => {
    expect(defaultWithdrawCents(0, 100_000, 22, 5, 10)).toBe(0)
    expect(defaultWithdrawCents(-500, 100_000, 22, 5, 10)).toBe(0)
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
  // Asset $1,000 at B = W, no tax, a $1,000 debt at 12% with the payment empty (interest only), Y = 1.
  // Keep: 1000 r. Use: the cash clears the debt and keeps the $120 of interest Keep pays -> 120. Equal at r = 12%.
  const inside = base({ assetBalanceCents: 100_000, withdrawCents: 100_000, federalPct: 0, statePct: 0, penaltyPct: 0, debts: [card({ paymentCents: null })] })
  it('inside the range: found by bisection', () => {
    expect(breakEvenReturnPct(inside)).toBe(12)
    expect(runWhatIf(inside).breakEvenPct).toBe(12)
  })
  it('the values match the hand formulas at 10% (Keep 1000 r = 100, Use 120)', () => {
    const r = runWhatIf({ ...inside, returnPct: 10 })
    expect(r.table[0].keepCents).toBe(10_000)
    expect(r.table[0].useCents).toBe(12_000)
  })
  it('an amount of 0, or no debt, gives no break-even and no crossing (the paths are equal at every return)', () => {
    const zero = runWhatIf(base({ withdrawCents: 0 }))
    expect(zero.breakEvenPct).toBeNull()
    expect(zero.crossing).toBeNull()
    const none = runWhatIf(base({ debts: [] }))
    expect(none.breakEvenPct).toBeNull()
    expect(none.crossing).toBeNull()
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
  // An empty payment is each month's interest on that path's own current balance, so every balance stays level.
  // Sentence 1: the auto loan stays at $12,000, so 12,000 x 0.0649 x 5 = $3,894.00; the card 6,000 x 0.2399 x 5 = $7,197.00; together $11,091.00.
  // Sentence 4: N pays the auto loan to $5,700 and it stays there: 5,700 x 0.0649 x 5 = $1,849.65. The card is untouched: $7,197.00.
  //   Total $9,046.65.
  // Years table at year 5, with 1.07^5 x (1 - 0.15) = 1.192169:
  //   Keep both: 12,000 x 1.192169 - 18,000 = 14,306.03 - 18,000 = -$3,693.97
  //   Use the asset: 2,000 x 1.192169 - (5,700 + 6,000) = 2,384.34 - 11,700 = -$9,315.66, plus the interest Use does not pay
  //   (kept as cash, no growth): 11,091.00 - 9,046.65 = $2,044.35, so -$7,271.31
  const auto = card({ label: 'Auto loan', balanceCents: 1_200_000, aprBp: 649, paymentCents: null })
  const cc = card({ label: 'Card', balanceCents: 600_000, aprBp: 2399, paymentCents: null })
  const mk = (debts: DebtInput[]) => base({ assetBalanceCents: 1_200_000, withdrawCents: 1_000_000, federalPct: 22, statePct: 5, penaltyPct: 10, returnPct: 7, taxLaterPct: 15, years: 5, debts })
  it('sentence 1: the auto loan costs $3,894.00 over 5 years, the card $7,197.00', () => {
    const r = runWhatIf(mk([auto, cc]))
    expect(r.keepInterestCents).toEqual([389_400, 719_700])
    expect(r.keepInterestTotalCents).toBe(1_109_100)
  })
  it('sentence 4: $6,300 in hand, auto loan paid first, leaves $9,046.65 in interest', () => {
    const r = runWhatIf(mk([auto, cc]))
    expect(r.breakdown.inHandCents).toBe(630_000)
    expect(r.useInterestCents).toEqual([184_965, 719_700])
    expect(r.useInterestTotalCents).toBe(904_665)
  })
  it('years table at year 5: Keep both -$3,693.97, Use the asset -$7,271.31', () => {
    const row = runWhatIf(mk([auto, cc])).table.find((t) => t.year === 5)!
    expect(Math.abs(row.keepCents - -369_397)).toBeLessThanOrEqual(1)
    expect(Math.abs(row.useCents - -727_131)).toBeLessThanOrEqual(1)
  })
  it('the order is the payoff order: the card first clears the card, and the auto loan keeps $11,700 level', () => {
    const r = runWhatIf(mk([cc, auto]))
    expect(r.useInterestCents[0]).toBe(0)
    expect(r.useInterestCents[1]).toBe(379_665) // 11,700 x 0.0649 x 5
  })
})

describe('an empty payment is true on both paths', () => {
  it('a $10,000 debt at 24% with $5,000 in hand: both balances stay level, no payoff month', () => {
    const r = runWhatIf(base({ assetBalanceCents: 2_000_000, withdrawCents: 500_000, federalPct: 0, statePct: 0, penaltyPct: 0, years: 5,
      debts: [card({ balanceCents: 1_000_000, aprBp: 2400, paymentCents: null })] }))
    expect(r.keepInterestCents).toEqual([1_200_000]) // 10,000 x 0.24 x 5
    expect(r.useInterestCents).toEqual([600_000]) // 5,000 x 0.24 x 5
    expect(r.keepZeroMonth).toEqual([null])
  })
})

describe('the money each path pays out counts the same for typed and empty payments', () => {
  const big = { assetBalanceCents: 2_000_000, withdrawCents: 500_000, federalPct: 0, statePct: 0, penaltyPct: 0, years: 5 }
  it('empty payment: the interest Use does not pay is in Use value (about $6,000 over 5 years, no growth)', () => {
    const r = runWhatIf(base({ ...big, debts: [card({ balanceCents: 1_000_000, aprBp: 2400, paymentCents: null })] }))
    // Keep pays $200 a month, Use $100: $100 x 60 = $6,000 kept as cash. Asset -$5,000 on Use, debt $5,000 lower, so the rest of the gap is 0.
    const gap = r.useByYear[5] - r.keepByYear[5]
    expect(gap).toBe(600_000)
    expect(gap).toBe(r.keepInterestTotalCents - r.useInterestTotalCents) // the interest sentence's difference
    expect(r.table[r.table.length - 1].useCents - r.table[r.table.length - 1].keepCents).toBe(600_000)
  })
  it('typed payment: unchanged, the same payment every month on both paths', () => {
    // $10,000 at 24%, $300 a month, $5,000 in hand, return 0, 1 year. Hand-run month by month with the same rule.
    const sim = (bal: number, cash: number) => {
      let b = bal - Math.min(cash, bal), s = cash - Math.min(cash, bal)
      for (let m = 0; m < 12; m++) { if (b <= 0) { s += 30_000; continue } const owe = b * 1.02; const paid = Math.min(30_000, owe); b = owe - paid; s += 30_000 - paid }
      return s - b
    }
    const r = runWhatIf(base({ ...big, years: 1, debts: [card({ balanceCents: 1_000_000, aprBp: 2400, paymentCents: 30_000 })] }))
    expect(r.useByYear[1] - r.keepByYear[1]).toBe(Math.round(sim(1_000_000, 500_000) - sim(1_000_000, 0)) - 500_000)
  })
  it('equal at every return (tax + penalty 100%, tax later 100%): no break-even', () => {
    const inp = base({ assetBalanceCents: 100_000, withdrawCents: 100_000, federalPct: 50, statePct: 25, penaltyPct: 25, taxLaterPct: 100, debts: [card()] })
    expect(breakEvenReturnPct(inp)).toBeNull()
    expect(runWhatIf(inp).breakEvenPct).toBeNull()
  })
})

describe('a false crossing at month 1', () => {
  it('tax later equal to tax now leaves a sub-cent start gap: no crossing is reported', () => {
    // W = $12,500.02 at 15% + 5%, tax later 20%, so the month-0 gap is +0.4 cents (rounding only). The lines then part (Use ends lower).
    const r = runWhatIf({ assetBalanceCents: 5_000_000, withdrawCents: 1_250_002, federalPct: 15, statePct: 5, penaltyPct: 0, returnPct: 7, taxLaterPct: 20, years: 1,
      debts: [{ label: 'Card', balanceCents: 1_000_001, aprBp: 0, paymentCents: 20_000 }] })
    expect(r.table[0].useCents).toBeLessThan(r.table[0].keepCents)
    expect(r.crossing).toBeNull()
  })
})

describe('the default amount', () => {
  it('leaves nothing unpaid after the three parts are rounded separately', () => {
    // $1,000.08 owed at 22 / 4.95 / 10: a plain ceil gave $1,586.17, which left 1 cent owed.
    const w = defaultWithdrawCents(100_008, 10_000_000, 22, 4.95, 10)!
    expect(withdrawalBreakdown(w, 22, 4.95, 10).inHandCents).toBeGreaterThanOrEqual(100_008)
  })
})

describe('the default amount is the smallest that covers', () => {
  it('matches a brute-force search for every debt up to $200.00 at several rate sets', () => {
    const MAXD = 20_000
    const bad: string[] = []
    for (const [fed, st, pen] of [[12, 4, 10], [20, 5, 10], [22, 4.95, 10], [33.33, 7.77, 10], [37, 4, 10], [24, 6.5, 20]]) {
      const minW: number[] = [] // minW[d] = the smallest w whose in hand is >= d
      for (let w = 0; minW.length <= MAXD; w++) {
        const got = withdrawalBreakdown(w, fed, st, pen).inHandCents
        while (minW.length <= MAXD && got >= minW.length) minW.push(w)
      }
      for (let d = 1; d <= MAXD; d++) {
        const w = defaultWithdrawCents(d, 10_000_000, fed, st, pen)
        if (w !== minW[d]) bad.push(`${fed}/${st}/${pen} d=${d}: ${w} vs ${minW[d]}`)
      }
    }
    expect(bad).toEqual([])
  })
})

describe('net gain or loss (netParts)', () => {
  // All made up. A: a $50,000 retirement asset, a $10,000 interest-only debt at 12%, 20/5/10 now, 10% return, 25% tax and 10% penalty later, Y = 1.
  const A: CompareInput = { assetBalanceCents: 5_000_000, withdrawCents: 1_538_461, federalPct: 20, statePct: 5, penaltyPct: 10, returnPct: 10, taxLaterPct: 25, penaltyLaterPct: 10, laterBase: 'all', years: 1, debts: [card({ balanceCents: 1_000_000, aprBp: 1200, paymentCents: null })] }
  const B: CompareInput = { assetBalanceCents: 500_000, withdrawCents: 120_000, federalPct: 0, statePct: 0, penaltyPct: 0, returnPct: 12, taxLaterPct: 0, penaltyLaterPct: 0, years: 1, debts: [card({ balanceCents: 120_000, aprBp: 0, paymentCents: 10_000 })] }
  const C: CompareInput = { assetBalanceCents: 2_000_000, withdrawCents: 100_000, federalPct: 0, statePct: 0, penaltyPct: 0, returnPct: 10, taxLaterPct: 20, penaltyLaterPct: 0, laterBase: 'growth', years: 1, debts: [card({ balanceCents: 100_000, aprBp: 2400, paymentCents: null })] }
  const D: CompareInput = { ...A, assetBalanceCents: 100_000, withdrawCents: 100_000, debts: [card({ balanceCents: 100_000, aprBp: 1200, paymentCents: null })] }
  const L: CompareInput = { ...A, penaltyLaterPct: 0, debts: [card({ balanceCents: 1_000_000, aprBp: 600, paymentCents: null })] }

  it('A: a retirement asset covering an interest-only debt is a gain of $200.00', () => {
    expect(netParts(A)).toEqual({ netCents: 20_000, interestSavedCents: 120_000, taxNowCents: 538_461, growthGivenCents: 153_846, laterAvoidedCents: 592_307, freedGrowthCents: 0, coveredCents: 1_000_000, debtCents: 1_000_000 })
  })
  it('a typed tax later of 30 overrides the default', () => {
    const r = netParts({ ...A, taxLaterPct: 30 })
    expect(r.netCents).toBe(104_616)
    expect(r.laterAvoidedCents).toBe(676_923)
  })
  it('L: a lower debt rate and no penalty later is a loss of $2,092.30', () => {
    const r = netParts(L)
    expect(r.netCents).toBe(-209_230)
    expect(r.interestSavedCents).toBe(60_000)
    expect(r.laterAvoidedCents).toBe(423_077)
  })
  it('B: savings at a typed 12% with a freed payment: a loss of $79.35, of which $64.65 is growth on freed-up payments', () => {
    const r = netParts(B)
    expect(r.netCents).toBe(-7_935)
    expect(r.growthGivenCents).toBe(14_400)
    expect(r.freedGrowthCents).toBe(6_465)
    expect(r.interestSavedCents).toBe(0)
    expect(r.taxNowCents).toBe(0)
  })
  it('B0: the same at the cash default return of 0 is even, every part 0', () => {
    expect(netParts({ ...B, returnPct: 0 })).toEqual({ netCents: 0, interestSavedCents: 0, taxNowCents: 0, growthGivenCents: 0, laterAvoidedCents: 0, freedGrowthCents: 0, coveredCents: 120_000, debtCents: 120_000 })
  })
  it('C: a taxable investment is taxed on the growth only', () => {
    const r = netParts(C)
    expect(r.netCents).toBe(16_000)
    expect(r.laterAvoidedCents).toBe(2_000)
    expect(r.growthGivenCents).toBe(10_000)
    expect(r.interestSavedCents).toBe(24_000)
  })
  it('D: an asset that cannot cover the whole debt uses the whole balance and says how much it covers', () => {
    const r = netParts(D)
    expect(r.netCents).toBe(1_300)
    expect(r.coveredCents).toBe(65_000)
    expect(r.debtCents).toBe(100_000)
    expect(r.taxNowCents).toBe(35_000)
    expect(r.laterAvoidedCents).toBe(38_500)
  })
  it('the five parts add up to the net', () => {
    for (const inp of [A, { ...A, taxLaterPct: 30 }, L, B, { ...B, returnPct: 0 }, C, D]) {
      const r = netParts(inp)
      expect(r.interestSavedCents + r.freedGrowthCents - r.taxNowCents - r.growthGivenCents + r.laterAvoidedCents).toBe(r.netCents)
    }
  })
  it('runWhatIf carries the same net and the after-tax grown amount of both later parts', () => {
    const r = runWhatIf(A)
    expect(r.net).toEqual(netParts(A))
    expect(r.grownAfterTaxCents).toBe(1_100_000) // 1,538,461 x 1.1 = 1,692,307.1; x 0.65 = 1,099,999.6
    expect(runWhatIf(C).grownAfterTaxCents).toBe(108_000) // 110,000 less 20% of the 10,000 growth
  })
  it('refuses a negative penalty later, and tax plus penalty later over 100%', () => {
    expect(validateInput({ ...A, penaltyLaterPct: -1 })).toMatch(/negative/)
    expect(validateInput({ ...A, taxLaterPct: 95, penaltyLaterPct: 10 })).toMatch(/later cannot add up to more than 100%/)
    expect(() => netParts({ ...A, penaltyLaterPct: -1 })).toThrow(/negative/)
  })
  it('without the new fields a path is valued as before (penalty later 0, all)', () => {
    const old = base({ returnPct: 10, taxLaterPct: 25 })
    expect(runWhatIf(old)).toEqual(runWhatIf({ ...old, penaltyLaterPct: 0, laterBase: 'all' }))
  })
  it('a taxable investment that falls gets no gains-tax credit later (the later gains tax is clamped at 0)', () => {
    const r = netParts({ ...C, returnPct: -10 })
    expect(r.laterAvoidedCents).toBe(0)
    expect(r.growthGivenCents).toBeLessThan(0)
    expect(runWhatIf({ ...C, returnPct: -10 }).grownAfterTaxCents).toBe(90_000) // 100,000 less 10%: no tax credit on the loss
    expect(r.interestSavedCents - r.taxNowCents - r.growthGivenCents + r.laterAvoidedCents + r.freedGrowthCents).toBe(r.netCents)
  })
})
