// Settling Needs-review rows from a receipt (plan: receipts-email-first, sections 2.1 to 2.3; review B2, B3, B4, S4). Pure: no I/O.
// The receipts Worker (workers/receipts/src/settle.ts) reads the rows and runs the writes; this file decides WHETHER a row may be
// settled (isSettleEligible, which mirrors the SQL guards so a test can pin both) and WHICH category it gets (chooseSettleCategory).
// Imports the Plaid-owned rules, history, merchant and normalize files unchanged.
import { BROAD_CATEGORY_IDS, FAMILY_WORDS, GENERIC_TOKENS, famWord, hintShare, tokens, type ReceiptItem } from './receiptMatch'
import { lookupHistory, type History } from './history'
import { isPaymentServiceKey, merchantKey } from './merchant'
import { normalizeDescription } from './normalize'
import { matchRule } from './rules'
import type { Cents, MerchantRule } from './types'

/** Review reasons a row may be settled under. Anything else needs its rule to have opted in (and say its own message). */
export const SETTLE_REASONS: readonly string[] = ['low_confidence', 'hidden_merchant', 'ambiguous_store', 'amount_out_of_band']
/** Never settled, whatever the rule says: a possible duplicate and an unknown transfer need a person, and 'rule' is the literal fallback. */
export const NEVER_SETTLE_REASONS: readonly string[] = ['possible_duplicate', 'transfer_to_unknown_account', 'rule']
/** The score a settle needs (RECEIPTS_AUTO_MIN_SCORE may raise it, never lower it). */
export const SETTLE_MIN_SCORE = 90
/** The item hint must cover at least this share of the item amounts. */
export const HINT_MIN_SHARE = 0.8
/** Payment services whose bank text names a seller the receipt must agree with (B3). */
export const SELLER_FAMILIES: readonly string[] = ['paypal', 'venmo']

/** Opted-in rules (receipt_settle_rules) that still flag rows for review: rule id -> that rule's own review message. */
export type OptInRules = ReadonlyMap<string, string | null>

export interface SettleCandidate {
  row: {
    kind: string
    kindSource: string
    categorySource: string
    needsReview: boolean
    pending: boolean
    reviewReason: string | null
    ruleId: string | null
    merchantKey: string
    merchantName: string
  }
  match: { rule: string; score: number; shareCents: Cents; amountCents: Cents; openOnRow: number; openOnReceipt: number }
  receipt: { source: string; merchant: string | null; senderDomain: string | null }
}

const SELLER_NOISE = new Set(['mktplace', 'mktp', 'marketplace', 'pmts', 'pmt', 'pymt', 'transfer', 'xfer', 'inst', 'ppd', 'ccd', 'web', 'recurring',
  'payment', 'payments', 'purchase', 'debit', 'credit', 'visa', 'mastercard', 'services', 'service', 'svcs', 'subscription'])

/** The seller words a PayPal-style bank row names: its key and name tokens minus the payment-service words and filler. */
export function sellerTokens(merchantKeyText: string, merchantNameText: string): string[] {
  const out = new Set<string>()
  for (const t of [...tokens(stripApostrophes(merchantKeyText)), ...tokens(stripApostrophes(merchantNameText))]) {
    if (GENERIC_TOKENS.has(t) || SELLER_NOISE.has(t) || FAMILY_WORDS.includes(famWord(t))) continue
    out.add(t)
  }
  return [...out]
}

/** Sender-domain labels that name a mail host or a mailbox role, never the seller. */
const HOST_LABELS = new Set(['mail', 'email', 'info', 'news', 'newsletter', 'noreply', 'reply', 'notifications', 'notification',
  'notify', 'service', 'services', 'support', 'receipts', 'receipt', 'orders', 'order', 'billing', 'account', 'accounts', 'send', 'bounce', 'hello'])

/** Straight and curly apostrophes are dropped, not split on: "Sam's Club" is samsclub, matching the bank's SAMSCLUB / SAMS CLUB. */
const stripApostrophes = (s: string | null | undefined): string => (s ?? '').replace(/['\u2019\u2018]/g, '')

/**
 * The bank token (want) agrees with a receipt token (have) when equal, or, for a single receipt word only, when want is a truncated
 * prefix of have and is 8 or more letters (walgreen vs walgreens). A joined run of 2-3 words must EQUAL want: there is no prefix
 * match on joined runs, because a prefix of a join runs into a different longer word (JOHNDOE vs "John Doering", HOMEGOODS vs
 * "Home Goodson Realty"). A bank name shortened on a joined run (homedepo) goes to review by design. Fails safe.
 */
function tokenAgrees(want: string, have: string, isJoined: boolean): boolean {
  if (want === have) return true
  return !isJoined && want.length >= 8 && have.startsWith(want)
}

/** True when the row names a payment-service family that needs a seller check. */
function sellerFamilyOf(texts: Array<string | null | undefined>): boolean {
  for (const p of texts) for (const t of tokens(p)) if (SELLER_FAMILIES.includes(famWord(t))) return true
  return false
}

/**
 * B3: a PayPal or Venmo row that names a seller settles only when the receipt's merchant (or its sender domain) shares that seller's
 * name. The word "paypal" alone never agrees: the lookup can find another seller's receipt that merely names PayPal. A row that
 * names no seller (hidden merchant) is not checked here.
 */
export function sellerAgrees(row: Pick<SettleCandidate['row'], 'merchantKey' | 'merchantName'>, receipt: Pick<SettleCandidate['receipt'], 'merchant' | 'senderDomain'>): boolean {
  if (!sellerFamilyOf([row.merchantKey, row.merchantName])) return true
  const want = sellerTokens(row.merchantKey, row.merchantName)
  if (want.length === 0) return true
  const keep = (t: string) => !GENERIC_TOKENS.has(t) && !FAMILY_WORDS.includes(famWord(t))
  const merchant = tokens(stripApostrophes(receipt.merchant)).filter(keep)
  // Bank text often runs the seller's name together (homedepot), so runs of 2-3 consecutive merchant words are joined too.
  const joined: string[] = []
  for (let i = 0; i < merchant.length; i++) {
    if (i + 1 < merchant.length) joined.push(merchant[i] + merchant[i + 1])
    if (i + 2 < merchant.length) joined.push(merchant[i] + merchant[i + 1] + merchant[i + 2])
  }
  const single = [...merchant, ...tokens(receipt.senderDomain).filter((t) => !HOST_LABELS.has(t)).filter(keep)]
  return want.some((w) => single.some((h) => tokenAgrees(w, h, false)) || joined.some((h) => tokenAgrees(w, h, true)))
}

/**
 * Whether this row and its one match may be settled (plan 2.1 as amended by the review). Mirrors RESOLVE_CANDIDATES_SQL and the settle
 * batch's guards; the category (chooseSettleCategory) and the stamp compare are separate.
 */
export function isSettleEligible(c: SettleCandidate, optIn: OptInRules, minScore: number = SETTLE_MIN_SCORE): boolean {
  const { row, match, receipt } = c
  if (!row.needsReview || row.pending) return false // S4: a pending amount can still change
  if (row.kind !== 'spend' && row.kind !== 'fee') return false
  if (row.kindSource === 'manual' || row.categorySource === 'manual') return false
  if (receipt.source !== 'email') return false // B4: a photo upload is never auto-applied (ADR 0010 decision 5)
  const reason = row.reviewReason ?? ''
  if (NEVER_SETTLE_REASONS.includes(reason)) return false
  const byReason = SETTLE_REASONS.includes(reason)
  // B2: an opted-in rule admits only a row that carries that rule's own message.
  const byRule = row.ruleId !== null && optIn.has(row.ruleId) && optIn.get(row.ruleId) !== null && row.reviewReason === optIn.get(row.ruleId)
  if (!byReason && !byRule) return false
  if (match.rule !== 'exact' || match.score < Math.max(SETTLE_MIN_SCORE, minScore)) return false
  if (match.shareCents !== Math.abs(match.amountCents)) return false
  if (match.openOnRow !== 1 || match.openOnReceipt !== 1) return false
  return sellerAgrees(row, receipt)
}

export type SettleBasis = 'seller_rule' | 'seller_history' | 'receipt_hint' | 'broad' | 'kept'
export interface SettleChoice { categoryId: string; basis: SettleBasis }
export interface ChooseInput {
  accountId: string
  amountCents: Cents
  /** The receipt's merchant as extracted: the real seller. */
  sellerName: string | null
  /** The row's current category (a settle to the same category is 'kept'). */
  currentCategoryId: string | null
  items: readonly ReceiptItem[]
}
export interface ChooseDeps {
  rules: readonly MerchantRule[]
  history: History | null
  /** Active (not archived) category ids. */
  categoryIds: ReadonlySet<string>
  broadCategoryIds?: readonly string[]
}

/** The seller's merchant key and shown name, or null when the seller is empty an aggregator or a payment service (no steps 1 and 2). */
export function sellerIdentity(name: string | null): { key: string; name: string } | null {
  if (!name || name.trim() === '') return null
  const m = merchantKey(normalizeDescription(name).clean)
  return m.aggregator || m.key === 'unknown' || isPaymentServiceKey(m.key) ? null : { key: m.key, name: m.name }
}

/**
 * The category for a settle: seller rule, then seller history, then the dominant item hint (80% of the item amounts), then a broad
 * fallback; otherwise null (nothing is settled). An inactive category is refused (that step is skipped). A result equal to the row's
 * current category is 'kept'. A rule that still flags for review is ignored.
 */
export function chooseSettleCategory(input: ChooseInput, deps: ChooseDeps): SettleChoice | null {
  const broad = deps.broadCategoryIds ?? BROAD_CATEGORY_IDS
  const ok = (id: string | null | undefined): id is string => typeof id === 'string' && id !== '' && deps.categoryIds.has(id)
  const done = (categoryId: string, basis: SettleBasis): SettleChoice => ({ categoryId, basis: categoryId === input.currentCategoryId ? 'kept' : basis })
  const seller = sellerIdentity(input.sellerName)
  let broadHistory: string | null = null
  if (seller) {
    // 1. A seller rule (never one that itself asks for review).
    const rule = matchRule({ accountId: input.accountId, merchantKey: seller.key, storeNo: null, amountCents: input.amountCents }, deps.rules)
    if (rule && !rule.review && ok(rule.setCategoryId)) return done(rule.setCategoryId, 'seller_rule')
    // 2. What past purchases at this seller were filed under (a broad answer waits for step 4).
    const hit = lookupHistory(deps.history, [seller.key], [seller.name])
    if (hit && ok(hit.categoryId)) {
      if (broad.includes(hit.categoryId)) broadHistory = hit.categoryId
      else return done(hit.categoryId, 'seller_history')
    }
  }
  // 3. The items: a clear basket only.
  const { hint, share } = hintShare(input.items)
  const hintOk = hint !== null && share >= HINT_MIN_SHARE && ok(hint)
  if (hintOk && !broad.includes(hint)) return done(hint, 'receipt_hint')
  // 4. Broad fallback.
  if (broadHistory) return done(broadHistory, 'broad')
  if (hintOk) return done(hint, 'broad')
  return null
}
