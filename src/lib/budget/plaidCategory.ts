// Plaid's own category (personal_finance_category, "PFC") as a hint for the Budget category of a bank-synced row (stage 2 of the
// bank-sync categorization fix; docs/adr/0009-bank-links-plaid.md). Pure and I/O-free.
//
// Order in classifyRow: the person's rules, then the person's history, then THIS hint, then the keyword map, then Needs review.
// So a person's own past choice always beats Plaid. A hint is used only when Plaid is confident (VERY_HIGH or HIGH, which Plaid
// defines as over 98% and over 90% sure) and the category is one of our spending categories; transfers, loan payments, income and
// the like never take a category from here (and categorize() gives a non-spending kind none anyway).
//
// The map is by Budget category NAME (the seeded labels), resolved at run time against the categories the Budget has now: a category
// that was renamed, archived or never made simply gives no hint, so the hint can never name an id the table lacks. Detailed names
// first, then the primary where every detailed kind under it fits. Only clear meanings are mapped; everything else is null and
// falls to the keyword map and Needs review. Detailed names are the same in taxonomy v1 and v2 except where listed below.
// Business rows use their own map, by detailed code to a Schedule C line id (`sc-`), resolved against the live category list.

import { isBusinessCategory } from './business'
import type { AccountPurpose } from './types'

/** Plaid's PFC as stored on bank_txns (pfc_primary, pfc_detailed, pfc_confidence, pfc_version); every field may be null. */
export interface Pfc { primary: string | null; detailed: string | null; confidence: string | null; version: string | null }

const shape = (v: unknown, re: RegExp): string | null => (typeof v === 'string' && re.test(v) ? v : null)

/** The PFC object of one Plaid transaction as the columns take it; a field that is not the expected shape becomes null. */
export function parsePfc(v: unknown): Pfc | null {
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  const pfc: Pfc = {
    primary: shape(o.primary, /^[A-Z][A-Z_]{0,59}$/),
    detailed: shape(o.detailed, /^[A-Z][A-Z0-9_]{0,89}$/),
    confidence: shape(o.confidence_level, /^[A-Z][A-Z_]{0,19}$/),
    version: shape(o.version, /^v\d{1,2}$/),
  }
  return pfc.primary || pfc.detailed || pfc.confidence || pfc.version ? pfc : null
}

/** The only confidence levels trusted: Plaid's "more than 98%" and "more than 90%". MEDIUM, LOW and UNKNOWN give no hint. */
export const PFC_TRUSTED = ['VERY_HIGH', 'HIGH']

/**
 * The confidence a Plaid-hinted category saves with. Above the low_confidence line (40, review.ts), so a hint that Plaid is sure of
 * does not itself send the row to Needs review, and below 55 (a history hit or the keyword map, rules.ts), so the person's own
 * history stays the stronger evidence. The row is saved 'auto', so it never counts as history evidence for later rows.
 */
export const PFC_CONFIDENCE = 50

const DETAILED: Record<string, string> = {
  FOOD_AND_DRINK_GROCERIES: 'Groceries',
  FOOD_AND_DRINK_RESTAURANT: 'Dining',
  FOOD_AND_DRINK_COFFEE: 'Dining',
  FOOD_AND_DRINK_FAST_FOOD: 'Dining',
  GENERAL_MERCHANDISE_CLOTHING_AND_ACCESSORIES: 'Shopping',
  GENERAL_MERCHANDISE_DEPARTMENT_STORES: 'Shopping',
  GENERAL_MERCHANDISE_ELECTRONICS: 'Shopping',
  GENERAL_MERCHANDISE_OFFICE_SUPPLIES: 'Shopping',
  GENERAL_MERCHANDISE_ONLINE_MARKETPLACES: 'Shopping',
  GENERAL_MERCHANDISE_SPORTING_GOODS: 'Shopping',
  GENERAL_MERCHANDISE_BOOKSTORES_AND_NEWSSTANDS: 'Shopping',
  GENERAL_MERCHANDISE_PET_SUPPLIES: 'Shopping',
  HOME_IMPROVEMENT_FURNITURE: 'Shopping',
  HOME_IMPROVEMENT_HARDWARE: 'Shopping',
  TRANSPORTATION_GAS: 'Fuel',
  TRANSPORTATION_PARKING: 'Transport',
  TRANSPORTATION_PUBLIC_TRANSIT: 'Transport',
  TRANSPORTATION_TAXIS_AND_RIDE_SHARES: 'Transport',
  TRANSPORTATION_TOLLS: 'Transport',
  RENT_AND_UTILITIES_RENT: 'Housing',
  RENT_AND_UTILITIES_GAS_AND_ELECTRICITY: 'Utilities',
  RENT_AND_UTILITIES_INTERNET_AND_CABLE: 'Utilities',
  RENT_AND_UTILITIES_SEWAGE_AND_WASTE_MANAGEMENT: 'Utilities',
  RENT_AND_UTILITIES_TELEPHONE: 'Utilities',
  RENT_AND_UTILITIES_WATER: 'Utilities',
  RENT_AND_UTILITIES_OTHER_UTILITIES: 'Utilities',
  MEDICAL_DENTAL_CARE: 'Health',
  MEDICAL_EYE_CARE: 'Health',
  MEDICAL_NURSING_CARE: 'Health',
  MEDICAL_PHARMACIES_AND_SUPPLEMENTS: 'Health',
  MEDICAL_PRIMARY_CARE: 'Health',
  MEDICAL_OTHER_MEDICAL: 'Health',
  GENERAL_SERVICES_INSURANCE: 'Insurance',
  GENERAL_SERVICES_CHILDCARE: 'Kids',
  GOVERNMENT_AND_NON_PROFIT_DONATIONS: 'Gifts & giving',
  BANK_FEES_ATM_FEES: 'Fees',
  BANK_FEES_FOREIGN_TRANSACTION_FEES: 'Fees',
  BANK_FEES_INSUFFICIENT_FUNDS: 'Fees',
  BANK_FEES_OVERDRAFT_FEES: 'Fees',
  BANK_FEES_OTHER_BANK_FEES: 'Fees',
  BANK_FEES_LATE_FEES: 'Fees', // v2 only
  BANK_FEES_CASH_ADVANCE: 'Fees', // v2 only
}

/** Primary fallbacks: only where every detailed kind under the primary fits (the explicit detailed names above win first). */
const PRIMARY: Record<string, string> = {
  TRANSPORTATION: 'Transport', // BIKES_AND_SCOOTERS, OTHER_TRANSPORTATION; GAS is mapped to Fuel above
  TRAVEL: 'Travel', // FLIGHTS, LODGING, RENTAL_CARS, OTHER_TRAVEL
}

/** Never take a category from Plaid: money that moves, not money spent (the classifier's own kinds decide these). */
const NEVER = ['INCOME', 'TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENTS', 'LOAN_DISBURSEMENTS', 'OTHER']
const isNever = (pfc: Pfc): boolean => NEVER.includes(pfc.primary ?? '') || NEVER.some((p) => (pfc.detailed ?? '').startsWith(`${p}_`))

/** The Budget category NAME Plaid's category stands for, or null (not confident, not a spending category, not clearly mapped). */
export function pfcCategoryName(pfc: Pfc | null | undefined): string | null {
  if (!pfc || !PFC_TRUSTED.includes(pfc.confidence ?? '') || isNever(pfc)) return null
  if (pfc.detailed && DETAILED[pfc.detailed]) return DETAILED[pfc.detailed]
  // A detailed name under a primary that has an explicit detailed list but is not in it (a new Plaid name) stays unmapped; only the
  // primaries whose every kind fits fall back. A detailed name of another primary than `primary` is not trusted either.
  if (pfc.primary && PRIMARY[pfc.primary] && (!pfc.detailed || pfc.detailed.startsWith(`${pfc.primary}_`))) return PRIMARY[pfc.primary]
  return null
}

/** The id of the active household category (by label, any letter case) Plaid's category maps to, or null. Business ids are skipped:
 * their labels repeat household ones (Travel, Utilities). */
export function resolvePfcCategory(pfc: Pfc | null | undefined, categories: ReadonlyArray<{ id: string; label: string }>): string | null {
  const name = pfcCategoryName(pfc)
  if (!name) return null
  const want = name.toLocaleLowerCase()
  return categories.find((c) => !isBusinessCategory(c.id) && c.label.trim().toLocaleLowerCase() === want)?.id ?? null
}

/** Business rows: Plaid's detailed code to a Schedule C line id (migration 0018). A first guess a person can change. No primary
 * fallback: a code that is not listed gives nothing, and nothing maps to sc-taxes. */
export const PFC_BUSINESS_MAP: Readonly<Record<string, string>> = {
  GENERAL_SERVICES_ACCOUNTING_AND_FINANCIAL_PLANNING: 'sc-legal',
  GENERAL_SERVICES_CONSULTING_AND_LEGAL: 'sc-legal',
  GENERAL_SERVICES_INSURANCE: 'sc-insurance',
  GENERAL_SERVICES_POSTAGE_AND_SHIPPING: 'sc-office',
  GENERAL_MERCHANDISE_OFFICE_SUPPLIES: 'sc-office',
  GENERAL_MERCHANDISE_ELECTRONICS: 'sc-supplies',
  RENT_AND_UTILITIES_INTERNET_AND_CABLE: 'sc-utilities',
  RENT_AND_UTILITIES_TELEPHONE: 'sc-utilities',
  RENT_AND_UTILITIES_GAS_AND_ELECTRICITY: 'sc-utilities',
  TRAVEL_FLIGHTS: 'sc-travel',
  TRAVEL_LODGING: 'sc-travel',
  TRAVEL_RENTAL_CARS: 'sc-travel',
  TRANSPORTATION_TAXIS_AND_RIDE_SHARES: 'sc-travel',
  FOOD_AND_DRINK_RESTAURANT: 'sc-meals',
  TRANSPORTATION_GAS: 'sc-car',
  TRANSPORTATION_PARKING: 'sc-car',
  TRANSPORTATION_TOLLS: 'sc-car',
  BANK_FEES_INTEREST_CHARGE: 'sc-int-other',
  BANK_FEES_CASH_ADVANCE: 'sc-int-other', // v2 only (v1 sends it as OTHER_BANK_FEES)
  BANK_FEES_ATM_FEES: 'sc-other',
  BANK_FEES_FOREIGN_TRANSACTION_FEES: 'sc-other',
  BANK_FEES_INSUFFICIENT_FUNDS: 'sc-other',
  BANK_FEES_OVERDRAFT_FEES: 'sc-other',
  BANK_FEES_OTHER_BANK_FEES: 'sc-other',
  BANK_FEES_LATE_FEES: 'sc-other', // v2 only
}

/** The `sc-` id Plaid's category maps to for a business row, or null (not confident, never a category, not listed, or a detailed
 * name under another primary). */
export function pfcBusinessCategoryId(pfc: Pfc | null | undefined): string | null {
  if (!pfc || !PFC_TRUSTED.includes(pfc.confidence ?? '') || isNever(pfc)) return null
  if (!pfc.detailed || !Object.hasOwn(PFC_BUSINESS_MAP, pfc.detailed)) return null
  if (pfc.primary && !pfc.detailed.startsWith(`${pfc.primary}_`)) return null
  return PFC_BUSINESS_MAP[pfc.detailed]
}

/** The same, only when that line is among the active categories, so an archived line gives nothing and a write never fails its
 * foreign key. */
export function resolvePfcBusinessCategory(pfc: Pfc | null | undefined, categories: ReadonlyArray<{ id: string }>): string | null {
  const id = pfcBusinessCategoryId(pfc)
  return id !== null && categories.some((c) => c.id === id) ? id : null
}

/** Plaid's hint for a row of an account with this purpose: a Schedule C line for business, a household category otherwise. */
export function resolvePfcFor(purpose: AccountPurpose, pfc: Pfc | null | undefined, categories: ReadonlyArray<{ id: string; label: string }>): string | null {
  return purpose === 'business' ? resolvePfcBusinessCategory(pfc, categories) : resolvePfcCategory(pfc, categories)
}

/** Whether either map has something for this category, so the categories are worth reading. */
export const pfcUsable = (pfc: Pfc | null | undefined): boolean => pfcCategoryName(pfc) !== null || pfcBusinessCategoryId(pfc) !== null
