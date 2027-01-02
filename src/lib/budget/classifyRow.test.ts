// The account-purpose rule in the row classifier (ADR 0015). Made-up merchants only.
import { describe, expect, it } from 'vitest'
import { classifyRow } from './classifyRow'
import { historyFromRows } from './historyRead'
import { merchantKey } from './merchant'
import { normalizeDescription } from './normalize'
import type { Account, MerchantRule } from './types'

const account = (id: string, purpose: Account['purpose']): Account => ({
  id, label: id, kind: 'checking', personId: null, last4: null, isDebt: false, inSpending: true, creditLimitCents: null, aprBp: null, purpose,
})
const personal = account('chk', 'personal')
const business = account('biz', 'business')
const keyOf = (text: string) => merchantKey(normalizeDescription(text).clean)
const filed = (text: string, categoryId: string) => historyFromRows([
  { merchant_key: keyOf(text).key, merchant_name: keyOf(text).name, category_id: categoryId, category_source: 'manual', purpose: 'personal', by_key: 1, n: 3 },
  { merchant_key: keyOf(text).key, merchant_name: keyOf(text).name, category_id: categoryId, category_source: 'manual', purpose: 'personal', by_key: 0, n: 3 },
])
const rule = (text: string, setCategoryId: string): MerchantRule => ({
  id: `rule-${setCategoryId}`, merchantKey: keyOf(text).key, storeNo: null, accountId: null, amountMinCents: null, amountMaxCents: null,
  setCategoryId, setKind: null, debtAccountId: null, displayName: null, confidence: 95, review: false, reviewReason: null, source: 'edit', active: true,
})
const row = (description: string) => ({ description, amountCents: -1500, postedDate: '2026-12-01' })
const run = (description: string, on: Account, rules: MerchantRule[] = [], history = filed(description, 'shopping'), accounts = [on]) =>
  classifyRow(row(description), on, accounts, rules, new Set(), { history })

describe('classifyRow and the account purpose', () => {
  it('personal-merchant match on a business account goes to Needs review', () => {
    const r = run('ZEBRA WIDGETS', business)
    expect(r.cat).toMatchObject({ categoryId: null, categorySource: 'none' })
    expect(r.flags.needsReview).toBe(true)
  })

  it('business category never suggested on a personal account', () => {
    const r = run('ZEBRA WIDGETS', personal, [rule('ZEBRA WIDGETS', 'sc-22')])
    expect(r.cat).toMatchObject({ categoryId: 'shopping', ruleId: null })
  })

  it('a business rule files a business row', () => {
    const r = run('ZEBRA WIDGETS', business, [rule('ZEBRA WIDGETS', 'bu-supplies')])
    expect(r.cat).toMatchObject({ categoryId: 'bu-supplies', categorySource: 'rule' })
  })

  it.each(['ZEBRA WIDGETS', 'QUOKKA SUPPLY CO', 'SHELL OIL 4417', 'NETFLIX.COM'])('personal-account results are the same as today: %s', (description) => {
    const alone = run(description, personal)
    const beside = run(description, personal, [rule(description, 'bu-supplies')], filed(description, 'shopping'), [personal, business])
    expect(beside).toEqual(alone)
  })
})
