import { describe, expect, it } from 'vitest'
import type { DebtType } from './debtType'
import { debtAprChoice, debtInterestSummary, type InterestDebt, monthlyInterestCents, monthlyPaymentCents, monthsToPayoff, payoffMonth, totalOwed, yearlyInterestCents } from './loanMath'

describe('monthsToPayoff', () => {
  it('amortises with interest (rounded up)', () => {
    // $10,000 at 12% (1%/mo), $500/mo: n = 22.4 -> 23
    expect(monthsToPayoff(1_000_000, 1200, 50_000)).toEqual({ kind: 'payoff', months: 23 })
  })
  it('APR 0 is balance / payment', () => {
    expect(monthsToPayoff(100_000, 0, 30_000)).toEqual({ kind: 'payoff', months: 4 })
    expect(monthsToPayoff(90_000, 0, 30_000)).toEqual({ kind: 'payoff', months: 3 })
  })
  it('null APR is rate unknown', () => {
    expect(monthsToPayoff(100_000, null, 30_000)).toEqual({ kind: 'rate_unknown', months: 4 })
  })
  it('payment equal to the interest never pays off', () => {
    expect(monthsToPayoff(1_000_000, 1200, 10_000)).toEqual({ kind: 'not_paid_off' })
  })
  it('tiny payment below interest never pays off', () => {
    expect(monthsToPayoff(1_000_000, 1200, 1)).toEqual({ kind: 'not_paid_off' })
  })
  it('payment one cent over interest is huge but finite', () => {
    const r = monthsToPayoff(1_000_000, 1200, 10_001)
    expect(r.kind).toBe('payoff')
    if (r.kind === 'payoff') expect(r.months).toBeGreaterThan(900)
  })
  it('huge balance stays finite', () => {
    const r = monthsToPayoff(100_000_000_000_00, 600, 1_000_000_000_00)
    expect(r.kind).toBe('payoff')
    if (r.kind === 'payoff') expect(Number.isFinite(r.months)).toBe(true)
  })
  it('zero or negative balance is paid off', () => {
    expect(monthsToPayoff(0, 500, 100)).toEqual({ kind: 'paid_off', months: 0 })
    expect(monthsToPayoff(-5, null, null)).toEqual({ kind: 'paid_off', months: 0 })
  })
  it('missing or non-positive payment / null balance', () => {
    expect(monthsToPayoff(1000, 500, null)).toEqual({ kind: 'no_payment' })
    expect(monthsToPayoff(1000, 500, 0)).toEqual({ kind: 'no_payment' })
    expect(monthsToPayoff(1000, 500, -1)).toEqual({ kind: 'no_payment' })
    expect(monthsToPayoff(null, 500, 100)).toEqual({ kind: 'no_payment' })
  })
  it('a payment covering the balance is one month', () => {
    expect(monthsToPayoff(1000, 500, 5000)).toEqual({ kind: 'payoff', months: 1 })
  })
})

describe('payoffMonth', () => {
  it('lands in the month-year', () => {
    expect(payoffMonth('2026-11-22', 0)).toBe('Nov 2026')
    expect(payoffMonth('2026-11-22', 2)).toBe('Jan 2027')
    expect(payoffMonth('2026-01-31', 25)).toBe('Feb 2028')
  })
  it('bad date is null', () => {
    expect(payoffMonth('nope', 3)).toBeNull()
    expect(payoffMonth('2026-13-01', 3)).toBeNull()
  })
})

describe('monthlyInterestCents', () => {
  it('estimates B x r', () => {
    expect(monthlyInterestCents(1_000_000, 1200)).toBe(10_000)
    expect(monthlyInterestCents(1_000_000, 0)).toBe(0)
  })
  it('null inputs and zero balance', () => {
    expect(monthlyInterestCents(null, 1200)).toBeNull()
    expect(monthlyInterestCents(1000, null)).toBeNull()
    expect(monthlyInterestCents(0, 1200)).toBe(0)
  })
})

describe('monthlyPaymentCents', () => {
  it('normalises scheduled payments', () => {
    expect(monthlyPaymentCents({ paymentCents: 120_000, every: 'monthly' })).toEqual({ cents: 120_000, source: 'scheduled' })
    expect(monthlyPaymentCents({ paymentCents: 60_000, every: 'semimonthly' })).toEqual({ cents: 120_000, source: 'scheduled' })
    expect(monthlyPaymentCents({ paymentCents: 60_000, every: 'biweekly' })).toEqual({ cents: 130_000, source: 'scheduled' })
    expect(monthlyPaymentCents({ paymentCents: 50_000, every: null })).toEqual({ cents: 50_000, source: 'scheduled' })
  })
  it('falls back to the average of the last 3 months', () => {
    expect(monthlyPaymentCents(null, [30_000, 60_000, 90_000])).toEqual({ cents: 60_000, source: 'from payments' })
    expect(monthlyPaymentCents({ paymentCents: null, every: 'monthly' }, [10_000, 20_000, 0, 999_999])).toEqual({ cents: 10_000, source: 'from payments' })
  })
  it('null when nothing is known', () => {
    expect(monthlyPaymentCents(null)).toBeNull()
    expect(monthlyPaymentCents({ paymentCents: 0, every: 'monthly' }, [0, 0, 0])).toBeNull()
  })
})

describe('totalOwed', () => {
  it('excludes cosigned and counts missing', () => {
    expect(totalOwed([
      { balanceCents: 100_000, cosigned: false },
      { balanceCents: 50_000, cosigned: true },
      { balanceCents: null, cosigned: false },
      { balanceCents: 25_000, cosigned: false },
    ])).toEqual({ totalCents: 125_000, cosignedCents: 50_000, missingCount: 1 })
  })
  it('empty', () => {
    expect(totalOwed([])).toEqual({ totalCents: 0, cosignedCents: 0, missingCount: 0 })
  })
})

describe('yearlyInterestCents', () => {
  it('is twelve of the rounded monthly figure', () => {
    // $1,000.00 at 19.99%: 100000 x 1999 / 120000 = 1665.83 -> 1666 a month, 19992 a year
    expect(monthlyInterestCents(100_000, 1999)).toBe(1666)
    expect(yearlyInterestCents(100_000, 1999)).toBe(19_992)
    // $2,500.00 at 6.5%: 250000 x 650 / 120000 = 1354.1666 -> 1354 a month, 16248 a year
    expect(yearlyInterestCents(250_000, 650)).toBe(16_248)
  })
  it('is null with no rate or no balance, 0 at a 0% rate', () => {
    expect(yearlyInterestCents(100_000, null)).toBeNull()
    expect(yearlyInterestCents(null, 1999)).toBeNull()
    expect(yearlyInterestCents(100_000, 0)).toBe(0)
    expect(yearlyInterestCents(-500, 1999)).toBe(0)
  })
})

const D = (accountId: string, debtType: DebtType, balanceCents: number | null, aprBp: number | null, extra: Partial<InterestDebt> = {}): InterestDebt =>
  ({ accountId, debtType, label: `Debt ${accountId}`, last4: null, balanceCents, aprBp, ...extra })

describe('debtInterestSummary', () => {
  it('sums rated own debts per type, counts the unrated, and leaves cosigned out of everything', () => {
    const r = debtInterestSummary([
      D('a', 'card', 100_000, 1999), D('b', 'card', 50_000, 2400), D('c', 'loan', 200_000, null),
      D('d', 'loan', 90_000, 500, { cosigned: true }), D('e', 'loan', 300_000, 0),
    ])
    expect(r.yearlyCents).toBe(19_992 + 12_000 + 0)
    expect(r.withoutRate).toBe(1)
    expect(r.byKind.map((b) => [b.kind, b.cents])).toEqual([['card', 31_992], ['loan', 0]])
  })

  it('two mortgages are one bar with two parts (biggest first) that sum to the bar; a name carries the last 4', () => {
    const r = debtInterestSummary([
      D('m1', 'mortgage', 100_000, 1200, { label: 'Home loan', last4: '0006' }),
      D('m2', 'mortgage', 400_000, 1200, { label: 'Cabin loan' }),
      D('c1', 'card', 10_000, 1000),
    ])
    const m = r.byKind.find((b) => b.kind === 'mortgage')!
    expect(m.parts).toEqual([{ accountId: 'm2', name: 'Cabin loan', cents: 48_000 }, { accountId: 'm1', name: 'Home loan ••0006', cents: 12_000 }])
    expect(m.parts.reduce((n, p) => n + p.cents, 0)).toBe(m.cents)
    expect(r.byKind[0]!.kind).toBe('mortgage')
  })

  it('a rateless debt adds to withoutRate and to no part', () => {
    const r = debtInterestSummary([D('x', 'auto', 500_000, null), D('y', 'auto', 100_000, 600)])
    expect(r.withoutRate).toBe(1)
    expect(r.byKind).toEqual([{ kind: 'auto', cents: 6000, parts: [{ accountId: 'y', name: 'Debt y', cents: 6000 }] }])
  })

  it('counts a rated debt with no balance among those left out, never as $0', () => {
    const r = debtInterestSummary([D('a', 'card', null, 1999), D('b', 'card', 100_000, 1999)])
    expect(r.withoutRate).toBe(1)
    expect(r.yearlyCents).toBe(19_992)
  })
})

describe('debtAprChoice', () => {
  it('the newest candidate that has a rate wins: a newer rateless bank row does not hide the statement rate', () => {
    const r = debtAprChoice([{ asOf: '2026-10-31', source: 'statement', aprBp: 650 }, { asOf: '2026-11-30', source: 'bank', aprBp: null }], 999)
    expect(r).toEqual({ aprBp: 650, source: 'statement' })
  })
  it('the account rate is used only when no candidate has a rate', () => {
    expect(debtAprChoice([{ asOf: '2026-11-30', source: 'bank', aprBp: null }], 999)).toEqual({ aprBp: 999, source: 'account' })
    expect(debtAprChoice([], null)).toEqual({ aprBp: null, source: null })
  })
  it('a tie on the date goes to the statement; a newer rated typed balance wins over an older statement', () => {
    expect(debtAprChoice([{ asOf: '2026-11-30', source: 'manual', aprBp: 700 }, { asOf: '2026-11-30', source: 'statement', aprBp: 650 }], null)).toEqual({ aprBp: 650, source: 'statement' })
    expect(debtAprChoice([{ asOf: '2026-10-31', source: 'statement', aprBp: 650 }, { asOf: '2026-11-30', source: 'manual', aprBp: 700 }], null)).toEqual({ aprBp: 700, source: 'typed' })
  })
})
