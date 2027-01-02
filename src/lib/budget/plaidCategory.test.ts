// Plaid's category as a Budget category hint (plaidCategory.ts): when it counts (confidence), what it may name (spending only), how a
// Plaid name maps to a Budget label, and where it sits in the classifier's order (rules > history > Plaid > keyword map). Made-up data.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PFC_V1_DETAILED, PFC_V2_DETAILED } from './__fixtures__/pfcTaxonomy'
import { classifyRow } from './classifyRow'
import { buildHistory } from './history'
import {
  PFC_BUSINESS_MAP, PFC_CONFIDENCE, parsePfc, pfcBusinessCategoryId, pfcCategoryName, pfcUsable, resolvePfcBusinessCategory, resolvePfcCategory,
  resolvePfcFor, type Pfc,
} from './plaidCategory'
import type { Account, MerchantRule } from './types'

const pfc = (detailed: string | null, primary: string | null = null, confidence: string | null = 'VERY_HIGH', version: string | null = 'v2'): Pfc => ({ primary, detailed, confidence, version })
const CATS = [
  { id: 'groceries', label: 'Groceries' }, { id: 'fuel', label: 'Fuel' }, { id: 'dining', label: 'Dining' }, { id: 'fees', label: 'Fees' },
  { id: 'shopping', label: 'Shopping' }, { id: 'transport', label: 'Transport' }, { id: 'travel', label: 'Travel' }, { id: 'other', label: 'Other' },
]

describe('parsePfc', () => {
  it('reads the four fields Plaid sends', () => {
    expect(parsePfc({ primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES', confidence_level: 'HIGH', version: 'v2' }))
      .toEqual({ primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES', confidence: 'HIGH', version: 'v2' })
  })
  it('gives null for a missing or non-object value, and null for a field of the wrong shape', () => {
    expect(parsePfc(undefined)).toBeNull()
    expect(parsePfc(null)).toBeNull()
    expect(parsePfc('FOOD')).toBeNull()
    expect(parsePfc({})).toBeNull()
    expect(parsePfc({ primary: 'food and drink', detailed: 'x y', confidence_level: 'high', version: '2' })).toBeNull()
    expect(parsePfc({ primary: 'FOOD_AND_DRINK', detailed: 'nope', confidence_level: 'HIGH' })).toEqual({ primary: 'FOOD_AND_DRINK', detailed: null, confidence: 'HIGH', version: null })
  })
})

describe('pfcCategoryName: confidence', () => {
  it.each(['VERY_HIGH', 'HIGH'])('%s confidence maps', (c) => {
    expect(pfcCategoryName(pfc('FOOD_AND_DRINK_GROCERIES', 'FOOD_AND_DRINK', c))).toBe('Groceries')
  })
  it.each(['MEDIUM', 'LOW', 'UNKNOWN', null, 'SURE'])('%s confidence gives nothing', (c) => {
    expect(pfcCategoryName(pfc('FOOD_AND_DRINK_GROCERIES', 'FOOD_AND_DRINK', c))).toBeNull()
  })
  it('gives nothing for no category at all', () => {
    expect(pfcCategoryName(null)).toBeNull()
    expect(pfcCategoryName(undefined)).toBeNull()
  })
})

describe('pfcCategoryName: what maps', () => {
  it.each([
    ['FOOD_AND_DRINK_GROCERIES', 'Groceries'], ['FOOD_AND_DRINK_RESTAURANT', 'Dining'], ['TRANSPORTATION_GAS', 'Fuel'],
    ['TRANSPORTATION_PARKING', 'Transport'], ['RENT_AND_UTILITIES_WATER', 'Utilities'], ['GENERAL_SERVICES_INSURANCE', 'Insurance'],
    ['MEDICAL_PHARMACIES_AND_SUPPLEMENTS', 'Health'], ['GENERAL_MERCHANDISE_ONLINE_MARKETPLACES', 'Shopping'], ['BANK_FEES_ATM_FEES', 'Fees'],
  ])('%s -> %s (a detailed name wins over its primary)', (d, label) => {
    expect(pfcCategoryName(pfc(d, d.split('_').slice(0, 1).join('_')))).toBe(label)
  })
  it('maps the v2-only detailed names, and the v1 names of the same meaning', () => {
    expect(pfcCategoryName(pfc('BANK_FEES_LATE_FEES', 'BANK_FEES', 'HIGH', 'v2'))).toBe('Fees')
    expect(pfcCategoryName(pfc('BANK_FEES_CASH_ADVANCE', 'BANK_FEES', 'HIGH', 'v2'))).toBe('Fees')
    expect(pfcCategoryName(pfc('BANK_FEES_OVERDRAFT_FEES', 'BANK_FEES', 'HIGH', 'v1'))).toBe('Fees')
    expect(pfcCategoryName(pfc('FOOD_AND_DRINK_GROCERIES', 'FOOD_AND_DRINK', 'HIGH', 'v1'))).toBe('Groceries')
  })
  it('falls back to the primary only where every detailed kind under it fits', () => {
    expect(pfcCategoryName(pfc('TRAVEL_FLIGHTS', 'TRAVEL'))).toBe('Travel')
    expect(pfcCategoryName(pfc('TRANSPORTATION_BIKES_AND_SCOOTERS', 'TRANSPORTATION'))).toBe('Transport')
    expect(pfcCategoryName(pfc(null, 'TRAVEL'))).toBe('Travel')
    expect(pfcCategoryName(pfc('FOOD_AND_DRINK_VENDING_MACHINES', 'FOOD_AND_DRINK'))).toBeNull() // a primary with a mixed list is not a fallback
    expect(pfcCategoryName(pfc('TRAVEL_FLIGHTS', 'FOOD_AND_DRINK'))).toBeNull() // a detailed name under another primary is not trusted
  })
  it('gives null for a spending name nobody mapped', () => {
    expect(pfcCategoryName(pfc('ENTERTAINMENT_CASINOS_AND_GAMBLING', 'ENTERTAINMENT'))).toBeNull()
    expect(pfcCategoryName(pfc('PERSONAL_CARE_HAIR_AND_BEAUTY', 'PERSONAL_CARE'))).toBeNull()
  })
  it.each([
    ['INCOME_WAGES', 'INCOME'], ['TRANSFER_IN_DEPOSIT', 'TRANSFER_IN'], ['TRANSFER_OUT_SAVINGS', 'TRANSFER_OUT'],
    ['LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', 'LOAN_PAYMENTS'], ['LOAN_PAYMENTS_MORTGAGE_PAYMENT', 'LOAN_PAYMENTS'], ['LOAN_DISBURSEMENTS_PERSONAL', 'LOAN_DISBURSEMENTS'], ['OTHER_OTHER', 'OTHER'],
  ])('%s never takes a category from Plaid', (d, p) => {
    expect(pfcCategoryName(pfc(d, p))).toBeNull()
    expect(pfcCategoryName(pfc(null, p))).toBeNull()
  })
})

describe('resolvePfcCategory', () => {
  it('finds the active category by label, in any letter case', () => {
    expect(resolvePfcCategory(pfc('FOOD_AND_DRINK_GROCERIES', 'FOOD_AND_DRINK'), CATS)).toBe('groceries')
    expect(resolvePfcCategory(pfc('FOOD_AND_DRINK_GROCERIES', 'FOOD_AND_DRINK'), [{ id: 'g2', label: ' GROCERIES ' }])).toBe('g2')
  })
  it('gives null when the category was renamed, archived or never made, and for a hint that maps to nothing', () => {
    expect(resolvePfcCategory(pfc('FOOD_AND_DRINK_GROCERIES', 'FOOD_AND_DRINK'), [{ id: 'groceries', label: 'Food shop' }])).toBeNull()
    expect(resolvePfcCategory(pfc('FOOD_AND_DRINK_GROCERIES', 'FOOD_AND_DRINK'), [])).toBeNull()
    expect(resolvePfcCategory(pfc('ENTERTAINMENT_MUSEUMS_AND_GALLERIES', 'ENTERTAINMENT'), CATS)).toBeNull()
  })
})

describe('resolvePfcCategory: business categories', () => {
  it('a Plaid Travel never resolves to sc-travel', () => {
    const travel = pfc('TRAVEL_LODGING', 'TRAVEL')
    expect(pfcCategoryName(travel)).toBe('Travel')
    expect(resolvePfcCategory(travel, [{ id: 'sc-travel', label: 'Travel' }])).toBeNull()
    expect(resolvePfcCategory(travel, [{ id: 'bu-travel', label: 'Travel' }, { id: 'sc-travel', label: 'Travel' }, { id: 'travel', label: 'Travel' }])).toBe('travel')
  })
})

describe('business map', () => {
  const primaryOf = (d: string): string => ['FOOD_AND_DRINK', 'GENERAL_SERVICES', 'GENERAL_MERCHANDISE', 'RENT_AND_UTILITIES', 'TRAVEL', 'TRANSPORTATION', 'BANK_FEES'].find((p) => d.startsWith(`${p}_`))!
  const of = (d: string, confidence: string | null = 'VERY_HIGH') => pfc(d, primaryOf(d), confidence)

  // The seeded Schedule C rows, read from the migration that makes them: transactions.category_id has a foreign key.
  const seed = readFileSync('migrations/gss-budget/0018_business_categories.sql', 'utf8')
  const insert = seed.slice(seed.indexOf('INSERT INTO categories (id, label, sort, tax_line)'))
  const SEEDED = [...insert.slice(0, insert.indexOf(';')).matchAll(/\('(sc-[a-z-]+)',/g)].map((m) => m[1])
  const LINES = SEEDED.map((id) => ({ id, label: id }))

  const ROWS: Array<[string, string]> = [
    ['GENERAL_SERVICES_ACCOUNTING_AND_FINANCIAL_PLANNING', 'sc-legal'], ['GENERAL_SERVICES_CONSULTING_AND_LEGAL', 'sc-legal'],
    ['GENERAL_SERVICES_INSURANCE', 'sc-insurance'], ['GENERAL_SERVICES_POSTAGE_AND_SHIPPING', 'sc-office'], ['GENERAL_MERCHANDISE_OFFICE_SUPPLIES', 'sc-office'],
    ['GENERAL_MERCHANDISE_ELECTRONICS', 'sc-supplies'], ['RENT_AND_UTILITIES_INTERNET_AND_CABLE', 'sc-utilities'], ['RENT_AND_UTILITIES_TELEPHONE', 'sc-utilities'],
    ['RENT_AND_UTILITIES_GAS_AND_ELECTRICITY', 'sc-utilities'], ['TRAVEL_FLIGHTS', 'sc-travel'], ['TRAVEL_LODGING', 'sc-travel'], ['TRAVEL_RENTAL_CARS', 'sc-travel'],
    ['TRANSPORTATION_TAXIS_AND_RIDE_SHARES', 'sc-travel'], ['FOOD_AND_DRINK_RESTAURANT', 'sc-meals'], ['TRANSPORTATION_GAS', 'sc-car'], ['TRANSPORTATION_PARKING', 'sc-car'],
    ['TRANSPORTATION_TOLLS', 'sc-car'], ['BANK_FEES_INTEREST_CHARGE', 'sc-int-other'], ['BANK_FEES_CASH_ADVANCE', 'sc-int-other'], ['BANK_FEES_ATM_FEES', 'sc-other'],
    ['BANK_FEES_FOREIGN_TRANSACTION_FEES', 'sc-other'], ['BANK_FEES_INSUFFICIENT_FUNDS', 'sc-other'], ['BANK_FEES_OVERDRAFT_FEES', 'sc-other'],
    ['BANK_FEES_OTHER_BANK_FEES', 'sc-other'], ['BANK_FEES_LATE_FEES', 'sc-other'],
  ]

  it.each(ROWS)('%s -> %s', (d, id) => {
    expect(pfcBusinessCategoryId(of(d))).toBe(id)
  })
  it('has exactly the 25 listed codes', () => {
    expect(ROWS).toHaveLength(25)
    expect(Object.keys(PFC_BUSINESS_MAP).sort()).toEqual(ROWS.map(([d]) => d).sort())
  })
  it('every mapped code is in the taxonomy list, v1 or v2', () => {
    for (const d of Object.keys(PFC_BUSINESS_MAP)) expect(PFC_V1_DETAILED.includes(d) || PFC_V2_DETAILED.includes(d), d).toBe(true)
    for (const d of ['BANK_FEES_LATE_FEES', 'BANK_FEES_CASH_ADVANCE']) {
      expect(PFC_V2_DETAILED).toContain(d)
      expect(PFC_V1_DETAILED).not.toContain(d)
    }
  })
  it('every map value is a seeded sc- id, and no later migration archives or removes one', () => {
    expect(SEEDED).toHaveLength(26)
    for (const id of Object.values(PFC_BUSINESS_MAP)) expect(SEEDED, id).toContain(id)
    const later = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql') && f > '0018_business_categories.sql')
    for (const f of later) {
      const sql = readFileSync(`migrations/gss-budget/${f}`, 'utf8').replace(/--.*$/gm, '')
      expect(sql, f).not.toMatch(/(UPDATE|DELETE\s+FROM)\s+categories/i)
    }
  })
  it('business map only at HIGH or VERY_HIGH', () => {
    for (const c of ['VERY_HIGH', 'HIGH']) expect(pfcBusinessCategoryId(of('TRAVEL_LODGING', c))).toBe('sc-travel')
    for (const c of ['MEDIUM', 'LOW', 'UNKNOWN', null]) expect(pfcBusinessCategoryId(of('TRAVEL_LODGING', c))).toBeNull()
    expect(pfcBusinessCategoryId(null)).toBeNull()
    expect(pfcBusinessCategoryId(undefined)).toBeNull()
  })
  it('interest and cash advance go to 16c, other bank fees to 27b', () => {
    expect(pfcBusinessCategoryId(of('BANK_FEES_INTEREST_CHARGE'))).toBe('sc-int-other')
    expect(pfcBusinessCategoryId(of('BANK_FEES_CASH_ADVANCE'))).toBe('sc-int-other')
    expect(pfcBusinessCategoryId(of('BANK_FEES_OTHER_BANK_FEES'))).toBe('sc-other')
  })
  it('gives nothing for an unlisted code, a bare primary or a detailed name under another primary', () => {
    expect(pfcBusinessCategoryId(of('FOOD_AND_DRINK_GROCERIES'))).toBeNull()
    expect(pfcBusinessCategoryId(pfc(null, 'TRAVEL'))).toBeNull()
    expect(pfcBusinessCategoryId(pfc('TRAVEL_FLIGHTS', 'FOOD_AND_DRINK'))).toBeNull()
    expect(pfcBusinessCategoryId(pfc('TRAVEL_FLIGHTS', null))).toBe('sc-travel')
    expect(pfcBusinessCategoryId(pfc('constructor', null))).toBeNull()
  })
  it.each([
    ['INCOME_WAGES', 'INCOME'], ['TRANSFER_IN_DEPOSIT', 'TRANSFER_IN'], ['TRANSFER_OUT_SAVINGS', 'TRANSFER_OUT'],
    ['LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', 'LOAN_PAYMENTS'], ['LOAN_PAYMENTS_MORTGAGE_PAYMENT', 'LOAN_PAYMENTS'], ['LOAN_DISBURSEMENTS_PERSONAL', 'LOAN_DISBURSEMENTS'], ['OTHER_OTHER', 'OTHER'],
  ])('%s never maps for business', (d, p) => {
    expect(pfcBusinessCategoryId(pfc(d, p))).toBeNull()
    expect(pfcUsable(pfc(d, p))).toBe(false)
  })
  it('resolvePfcBusinessCategory gives null for an archived or missing line, and never returns a household id', () => {
    const lodging = of('TRAVEL_LODGING')
    expect(resolvePfcBusinessCategory(lodging, LINES)).toBe('sc-travel')
    expect(resolvePfcBusinessCategory(lodging, LINES.filter((c) => c.id !== 'sc-travel'))).toBeNull()
    expect(resolvePfcBusinessCategory(lodging, [])).toBeNull()
    expect(resolvePfcBusinessCategory(lodging, CATS)).toBeNull()
    for (const [d] of ROWS) expect(resolvePfcBusinessCategory(of(d), [...CATS, ...LINES])).toMatch(/^sc-/)
  })
  it('resolvePfcFor keeps personal rows on the household map', () => {
    const meal = of('FOOD_AND_DRINK_RESTAURANT')
    const all = [...CATS, ...LINES]
    expect(resolvePfcFor('personal', meal, all)).toBe('dining')
    expect(resolvePfcFor('business', meal, all)).toBe('sc-meals')
  })
  it('pfcUsable is true when either map has something', () => {
    expect(pfcUsable(of('GENERAL_SERVICES_CONSULTING_AND_LEGAL'))).toBe(true) // business only
    expect(pfcCategoryName(of('GENERAL_SERVICES_CONSULTING_AND_LEGAL'))).toBeNull()
    expect(pfcUsable(of('FOOD_AND_DRINK_GROCERIES'))).toBe(true) // household only
    expect(pfcUsable(of('TRAVEL_LODGING', 'LOW'))).toBe(false)
    expect(pfcUsable(null)).toBe(false)
  })
})

describe('classifyRow order: rule > history > Plaid > keyword', () => {
  const acct: Account = { id: 'chk', label: 'Checking', kind: 'checking', personId: null, last4: null, isDebt: false, inSpending: true, creditLimitCents: null, aprBp: null, purpose: 'personal' }
  const row = (desc: string, amountCents = -2500) => ({ description: desc, amountCents, postedDate: '2026-11-20' })
  const rule = (key: string, category: string): MerchantRule => ({
    id: 'r1', merchantKey: key, storeNo: null, accountId: null, amountMinCents: null, amountMaxCents: null, setCategoryId: category, setKind: null,
    debtAccountId: null, displayName: null, confidence: 90, review: false, reviewReason: null, source: 'edit', active: true,
  })
  const cls = (r: ReturnType<typeof row>, rules: MerchantRule[], extras: Parameters<typeof classifyRow>[5] = {}) => classifyRow(r, acct, [acct], rules, new Set(), extras)
  const hist = (desc: string, cat: string) => buildHistory([{ merchantKey: cls(row(desc), []).mk.key, merchantName: cls(row(desc), []).mk.name, categoryId: cat, source: 'manual' }])

  it('Plaid fills an unknown merchant: auto, below a history hit and above the review line', () => {
    const c = cls(row('Zebra Widgets'), [], { plaidCategoryId: 'dining' })
    expect(c.cat).toMatchObject({ categoryId: 'dining', categorySource: 'auto' })
    expect(c.confidence).toBe(PFC_CONFIDENCE)
    expect(PFC_CONFIDENCE).toBeGreaterThan(40)
    expect(PFC_CONFIDENCE).toBeLessThan(55)
    expect(c.flags.needsReview).toBe(false)
  })
  it('history beats Plaid', () => {
    const c = cls(row('Zebra Widgets'), [], { history: hist('Zebra Widgets', 'shopping'), plaidCategoryId: 'dining' })
    expect(c.cat.categoryId).toBe('shopping')
  })
  it("a person's rule beats history and Plaid", () => {
    const key = cls(row('Zebra Widgets'), []).mk.key
    const c = cls(row('Zebra Widgets'), [rule(key, 'fees')], { history: hist('Zebra Widgets', 'shopping'), plaidCategoryId: 'dining' })
    expect(c.cat).toMatchObject({ categoryId: 'fees', categorySource: 'rule' })
  })
  it('Plaid beats the keyword map', () => {
    const keywordOnly = cls(row('Corner Grocery Mart'), [])
    expect(keywordOnly.cat.categoryId).toBe('groceries') // the control: the keyword map knows this one
    const c = cls(row('Corner Grocery Mart'), [], { plaidCategoryId: 'dining' })
    expect(c.cat.categoryId).toBe('dining')
  })
  it('never categorizes a non-spending row (a deposit) from Plaid', () => {
    const c = cls(row('Zebra Widgets', 250_000), [], { plaidCategoryId: 'dining' })
    expect(c.cat.kind).not.toBe('spend')
    expect(c.cat.categoryId).toBeNull()
  })
})
