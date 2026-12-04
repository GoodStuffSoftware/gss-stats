import { describe, expect, it } from 'vitest'
import {
  AUTO_APPLY_DEFAULT, AUTO_MIN_SCORE, SHOW_MIN_SCORE, PAIR_GAP_DAYS, candidateWindow, chargedCents, dominantHint, hintShare, isStale, matchReceipt, matchReceipts,
  normalizeDate, toCents, type MatchBankRow, type MatchReceipt,
} from './receiptMatch'

// Made-up merchants and amounts only.
function rcpt(over: Partial<MatchReceipt> = {}): MatchReceipt {
  return {
    id: 'r1', kind: 'purchase', merchant: 'Acme Widgets', paymentVia: 'card', cardLast4: null, orderRef: null,
    emailDate: '2026-03-10', receiptDate: '2026-03-10', relatedDate: null, totalCents: 2599, charges: [], items: [], ...over,
  }
}
function row(over: Partial<MatchBankRow> = {}): MatchBankRow {
  return {
    id: 't1', accountId: 'a1', accountLast4: '1111', postedDate: '2026-03-12', amountCents: -2599, kind: 'spend',
    merchantKey: 'acme-widgets', merchantName: 'ACME WIDGETS 0042', categoryId: null, updatedAt: '2026-03-12T00:00:00.000Z',
    personEdited: false, ...over,
  }
}
const ids = (r: ReturnType<typeof matchReceipt>) => r.proposals.flatMap((p) => p.parts.map((x) => x.txnId))

describe('constants', () => {
  it('auto-apply is off by default and the threshold is 90', () => {
    expect(AUTO_APPLY_DEFAULT).toBe(false)
    expect(AUTO_MIN_SCORE).toBe(90)
  })
})

describe('exact match and score', () => {
  it('matches the exact amount and scores 95 with family and a unique candidate', () => {
    const res = matchReceipt(rcpt(), [row()])
    expect(res.status).toBe('suggested')
    expect(res.winner?.parts[0].txnId).toBe('t1')
    expect(res.winner?.rule).toBe('exact')
    expect(res.winner?.score).toBe(95) // 50 + 20 + 15 + 10
  })
  it('adds 5 for card_last4 equal to the account last4', () => {
    expect(matchReceipt(rcpt({ cardLast4: '1111' }), [row()]).winner?.score).toBe(100)
    expect(matchReceipt(rcpt({ cardLast4: '2222' }), [row()]).winner?.score).toBe(95)
  })
  it('a near amount (one cent off) is never an exact match: at most a suggest-only near proposal', () => {
    for (const amountCents of [-2600, -2598]) {
      const res = matchReceipt(rcpt(), [row({ amountCents })], { autoApply: true })
      expect(res.proposals.map((p) => p.rule)).toEqual(['near'])
      expect(res.proposals[0].autoEligible).toBe(false)
      expect(res.winner).toBeNull()
    }
  })
  it('without a family match the score is 80 and still shown', () => {
    const res = matchReceipt(rcpt(), [row({ merchantKey: 'zzz-other', merchantName: 'ZZZ OTHER' })])
    expect(res.winner?.score).toBe(80)
  })
  it('a receipt using the stated single charge matches that charge, not the total', () => {
    const r = rcpt({ totalCents: 3000, charges: [{ amountCents: 2599, last4: null }] })
    expect(chargedCents(r)).toBe(2599)
    expect(matchReceipt(r, [row()]).winner?.parts[0].txnId).toBe('t1')
  })
  it('ignores rows of the wrong direction or kind', () => {
    expect(matchReceipt(rcpt(), [row({ amountCents: 2599 })]).status).toBe('unmatched')
    expect(matchReceipt(rcpt(), [row({ kind: 'card_payment' })]).status).toBe('unmatched')
  })
  it('skips rows already taken', () => {
    expect(matchReceipt(rcpt(), [row()], {}, { takenTxnIds: ['t1'] }).status).toBe('unmatched')
  })
  it('no total means no_total and no match', () => {
    expect(matchReceipt(rcpt({ totalCents: null }), [row()]).status).toBe('no_total')
    expect(matchReceipt(rcpt({ totalCents: 0 }), [row({ amountCents: 0 })]).status).toBe('no_total')
  })
})

describe('date window (purchase -3/+10)', () => {
  const at = (d: string) => matchReceipt(rcpt(), [row({ postedDate: d })]).status
  it('includes both edges', () => {
    expect(at('2026-03-07')).toBe('suggested') // -3
    expect(at('2026-03-20')).toBe('suggested') // +10
  })
  it('excludes one day outside each edge', () => {
    expect(at('2026-03-06')).toBe('unmatched') // -4
    expect(at('2026-03-21')).toBe('unmatched') // +11
  })
  it('date points: 0-5 days +20, 6-10 days +10', () => {
    const score = (d: string) => matchReceipt(rcpt(), [row({ postedDate: d })]).winner?.score
    expect(score('2026-03-15')).toBe(95) // +5
    expect(score('2026-03-16')).toBe(85) // +6
    expect(score('2026-03-20')).toBe(85) // +10
    expect(score('2026-03-07')).toBe(95) // -3
  })
  it('uses email_date when receipt_date is missing', () => {
    const r = rcpt({ receiptDate: null, emailDate: '2026-03-10' })
    expect(matchReceipt(r, [row({ postedDate: '2026-03-20' })]).status).toBe('suggested')
    expect(matchReceipt(r, [row({ postedDate: '2026-03-21' })]).status).toBe('unmatched')
  })
  it('window arithmetic crosses month, year and DST boundaries without drift', () => {
    const r = rcpt({ receiptDate: '2026-12-25', emailDate: '2026-12-25' })
    expect(matchReceipt(r, [row({ postedDate: '2027-01-04' })]).status).toBe('suggested') // +10
    expect(matchReceipt(r, [row({ postedDate: '2027-01-05' })]).status).toBe('unmatched') // +11
    const dst = rcpt({ receiptDate: '2026-03-05', emailDate: '2026-03-05' }) // US spring-forward 2026-03-08
    expect(matchReceipt(dst, [row({ postedDate: '2026-03-15' })]).status).toBe('suggested')
    expect(matchReceipt(dst, [row({ postedDate: '2026-03-16' })]).status).toBe('unmatched')
  })
  it('candidateWindow reports the inclusive bounds', () => {
    expect(candidateWindow({ kind: 'purchase', emailDate: '2026-03-10', receiptDate: null })).toEqual({ from: '2026-03-07', to: '2026-03-20' })
    expect(candidateWindow({ kind: 'refund', emailDate: '2026-03-10', receiptDate: null })).toEqual({ from: '2026-03-07', to: '2026-03-31' })
    expect(candidateWindow({ kind: 'purchase', emailDate: 'nope', receiptDate: null })).toBeNull()
  })
})

describe('timezone and date-only inputs', () => {
  it('normalizeDate keeps the written calendar date and does not convert zones', () => {
    expect(normalizeDate('2026-03-10')).toBe('2026-03-10')
    expect(normalizeDate('2026-03-10T23:30:00-08:00')).toBe('2026-03-10')
    expect(normalizeDate('2026-03-10T00:15:00+09:00')).toBe('2026-03-10')
    expect(normalizeDate('2026-03-10T23:59:59Z')).toBe('2026-03-10')
    expect(normalizeDate('2026-03-10 08:00')).toBe('2026-03-10')
  })
  it('rejects impossible or malformed dates', () => {
    expect(normalizeDate('2026-02-30')).toBeNull()
    expect(normalizeDate('03/10/2026')).toBeNull()
    expect(normalizeDate('')).toBeNull()
    expect(normalizeDate(null)).toBeNull()
    expect(normalizeDate(20260310)).toBeNull()
  })
  it('date-time receipt and bank inputs behave like date-only ones', () => {
    const r = rcpt({ receiptDate: '2026-03-10T23:30:00-08:00' })
    expect(matchReceipt(r, [row({ postedDate: '2026-03-20T00:00:00Z' })]).status).toBe('suggested')
    expect(matchReceipt(r, [row({ postedDate: '2026-03-21T00:00:00Z' })]).status).toBe('unmatched')
  })
  it('an unreadable receipt date gives unmatched, not a throw', () => {
    expect(matchReceipt(rcpt({ receiptDate: 'garbage', emailDate: 'garbage' }), [row()]).status).toBe('unmatched')
  })
})

describe('cents rounding', () => {
  it('toCents rounds float noise and refuses fractions of a cent', () => {
    expect(toCents(19.99 * 100)).toBe(1999)
    expect(toCents(1998.9999999999998)).toBe(1999)
    expect(toCents(1999.5)).toBeNull()
    expect(toCents(NaN)).toBeNull()
    expect(toCents('5')).toBeNull()
  })
  it('matches an amount carrying float noise exactly', () => {
    const r = rcpt({ totalCents: 19.99 * 100 })
    expect(matchReceipt(r, [row({ amountCents: -1999 })]).status).toBe('suggested')
  })
  it('a half-cent total never matches', () => {
    expect(matchReceipt(rcpt({ totalCents: 2599.5 }), [row({ amountCents: -2600 })]).status).toBe('no_total')
  })
})

describe('ties and ambiguity', () => {
  it('two equal rows: both suggested (60 plus a quarter of the extra evidence), no single winner, never auto', () => {
    const res = matchReceipt(rcpt(), [row({ id: 't1' }), row({ id: 't2', postedDate: '2026-03-13' })], { autoApply: true })
    expect(res.status).toBe('suggested')
    expect(res.winner).toBeNull()
    expect(res.proposals.map((p) => p.score)).toEqual([69, 69]) // base 85 (50 + 20 + 15): 60 + round(35 / 4)
    expect(res.proposals.every((p) => !p.unique && !p.autoEligible)).toBe(true)
  })
  it('a tie with a card_last4 hit scores higher', () => {
    const res = matchReceipt(rcpt({ cardLast4: '1111' }), [row({ id: 't1' }), row({ id: 't2' })])
    expect(res.proposals.map((p) => p.score)).toEqual([70, 70]) // base 90: 60 + round(40 / 4)
    expect(res.winner).toBeNull()
  })
  it('two receipts competing for one row weaken each other and neither wins', () => {
    const out = matchReceipts([rcpt({ id: 'r1' }), rcpt({ id: 'r2' })], [row()])
    for (const o of out) {
      expect(o.winner).toBeNull()
      expect(o.proposals[0].unique).toBe(false)
      expect(o.proposals[0].score).toBe(69)
    }
  })
  it('ties rank by evidence, not by hash: the family + card + same-day row lists first', () => {
    const strong = row({ id: 'z-strong', postedDate: '2026-03-10', amountCents: -1299 })
    const weak = row({ id: 'a-weak', postedDate: '2026-03-13', amountCents: -1299, merchantKey: 'zzz-other', merchantName: 'ZZZ OTHER' })
    const r = rcpt({ totalCents: 1299, cardLast4: '1111' })
    for (const rows of [[strong, weak], [weak, strong]]) {
      const res = matchReceipt(r, rows)
      expect(ids(res)).toEqual(['z-strong', 'a-weak'])
      expect(res.proposals.map((p) => p.score)).toEqual([70, 66]) // 60 + round(40 / 4); the weak row (3 days out, dateNear) scores 66. It is under PAIR_GAP_DAYS from the strong row, so it still competes
      expect(res.winner).toBeNull()
    }
  })
  it('equal scores order by bank row id, whatever the input order', () => {
    const a = row({ id: 'a1' })
    const b = row({ id: 'b1' })
    expect(ids(matchReceipt(rcpt(), [b, a]))).toEqual(['a1', 'b1'])
    expect(ids(matchReceipt(rcpt(), [a, b]))).toEqual(['a1', 'b1'])
  })
  it('different amounts do not compete', () => {
    const out = matchReceipts([rcpt({ id: 'r1' }), rcpt({ id: 'r2', totalCents: 4000 })], [row(), row({ id: 't2', amountCents: -4000 })])
    expect(out[0].winner?.parts[0].txnId).toBe('t1')
    expect(out[1].winner?.parts[0].txnId).toBe('t2')
  })
})

describe('proposed category on a person-edited row', () => {
  it('proposes nothing for a row a person edited', () => {
    const items = [{ description: 'Gas', amountCents: 2599, quantity: 1, categoryHint: 'fuel' }]
    expect(matchReceipt(rcpt({ items }), [row({ personEdited: true })]).winner?.proposedCategoryId).toBeNull()
    expect(matchReceipt(rcpt({ items }), [row()]).winner?.proposedCategoryId).toBe('fuel')
  })
  it('split_charges proposes no category when any one of its rows was person-edited (not only the first)', () => {
    const items = [{ description: 'Gas', amountCents: 5000, quantity: 1, categoryHint: 'fuel' }]
    const r = rcpt({ totalCents: 5000, items, charges: [{ amountCents: 3000, last4: null }, { amountCents: 2000, last4: null }] })
    const a = row({ id: 's1', amountCents: -3000 })
    const b = row({ id: 's2', amountCents: -2000, postedDate: '2026-03-14' })
    expect(matchReceipt(r, [a, b]).proposals[0].proposedCategoryId).toBe('fuel')
    expect(matchReceipt(r, [a, { ...b, personEdited: true }]).proposals[0].proposedCategoryId).toBeNull()
    expect(matchReceipt(r, [{ ...a, personEdited: true }, b]).proposals[0].proposedCategoryId).toBeNull()
  })
})

describe('currency', () => {
  it('a receipt in another currency never matches an equal-cents USD row', () => {
    const res = matchReceipt(rcpt({ currency: 'EUR' }), [row()], { autoApply: true })
    expect(res.status).toBe('unmatched')
    expect(res.proposals).toEqual([])
    expect(res.winner).toBeNull()
  })
  it('a foreign receipt takes no split_charges or decline proposals either', () => {
    const rows = [row({ id: 's1', amountCents: -3000 }), row({ id: 's2', amountCents: -2000 })]
    expect(matchReceipt(rcpt({ totalCents: 5000, currency: 'EUR' }), rows).status).toBe('unmatched')
    expect(matchReceipt(rcpt({ kind: 'decline', relatedDate: '2026-03-08', currency: 'GBP' }), [row({ postedDate: '2026-03-12' })]).status).toBe('unmatched')
  })
  it('a foreign receipt does not compete with, or join a split of, a USD receipt', () => {
    const out = matchReceipts([rcpt({ id: 'usd' }), rcpt({ id: 'eur', currency: 'EUR' })], [row()])
    expect(out[0].winner?.parts[0].txnId).toBe('t1')
    expect(out[1].status).toBe('unmatched')
    const a = rcpt({ id: 'ra', orderRef: 'ORD-9', totalCents: 1200 })
    const b = rcpt({ id: 'rb', orderRef: 'ORD-9', totalCents: 800, currency: 'EUR' })
    expect(matchReceipts([a, b], [row({ id: 'one', amountCents: -2000 })]).map((o) => o.status)).toEqual(['unmatched', 'unmatched'])
  })
  it('null, lower-case or matching currency is the budget currency; the budget currency is an option', () => {
    expect(matchReceipt(rcpt({ currency: null }), [row()]).status).toBe('suggested')
    expect(matchReceipt(rcpt({ currency: 'usd' }), [row()]).status).toBe('suggested')
    expect(matchReceipt(rcpt({ currency: 'EUR' }), [row()], { currency: 'EUR' }).status).toBe('suggested')
    expect(matchReceipt(rcpt({ currency: 'USD' }), [row()], { currency: 'EUR' }).status).toBe('unmatched')
  })
})

describe('repeat emails for one order', () => {
  it('two same-amount receipts of one order are never summed as split_receipts', () => {
    const a = rcpt({ id: 'ra', orderRef: 'ORD-5', totalCents: 5000 })
    const b = rcpt({ id: 'rb', orderRef: 'ORD-5', totalCents: 5000, emailDate: '2026-03-11', receiptDate: '2026-03-11' })
    const out = matchReceipts([a, b], [row({ id: 'big', amountCents: -10000 })])
    expect(out.map((o) => o.status)).toEqual(['unmatched', 'unmatched'])
  })
  it('both repeats still compete for the real row: no winner for either', () => {
    const a = rcpt({ id: 'ra', orderRef: 'ORD-5', totalCents: 5000 })
    const b = rcpt({ id: 'rb', orderRef: 'ORD-5', totalCents: 5000 })
    const out = matchReceipts([a, b], [row({ amountCents: -5000 })])
    expect(out.every((o) => o.winner === null && o.status === 'suggested')).toBe(true)
  })
  it('a repeat of an applied receipt (same order_ref and amount) gets no proposal and no winner, even on a lone same-amount row', () => {
    const repeat = rcpt({ id: 'rep', orderRef: 'ORD-5', totalCents: 5000 })
    const reorder = row({ id: 'again', amountCents: -5000, postedDate: '2026-03-14' })
    const res = matchReceipt(repeat, [reorder], { autoApply: true }, { appliedSiblings: [{ orderRef: 'ORD-5', amountCents: 5000, refund: false }] })
    expect(res.status).toBe('unmatched')
    expect(res.winner).toBeNull()
    expect(res.proposals).toEqual([])
  })
  it('a different amount or order_ref is not a repeat', () => {
    const r = rcpt({ id: 'r', orderRef: 'ORD-5', totalCents: 5000 })
    const rows = [row({ amountCents: -5000 })]
    expect(matchReceipt(r, rows, {}, { appliedSiblings: [{ orderRef: 'ORD-5', amountCents: 4000, refund: false }] }).status).toBe('suggested')
    expect(matchReceipt(r, rows, {}, { appliedSiblings: [{ orderRef: 'ORD-6', amountCents: 5000, refund: false }] }).status).toBe('suggested')
  })
  it('a full refund of an applied purchase (same order_ref and amount) still matches its refund row', () => {
    const refund = rcpt({ id: 'rf', kind: 'refund', orderRef: 'ORD-1', totalCents: 2599 })
    const credit = row({ id: 'c1', kind: 'refund', amountCents: 2599 })
    const res = matchReceipt(refund, [credit], {}, { appliedSiblings: [{ orderRef: 'ORD-1', amountCents: 2599, refund: false, baseDate: '2026-03-01' }] })
    expect(res.status).toBe('suggested')
    expect(res.winner?.rule).toBe('refund')
    expect(res.winner?.parts[0].txnId).toBe('c1')
  })
  it('a repeat of an applied refund stays unmatched, and a purchase is not a repeat of an applied refund', () => {
    const credit = row({ id: 'c1', kind: 'refund', amountCents: 2599 })
    const refund = rcpt({ id: 'rf', kind: 'refund', orderRef: 'ORD-1', totalCents: 2599 })
    const res = matchReceipt(refund, [credit], {}, { appliedSiblings: [{ orderRef: 'ORD-1', amountCents: 2599, refund: true, baseDate: '2026-03-10' }] })
    expect(res.status).toBe('unmatched')
    expect(res.winner).toBeNull()
    const purchase = rcpt({ id: 'p', orderRef: 'ORD-1', totalCents: 2599 })
    expect(matchReceipt(purchase, [row()], {}, { appliedSiblings: [{ orderRef: 'ORD-1', amountCents: 2599, refund: true, baseDate: '2026-03-10' }] }).status).toBe('suggested')
  })
  it('the same order_ref a month after the applied receipt is a new receipt, not a repeat', () => {
    const r = rcpt({ id: 'r', orderRef: 'MEMBER-9', totalCents: 5000, emailDate: '2026-03-10', receiptDate: '2026-03-10' })
    const rows = [row({ amountCents: -5000 })]
    const at = (baseDate: string) => ({ appliedSiblings: [{ orderRef: 'MEMBER-9', amountCents: 5000, refund: false, baseDate }] })
    expect(matchReceipt(r, rows, {}, at('2026-02-08')).winner?.parts[0].txnId).toBe('t1')
    expect(matchReceipt(r, rows, {}, at('2026-03-08')).status).toBe('unmatched')
  })
  it('without an order_ref, the same sender and amount within 3 days of an applied receipt is a repeat', () => {
    const twin = rcpt({ id: 'tw', orderRef: null, senderDomain: 'shop.example.com', totalCents: 5000, emailDate: '2026-03-11', receiptDate: null })
    const reorder = row({ id: 'later', amountCents: -5000, postedDate: '2026-03-14' })
    const sib = (baseDate: string, senderDomain = 'shop.example.com') => ({ appliedSiblings: [{ orderRef: null, amountCents: 5000, refund: false, baseDate, senderDomain }] })
    const res = matchReceipt(twin, [reorder], {}, sib('2026-03-10'))
    expect(res.status).toBe('unmatched')
    expect(res.winner).toBeNull()
    // a week apart, another sender, or no sender on the receipt: not a repeat
    expect(matchReceipt(twin, [reorder], {}, sib('2026-03-04')).winner?.parts[0].txnId).toBe('later')
    expect(matchReceipt(twin, [reorder], {}, sib('2026-03-10', 'other.example.com')).winner?.parts[0].txnId).toBe('later')
    expect(matchReceipt({ ...twin, senderDomain: null }, [reorder], {}, sib('2026-03-10')).winner?.parts[0].txnId).toBe('later')
  })
  it('a repeat does not weaken another open receipt competing for the same row', () => {
    const repeat = rcpt({ id: 'rep', orderRef: 'ORD-5', totalCents: 5000 })
    const other = rcpt({ id: 'oth', orderRef: null, totalCents: 5000 })
    const out = matchReceipts([repeat, other], [row({ amountCents: -5000 })], {}, { appliedSiblings: [{ orderRef: 'ORD-5', amountCents: 5000, refund: false }] })
    expect(out[0].status).toBe('unmatched')
    expect(out[1].winner?.parts[0].txnId).toBe('t1')
  })
})

describe('auto-apply gating', () => {
  const r = rcpt({ cardLast4: '1111' }) // 100
  it('is never eligible by default', () => {
    expect(matchReceipt(r, [row()]).winner?.autoEligible).toBe(false)
  })
  it('is eligible only with autoApply on, exact rule, unique, score >= 90, row not person-edited', () => {
    expect(matchReceipt(r, [row()], { autoApply: true }).winner?.autoEligible).toBe(true)
    expect(matchReceipt(r, [row({ personEdited: true })], { autoApply: true }).winner?.autoEligible).toBe(false)
    // 80 without a family match: suggested but below 90
    const low = matchReceipt(rcpt(), [row({ merchantKey: 'zzz', merchantName: 'ZZZ' })], { autoApply: true })
    expect(low.winner?.score).toBe(80)
    expect(low.winner?.autoEligible).toBe(false)
  })
  it('a lowered threshold is honored', () => {
    const low = matchReceipt(rcpt(), [row({ merchantKey: 'zzz', merchantName: 'ZZZ' })], { autoApply: true, autoMinScore: 80 })
    expect(low.winner?.autoEligible).toBe(true)
  })
})

describe('refunds', () => {
  const refund = (over: Partial<MatchReceipt> = {}) => rcpt({ id: 'rf', kind: 'refund', ...over })
  const credit = (over: Partial<MatchBankRow> = {}) => row({ id: 'c1', kind: 'refund', amountCents: 2599, ...over })
  it('matches a refund row of the same absolute amount', () => {
    const res = matchReceipt(refund(), [credit()])
    expect(res.winner?.rule).toBe('refund')
    expect(res.winner?.parts[0].txnId).toBe('c1')
  })
  it('window is -3 to +21', () => {
    expect(matchReceipt(refund(), [credit({ postedDate: '2026-03-31' })]).status).toBe('suggested') // +21
    expect(matchReceipt(refund(), [credit({ postedDate: '2026-04-01' })]).status).toBe('unmatched') // +22
    expect(matchReceipt(refund(), [credit({ postedDate: '2026-03-07' })]).status).toBe('suggested') // -3
    expect(matchReceipt(refund(), [credit({ postedDate: '2026-03-06' })]).status).toBe('unmatched') // -4
  })
  it('a day 11-21 out adds no date points', () => {
    expect(matchReceipt(refund(), [credit({ postedDate: '2026-03-25' })]).winner?.score).toBe(75) // 50 + 0 + 15 + 10
  })
  it('does not match a spend row, and a purchase does not match a refund row', () => {
    expect(matchReceipt(refund(), [row()]).status).toBe('unmatched')
    expect(matchReceipt(rcpt(), [credit()]).status).toBe('unmatched')
  })
  it('takes its category from the original receipt with the same order_ref', () => {
    const orig = rcpt({ id: 'r0', orderRef: 'ORD-1', items: [{ description: 'x', amountCents: 2599, categoryHint: 'home' }] })
    const rf = refund({ orderRef: 'ORD-1' })
    const out = matchReceipts([orig, rf], [credit()])
    expect(out[1].winner?.proposedCategoryId).toBe('home')
  })
})

describe('proposed category', () => {
  const items = [
    { description: 'a', amountCents: 2000, categoryHint: 'home', quantity: 1 },
    { description: 'b', amountCents: 599, categoryHint: 'fun', quantity: 1 },
  ]
  it('uses the dominant hint when the row category is null or broad', () => {
    expect(matchReceipt(rcpt({ items }), [row()]).winner?.proposedCategoryId).toBe('home')
    expect(matchReceipt(rcpt({ items }), [row({ categoryId: 'shopping' })]).winner?.proposedCategoryId).toBe('home')
    expect(matchReceipt(rcpt({ items }), [row({ categoryId: 'other' })]).winner?.proposedCategoryId).toBe('home')
  })
  it('leaves a specific category alone', () => {
    expect(matchReceipt(rcpt({ items }), [row({ categoryId: 'groceries' })]).winner?.proposedCategoryId).toBeNull()
  })
  it('a tied hint proposes nothing', () => {
    expect(dominantHint([{ description: 'a', amountCents: 100, categoryHint: 'x' }, { description: 'b', amountCents: 100, categoryHint: 'y' }])).toBeNull()
    expect(dominantHint([])).toBeNull()
  })
})

describe('splits are suggest-only', () => {
  it('one order over two charges: 2 rows summing to the total', () => {
    const r = rcpt({ totalCents: 5000, charges: [{ amountCents: 3000, last4: null }, { amountCents: 2000, last4: null }] })
    const res = matchReceipt(r, [row({ id: 's1', amountCents: -3000 }), row({ id: 's2', amountCents: -2000, postedDate: '2026-03-14' })], { autoApply: true })
    expect(res.status).toBe('suggested')
    expect(res.winner).toBeNull()
    const p = res.proposals[0]
    expect(p.rule).toBe('split_charges')
    expect(p.split).toBe(true)
    expect(p.autoEligible).toBe(false)
    expect(p.parts.map((x) => x.txnId).sort()).toEqual(['s1', 's2'])
    expect(p.parts.map((x) => x.shareCents).sort()).toEqual([2000, 3000])
    expect(p.score).toBe(75) // 50 + 20 + 15 + 10 - 20
    expect(p.groupKey.length).toBeLessThanOrEqual(40)
  })
  it('three charges are found, and stated charges must equal the row amounts', () => {
    const rows = [
      row({ id: 's1', amountCents: -1000 }), row({ id: 's2', amountCents: -1500 }), row({ id: 's3', amountCents: -2500 }),
      row({ id: 's4', amountCents: -2000 }),
    ]
    const r = rcpt({ totalCents: 5000, charges: [{ amountCents: 1000, last4: null }, { amountCents: 1500, last4: null }, { amountCents: 2500, last4: null }] })
    const res = matchReceipt(r, rows)
    expect(res.proposals.map((p) => p.parts.map((x) => x.txnId).sort())).toEqual([['s1', 's2', 's3']])
  })
  it('requires the family to match', () => {
    const r = rcpt({ totalCents: 5000 })
    const rows = [row({ id: 's1', amountCents: -3000, merchantKey: 'zzz', merchantName: 'ZZZ' }), row({ id: 's2', amountCents: -2000, merchantKey: 'zzz', merchantName: 'ZZZ' })]
    expect(matchReceipt(r, rows).status).toBe('unmatched')
  })
  it('two possible subsets score lower and stay ambiguous', () => {
    const rows = [row({ id: 's1', amountCents: -3000 }), row({ id: 's2', amountCents: -2000 }), row({ id: 's3', amountCents: -2000 }), row({ id: 's4', amountCents: -3000 })]
    const res = matchReceipt(rcpt({ totalCents: 5000 }), rows)
    expect(res.proposals.length).toBe(4)
    expect(res.proposals.every((p) => p.score === 64 && !p.autoEligible)).toBe(true) // base 65 (45 + 20): 60 + round(15 / 4)
    expect(res.winner).toBeNull()
  })
  it('a single exact row beats trying a split', () => {
    const rows = [row({ id: 'whole', amountCents: -5000 }), row({ id: 's1', amountCents: -3000 }), row({ id: 's2', amountCents: -2000 })]
    const res = matchReceipt(rcpt({ totalCents: 5000 }), rows)
    expect(res.proposals.map((p) => p.rule)).toEqual(['exact'])
  })
  it('split search is bounded to 12 candidates (closest dates first)', () => {
    const noise = Array.from({ length: 12 }, (_, i) => row({ id: `n${String(i).padStart(2, '0')}`, amountCents: -(100 + i), postedDate: '2026-03-10' }))
    const far = [row({ id: 'f1', amountCents: -3000, postedDate: '2026-03-20' }), row({ id: 'f2', amountCents: -2000, postedDate: '2026-03-20' })]
    expect(matchReceipt(rcpt({ totalCents: 5000 }), [...noise, ...far]).status).toBe('unmatched')
  })
  it('several receipts of one order summing to one charge (split_receipts)', () => {
    const a = rcpt({ id: 'ra', orderRef: 'ORD-9', totalCents: 1200 })
    const b = rcpt({ id: 'rb', orderRef: 'ORD-9', totalCents: 800, emailDate: '2026-03-11', receiptDate: '2026-03-11' })
    const out = matchReceipts([a, b], [row({ id: 'one', amountCents: -2000 })], { autoApply: true })
    for (const o of out) {
      expect(o.winner).toBeNull()
      expect(o.proposals[0].rule).toBe('split_receipts')
      expect(o.proposals[0].autoEligible).toBe(false)
      expect(o.proposals[0].parts.map((p) => [p.receiptId, p.shareCents]).sort()).toEqual([['ra', 1200], ['rb', 800]])
    }
    expect(out[0].proposals[0].groupKey).toBe(out[1].proposals[0].groupKey)
  })
  it('receipts with different order_refs are not summed', () => {
    const a = rcpt({ id: 'ra', orderRef: 'ORD-1', totalCents: 1200 })
    const b = rcpt({ id: 'rb', orderRef: 'ORD-2', totalCents: 800 })
    expect(matchReceipts([a, b], [row({ id: 'one', amountCents: -2000 })]).map((o) => o.status)).toEqual(['unmatched', 'unmatched'])
  })
})

describe('payment services and declines', () => {
  it('a payment-service receipt matches on the service word although the payee differs', () => {
    const r = rcpt({ merchant: 'Some Payee', paymentVia: 'paypal' })
    const res = matchReceipt(r, [row({ merchantKey: 'paypal', merchantName: 'PAYPAL TRANSFER' })])
    expect(res.winner?.score).toBe(95)
  })
  it('a payment_sent via venmo needs a venmo-named debit', () => {
    const r = rcpt({ kind: 'payment_sent', merchant: 'Pat Example', paymentVia: 'venmo' })
    expect(matchReceipt(r, [row({ merchantKey: 'venmo', merchantName: 'VENMO PAYMENT', kind: 'transfer_external' })]).status).toBe('suggested')
    expect(matchReceipt(r, [row({ merchantKey: 'acme-widgets' })]).status).toBe('unmatched')
  })
  it('a decline links the later retried charge, suggest-only, and names same-day fees', () => {
    const d = rcpt({ id: 'rd', kind: 'decline', receiptDate: '2026-03-10', relatedDate: '2026-03-08' })
    const retry = row({ id: 'retry', postedDate: '2026-03-12' })
    const early = row({ id: 'early', postedDate: '2026-03-07', amountCents: -2599 })
    const fee = row({ id: 'fee', postedDate: '2026-03-10', amountCents: -500, kind: 'fee' })
    const res = matchReceipt(d, [early, retry, fee], { autoApply: true })
    expect(ids(res)).toEqual(['retry'])
    expect(res.proposals[0].rule).toBe('decline_retry')
    expect(res.proposals[0].autoEligible).toBe(false)
    expect(res.proposals[0].proposedCategoryId).toBeNull()
    expect(res.proposals[0].explainsTxnIds).toEqual(['fee'])
    expect(res.winner).toBeNull()
  })
})

describe('near match (suggest-only)', () => {
  // The default receipt totals 2599, so the 15% share bound is round(389.85) = 390 cents.
  const near = (amountCents: number, over: Partial<MatchBankRow> = {}) => row({ id: 'n1', amountCents, ...over })

  it('an Amazon.com order whose merchant is a third-party seller is still Amazon family by its sender domain', () => {
    const r = rcpt({ merchant: 'Quill Seller Co', senderDomain: 'amazon.com', cardLast4: '1111' })
    const amzn = { merchantKey: 'amzn-mktp', merchantName: 'AMZN MKTP US AB12CD34E' }
    expect(matchReceipt(r, [near(-2800, amzn)]).proposals.map((p) => p.rule)).toEqual(['near'])
    expect(matchReceipt({ ...r, senderDomain: 'mail.amazon.com' }, [near(-2800, amzn)]).proposals.map((p) => p.rule)).toEqual(['near'])
    // a look-alike domain does not count
    expect(matchReceipt({ ...r, senderDomain: 'notamazon.com' }, [near(-2800, amzn)]).proposals).toEqual([])
  })

  it('offers a same-family row inside the amount bound as rule near, never the winner, never auto-eligible', () => {
    const res = matchReceipt(rcpt({ cardLast4: '1111' }), [near(-2800)], { autoApply: true })
    expect(res.status).toBe('suggested')
    expect(res.proposals).toHaveLength(1)
    const p = res.proposals[0]
    expect(p.rule).toBe('near')
    expect(p.parts).toMatchObject([{ txnId: 'n1', shareCents: 2800 }])
    expect(p.score).toBeGreaterThanOrEqual(SHOW_MIN_SCORE)
    expect(p.score).toBeLessThan(AUTO_MIN_SCORE)
    expect(p.autoEligible).toBe(false)
    expect(res.winner).toBeNull()
  })
  it('a same-day, last4-matching, unique candidate still stays below the auto and Strong line', () => {
    const p = matchReceipt(rcpt({ cardLast4: '1111' }), [near(-2600, { postedDate: '2026-03-10' })]).proposals[0]
    expect(p.rule).toBe('near')
    expect(p.score).toBeLessThan(AUTO_MIN_SCORE)
  })
  it('stays below the auto line even when the caller lowers autoMinScore', () => {
    const p = matchReceipt(rcpt(), [near(-2600)], { autoApply: true, autoMinScore: 70 }).proposals[0]
    expect(p.score).toBeLessThan(70)
    expect(p.autoEligible).toBe(false)
  })
  it('the share bound is inclusive at 15% of the total and exclusive one cent beyond it', () => {
    expect(ids(matchReceipt(rcpt(), [near(-(2599 + 390))]))).toEqual(['n1'])
    expect(matchReceipt(rcpt(), [near(-(2599 + 391))]).status).toBe('unmatched')
    expect(ids(matchReceipt(rcpt(), [near(-(2599 - 390))]))).toEqual(['n1'])
    expect(matchReceipt(rcpt(), [near(-(2599 - 391))]).status).toBe('unmatched')
  })
  it('a parsed tax plus shipping widens the bound when it is larger than 15%', () => {
    const r = rcpt({ taxCents: 300, shippingCents: 600 })
    expect(ids(matchReceipt(r, [near(-(2599 + 900))]))).toEqual(['n1'])
    expect(matchReceipt(r, [near(-(2599 + 901))]).status).toBe('unmatched')
    expect(matchReceipt(rcpt(), [near(-(2599 + 900))]).status).toBe('unmatched')
    // null and non-positive parts count as 0
    expect(matchReceipt(rcpt({ taxCents: null, shippingCents: -50 }), [near(-(2599 + 900))]).status).toBe('unmatched')
  })
  it('needs the same family or merchant, the same direction and the window', () => {
    expect(matchReceipt(rcpt(), [near(-2800, { merchantKey: 'zzz-other', merchantName: 'ZZZ OTHER' })]).status).toBe('unmatched')
    expect(matchReceipt(rcpt(), [near(2800, { kind: 'refund' })]).status).toBe('unmatched')
    expect(matchReceipt(rcpt(), [near(-2800, { postedDate: '2026-03-30' })]).status).toBe('unmatched')
    expect(matchReceipt(rcpt(), [near(-2800, { postedDate: '2026-03-05' })]).status).toBe('unmatched')
  })
  it('the same merchant key counts even when the name shares no token with the receipt merchant', () => {
    const r = rcpt({ merchant: 'Zqkx Cafe' })
    expect(matchReceipt(r, [near(-2800, { merchantKey: 'zqkxcafe', merchantName: 'POS 99887' })]).proposals[0]?.rule).toBe('near')
  })
  it('is offered only when no exact candidate exists', () => {
    const res = matchReceipt(rcpt(), [row(), near(-2800)])
    expect(res.proposals.map((p) => p.rule)).toEqual(['exact'])
  })
  it('is offered only when no split candidate exists', () => {
    const r = rcpt({ totalCents: 5000, charges: [{ amountCents: 3000, last4: null }, { amountCents: 2000, last4: null }] })
    const a = row({ id: 's1', amountCents: -3000 })
    const b = row({ id: 's2', amountCents: -2000, postedDate: '2026-03-14' })
    const res = matchReceipt(r, [a, b, near(-5200)])
    expect(res.proposals.length).toBeGreaterThan(0)
    expect(res.proposals.map((p) => p.rule)).not.toContain('near')
  })
  it('never takes a row another receipt matches exactly', () => {
    const out = matchReceipts([rcpt({ id: 'r1' }), rcpt({ id: 'r2', totalCents: 2700 })], [row({ id: 't1' })])
    expect(out[0].winner?.rule).toBe('exact')
    expect(out[1].status).toBe('unmatched')
    expect(out[1].proposals).toEqual([])
  })
  it('is offered only for purchase, subscription and payment_sent receipts', () => {
    for (const kind of ['purchase', 'subscription'] as const) {
      expect(matchReceipt(rcpt({ kind }), [near(-2800)]).proposals[0]?.rule).toBe('near')
    }
    const sent = rcpt({ kind: 'payment_sent', merchant: 'Pat Example', paymentVia: 'venmo' })
    expect(matchReceipt(sent, [near(-2800, { merchantKey: 'venmo', merchantName: 'VENMO PAYMENT', kind: 'transfer_external' })]).proposals[0]?.rule).toBe('near')
    expect(matchReceipt(rcpt({ kind: 'refund' }), [near(2800, { kind: 'refund' })]).status).toBe('unmatched')
    expect(matchReceipt(rcpt({ kind: 'payment_received' }), [near(2800, { kind: 'transfer_external' })]).status).toBe('unmatched')
    expect(matchReceipt(rcpt({ kind: 'decline', relatedDate: '2026-03-08' }), [near(-2800, { postedDate: '2026-03-12' })]).proposals.map((p) => p.rule)).not.toContain('near')
    expect(matchReceipt(rcpt({ kind: 'other' }), [near(-2800)]).status).toBe('unmatched')
  })
  it('never takes a row another receipt holds as a split candidate', () => {
    const a = rcpt({ id: 'sp', totalCents: 5000, charges: [{ amountCents: 3000, last4: null }, { amountCents: 2000, last4: null }] })
    const s1 = row({ id: 's1', amountCents: -3000 })
    const s2 = row({ id: 's2', amountCents: -2000, postedDate: '2026-03-14' })
    const b = rcpt({ id: 'nr', totalCents: 3100 })
    const out = matchReceipts([a, b], [s1, s2])
    expect(out[0].proposals.map((p) => p.rule)).not.toContain('near')
    expect(out[1].status).toBe('unmatched')
    expect(out[1].proposals).toEqual([])
  })
  it('two near receipts for one row are both offered as a competing pair: lower score, not unique, no winner', () => {
    const solo = matchReceipt(rcpt({ id: 'r1' }), [near(-2800)]).proposals[0]
    const out = matchReceipts([rcpt({ id: 'r1' }), rcpt({ id: 'r2', totalCents: 2650 })], [near(-2800)])
    expect(out.map((o) => o.proposals[0].rule)).toEqual(['near', 'near'])
    expect(out.every((o) => o.proposals[0].unique === false && o.winner === null)).toBe(true)
    expect(out[0].proposals[0].score).toBeLessThan(solo.score)
  })
  it('a row an applied match already holds is never offered', () => {
    expect(matchReceipt(rcpt(), [near(-2800)], {}, { takenTxnIds: ['n1'] }).status).toBe('unmatched')
  })
  it('proposes no category for a person-edited row, and the hinted one otherwise', () => {
    const items = [{ description: 'Gas', amountCents: 2599, quantity: 1, categoryHint: 'fuel' }]
    expect(matchReceipt(rcpt({ items }), [near(-2800, { personEdited: true })]).proposals[0].proposedCategoryId).toBeNull()
    expect(matchReceipt(rcpt({ items }), [near(-2800)]).proposals[0].proposedCategoryId).toBe('fuel')
  })
  it('a decline never gets a near proposal', () => {
    const d = rcpt({ id: 'rd', kind: 'decline', receiptDate: '2026-03-10', relatedDate: '2026-03-08' })
    expect(matchReceipt(d, [near(-2800)]).proposals.map((p) => p.rule)).not.toContain('near')
  })
})

describe('PayPal payment_sent and the AMZN alias', () => {
  const ppRow = (over: Partial<MatchBankRow> = {}) => row({ id: 'p1', merchantKey: 'paypal', merchantName: 'PAYPAL INST XFER', kind: 'transfer_external', ...over })
  const sent = (over: Partial<MatchReceipt> = {}) => rcpt({ kind: 'payment_sent', merchant: 'Pat Example', paymentVia: null, ...over })
  it('a payment_sent paid through PayPal (sender domain) matches a PayPal-named debit', () => {
    const res = matchReceipt(sent({ senderDomain: 'paypal.com' }), [ppRow()])
    expect(res.status).toBe('suggested')
    expect(ids(res)).toEqual(['p1'])
  })
  it('paymentVia paypal matches too, and a subdomain of the sender counts', () => {
    expect(matchReceipt(sent({ paymentVia: 'paypal' }), [ppRow()]).status).toBe('suggested')
    expect(matchReceipt(sent({ senderDomain: 'mail.paypal.com' }), [ppRow()]).status).toBe('suggested')
  })
  it('a payment_sent not paid through PayPal does not match a PayPal row, and a look-alike domain does not count', () => {
    expect(matchReceipt(sent({ paymentVia: 'card', senderDomain: 'example.com' }), [ppRow()]).status).toBe('unmatched')
    expect(matchReceipt(sent({ senderDomain: 'notpaypal.com' }), [ppRow()]).status).toBe('unmatched')
  })
  it('Venmo is unchanged: a venmo payment_sent needs a venmo debit, and a PayPal row is not one', () => {
    const r = sent({ paymentVia: 'venmo' })
    expect(matchReceipt(r, [ppRow()]).status).toBe('unmatched')
    expect(matchReceipt(r, [row({ merchantKey: 'venmo', merchantName: 'VENMO PAYMENT', kind: 'transfer_external' })]).status).toBe('suggested')
  })
  it('an AMZN bank row is in the Amazon family, and only the alias prefix counts', () => {
    const r = rcpt({ merchant: 'Amazon' })
    const res = matchReceipt(r, [row({ id: 'a1', merchantKey: 'amzn-mktp', merchantName: 'AMZN MKTP US AB12CD34E' })])
    expect(res.winner?.rule).toBe('exact')
    expect(res.winner?.score).toBe(95)
    expect(matchReceipt(r, [row({ id: 'a2', merchantKey: 'zzz-other', merchantName: 'ZZZ OTHER' })]).winner?.score).toBe(80)
    expect(matchReceipt(r, [row({ id: 'a3', merchantKey: 'xamznx', merchantName: 'XAMZNX 42' })]).winner?.score).toBe(80)
  })
})

describe('staleness helper', () => {
  it('goes stale after 75 days', () => {
    expect(isStale({ emailDate: '2026-01-01', receiptDate: null }, '2026-03-17')).toBe(false) // 75
    expect(isStale({ emailDate: '2026-01-01', receiptDate: null }, '2026-03-18')).toBe(true) // 76
  })
})

describe('repeating same-amount charges pair by date', () => {
  // Three weekly receipts of the same amount and three weekly rows, each row two days after its receipt.
  const weekly = [rcpt({ id: 'w1', emailDate: '2026-03-03', receiptDate: '2026-03-03' }), rcpt({ id: 'w2', emailDate: '2026-03-10', receiptDate: '2026-03-10' }),
    rcpt({ id: 'w3', emailDate: '2026-03-17', receiptDate: '2026-03-17' })]
  const weeklyRows = [row({ id: 'x1', postedDate: '2026-03-05' }), row({ id: 'x2', postedDate: '2026-03-12' }), row({ id: 'x3', postedDate: '2026-03-19' })]

  it('the gap is four days', () => {
    expect(PAIR_GAP_DAYS).toBe(4)
  })
  it('weekly repeats pair one to one and each pair is capped at 89', () => {
    const out = matchReceipts(weekly, weeklyRows)
    expect(out.map((o) => o.winner?.parts[0].txnId)).toEqual(['x1', 'x2', 'x3'])
    expect(out.map((o) => o.proposals.length)).toEqual([1, 1, 1])
    expect(out.every((o) => o.proposals[0].unique && o.proposals[0].score === 89)).toBe(true)
  })
  it('N4: one receipt with same-amount rows at D and D+4 gets no score of 90 or more from pairing alone', () => {
    const out = matchReceipts([rcpt({ id: 'w1', emailDate: '2026-03-03', receiptDate: '2026-03-03' })],
      [row({ id: 'x1', postedDate: '2026-03-03' }), row({ id: 'x2', postedDate: '2026-03-07' })])
    expect(out[0].proposals.length).toBeGreaterThan(0)
    expect(Math.max(...out[0].proposals.map((p) => p.score))).toBeLessThan(90)
  })
  it('the input order does not change the pairs', () => {
    const out = matchReceipts([...weekly].reverse(), [...weeklyRows].reverse())
    expect(out.map((o) => [o.receiptId, o.winner?.parts[0].txnId])).toEqual([['w3', 'x3'], ['w2', 'x2'], ['w1', 'x1']])
  })
  it('a gap of 3 days stays competing', () => {
    const out = matchReceipts([rcpt({ id: 'w1', emailDate: '2026-03-03', receiptDate: '2026-03-03' })],
      [row({ id: 'x1', postedDate: '2026-03-05' }), row({ id: 'x2', postedDate: '2026-03-08' })])
    expect(out[0].winner).toBeNull()
    expect(out[0].proposals.map((p) => p.parts[0].txnId).sort()).toEqual(['x1', 'x2'])
    expect(out[0].proposals.every((p) => !p.unique)).toBe(true)
  })
  it('RC2: a date-paired match is never auto-eligible, even with a low autoMinScore', () => {
    const out = matchReceipts(weekly, weeklyRows, { autoApply: true, autoMinScore: 85 })
    expect(out.every((o) => o.proposals.length === 1 && o.proposals[0].score === 84 && !o.proposals[0].autoEligible)).toBe(true)
  })
  it('a gap of exactly 4 days pairs', () => {
    const out = matchReceipts([rcpt({ id: 'w1', emailDate: '2026-03-03', receiptDate: '2026-03-03' })],
      [row({ id: 'x1', postedDate: '2026-03-04' }), row({ id: 'x2', postedDate: '2026-03-09' })])
    expect(out[0].winner?.parts[0].txnId).toBe('x1')
    expect(out[0].proposals).toHaveLength(1)
  })
  it('a missing week pairs the rest and leaves the orphan row unmatched', () => {
    const out = matchReceipts([weekly[0], weekly[2]], weeklyRows)
    expect(out.map((o) => o.winner?.parts[0].txnId)).toEqual(['x1', 'x3'])
    expect(out.flatMap((o) => o.proposals.map((p) => p.parts[0].txnId))).not.toContain('x2')
  })
  it('two receipts at equal distance from one row stay competing', () => {
    const out = matchReceipts([rcpt({ id: 'r1', emailDate: '2026-03-08', receiptDate: '2026-03-08' }), rcpt({ id: 'r2', emailDate: '2026-03-12', receiptDate: '2026-03-12' })],
      [row({ id: 'x1', postedDate: '2026-03-10' })])
    for (const o of out) {
      expect(o.winner).toBeNull()
      expect(o.proposals[0].unique).toBe(false)
    }
  })
  it('two receipts closer than the gap to one row stay competing', () => {
    const out = matchReceipts([rcpt({ id: 'r1', emailDate: '2026-03-08', receiptDate: '2026-03-08' }), rcpt({ id: 'r2', emailDate: '2026-03-10', receiptDate: '2026-03-10' })],
      [row({ id: 'x1', postedDate: '2026-03-10' })])
    for (const o of out) expect(o.winner).toBeNull()
  })
  it('an unpaired receipt drops the row another receipt paired', () => {
    // r2 pairs with x1 (same day); r1 is 5 days from x1, so r1 does not pair but must not keep x1.
    const out = matchReceipts([rcpt({ id: 'r1', emailDate: '2026-03-05', receiptDate: '2026-03-05' }), rcpt({ id: 'r2', emailDate: '2026-03-10', receiptDate: '2026-03-10' })],
      [row({ id: 'x1', postedDate: '2026-03-10' })])
    expect(out.find((o) => o.receiptId === 'r2')?.winner?.parts[0].txnId).toBe('x1')
    expect(out.find((o) => o.receiptId === 'r1')?.proposals.flatMap((p) => p.parts.map((x) => x.txnId)) ?? []).not.toContain('x1')
  })
  it('a near or split receipt is unaffected', () => {
    const near = rcpt({ id: 'n1', totalCents: 2600 }) // one cent off the row: a near proposal, never exact
    const out = matchReceipts([near], [row({ id: 'x1' })])
    expect(out[0].proposals[0].rule).toBe('near')
    expect(out[0].proposals[0].score).toBeLessThan(90)
    const split = matchReceipts([rcpt({ id: 's1', totalCents: 3000 })], [row({ id: 'a', amountCents: -1000 }), row({ id: 'b', amountCents: -2000 })])
    expect(split[0].proposals.every((p) => p.rule === 'split_charges')).toBe(true)
  })
})

describe('hintShare', () => {
  const it2 = (categoryHint: string | null, amountCents: number | null) => ({ description: 'x', amountCents, categoryHint })
  it('gives the dominant hint and its share of the item amounts for an 80/20 basket', () => {
    expect(hintShare([it2('groceries', 800), it2('household', 200)])).toEqual({ hint: 'groceries', share: 0.8 })
  })
  it('counts items without a hint in the total', () => {
    const r = hintShare([it2('groceries', 800), it2(null, 200)])
    expect(r.hint).toBe('groceries')
    expect(r.share).toBe(0.8)
  })
  it('a tie gives no hint and a zero share', () => {
    expect(hintShare([it2('groceries', 500), it2('household', 500)])).toEqual({ hint: null, share: 0 })
  })
  it('missing amounts: no amounts at all gives a zero share; some missing lower the share', () => {
    expect(hintShare([it2('groceries', null), it2('household', null)])).toEqual({ hint: null, share: 0 })
    expect(hintShare([{ description: 'x', amountCents: null, categoryHint: 'groceries' }, it2('groceries', 400)])).toEqual({ hint: 'groceries', share: 1 })
  })
  it('no items or no hints gives a zero share', () => {
    expect(hintShare([])).toEqual({ hint: null, share: 0 })
    expect(hintShare([it2(null, 500)])).toEqual({ hint: null, share: 0 })
  })
})
