// The classification of one bank row (kind, merchant, category, review flags), shared by the statement load
// (import.ts) and the bank sync Worker so both treat a row the same way. Pure and I/O-free.
import type { Account, Cents, IsoDate, MerchantRule, TxnKind } from './types'
import { normalizeDescription, type NormalizedDesc } from './normalize'
import { merchantKey, withCounterparty } from './merchant'
import { classifyKind } from './kind'
import { autoCategory, categorize, matchRule, type Categorized, type RuleInput } from './rules'
import { lookupHistory, type History, type HistoryTier } from './history'
import { SPENDING_KINDS } from './types'
import { storeSplitReview } from './storeSplit'
import { reviewFlags } from './review'
import { PFC_CONFIDENCE } from './plaidCategory'
import { purposeFits } from './business'

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)))

export interface RowToClassify {
  description: string
  amountCents: Cents
  postedDate: IsoDate
  kindHint?: TxnKind | null
  /** A second wording of the merchant the source gave (Plaid's merchant_name). Tried against the rules and the history after the description; never stored. */
  merchantHint?: string | null
}

/** What a caller can add beyond the row itself. */
export interface ClassifyExtras {
  /** The evidence of earlier person- or rule-made categories (history.ts). */
  history?: History | null
  /**
   * The bank's own category already mapped to one of our category ids (plaidCategory.ts resolvePfcCategory; null = none or not trusted).
   * Used after the rules and the history, before the keyword map, so a person's own past choices always beat it. Saved 'auto' at PFC_CONFIDENCE.
   */
  plaidCategoryId?: string | null
}

export interface RowClassification {
  n: NormalizedDesc
  mk: ReturnType<typeof merchantKey>
  cat: Categorized
  confidence: number
  flags: ReturnType<typeof reviewFlags>
  /** Set when the history layer chose the category: which lookup hit. */
  historyTier: HistoryTier | null
}

/**
 * `sameDayAmounts` is the set of sameDayKey()s already seen (the account's open rows, plus earlier rows of the same
 * request); the caller adds this row's key afterwards.
 */
export function classifyRow(
  row: RowToClassify, account: Account, accounts: Account[], rules: readonly MerchantRule[], sameDayAmounts: Set<string>,
  extras: ClassifyExtras = {},
): RowClassification {
  // The account's purpose: only rules and categories of that purpose apply (the caller passes the same purpose's history).
  const purpose = account.purpose ?? 'personal'
  const fitRules = rules.filter((r) => purposeFits(r.setCategoryId, purpose))
  const fit = (id: string | null): string | null => (purposeFits(id, purpose) ? id : null)
  const n = normalizeDescription(row.description)
  const guess = classifyKind(n, row.amountCents, account, accounts, row.kindHint)
  const counterpartyKnown = n.counterpartyLast4 !== null && accounts.some((a) => a.id !== account.id && a.last4 === n.counterpartyLast4)
  let mk = merchantKey(n.clean)
  if (guess.kind === 'transfer_external' && n.counterpartyLast4 && !counterpartyKnown) mk = withCounterparty(mk, n.counterpartyLast4)
  // A payment out to one of our own loans or lines carries that account's last four too, so a rule can treat one
  // debt differently from another (they share the same name words). Every other kind keeps its key.
  else if (guess.kind === 'loan_payment' && row.amountCents < 0 && n.counterpartyLast4 && counterpartyKnown) mk = withCounterparty(mk, n.counterpartyLast4)
  let input: RuleInput = { accountId: account.id, merchantKey: mk.key, storeNo: n.storeNo, amountCents: row.amountCents }
  // The source's second wording (Plaid merchant_name): same normalizing and keying as the description. The stored key stays the description's.
  const hint = row.merchantHint ? merchantKey(normalizeDescription(row.merchantHint).clean) : null
  const hintKey = hint && !hint.aggregator && hint.key !== mk.key ? hint : null
  // 1. Rules: the description's key first, then the hint's.
  let rule = matchRule(input, fitRules)
  if (!rule && hintKey) {
    const hinted = { ...input, merchantKey: hintKey.key }
    const r2 = matchRule(hinted, fitRules)
    if (r2) { input = hinted; rule = r2 }
  }
  // 2. History (a spending kind only; transfers, card payments and the like carry no category; a hidden merchant has no identity to look up).
  // 3. The bank's own category: extras.plaidCategoryId. 4. The keyword map. Whichever comes first becomes the 'auto' guess; a rule's category beats it in categorize().
  const hit = !rule?.setCategoryId && SPENDING_KINDS.includes(guess.kind) && !mk.aggregator
    ? lookupHistory(extras.history, [mk.key, ...(hintKey ? [hintKey.key] : [])], [mk.name, ...(hintKey ? [hintKey.name] : [])])
    : null
  const plaidId = !hit && extras.plaidCategoryId ? fit(extras.plaidCategoryId) : null
  const autoCat = fit(hit?.categoryId ?? plaidId ?? autoCategory(n.clean) ?? (guess.kind === 'fee' ? 'fees' : null))
  const cat = categorize(input, fitRules, { kind: guess.kind, kindSource: guess.source, kindConfidence: guess.confidence, categoryId: autoCat,
    ...(plaidId && autoCat === plaidId ? { categoryConfidence: PFC_CONFIDENCE } : {}) })
  const wrong = cat.categorySource !== 'manual' && !purposeFits(cat.categoryId, purpose)
  if (wrong) { cat.categoryId = null; cat.categorySource = 'none' }
  const split = storeSplitReview(input, cat.rule, fitRules)
  const confidence = clamp(cat.confidence + split.confidenceDelta)
  let flags = reviewFlags({ ...cat, ...input, confidence, split, aggregator: mk.aggregator, counterpartyLast4: n.counterpartyLast4,
    counterpartyKnown, postedDate: row.postedDate }, { sameDayAmounts })
  // A business row with no business category waits in Needs review, where a rule, Apply to similar or a person files it.
  const unfiled = purpose === 'business' && cat.categoryId === null && cat.categorySource !== 'manual' && SPENDING_KINDS.includes(cat.kind)
  if ((wrong || unfiled) && !flags.needsReview) flags = { needsReview: true, reason: 'low_confidence' }
  const usedHistory = hit !== null && cat.categorySource === 'auto' && cat.categoryId === hit.categoryId
  return { n, mk, cat, confidence, flags, historyTier: usedHistory ? hit.tier : null }
}
