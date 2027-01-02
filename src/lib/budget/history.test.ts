// The history layer of the categorizer (history.ts) and its place in classifyRow: rules, then the person's history, then the
// keyword map. Every merchant and amount is made up.
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { buildHistory, historyKeysFor, lookupHistory, unambiguous, type HistoryRow } from './history'
import { HISTORY_SQL, LITERAL_READ_MAX, historyArgs, historyFromRows, historySqlLiteral, windowsArgLength } from './historyRead'
import { classifyRow, type RowToClassify } from './classifyRow'
import { planImport } from './import'
import { merchantKey } from './merchant'
import { normalizeDescription } from './normalize'
import { ACCOUNTS, emptyContext, row, SEED, syntheticRequest } from './__fixtures__/synthetic'
import type { Account, ImportRequest, MerchantRule } from './types'

const chk = ACCOUNTS.find((a) => a.id === 'chk-a')!
const card = ACCOUNTS.find((a) => a.id === 'card-a')!
const keyOf = (text: string) => merchantKey(normalizeDescription(text).clean)

/** Evidence rows for a made-up merchant text: `n` rows of `categoryId` filed by `source`. */
const ev = (text: string, categoryId: string, source: string, count = 1): HistoryRow => {
  const mk = keyOf(text)
  return { merchantKey: mk.key, merchantName: mk.name, categoryId, source, count }
}

const rule = (over: Partial<MerchantRule> & { merchantKey: string }): MerchantRule => ({
  id: 'rule-' + over.merchantKey, storeNo: null, accountId: null, amountMinCents: null, amountMaxCents: null, setCategoryId: null, setKind: null,
  debtAccountId: null, displayName: null, confidence: 90, review: false, reviewReason: null, source: 'edit', active: true, ...over,
})

const spend = (description: string, over: Partial<RowToClassify> = {}): RowToClassify =>
  ({ description, amountCents: -2500, postedDate: '2026-11-20', ...over })
const classify = (r: RowToClassify, rules: MerchantRule[] = [], history = buildHistory([]), account: Account = chk, accounts: Account[] = ACCOUNTS) =>
  classifyRow(r, account, accounts, rules, new Set<string>(), { history })

// "Zebra Widgets" and "Quokka Supply" carry no keyword the keyword map knows, so a category here can only come from history or a rule.
const ZEBRA = 'ZEBRA WIDGETS #4417'
const QUOKKA = 'QUOKKA SUPPLY CO'

describe('unambiguous: when evidence is enough', () => {
  const tally = (rows: HistoryRow[], text = ZEBRA) => buildHistory(rows).byKey.get(keyOf(text).key)!
  it('a single manual pick counts, a single rule row does not', () => {
    expect(unambiguous(tally([ev(ZEBRA, 'shopping', 'manual')]))).toBe('shopping')
    expect(unambiguous(tally([ev(ZEBRA, 'shopping', 'rule')]))).toBeNull()
  })
  it('two agreeing rows count; a 1-1 split does not', () => {
    expect(unambiguous(tally([ev(ZEBRA, 'shopping', 'rule', 2)]))).toBe('shopping')
    expect(unambiguous(tally([ev(ZEBRA, 'shopping', 'manual'), ev(ZEBRA, 'dining', 'manual')]))).toBeNull()
  })
  it('80% wins (4 of 5), a 3-2 split does not', () => {
    expect(unambiguous(tally([ev(ZEBRA, 'shopping', 'manual', 4), ev(ZEBRA, 'dining', 'manual', 1)]))).toBe('shopping')
    expect(unambiguous(tally([ev(ZEBRA, 'shopping', 'manual', 3), ev(ZEBRA, 'dining', 'manual', 2)]))).toBeNull()
  })
  it("'auto' and 'none' rows are never evidence, however many", () => {
    const h = buildHistory([ev(ZEBRA, 'shopping', 'auto', 50), ev(ZEBRA, 'shopping', 'none', 5)])
    expect(h.byKey.size).toBe(0)
    expect(h.byName.size).toBe(0)
    // and they do not dilute real evidence either
    const mixed = buildHistory([ev(ZEBRA, 'shopping', 'manual', 1), ev(ZEBRA, 'dining', 'auto', 9)])
    expect(unambiguous(mixed.byKey.get(keyOf(ZEBRA).key)!)).toBe('shopping')
  })
  it('a row with no category is ignored', () => {
    expect(buildHistory([{ ...ev(ZEBRA, '', 'manual') }]).byKey.size).toBe(0)
  })
})

describe('lookupHistory: key first, then name', () => {
  it('a key hit decides; the name tier is not consulted', () => {
    const h = buildHistory([ev(ZEBRA, 'shopping', 'manual')])
    expect(lookupHistory(h, [keyOf(ZEBRA).key], [keyOf(ZEBRA).name])).toEqual({ categoryId: 'shopping', tier: 'key' })
  })
  it('falls to the shown name when the key has no evidence (a different wording, same shown name)', () => {
    // Same shown name "Zebra Widgets" filed under another key (an older wording).
    const h = buildHistory([{ merchantKey: 'zebra-widgets-old', merchantName: 'Zebra Widgets', categoryId: 'pets', source: 'manual', count: 1 }])
    expect(lookupHistory(h, ['zebra-widgets'], ['Zebra Widgets'])).toEqual({ categoryId: 'pets', tier: 'name' })
    expect(lookupHistory(h, ['zebra-widgets'], ['  zebra   WIDGETS '])).toEqual({ categoryId: 'pets', tier: 'name' })
  })
  it('ambiguous key evidence gives nothing and does not fall through to a name that would say otherwise', () => {
    const h = buildHistory([
      ev(ZEBRA, 'shopping', 'manual'), ev(ZEBRA, 'dining', 'manual'), // key: split
      { merchantKey: 'zebra-widgets-old', merchantName: keyOf(ZEBRA).name, categoryId: 'pets', source: 'manual', count: 3 }, // same name elsewhere: clear
    ])
    expect(lookupHistory(h, [keyOf(ZEBRA).key], [keyOf(ZEBRA).name])).toBeNull()
  })
  it('no history at all gives nothing', () => {
    expect(lookupHistory(null, ['a'], ['A'])).toBeNull()
    expect(lookupHistory(undefined, ['a'], ['A'])).toBeNull()
  })
})

describe('historyKeysFor: the keys one read must cover', () => {
  it('each text own key, deduplicated, skipping empty and hidden-merchant texts', () => {
    const keys = historyKeysFor([ZEBRA, 'ZEBRA WIDGETS #9', null, undefined, '', 'SQ *'], [])
    expect(keys).toEqual([keyOf(ZEBRA).key])
  })
  it("adds the key of a rule whose display name is the text's shown name, but not an inactive rule's", () => {
    const rules = [
      rule({ merchantKey: 'zebra-co', displayName: 'Zebra Widgets' }),
      rule({ merchantKey: 'zebra-off', displayName: 'Zebra Widgets', active: false }),
    ]
    expect(historyKeysFor([ZEBRA], rules).sort()).toEqual([keyOf(ZEBRA).key, 'zebra-co'].sort())
  })
  it('stops at the cap', () => {
    const texts = Array.from({ length: 30 }, (_, i) => `MERCHANT${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} STORE`)
    expect(historyKeysFor(texts, [], 5).length).toBe(5)
  })
})

describe('classifyRow with history', () => {
  const hist = (...rows: HistoryRow[]) => buildHistory(rows)

  it('without history the row stays uncategorized and low confidence (the old behaviour)', () => {
    const c = classify(spend(ZEBRA))
    expect(c.cat.categoryId).toBeNull()
    expect(c.cat.categorySource).toBe('none')
    expect(c.flags).toEqual({ needsReview: true, reason: 'low_confidence' })
    expect(c.historyTier).toBeNull()
  })

  it('a history hit sets the category as auto, above the low_confidence threshold, and is not flagged', () => {
    const c = classify(spend(ZEBRA), [], hist(ev(ZEBRA, 'shopping', 'manual', 2)))
    expect(c.cat).toMatchObject({ categoryId: 'shopping', categorySource: 'auto', kind: 'spend' })
    expect(c.confidence).toBeGreaterThanOrEqual(40) // review.ts flags a spend below 40 as low_confidence
    expect(c.flags).toEqual({ needsReview: false, reason: null })
    expect(c.historyTier).toBe('key')
  })

  it("a rule's category beats history", () => {
    const k = keyOf(ZEBRA).key
    const c = classify(spend(ZEBRA), [rule({ merchantKey: k, setCategoryId: 'pets' })], hist(ev(ZEBRA, 'shopping', 'manual', 3)))
    expect(c.cat).toMatchObject({ categoryId: 'pets', categorySource: 'rule' })
    expect(c.historyTier).toBeNull()
  })

  it('a rule that sets only a kind (no category) lets history supply the category', () => {
    const k = keyOf(ZEBRA).key
    const c = classify(spend(ZEBRA), [rule({ merchantKey: k, setKind: 'spend' })], hist(ev(ZEBRA, 'shopping', 'manual', 2)))
    expect(c.cat).toMatchObject({ categoryId: 'shopping', categorySource: 'auto' })
  })

  it('key history beats name history', () => {
    const h = hist(
      ev(ZEBRA, 'shopping', 'manual', 2), // this key
      { merchantKey: 'zebra-widgets-old', merchantName: keyOf(ZEBRA).name, categoryId: 'pets', source: 'manual', count: 5 }, // same name, other key
    )
    const c = classify(spend(ZEBRA), [], h)
    expect(c.cat.categoryId).toBe('shopping')
    expect(c.historyTier).toBe('key')
  })

  it('name history answers when the key has none', () => {
    const h = hist({ merchantKey: 'zebra-widgets-old', merchantName: keyOf(ZEBRA).name, categoryId: 'pets', source: 'manual', count: 2 })
    const c = classify(spend(ZEBRA), [], h)
    expect(c.cat).toMatchObject({ categoryId: 'pets', categorySource: 'auto' })
    expect(c.historyTier).toBe('name')
  })

  it('ambiguous history gives no category, and the name tier does not override ambiguous key evidence', () => {
    const h = hist(
      ev(ZEBRA, 'shopping', 'manual'), ev(ZEBRA, 'dining', 'manual'),
      { merchantKey: 'zebra-widgets-old', merchantName: keyOf(ZEBRA).name, categoryId: 'pets', source: 'manual', count: 4 },
    )
    const c = classify(spend(ZEBRA), [], h)
    expect(c.cat.categoryId).toBeNull()
    expect(c.flags.reason).toBe('low_confidence')
    expect(c.historyTier).toBeNull()
  })

  it("'auto' rows are never evidence", () => {
    const c = classify(spend(ZEBRA), [], hist(ev(ZEBRA, 'shopping', 'auto', 10)))
    expect(c.cat.categoryId).toBeNull()
  })

  it('a single manual pick counts', () => {
    expect(classify(spend(ZEBRA), [], hist(ev(ZEBRA, 'pets', 'manual'))).cat.categoryId).toBe('pets')
  })

  it("a merchant_name hint hits when the description's own key has no evidence", () => {
    const h = hist(ev(QUOKKA, 'shopping', 'manual', 2))
    expect(classify(spend('CARD PURCHASE 0042 ODD WORDING')).cat.categoryId).toBeNull()
    const c = classify(spend('CARD PURCHASE 0042 ODD WORDING', { merchantHint: 'Quokka Supply Co' }), [], h)
    expect(c.cat).toMatchObject({ categoryId: 'shopping', categorySource: 'auto' })
    expect(c.historyTier).toBe('key')
  })

  it("the description's key is tried before the hint's", () => {
    const h = hist(ev(ZEBRA, 'shopping', 'manual', 2), ev(QUOKKA, 'pets', 'manual', 2))
    expect(classify(spend(ZEBRA, { merchantHint: 'Quokka Supply Co' }), [], h).cat.categoryId).toBe('shopping')
  })

  it("a merchant_name hint also reaches a rule on the hint's key", () => {
    const rules = [rule({ merchantKey: keyOf(QUOKKA).key, setCategoryId: 'pets' })]
    const c = classify(spend('CARD PURCHASE 0042 ODD WORDING', { merchantHint: 'Quokka Supply Co' }), rules)
    expect(c.cat).toMatchObject({ categoryId: 'pets', categorySource: 'rule' })
  })

  it('history beats the keyword map', () => {
    // "SUPERMARKET" would give groceries; the person filed this merchant under shopping.
    const text = 'ZEBRA SUPERMARKET'
    expect(classify(spend(text)).cat.categoryId).toBe('groceries')
    expect(classify(spend(text), [], hist(ev(text, 'shopping', 'manual', 2))).cat.categoryId).toBe('shopping')
  })

  it('non-category kinds stay uncategorized even with history for the merchant key', () => {
    const text = 'ONLINE TRANSFER TO ACCT 9999'
    const h = hist(ev(text, 'shopping', 'manual', 5))
    const c = classify(spend(text), [], h)
    expect(c.cat.kind).not.toBe('spend')
    expect(c.cat.categoryId).toBeNull()
    expect(c.cat.categorySource).toBe('none')
    // a card payment and income, whatever the source's wording
    for (const kindHint of ['card_payment', 'income', 'transfer'] as const) {
      const r = classify(spend(ZEBRA, { kindHint }), [], hist(ev(ZEBRA, 'shopping', 'manual', 5)))
      expect(r.cat.kind).toBe(kindHint)
      expect(r.cat.categoryId).toBeNull()
      expect(r.cat.categorySource).toBe('none')
    }
    // a refund is a category kind: history applies
    const refund = classify(spend(ZEBRA, { amountCents: 2500, kindHint: 'refund' }), [], hist(ev(ZEBRA, 'shopping', 'manual', 2)), card)
    expect(refund.cat).toMatchObject({ kind: 'refund', categoryId: 'shopping' })
  })

  it('a hidden merchant (aggregator) does not use history', () => {
    const text = 'SQ *'
    const mk = keyOf(text)
    expect(mk.aggregator).toBe(true)
    const h = hist({ merchantKey: mk.key, merchantName: mk.name, categoryId: 'shopping', source: 'manual', count: 5 })
    const c = classify(spend(text), [], h)
    expect(c.cat.categoryId).toBeNull()
    expect(c.flags.reason).toBe('hidden_merchant')
  })

  it('the Plaid-hint slot (plaidCategoryId) sits after history and before the keyword map', () => {
    const run = (extras: { history?: ReturnType<typeof buildHistory>; plaidCategoryId?: string | null }, text: string) =>
      classifyRow(spend(text), chk, ACCOUNTS, [], new Set(), extras).cat.categoryId
    expect(run({ plaidCategoryId: 'utilities' }, ZEBRA)).toBe('utilities')
    expect(run({ plaidCategoryId: 'utilities' }, 'ZEBRA SUPERMARKET')).toBe('utilities') // beats the keyword map
    expect(run({ plaidCategoryId: 'utilities', history: hist(ev(ZEBRA, 'shopping', 'manual', 2)) }, ZEBRA)).toBe('shopping') // history beats it
  })
})

describe('statement import applies PlanContext.history', () => {
  const NOW = '2026-12-05T10:00:00.000Z'
  const req = (): ImportRequest => ({ importId: 'imp-hist', sourceLabel: 's', seed: { accounts: SEED.accounts, people: SEED.people }, statements: [
    { accountId: 'chk-a', periodStart: '2026-11-01', periodEnd: '2026-11-30', rows: [row('2026-11-12', -4200, ZEBRA)] }] })

  it('files a statement row under the person\'s earlier choice, as auto, unflagged', async () => {
    const history = buildHistory([ev(ZEBRA, 'shopping', 'manual', 2)])
    const p = await planImport(req(), emptyContext({ history }), 'tester@example.com', NOW)
    expect(p.txns[0]).toMatchObject({ categoryId: 'shopping', categorySource: 'auto', needsReview: false })
  })

  it('without history in the context the same row stays uncategorized (rules only)', async () => {
    const p = await planImport(req(), emptyContext(), 'tester@example.com', NOW)
    expect(p.txns[0]).toMatchObject({ categoryId: null, categorySource: 'none', needsReview: true, reviewReason: 'low_confidence' })
  })

  it('the shared synthetic request is unchanged by an empty history', async () => {
    const a = await planImport(syntheticRequest(), emptyContext(), 'tester@example.com', NOW)
    const b = await planImport(syntheticRequest(), emptyContext({ history: buildHistory([]) }), 'tester@example.com', NOW)
    expect(b.txns).toEqual(a.txns)
  })
})

describe('historyRead: the shared read (rows to evidence, quoted literal, size cap)', () => {
  it('historyFromRows maps the read columns: key rows feed both tiers, name-only rows feed the name tier only', () => {
    const h = historyFromRows([
      { merchant_key: 'made-up-grocer', merchant_name: 'Made Up Grocer', category_id: 'groceries', category_source: 'manual', by_key: 1, n: 3 },
      { merchant_key: 'made-up-grocer', merchant_name: 'Made Up Grocer', category_id: 'dining', category_source: 'rule', by_key: '1', n: '1' },
      { merchant_key: 'other-key', merchant_name: 'Made Up Grocer', category_id: 'groceries', category_source: 'manual', by_key: 0, n: 2 },
      { merchant_key: 'made-up-grocer', merchant_name: 'Made Up Grocer', category_id: 'shopping', category_source: 'auto', by_key: 1, n: 9 },
    ])
    const key = h.byKey.get('made-up-grocer')!
    expect(key).toMatchObject({ total: 4, manual: 3 })
    expect(Object.fromEntries(key.byCategory)).toEqual({ groceries: 3, dining: 1 }) // 'auto' rows are no evidence; counts are numbers
    expect(h.byKey.has('other-key')).toBe(false)
    const name = [...h.byName.values()][0]
    expect(name.total).toBe(6)
    expect(h.byName.size).toBe(1)
  })

  it('historyArgs gives null when no text has a merchant key, else the keys and names', () => {
    expect(historyArgs([], [])).toBeNull()
    expect(historyArgs([null, undefined, ''], [])).toBeNull()
    const a = historyArgs(['MADE UP GROCER #4417'], [])!
    expect(a.keys).toContain(keyOf('MADE UP GROCER #4417').key)
    expect(a.names.length).toBeGreaterThan(0)
  })

  it("historySqlLiteral splices both arrays as quoted JSON, doubles a ' inside a key, and leaves no placeholder", () => {
    const sql = historySqlLiteral(["o'made-up", 'plain'], ["made up o'grocer"])
    expect(sql).not.toMatch(/\?[12]/)
    expect(sql).toContain(`'["o''made-up","plain"]'`)
    expect(sql).toContain(`'["made up o''grocer"]'`)
    // The SQL still runs, and finds the row by the key that holds the quote.
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE transactions (merchant_key TEXT, merchant_name TEXT, category_id TEXT, category_source TEXT, kind TEXT, account_id TEXT); CREATE TABLE accounts (id TEXT PRIMARY KEY, purpose TEXT)')
    db.exec("INSERT INTO transactions (merchant_key, merchant_name, category_id, category_source, kind) VALUES ('o''made-up', 'Made Up Grocer', 'groceries', 'manual', 'spend'), ('o''made-up', 'Made Up Grocer', 'groceries', 'manual', 'spend'), ('unrelated', 'Unrelated', 'dining', 'manual', 'spend')")
    expect(db.prepare(sql).all()).toEqual([expect.objectContaining({ merchant_key: "o'made-up", category_id: 'groceries', by_key: 1, n: 2 })])
  })

  it('a placeholder-looking key is data, never a placeholder: one pass, no re-expansion', () => {
    const sql = historySqlLiteral(['?2'], ['x'])
    expect(sql).toContain(`'["?2"]'`)
  })

  it('throws above the 28,000-character cap and not at a size just under it', () => {
    expect(LITERAL_READ_MAX).toBe(28_000)
    expect(HISTORY_SQL.length).toBeLessThan(LITERAL_READ_MAX)
    const fits = Array.from({ length: 150 }, (_, i) => `mk-test-${String(i).padStart(4, '0')}-${'a'.repeat(40)}`)
    expect(historySqlLiteral(fits, []).length).toBeLessThanOrEqual(LITERAL_READ_MAX)
    const big = Array.from({ length: 600 }, (_, i) => `mk-test-${String(i).padStart(4, '0')}-${'a'.repeat(40)}`)
    expect(() => historySqlLiteral(big, [])).toThrow(RangeError)
  })

  it('the cap counts Windows quote escaping: a read whose raw text fits but whose escaped command line does not is refused', () => {
    expect(windowsArgLength('a"b')).toBe(3 + 1 + 2)
    expect(windowsArgLength('\\"')).toBe(2 + 2 + 2) // a backslash before a quote doubles, then the quote escapes
    const keys = (n: number) => Array.from({ length: n }, (_, i) => `mk-${String(i).padStart(4, '0')}-${'a'.repeat(15)}`)
    let n = 1
    while (n < 2000) { try { historySqlLiteral(keys(n), []) } catch { break } n++ }
    expect(n).toBeLessThan(2000)
    const fit = historySqlLiteral(keys(n - 1), [])
    const per = fit.length - historySqlLiteral(keys(n - 2), []).length
    expect(fit.length + per).toBeLessThanOrEqual(LITERAL_READ_MAX) // by raw length alone one more key would still fit
    expect(windowsArgLength(fit)).toBeLessThanOrEqual(LITERAL_READ_MAX)
    expect(windowsArgLength(fit) - fit.length).toBeGreaterThan(per) // the escaping costs more than a key's worth
  })
})
