// Shared contract for the Budget section (docs/adr/0007-budget-section.md). Owned by the lead;
// legs read it and never edit it. Money: integer cents. Dates: 'YYYY-MM-DD'.
// Sign rule: from the household's side. Negative = money out or a charge (purchase, fee, a payment
// leaving checking). Positive = money in or a credit (refund, income, a payment a card or loan receives).
import type { DebtType, DebtTypeFrom } from './debtType'
import type { FilingStatus } from './taxTables'
export type IsoDate = string
export type Cents = number
export const TXN_KINDS = ['spend', 'refund', 'fee', 'income', 'interest_earned', 'interest_charged', 'transfer',
  'transfer_external', 'overdraft_move', 'card_payment', 'loan_payment', 'loan_advance', 'debt_payment', 'other'] as const
export type TxnKind = (typeof TXN_KINDS)[number]
export const SPENDING_KINDS: readonly TxnKind[] = ['spend', 'refund', 'fee']
export type AccountKind = 'checking' | 'savings' | 'card' | 'loan' | 'line_of_credit' | 'external_debt'
export type Source = 'manual' | 'rule' | 'auto' | 'none'
export type ReviewReason = 'rule' | 'ambiguous_store' | 'amount_out_of_band' | 'hidden_merchant'
  | 'transfer_to_unknown_account' | 'possible_duplicate' | 'low_confidence'
export const UNCATEGORIZED = '__none__'

export interface Person { id: string; label: string }
export type AccountPurpose = 'personal' | 'business'
export interface Account { id: string; label: string; kind: AccountKind; personId: string | null; last4: string | null
  isDebt: boolean; inSpending: boolean; creditLimitCents: Cents | null; aprBp: number | null; purpose: AccountPurpose }
/** `parentId`: the Schedule C line a `bu-` category sits under. `taxLine`: the printed line of an `sc-` category. Null otherwise. */
export interface Category { id: string; label: string; color: string | null; sort: number; parentId: string | null; taxLine: string | null }
export interface RuleMatch { merchantKey: string; storeNo: string | null; accountId: string | null
  amountMinCents: Cents | null; amountMaxCents: Cents | null }
export interface MerchantRule extends RuleMatch { id: string; setCategoryId: string | null; setKind: TxnKind | null
  debtAccountId: string | null; displayName: string | null; confidence: number; review: boolean
  reviewReason: ReviewReason | null; source: 'seed' | 'edit'; active: boolean }

export interface ImportRow { postedDate: IsoDate; txnDate?: IsoDate | null; amountCents: Cents; description: string
  bankRef?: string | null; kindHint?: TxnKind | null; principalCents?: Cents | null; interestCents?: Cents | null }
export interface StatementFacts { accountId: string; periodStart: IsoDate; periodEnd: IsoDate
  openingBalanceCents?: Cents | null; closingBalanceCents?: Cents | null; creditLimitCents?: Cents | null
  aprBp?: number | null; apr2Bp?: number | null; interestCents?: Cents | null; feesCents?: Cents | null
  principalPaidCents?: Cents | null; advancesCents?: Cents | null; minDueCents?: Cents | null; dueDate?: IsoDate | null }
export interface ImportStatement extends StatementFacts { rows: ImportRow[] }
export interface ImportSeed { people?: Person[]; accounts?: Account[]; categories?: Category[]
  rules?: Array<Omit<MerchantRule, 'id' | 'source' | 'active'>> }
export interface ImportRequest { importId: string; sourceLabel: string; seed?: ImportSeed; statements: ImportStatement[] }
export interface ImportResult { importId: string; statements: number; rowsIn: number; inserted: number
  duplicates: number; paired: number; needsReview: number }

export interface Txn { id: string; accountId: string; postedDate: IsoDate; txnDate: IsoDate | null; amountCents: Cents
  description: string; merchantKey: string; merchantName: string; storeNo: string | null; kind: TxnKind
  kindSource: 'manual' | 'rule' | 'auto' | 'hint'; categoryId: string | null; categorySource: Source; ruleId: string | null
  confidence: number; needsReview: boolean; reviewReason: ReviewReason | null; pairId: string | null
  debtAccountId: string | null; principalCents: Cents | null; interestCents: Cents | null; note: string | null
  updatedAt: string; updatedBy: string
  /** false = a person excluded this purchase from every spending total, pie and trend. Absent = included (the default). */
  included?: boolean
  /** Set by the transactions API: a rule on this row's merchant key would affect only the merchant the row names (one display
   *  name under the key, not a payment-service key). Absent or false: no "Use for all" offer. */
  ruleSafe?: boolean
  /** true while the bank shows the row as pending (bank-linked accounts only). Absent = posted. */
  pending?: boolean
  /** true on a business-list row filed by hand with a household category (found at read time, never changed). */
  purposeMismatch?: boolean }
/** What pairing changes on a row: it is the row's classification as it stood before it was paired. */
export type UnpairedFields = Pick<Txn, 'kind' | 'categoryId' | 'categorySource' | 'confidence' | 'needsReview' | 'reviewReason'>
export interface TxnInsert extends Txn { importId: string; statementEnd: IsoDate | null
  counterpartyLast4: string | null; bankRef: string | null
  /** Set on a row the planner paired: its classification and no pair, before pairing. The SQL load inserts
   *  this and then pairs both sides together, so a pair either lands on both rows or on neither. */
  unpaired?: UnpairedFields }
export interface PairCandidate { id: string; accountId: string; postedDate: IsoDate; amountCents: Cents
  kind: TxnKind; counterpartyLast4: string | null; pairId: string | null }
export interface PlanContext { accounts: Account[]; rules: MerchantRule[]; pairCandidates: PairCandidate[]
  existingIds?: ReadonlySet<string>
  /** Earlier person- or rule-made categories (history.ts), so a statement row is categorized the way a synced row is. Optional: none = rules only. */
  history?: import('./history').History
  /** The same evidence from business accounts, for a business account's statement. */
  businessHistory?: import('./history').History | null
  /** The target database's business accounts. When given it decides each account's purpose (the load never writes it). */
  businessAccountIds?: ReadonlySet<string> }
export interface ImportPlan { importId: string; sourceLabel: string; createdBy: string; createdAt: string; rowsIn: number
  people: Person[]; accounts: Account[]; categories: Category[]; rules: MerchantRule[]
  statements: StatementFacts[]; txns: TxnInsert[]; pairs: Array<[string, string]> }

export type PersonFilter = 'all' | string
export interface AccessResponse { ok: true; email: string }
export interface MetaResponse { people: Person[]; accounts: Account[]; categories: Category[]
  range: { min: IsoDate | null; max: IsoDate | null } }
export interface SummaryQuery { from: IsoDate; to: IsoDate; person: PersonFilter; category?: string
  /** A store's display name (the store-level slice key), not a merchant key: several keys can share one name. */
  merchant?: string; groupBy?: 'merchant' | 'account'
  /** Account id; second drill level when the pie is grouped by account. */
  account?: string; purpose?: AccountPurpose
  /** Business only, under a Schedule C line: one category under it, or the line's own id for rows filed on the line. */
  sub?: string }
/** `date` and `merchant` come only with purchase slices (the pie builds a short legend label from them). */
export interface SummarySlice { key: string; label: string; netCents: Cents; count: number; date?: IsoDate; merchant?: string }
export interface SummaryResponse { level: 'category' | 'merchant' | 'purchase'; slices: SummarySlice[]
  totalCents: Cents; reviewCount: number }
export interface TxnQuery { from: IsoDate; to: IsoDate; person: PersonFilter; category?: string; merchant?: string
  review?: boolean; scope: 'spending' | 'all'; cursor?: string; limit?: number
  /** Ask for `TxnPage.facets` with the first page (no cursor). */
  facets?: boolean
  /** Account id; second drill level when the pie is grouped by account. */
  account?: string; purpose?: AccountPurpose
  /** As `SummaryQuery.sub`. */
  sub?: string }
/** The table's Merchant and Category filter choices over the whole range (not just the loaded pages): stores by merchant key
 *  (the value the filter keeps) with a display name, and category ids ('__none__' = uncategorized). */
export interface TxnFacets { merchants: { key: string; label: string }[]; categories: string[] }
/** One row of the year-to-date table: a Schedule C line (`taxLine` as printed on the form), or, with no `taxLine`, a category
 *  that is on no line ('__none__' = uncategorized). */
export interface BusinessLine { id: string; label: string; taxLine: string | null; netCents: Cents; count: number }
export type BusinessMoveType = 'draw' | 'contribution' | 'between_business'
/** A transfer on a business account, or a debt, card or loan payment from it or between it and a household account;
 *  `amountCents` is the business row's (negative = out of it). `unlinked`: a card or loan payment, or money transferred in
 *  from outside, whose other account is not known. `returned`: a payment that came back; it comes off its draw or
 *  contribution total. */
export interface BusinessMove { id: string; date: IsoDate; accountId: string; pairAccountId: string | null; label: string
  amountCents: Cents; type: BusinessMoveType; unlinked: boolean; returned: boolean }
/** GET /api/budget/business?year=&person=. `drawsCents` and `contributionsCents` are net of returns (below zero when more came
 *  back than went) and cover every move, also past the
 *  ones listed (`movesCount` > `moves.length`). `note` goes with every tax figure. */
export interface BusinessYearResponse { year: number; from: IsoDate; to: IsoDate; note: string
  lines: BusinessLine[]; totalCents: Cents
  /** Money received on business accounts (Schedule C line 1). */
  grossReceiptsCents: Cents
  moves: BusinessMove[]; movesCount: number; drawsCents: Cents; contributionsCents: Cents }
export interface TxnPage { rows: Txn[]; nextCursor: string | null; facets?: TxnFacets }
export interface TxnPatch { categoryId?: string | null; kind?: TxnKind; note?: string | null; included?: boolean; expectedUpdatedAt: string }
export interface TxnPatchResponse { txn: Txn }
/** POST /api/budget/categories. `created` is false when a category of that name (any letter case) already existed: it comes back as is. */
/** `parentId` (a Schedule C line, `sc-`) makes a business category under it. */
export interface CategoryCreateRequest { name: string; parentId?: string }
export interface CategoryCreateResponse { category: Category; created: boolean }
/** GET /api/budget/transactions/similar?id=: other purchases of the same merchant the person may want in the same category. */
export type SimilarMixedReason = 'payment_service' | 'shared_name' | 'many_categories'
export interface SimilarRow {
  id: string; postedDate: IsoDate; amountCents: Cents; merchantName: string; description: string; accountId: string; kind: TxnKind
  categoryId: string | null; categorySource: Txn['categorySource']; updatedAt: string; note: string | null
  /** A person chose this row's category (never pre-ticked). */
  personSet: boolean
  /** A data-fix script chose it (manual, no person edit). */
  scriptSet: boolean
  /** Same amount (sign included) as the source row. */
  sameAmount: boolean
  /** Server's default tick: not person-set, and not script-set on a mixed merchant. */
  suggestTick: boolean
}
export interface SimilarResponse {
  source: { id: string; merchantKey: string; amountCents: Cents; categoryId: string | null }
  mixed: boolean; mixedReasons: SimilarMixedReason[]
  rows: SimilarRow[]
  /** More than the cap matched: `rows` holds the newest ones. */
  truncated: boolean
  ruleOffer: { allowed: boolean; reason?: string }
}
/** POST /api/budget/transactions/similar: `items` carry the updated_at the client last saw; a stale or other-merchant row is left alone. */
export interface SimilarApply {
  sourceId: string; categoryId: string | null
  items: Array<{ id: string; expectedUpdatedAt: string }>
  makeRule?: boolean
}
export interface SimilarApplyResponse {
  changed: Array<{ id: string; updatedAt: string }>
  conflicts: Array<{ id: string; current: Txn | null }>
  rule?: { id: string; created: boolean }
}
export interface RuleFromEdit { txnId: string; scope: 'merchant' | 'merchant_store' }
export interface RuleResponse { rule: MerchantRule; reapplied: number }
/** Where a debt balance came from: a statement file, a person typing it in, or the bank link (debt_balances.entered_by 'sync:plaid'). */
export type DebtSource = 'statement' | 'manual' | 'bank'
export interface DebtSlice { accountId: string; label: string; kind: AccountKind; last4: string | null
  personId: string | null; balanceCents: Cents | null; asOf: IsoDate | null; source: DebtSource | null
  aprBp: number | null; creditLimitCents: Cents | null
  /** Cosigned (debt_terms): shown, but kept out of the total owed and the pie. Absent = not cosigned. */
  cosigned?: boolean
  /** What kind of debt this is and where that came from (debtType.ts). `kind` stays the account's own kind. */
  debtType: DebtType; debtTypeFrom: DebtTypeFrom }
export interface DebtsResponse { debts: DebtSlice[] }
export interface DebtDetail { account: Account
  history: Array<{ asOf: IsoDate; balanceCents: Cents; source: DebtSource; aprBp?: number | null }>
  periods: Array<{ periodEnd: IsoDate; aprBp: number | null; interestCents: Cents | null
    principalPaidCents: Cents | null; advancesCents: Cents | null }>
  payments: Array<{ id: string; postedDate: IsoDate; amountCents: Cents; principalCents: Cents | null; interestCents: Cents | null }>
  /** Paperwork facts (null until the private load writes a row), the newest statement's extras, and its promos. */
  terms: DebtTerms | null
  latest: LatestStatement | null
  promos: StatementPromo[] }
export interface ManualBalance { asOf: IsoDate; balanceCents: Cents; aprBp?: number | null }
/** migrations/gss-budget/0002_loans.sql. `debt_terms`: one row per debt, written only by the private load. */
export type PaymentEvery = 'monthly' | 'semimonthly' | 'biweekly'
export interface DebtTerms { accountId: string; originalCents: Cents | null; openedOn: IsoDate | null; maturityOn: IsoDate | null
  termMonths: number | null; paymentCents: Cents | null; paymentEvery: PaymentEvery | null; cosigned: boolean
  updatedAt: string; updatedBy: string }
/** The two `statements` columns 0002 adds (NULL = not printed or not loaded yet), keyed by the statement's primary key. `escrowCents` is the escrow part of the period's payment, not the escrow account balance. */
export interface StatementExtras { accountId: string; periodEnd: IsoDate; escrowCents: Cents | null; payoffCents: Cents | null }
/** `statement_promos`: a promotional or deferred-interest balance printed on one statement; `seq` orders them (1..50). */
export interface StatementPromo { accountId: string; periodEnd: IsoDate; seq: number; balanceCents: Cents
  aprBp: number | null; endsOn: IsoDate | null; deferredInterestCents: Cents | null }
/** The newest statement of a debt (by period end, whether or not it printed a closing balance) and what it printed. */
export interface LatestStatement { periodEnd: IsoDate; minDueCents: Cents | null; dueDate: IsoDate | null
  payoffCents: Cents | null; escrowCents: Cents | null; interestCents: Cents | null }
/** GET /api/budget/loans: one row per debt in scope; `payments` has one entry per month of `months`, zero months included. */
export interface LoanRow extends DebtSlice { terms: DebtTerms | null; latest: LatestStatement | null; promos: StatementPromo[]
  payments: Array<{ month: string; amountCents: Cents }> }
export interface LoansResponse { debts: LoanRow[]; months: string[] }
export type BudgetErrorCode = 'budget_denied' | 'bad_request' | 'not_found' | 'conflict' | 'method_not_allowed'
  | 'too_large' | 'budget_db_missing' | 'auth_not_configured'
export interface ApiError { error: BudgetErrorCode; message?: string; current?: Txn }

// U1 <-> U2: BudgetSection renders <BudgetTable v-bind="BudgetTableProps" @edited="..."/>
export interface BudgetTableProps { query: TxnQuery; categories: Category[]; accounts: Account[]
  canEdit: boolean; refreshKey: number; highlightId?: string | null
  /** For the search/filter/sort toolbar above the table (all optional: without them the toolbar still works, it just
   *  has no person choices and no saved state): the people, the signed-in login (the key of its saved toolbar), the period. */
  people?: Person[]; accountEmail?: string; bounds?: { from: IsoDate; to: IsoDate }
  /** Which saved toolbar this table reads and writes (default household). Fixed for the life of the component:
   *  BudgetSection remounts the table on a page change. */
  prefsScope?: 'household' | 'business' }
/** `postedDate`: the one row an edit changed; absent when it may have changed more. */
export interface BudgetEditedEvent { txnId: string; ruleApplied: boolean; reapplied: number; postedDate?: IsoDate
  /** False: no category, kind or included switch changed (a plain confirm), so no total moved. */
  figures?: boolean }

// Bank links (ADR 0009). Owned by the lead like the rest of this file.
export type BankItemStatus = 'active' | 'needs_reconnect' | 'pending_disconnect' | 'revoked' | 'removed'
export type BankAccountSync = 'unmapped' | 'on' | 'off'
export interface BankAccountView { id: string; name: string; mask: string | null; type: string; subtype: string | null
  sync: BankAccountSync; accountId: string | null; syncFrom: IsoDate | null
  balanceCents: Cents | null; availableCents: Cents | null; limitCents: Cents | null; balanceAsOf: string | null
  /** The mapped Budget account's purpose; null = unmapped. */
  purpose: AccountPurpose | null }
export interface BankItemView { id: string; institutionName: string | null; status: BankItemStatus; mine: boolean
  newAccounts: boolean; lastOkAt: string | null; lastError: string | null; syncRequested: boolean
  accounts: BankAccountView[] }
export interface BankDroppedRow { txnId: string; postedDate: IsoDate; amountCents: Cents; description: string; accountId: string }
export interface BanksStatus { configured: boolean; linkEnabled: boolean
  slots: { used: number; limit: number; left: number }; items: BankItemView[]; dropped: BankDroppedRow[] }
export const BANKS_CONSENT_VERSION = 1
export const PLAID_SLOT_LIMIT = 10

// Assets (net worth). The API shapes for /api/budget/assets and /api/budget/assets/trend; the pure model is ./assets.ts.
export type AssetType = 'cash' | 'savings' | 'investment' | 'retirement' | 'property'
export type TaxType = 'taxable' | 'retirement'
export type ReturnPeriod = '1y' | '3y' | '5y' | '10y' | 'since_inception' | 'month' | 'quarter' | 'ytd' | 'range'
export type ReturnMethod = 'time_weighted' | 'money_weighted' | 'not_stated'
/** A past return as the account's statement or page printed it (asset_returns). Shown, never used in the math. asOf null = not printed. */
export interface AssetReturn { bp: number; basis: 'per_year' | 'total'; period: ReturnPeriod; from: string | null; to: string | null
  asOf: string | null; method: ReturnMethod; source: string; readOn: string }
export interface AssetRow { ref: { kind: 'bank' | 'manual'; id: string }; label: string; mask: string | null; assetType: AssetType
  taxType: TaxType | null; propertyKind: 'home' | 'vehicle' | 'other' | null; personId: string | null; balanceCents: number | null
  asOf: string | null
  /** The mapped Budget account is a business account (typed-in assets never are). */
  business: boolean
  /** Linked: balance older than 3 days, or the Item needs reconnecting. */
  stale: boolean
  counted: boolean; canEdit: boolean; overridden: boolean
  /** Effective: the person's choice when set, else the automatic one (assets.ts noWithdrawDefault). False = not a what-if column. */
  canWithdraw: boolean
  /** The person's choice: true, false, or null = automatic. */
  withdrawSet: boolean | null
  /** Why the automatic choice is "can't withdraw", or null when it is "can withdraw". */
  withdrawAutoWhy: 'health' | 'giving' | null
  /** Saved yearly return or interest, basis points; null = none saved. */
  rateBp: number | null
  /** The bank's APY (linked deposit accounts), basis points; null = the bank sent none (always null for a typed asset). */
  apyBp: number | null
  /** Saved past returns, newest read first; left out when there are none. */
  returns?: AssetReturn[] }
/** Where a debt's what-if payment came from, in the order the server tries them (budgetDb.ts mapMinPayment). */
export type MinPaymentSource = 'statement' | 'statement_loan' | 'bank_min' | 'bank_monthly' | 'terms' | 'terms_biweekly' | 'terms_semimonthly' | 'payments' | 'bank_last'
export interface AssetsResponse { assetsCents: number; debtsCents: number; netWorthCents: number; cosignedCents: number
  byType: Array<{ type: AssetType | 'business'; cents: number; count: number }>; byTax: { taxable: number; retirement: number; property: number }
  assets: AssetRow[]; debts: Array<DebtSlice & { aprSource: 'statement' | 'bank' | 'typed' | 'account' | null
    /**
     * The monthly payment the what-if starts from, when known. First source with a value above 0: the newest statement's payment
     * (a card's bank min due when that is for a newer statement), the bank's min due, the bank's next monthly payment, a loan-terms
     * payment (one paid every two weeks or twice a month is converted to a month), the median of the last 3 full months' payments (all 3 above 0), the bank's last payment. The newest
     * statement's escrow is taken off every source but the terms payment (`minPaymentLessEscrow`).
     */
    minPaymentCents?: number | null; minPaymentSource?: MinPaymentSource | null; minPaymentLessEscrow?: boolean }>; firstDay: string | null
  /** Debts that look like one real account counted twice: keep = the statement side, copy = the bank-fed side (debtType.ts findDebtDuplicates). canMerge: the asking user owns the copy's bank link, the merge route's rule. */
  possibleDuplicates: Array<{ keepId: string; copyId: string; canMerge: boolean }> }
export interface AssetTrendResponse { from: string; to: string; firstDay: string | null
  points: Array<{ day: string; assetsCents: number; debtsCents: number; netWorthCents: number; byType: Record<AssetType, number> }> }
/** A person's tax profile, typed in from last year's W-2 boxes (GET /api/budget/tax-profile; migrations/gss-budget/0012_tax_profiles.sql). */
export interface TaxProfile { personId: string; w2Year: number; filingStatus: FilingStatus; wagesCents: number; stateWagesCents: number | null
  stateTaxCents: number | null; spouseId: string | null; birthYear: number | null; updatedAt: string }
/** The PUT body of /api/budget/tax-profile: a profile without its stamp. */
export type TaxProfileInput = Omit<TaxProfile, 'updatedAt'>
