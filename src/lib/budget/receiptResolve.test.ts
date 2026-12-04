// receiptResolve: who may be settled and with which category. Made-up merchants only.
import { describe, expect, it } from 'vitest'
import { buildHistory } from './history'
import { chooseSettleCategory, isSettleEligible, sellerAgrees, sellerIdentity, type ChooseDeps, type SettleCandidate } from './receiptResolve'
import type { MerchantRule } from './types'

const CATS = new Set(['groceries', 'dining', 'shopping', 'other', 'pets', 'subscriptions', 'health'])

function rule(over: Partial<MerchantRule> & { merchantKey: string }): MerchantRule {
  return {
    id: 'r0000000000000001', storeNo: null, accountId: null, amountMinCents: null, amountMaxCents: null, setCategoryId: 'pets', setKind: null,
    debtAccountId: null, displayName: null, confidence: 90, review: false, reviewReason: null, source: 'edit', active: true, ...over,
  }
}
const keyOf = (name: string): string => sellerIdentity(name)!.key
const hist = (name: string, categoryId: string, count = 3) => buildHistory([{ merchantKey: keyOf(name), merchantName: sellerIdentity(name)!.name, categoryId, source: 'manual', count }])
const deps = (over: Partial<ChooseDeps> = {}): ChooseDeps => ({ rules: [], history: null, categoryIds: CATS, ...over })
const input = (over: Partial<Parameters<typeof chooseSettleCategory>[0]> = {}) => ({
  accountId: 'chk-a', amountCents: -1234, sellerName: 'Pinecone Books', currentCategoryId: 'other', items: [], ...over,
})
const items = (...rows: Array<[string | null, number]>) => rows.map(([categoryHint, amountCents], i) => ({ description: `item ${i}`, amountCents, categoryHint }))

describe('chooseSettleCategory: the order', () => {
  it('seller rule beats seller history beats the item hint', () => {
    const d = deps({ rules: [rule({ merchantKey: keyOf('Pinecone Books'), setCategoryId: 'pets' })], history: hist('Pinecone Books', 'shopping') })
    expect(chooseSettleCategory(input({ items: items(['dining', 1000]) }), d)).toEqual({ categoryId: 'pets', basis: 'seller_rule' })
    expect(chooseSettleCategory(input({ items: items(['dining', 1000]) }), deps({ history: hist('Pinecone Books', 'groceries') }))).toEqual({ categoryId: 'groceries', basis: 'seller_history' })
    expect(chooseSettleCategory(input({ items: items(['dining', 1000]) }), deps())).toEqual({ categoryId: 'dining', basis: 'receipt_hint' })
  })
  it('a rule that itself asks for review is ignored', () => {
    const d = deps({ rules: [rule({ merchantKey: keyOf('Pinecone Books'), review: true, reviewReason: 'ambiguous_store' })], history: hist('Pinecone Books', 'groceries') })
    expect(chooseSettleCategory(input(), d)).toEqual({ categoryId: 'groceries', basis: 'seller_history' })
  })
  it('broad seller history falls through to the item hint, and is the broad fallback after it', () => {
    const d = deps({ history: hist('Pinecone Books', 'shopping') })
    expect(chooseSettleCategory(input({ items: items(['dining', 1000]) }), d)).toEqual({ categoryId: 'dining', basis: 'receipt_hint' })
    expect(chooseSettleCategory(input({ currentCategoryId: null }), d)).toEqual({ categoryId: 'shopping', basis: 'broad' })
  })
  it('an item hint needs 80% of the item amounts; a mixed basket settles nothing', () => {
    expect(chooseSettleCategory(input({ items: items(['dining', 800], ['groceries', 200]) }), deps())).toEqual({ categoryId: 'dining', basis: 'receipt_hint' })
    expect(chooseSettleCategory(input({ items: items(['dining', 700], ['groceries', 300]) }), deps())).toBeNull()
    expect(chooseSettleCategory(input({ items: items(['dining', 500], ['groceries', 500]) }), deps())).toBeNull()
    expect(chooseSettleCategory(input({ items: items([null, 500]) }), deps())).toBeNull()
  })
  it('a broad item hint is the last resort', () => {
    expect(chooseSettleCategory(input({ currentCategoryId: null, items: items(['other', 1000]) }), deps())).toEqual({ categoryId: 'other', basis: 'broad' })
  })
  it('an aggregator or empty seller skips straight to the hint', () => {
    const d = deps({ history: hist('Pinecone Books', 'groceries'), rules: [rule({ merchantKey: keyOf('Pinecone Books') })] })
    expect(sellerIdentity('')).toBeNull()
    expect(sellerIdentity('PayPal')).toBeNull()
    expect(chooseSettleCategory(input({ sellerName: null, items: items(['dining', 1000]) }), d)).toEqual({ categoryId: 'dining', basis: 'receipt_hint' })
    expect(chooseSettleCategory(input({ sellerName: 'PayPal', items: items(['dining', 1000]) }), d)).toEqual({ categoryId: 'dining', basis: 'receipt_hint' })
    expect(chooseSettleCategory(input({ sellerName: null }), d)).toBeNull()
  })
  it('an inactive category is refused', () => {
    const d = deps({ rules: [rule({ merchantKey: keyOf('Pinecone Books'), setCategoryId: 'gone' })] })
    expect(chooseSettleCategory(input(), d)).toBeNull()
    expect(chooseSettleCategory(input({ items: items(['gone', 1000]) }), deps())).toBeNull()
  })
  it("'kept' when the chosen category is the row's own", () => {
    expect(chooseSettleCategory(input({ currentCategoryId: 'groceries' }), deps({ history: hist('Pinecone Books', 'groceries') }))).toEqual({ categoryId: 'groceries', basis: 'kept' })
  })
  it('no evidence at all gives null', () => {
    expect(chooseSettleCategory(input(), deps())).toBeNull()
  })
})

function cand(over: { row?: Partial<SettleCandidate['row']>; match?: Partial<SettleCandidate['match']>; receipt?: Partial<SettleCandidate['receipt']> } = {}): SettleCandidate {
  return {
    row: { kind: 'spend', kindSource: 'auto', categorySource: 'auto', needsReview: true, pending: false, reviewReason: 'low_confidence', ruleId: null, merchantKey: 'test-shop', merchantName: 'Test Shop', ...over.row },
    match: { rule: 'exact', score: 95, shareCents: 1234, amountCents: -1234, openOnRow: 1, openOnReceipt: 1, ...over.match },
    receipt: { source: 'email', merchant: 'Test Shop', senderDomain: 'shop.example.com', ...over.receipt },
  }
}
const NONE = new Map<string, string | null>()

describe('isSettleEligible', () => {
  it('passes the plain case and each allowed reason', () => {
    for (const reviewReason of ['low_confidence', 'hidden_merchant', 'ambiguous_store', 'amount_out_of_band']) expect(isSettleEligible(cand({ row: { reviewReason } }), NONE)).toBe(true)
    expect(isSettleEligible(cand({ row: { kind: 'fee' } }), NONE)).toBe(true)
  })
  it('refuses refunds, manual rows, settled rows and pending rows (S4)', () => {
    expect(isSettleEligible(cand({ row: { kind: 'refund' } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ row: { categorySource: 'manual' } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ row: { kindSource: 'manual' } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ row: { needsReview: false } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ row: { pending: true } }), NONE)).toBe(false)
  })
  it('refuses a weak, non-exact, partial or competing match', () => {
    expect(isSettleEligible(cand({ match: { score: 89 } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ match: { rule: 'near' } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ match: { shareCents: 1000 } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ match: { openOnRow: 2 } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ match: { openOnReceipt: 2 } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ match: { score: 92 } }), NONE, 95)).toBe(false)
    expect(isSettleEligible(cand({ match: { score: 92 } }), NONE, 50)).toBe(true) // the floor is 90, not lowerable
  })
  it('B4: a photo upload is never settled', () => {
    expect(isSettleEligible(cand({ receipt: { source: 'upload' } }), NONE)).toBe(false)
  })
  it('B2: an opted-in rule admits only a row that carries the rule\'s own message', () => {
    const optIn = new Map([['r0000000000000001', 'Check what was bought']])
    const row = { reviewReason: 'Check what was bought', ruleId: 'r0000000000000001' }
    expect(isSettleEligible(cand({ row }), optIn)).toBe(true)
    expect(isSettleEligible(cand({ row }), NONE)).toBe(false) // not opted in
    expect(isSettleEligible(cand({ row: { ...row, ruleId: 'r0000000000000002' } }), optIn)).toBe(false) // another rule
    for (const reviewReason of ['possible_duplicate', 'transfer_to_unknown_account', 'rule', 'some other message', null]) {
      expect(isSettleEligible(cand({ row: { ...row, reviewReason } }), optIn), String(reviewReason)).toBe(false)
    }
    // Even if a rule's own message were one of the never-settle words, the row stays.
    expect(isSettleEligible(cand({ row: { reviewReason: 'possible_duplicate', ruleId: 'r0000000000000001' } }), new Map([['r0000000000000001', 'possible_duplicate']]))).toBe(false)
    expect(isSettleEligible(cand({ row: { reviewReason: 'rule', ruleId: 'r0000000000000001' } }), new Map([['r0000000000000001', 'rule']]))).toBe(false)
  })
  it('refuses a reason outside the list when no rule opted in', () => {
    expect(isSettleEligible(cand({ row: { reviewReason: 'possible_duplicate' } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ row: { reviewReason: 'transfer_to_unknown_account' } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ row: { reviewReason: null } }), NONE)).toBe(false)
  })
  it('B3: a PayPal row naming a seller needs the receipt to name the same seller', () => {
    const row = { merchantKey: 'paypal-sellerx', merchantName: 'Paypal' }
    expect(isSettleEligible(cand({ row, receipt: { merchant: 'Zebra Goods', senderDomain: 'zebra.example.com' } }), NONE)).toBe(false) // another seller
    expect(isSettleEligible(cand({ row, receipt: { merchant: 'PayPal', senderDomain: 'paypal.com' } }), NONE)).toBe(false) // "paypal" alone never agrees
    expect(isSettleEligible(cand({ row, receipt: { merchant: 'Sellerx Shop', senderDomain: 'mail.sellerx.example.com' } }), NONE)).toBe(true)
  })
  it('SF5: only the bank token may be a prefix (8+ letters) and mail-host labels do not count', () => {
    const r = (key: string, merchant: string | null, senderDomain: string | null) => sellerAgrees({ merchantKey: key, merchantName: 'Paypal' }, { merchant, senderDomain })
    expect(r('paypal-homedepot', 'Home Chef', null)).toBe(false)
    expect(r('paypal-mailchimp', null, 'mail.zebra.example.com')).toBe(false)
    expect(r('paypal-gamestop', 'Game Night Co', null)).toBe(false)
    expect(r('paypal-homedepo', 'Home Depot', 'homedepot.com')).toBe(true)
    expect(r('paypal-mail', null, 'mail.zebra.example.com')).toBe(false)
  })
  it('RC1: a bank key that runs the seller name together agrees with the merchant words, from a PayPal or mail sender', () => {
    const r = (key: string, merchant: string | null, senderDomain: string | null) => sellerAgrees({ merchantKey: key, merchantName: 'Paypal' }, { merchant, senderDomain })
    expect(r('paypal-homedepot', 'The Home Depot', 'paypal.com')).toBe(true)
    expect(r('paypal-homedepo', 'Home Depot', 'paypal.com')).toBe(false) // shortened joined run goes to review by design
    expect(r('paypal-bestbuy', 'Best Buy', 'mail.example.com')).toBe(true)
    expect(r('paypal-homedepot', 'Home Chef', 'paypal.com')).toBe(false)
    expect(r('paypal-gamestop', 'Game Night Co', 'paypal.com')).toBe(false)
  })
  it('SF-F3: a joined run must equal the bank token exactly; a single word may be a prefix only from 8 letters', () => {
    const r = (key: string, merchant: string | null, senderDomain: string | null = null, name = 'Paypal') => sellerAgrees({ merchantKey: key, merchantName: name }, { merchant, senderDomain })
    expect(r('venmo-johndoe', 'John Doering', null, 'Venmo')).toBe(false)
    expect(r('paypal-oldnavy', 'Old Navyblue Tailors')).toBe(false)
    expect(r('paypal-carmax', 'Car Maxi Wash')).toBe(false)
    expect(r('paypal-homede', 'Home Decor Outlet')).toBe(false)
    expect(r('paypal-lowes', 'Low Estate Services')).toBe(false)
    expect(r('paypal-homedepot', 'The Home Depot')).toBe(true)
    expect(r('paypal-homedepo', 'Home Depot')).toBe(false) // shortened joined run goes to review by design
    expect(r('paypal-bestbuy', 'Best Buy', 'paypal.com')).toBe(true)
    expect(r('paypal-bestbuy', 'Best Buy', 'mail.example.com')).toBe(true)
  })
  it('F-seller2: no prefix match on joined runs; single-word prefix needs 8+ letters', () => {
    const r = (key: string, merchant: string | null, name = 'Paypal') => sellerAgrees({ merchantKey: key, merchantName: name }, { merchant, senderDomain: null })
    expect(r('venmo-johnsmith', 'John Smithson', 'Venmo')).toBe(false)
    expect(r('petsmart', 'Pet Smartie Treats')).toBe(false)
    expect(r('homegoods', 'Home Goodson Realty')).toBe(false)
    expect(r('samsclub', "Sam's Clubhouse Grill")).toBe(false)
    expect(r('bestbuyco', 'Best Buy Coffee Roasters')).toBe(false)
    expect(r('venmo-daniel', 'Danielle Ortiz', 'Venmo')).toBe(false)
    expect(r('venmo-johndoe', 'John Doering', 'VENMO *JOHNDOE')).toBe(false)
    expect(r('oldnavy', 'Old Navyblue Tailors')).toBe(false)
    expect(r('paypal-homedepot', 'The Home Depot')).toBe(true)
    expect(r('paypal-bestbuy', 'Best Buy')).toBe(true)
    expect(r('samsclub', "Sam's Club", 'SAMS CLUB')).toBe(true)
    expect(r('macys', "Macy's", 'MACYS')).toBe(true)
    expect(r('paypal-walgreen', 'Walgreens')).toBe(true)
  })
  it('apostrophes are stripped, not split on', () => {
    const r = (key: string, name: string, merchant: string) => sellerAgrees({ merchantKey: key, merchantName: name }, { merchant, senderDomain: null })
    expect(r('paypal-samsclub', 'PAYPAL *SAMS CLUB', "Sam's Club")).toBe(true)
    expect(r('paypal-sams-club', 'PAYPAL *SAMS CLUB', 'Sam\u2019s Club')).toBe(true)
    expect(r('paypal-macys', 'PAYPAL *MACYS', "Macy's")).toBe(true)
    expect(r('paypal-macys', 'PAYPAL *MACYS', "Mace's Hardware")).toBe(false)
  })
  it('B3: a truncated bank word agrees as a prefix only from 8 letters', () => {
    const row = { merchantKey: 'paypal-pinecone', merchantName: 'Paypal' }
    expect(isSettleEligible(cand({ row, receipt: { merchant: 'Pinecone Books', senderDomain: null } }), NONE)).toBe(true)
    expect(isSettleEligible(cand({ row: { merchantKey: 'paypal-pinecon', merchantName: 'Paypal' }, receipt: { merchant: 'Pinecone Books', senderDomain: null } }), NONE)).toBe(false)
    expect(isSettleEligible(cand({ row: { merchantKey: 'paypal-pin', merchantName: 'Paypal' }, receipt: { merchant: 'Pinecone Books', senderDomain: null } }), NONE)).toBe(false)
  })
  it('B3: a PayPal row that names no seller is not checked; other rows are not checked', () => {
    expect(isSettleEligible(cand({ row: { merchantKey: 'paypal', merchantName: 'Paypal', reviewReason: 'hidden_merchant' }, receipt: { merchant: 'Zebra Goods' } }), NONE)).toBe(true)
    expect(sellerAgrees({ merchantKey: 'test-shop', merchantName: 'Test Shop' }, { merchant: 'Other', senderDomain: null })).toBe(true)
  })
})
