// Plaid's own category (personal_finance_category, "PFC") in the bank sync (stage 2a of the categorization fix): it is stored on the
// bank_txns mapping when a row is added, modified or posted in place; it is a category hint after rules and history; the re-categorize
// pass reads the stored one on the join it already makes; the name tier of the history read files a row whose shown name matches;
// and none of it adds a query to an idle tick or a sync that inserts nothing. Plaid is a stub, D1 is the fake over the real
// migrations, every merchant, amount and id is made up. (The mapping table itself: src/lib/budget/plaidCategory.test.ts.)
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { merchantKey } from '../../../src/lib/budget/merchant'
import { normalizeDescription } from '../../../src/lib/budget/normalize'
import { SQL, syncItem } from '../src/apply'
import { handleScheduled } from '../src/index'
import { createPlaidClient } from '../src/plaid'
import { recategorize } from '../src/recategorize'
import { sealToken, type Keys } from '../src/store'
import type { Env } from '../src/env'

const secret = (v: string) => ({ get: async () => v })
const SYNC = 'https://sandbox.plaid.com/transactions/sync'
const MIN = 60_000
const ACCESS = 'access-sandbox-test-token'
const KEY = btoa('0123456789abcdef0123456789abcdef')
const KEYS: Keys = { current: KEY, old: null }
const OWNER = 'owner@example.com'
const ITEM = 'i00000000000000a1'
const BA_CHK = 'b00000000000000a1'
const OLD = '2026-11-20T10:00:00.000Z'
const keyOf = (text: string) => merchantKey(normalizeDescription(text).clean)

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
const page = (added: unknown[] = [], modified: unknown[] = []) => json({ added, modified, removed: [], next_cursor: 'cur-1', has_more: false })
let cents = 0
const ptxn = (id: string, over: Record<string, unknown> = {}) => ({
  transaction_id: id, account_id: 'acc-chk', amount: 10 + ++cents / 100, iso_currency_code: 'USD', date: '2026-11-20', authorized_date: null,
  name: 'Zebra Widgets', merchant_name: null, pending: false, pending_transaction_id: null, ...over,
})
/** Plaid's personal_finance_category object as the API sends it. */
const pfc = (primary: string, detailed: string, confidence: string, version = 'v2') => ({ personal_finance_category: { primary, detailed, confidence_level: confidence, version } })
const GROCERIES = pfc('FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'HIGH')
const DINING = pfc('FOOD_AND_DRINK', 'FOOD_AND_DRINK_RESTAURANT', 'VERY_HIGH')
const GAS_MEDIUM = pfc('TRANSPORTATION', 'TRANSPORTATION_GAS', 'MEDIUM')

let db: FakeBudgetDb
let t: Date
let queue: Array<() => Response>

const env = (over: Partial<Env> = {}): Env => ({
  BUDGET_DB: db.d1, PLAID_CLIENT_ID: secret('client-id-sandbox-test'), PLAID_SECRET: secret('secret-value-sandbox-test'),
  BANKS_TOKEN_KEY: secret(KEY), PLAID_ENV: 'sandbox', ...over,
})
const stubFetch = ((url: string | URL | Request) => {
  if (String(url) !== SYNC) throw new Error(`unexpected fetch ${String(url)}`)
  const next = queue.shift()
  if (!next) throw new Error('no response queued')
  return Promise.resolve(next())
}) as typeof fetch

const run = (sql: string, ...v: unknown[]) => void (db.sqlite.prepare(sql) as any).run(...v)
const one = <T = Record<string, any>>(sql: string, ...v: unknown[]) => db.get<T>(sql, ...v)
const txnOf = (plaidId: string) => one<{ txn_id: string }>('SELECT txn_id FROM bank_txns WHERE plaid_txn_id = ?', plaidId)?.txn_id
const txn = (plaidId: string) => one('SELECT * FROM transactions WHERE id = ?', txnOf(plaidId)!)!
const stored = (plaidId: string) => one('SELECT pfc_primary, pfc_detailed, pfc_confidence, pfc_version FROM bank_txns WHERE plaid_txn_id = ?', plaidId)
const NONE = { pfc_primary: null, pfc_detailed: null, pfc_confidence: null, pfc_version: null }
const setPfc = (plaidId: string, primary: string | null, detailed: string | null, confidence: string | null, version: string | null) =>
  run('UPDATE bank_txns SET pfc_primary = ?, pfc_detailed = ?, pfc_confidence = ?, pfc_version = ? WHERE plaid_txn_id = ?', primary, detailed, confidence, version, plaidId)
const reads = (sql: string, since = 0) => db.statements.slice(since).filter((s) => s === sql).length
const historyReads = () => db.statements.filter((s) => /json_each/.test(s) && /category_source IN \('manual','rule'\)/.test(s)).length

async function seedWorld(): Promise<void> {
  const enc = await sealToken(ACCESS, ITEM, KEYS)
  run(`INSERT INTO accounts (id, label, kind) VALUES ('chk', 'Everyday Checking', 'checking')`)
  run(
    `INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, sync_cursor, initial_done,
       consent_version, consented_at, last_ok_at, liabilities_at, created_at, updated_at)
     VALUES (?, ?, 'sandbox', 'item-plaid-001', 'active', ?, ?, ?, 'cur-0', 1, 1, '2026-11-01T00:00:00Z', NULL, ?, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    ITEM, OWNER, enc.token_ct, enc.token_iv, enc.key_id, t.toISOString(),
  )
  run(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, account_id, sync, sync_from, created_at, updated_at)
       VALUES (?, ?, 'acc-chk', 'Everyday Checking', 'depository', 'chk', 'on', '2026-11-10', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`, BA_CHK, ITEM)
  run(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-stmt', 'Statements', '2026-11-05T00:00:00Z', 'seed@example.com', 1)`)
}

let seq = 0
/** An earlier purchase that a person ('manual') or a rule filed: history evidence, under an explicit key and shown name. */
function evidenceRow(key: string, name: string, categoryId: string, source: 'manual' | 'rule' | 'auto'): void {
  run(
    `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
       category_source, confidence, needs_review, updated_at, updated_by) VALUES (?, 'chk', 'imp-stmt', '2026-10-05', ?, ?, ?, ?, 'spend', 'auto', ?, ?, 90, 0, ?, 'seed@example.com')`,
    String(++seq).padStart(32, '0'), -(5000 + seq), name, key, name, categoryId, source, OLD)
}
const evidence = (desc: string, categoryId: string, source: 'manual' | 'rule' | 'auto') => { const mk = keyOf(desc); evidenceRow(mk.key, mk.name, categoryId, source) }

/** One sync of the item through syncItem (20 minutes after the last; the claim window is 15). */
async function sync(res: Response): Promise<boolean> {
  queue.push(() => res)
  t = new Date(t.getTime() + 20 * MIN)
  return syncItem(db.d1, env(), createPlaidClient({ env: env(), fetch: stubFetch, now: () => t }), KEYS, ITEM, t)
}
const pass = (budget = { used: 0 }) => recategorize(db.d1, 'sandbox', t, budget)

beforeEach(async () => {
  seq = 0
  cents = 0
  db = await createBudgetDb({ seed: false })
  t = new Date('2026-11-27T12:30:00Z') // minute 30: the hourly re-categorize window (minute < 10) is closed
  queue = []
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  await seedWorld()
})
afterEach(() => vi.restoreAllMocks())

describe('Plaid category is stored on the mapping', () => {
  it('on add: all four columns, whatever the confidence (storing is not the same as using)', async () => {
    await sync(page([ptxn('plaid-a', GROCERIES), ptxn('plaid-b', GAS_MEDIUM)]))
    expect(stored('plaid-a')).toEqual({ pfc_primary: 'FOOD_AND_DRINK', pfc_detailed: 'FOOD_AND_DRINK_GROCERIES', pfc_confidence: 'HIGH', pfc_version: 'v2' })
    expect(stored('plaid-b')).toEqual({ pfc_primary: 'TRANSPORTATION', pfc_detailed: 'TRANSPORTATION_GAS', pfc_confidence: 'MEDIUM', pfc_version: 'v2' })
  })

  it('on add without one (or with one of the wrong shape): the columns stay NULL', async () => {
    await sync(page([ptxn('plaid-a'), ptxn('plaid-b', { personal_finance_category: 'FOOD' }), ptxn('plaid-c', { personal_finance_category: { primary: 'food', confidence_level: 'high' } })]))
    for (const id of ['plaid-a', 'plaid-b', 'plaid-c']) expect(stored(id)).toEqual(NONE)
  })

  it('on modify: overwritten only when Plaid sends one; a missing or unreadable one never erases it', async () => {
    await sync(page([ptxn('plaid-a', GAS_MEDIUM)]))
    const same = { amount: 10.01 } // the row's own fields do not change: only the category does
    await sync(page([], [ptxn('plaid-a', { ...same, ...GROCERIES })]))
    expect(stored('plaid-a')).toMatchObject({ pfc_detailed: 'FOOD_AND_DRINK_GROCERIES', pfc_confidence: 'HIGH' })
    await sync(page([], [ptxn('plaid-a', same)])) // no category in the modify
    expect(stored('plaid-a')).toMatchObject({ pfc_detailed: 'FOOD_AND_DRINK_GROCERIES', pfc_confidence: 'HIGH' })
    await sync(page([], [ptxn('plaid-a', { ...same, personal_finance_category: { primary: 'x' } })])) // unreadable
    expect(stored('plaid-a')).toMatchObject({ pfc_detailed: 'FOOD_AND_DRINK_GROCERIES', pfc_confidence: 'HIGH' })
    await sync(page([], [ptxn('plaid-a', { ...same, ...DINING })]))
    expect(stored('plaid-a')).toEqual({ pfc_primary: 'FOOD_AND_DRINK', pfc_detailed: 'FOOD_AND_DRINK_RESTAURANT', pfc_confidence: 'VERY_HIGH', pfc_version: 'v2' })
  })

  it('on modify it fills a mapping that had none, and does not touch the category already saved on the row', async () => {
    await sync(page([ptxn('plaid-a')]))
    expect(txn('plaid-a')).toMatchObject({ category_id: null, category_source: 'none' })
    await sync(page([], [ptxn('plaid-a', { amount: 10.01, ...GROCERIES })]))
    expect(stored('plaid-a')).toMatchObject({ pfc_confidence: 'HIGH' })
    expect(txn('plaid-a')).toMatchObject({ category_id: null, category_source: 'none' }) // the pass files it later, the modify does not
  })

  it('a pending row posting in place: the posted category is stored on the moved mapping; none sent keeps the stored one', async () => {
    await sync(page([ptxn('plaid-p1', { pending: true, ...GAS_MEDIUM }), ptxn('plaid-p2', { pending: true, ...GAS_MEDIUM })]))
    await sync(page([ptxn('plaid-q1', { pending_transaction_id: 'plaid-p1', amount: 10.01, ...GROCERIES }), ptxn('plaid-q2', { pending_transaction_id: 'plaid-p2', amount: 10.02 })]))
    expect(txnOf('plaid-p1')).toBeUndefined()
    expect(stored('plaid-q1')).toMatchObject({ pfc_detailed: 'FOOD_AND_DRINK_GROCERIES', pfc_confidence: 'HIGH' })
    expect(stored('plaid-q2')).toMatchObject({ pfc_detailed: 'TRANSPORTATION_GAS', pfc_confidence: 'MEDIUM' })
  })
})

describe('Plaid category as the hint for a row the sync inserts', () => {
  it.each([['HIGH', GROCERIES], ['VERY_HIGH', pfc('FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'VERY_HIGH')]] as const)(
    'a %s category files an unknown merchant as auto at confidence 50, out of review', async (_c, p) => {
      await sync(page([ptxn('plaid-a', p)]))
      expect(txn('plaid-a')).toMatchObject({ category_id: 'groceries', category_source: 'auto', confidence: 50, needs_review: 0 })
    })

  it.each(['MEDIUM', 'LOW', 'UNKNOWN'])('a %s category gives no hint: the row stays uncategorized and in review', async (c) => {
    await sync(page([ptxn('plaid-a', pfc('FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', c))]))
    expect(txn('plaid-a')).toMatchObject({ category_id: null, category_source: 'none', needs_review: 1, review_reason: 'low_confidence' })
  })

  it('a money-moving category never files a category, however sure Plaid is', async () => {
    await sync(page([ptxn('plaid-a', pfc('TRANSFER_OUT', 'TRANSFER_OUT_ACCOUNT_TRANSFER', 'VERY_HIGH')), ptxn('plaid-b', pfc('INCOME', 'INCOME_WAGES', 'HIGH'))]))
    for (const id of ['plaid-a', 'plaid-b']) expect(txn(id).category_id).toBeNull()
  })

  it('taxonomy v1 and v2 names alike', async () => {
    await sync(page([ptxn('plaid-a', pfc('TRANSPORTATION', 'TRANSPORTATION_GAS', 'HIGH', 'v1')), ptxn('plaid-b', pfc('BANK_FEES', 'BANK_FEES_LATE_FEES', 'HIGH', 'v2'))]))
    expect(txn('plaid-a').category_id).toBe('fuel')
    expect(txn('plaid-b').category_id).toBe('fees')
  })

  it('a person\'s history beats it (manual evidence for the same merchant wins over Plaid)', async () => {
    evidence('Zebra Widgets', 'dining', 'manual')
    await sync(page([ptxn('plaid-a', GROCERIES)]))
    expect(txn('plaid-a')).toMatchObject({ category_id: 'dining', category_source: 'auto', confidence: 55 })
  })

  it('a rule beats it', async () => {
    run(`INSERT INTO merchant_rules (id, merchant_key, set_category_id, confidence, review, source, active, created_at, created_by)
         VALUES ('rule-zebra-000001', ?, 'fuel', 90, 0, 'edit', 1, ?, ?)`, keyOf('Zebra Widgets').key, OLD, OWNER)
    await sync(page([ptxn('plaid-a', GROCERIES)]))
    expect(txn('plaid-a')).toMatchObject({ category_id: 'fuel', category_source: 'rule', rule_id: 'rule-zebra-000001' })
  })

  it('a category the Budget renamed or archived gives no hint (it can never name an id the table lacks)', async () => {
    run(`UPDATE categories SET label = 'Food' WHERE id = 'groceries'`)
    await sync(page([ptxn('plaid-a', GROCERIES)]))
    expect(txn('plaid-a').category_id).toBeNull()
    run(`UPDATE categories SET label = 'Groceries', archived = 1 WHERE id = 'groceries'`)
    await sync(page([ptxn('plaid-b', GROCERIES)]))
    expect(txn('plaid-b').category_id).toBeNull()
  })

  it('a row Plaid filed is saved auto, so it is never history evidence for the next purchase', async () => {
    await sync(page([ptxn('plaid-a', GROCERIES)]))
    await sync(page([ptxn('plaid-b')])) // same merchant, no Plaid category
    expect(txn('plaid-b')).toMatchObject({ category_id: null, category_source: 'none' })
  })

  it('the categories are read once for the update, and only when a new row has a mappable category', async () => {
    await sync(page([ptxn('plaid-n1'), ptxn('plaid-n2', GAS_MEDIUM), ptxn('plaid-n3', pfc('OTHER', 'OTHER_OTHER', 'HIGH')), ptxn('plaid-n4', pfc('INCOME', 'INCOME_WAGES', 'HIGH'))]))
    expect(reads(SQL.categories)).toBe(0)
    await sync(page([ptxn('plaid-y1', GROCERIES), ptxn('plaid-y2', DINING), ptxn('plaid-y3', GAS_MEDIUM)]))
    expect(reads(SQL.categories)).toBe(1)
  })
})

describe('the name tier of the history read', () => {
  it('a row is filed by an earlier row of the same shown name that has a different merchant key', async () => {
    const mk = keyOf('Zebra Widgets')
    evidenceRow('zebra-widgets-old-key', mk.name, 'shopping', 'manual') // the same shop under another key
    await sync(page([ptxn('plaid-a')]))
    expect(txn('plaid-a')).toMatchObject({ category_id: 'shopping', category_source: 'auto', needs_review: 0 })
    expect(historyReads()).toBe(1) // still the one history read
  })

  it('the key tier beats the name tier', async () => {
    const mk = keyOf('Zebra Widgets')
    evidenceRow('zebra-widgets-old-key', mk.name, 'shopping', 'manual')
    evidenceRow(mk.key, mk.name, 'dining', 'manual')
    await sync(page([ptxn('plaid-a')]))
    expect(txn('plaid-a').category_id).toBe('dining')
  })

  it('an auto-filed row of the same name is not evidence', async () => {
    evidenceRow('zebra-widgets-old-key', keyOf('Zebra Widgets').name, 'shopping', 'auto')
    await sync(page([ptxn('plaid-a')]))
    expect(txn('plaid-a').category_id).toBeNull()
  })
})

describe('the re-categorize pass uses the stored Plaid category', () => {
  /** A synced row Plaid could not place with confidence, then (as stage 2b will for old rows) its category stored afterwards. */
  async function stuckRow(id = 'plaid-a'): Promise<void> {
    await sync(page([ptxn(id, GAS_MEDIUM)]))
    expect(txn(id)).toMatchObject({ category_id: null, needs_review: 1, review_reason: 'low_confidence' })
  }

  it('files the row from a stored HIGH category: auto, confidence 50, out of review', async () => {
    await stuckRow()
    setPfc('plaid-a', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'HIGH', 'v2')
    expect(await pass()).toBe(1)
    expect(txn('plaid-a')).toMatchObject({ category_id: 'groceries', category_source: 'auto', confidence: 50, needs_review: 0, review_reason: null })
  })

  it('does not file a stored MEDIUM category, nor a money-moving one', async () => {
    await stuckRow()
    await stuckRow('plaid-b')
    setPfc('plaid-b', 'TRANSFER_OUT', 'TRANSFER_OUT_ACCOUNT_TRANSFER', 'VERY_HIGH', 'v2')
    expect(await pass()).toBe(0)
    expect(txn('plaid-a')).toMatchObject({ category_id: null, needs_review: 1 })
    expect(txn('plaid-b')).toMatchObject({ category_id: null, needs_review: 1 })
  })

  it('a person\'s history still beats the stored category', async () => {
    await stuckRow()
    setPfc('plaid-a', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'HIGH', 'v2')
    evidence('Zebra Widgets', 'dining', 'manual')
    expect(await pass()).toBe(1)
    expect(txn('plaid-a')).toMatchObject({ category_id: 'dining', category_source: 'auto', confidence: 55 })
  })

  it('reads the categories once, and only when a candidate has a usable stored category', async () => {
    await stuckRow()
    let before = db.statements.length
    expect(await pass()).toBe(0) // MEDIUM only: no categories read
    expect(reads(SQL.categories, before)).toBe(0)
    setPfc('plaid-a', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'HIGH', 'v2')
    await stuckRow('plaid-b')
    setPfc('plaid-b', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_RESTAURANT', 'HIGH', 'v2')
    before = db.statements.length
    expect(await pass()).toBe(2)
    expect(reads(SQL.categories, before)).toBe(1)
  })

  it('a renamed category gives no hint', async () => {
    await stuckRow()
    setPfc('plaid-a', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'HIGH', 'v2')
    run(`UPDATE categories SET label = 'Food' WHERE id = 'groceries'`)
    expect(await pass()).toBe(0)
  })

  it('a row a person edited is left alone even with a stored HIGH category', async () => {
    await stuckRow()
    setPfc('plaid-a', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'HIGH', 'v2')
    run(`UPDATE transactions SET updated_by = 'someone@example.com', note = 'mine' WHERE id = ?`, txnOf('plaid-a'))
    expect(await pass()).toBe(0)
    expect(txn('plaid-a').category_id).toBeNull()
  })
})

describe('query counts: stage 2a adds none to an idle tick or a sync that inserts nothing', () => {
  // Measured at stage 1 (commit 3ad24ae8, before the PFC change) with the same fixtures: the numbers below were identical there.
  const NO_INSERT_SYNC = 10
  const IDLE_TICK_QUERIES = 5 + 1 // + the one cheap read of stage 2b's category backfill (its pick of an Item still to do; pfcBackfill.test.ts)

  it('a sync that inserts nothing runs no history read and no categories read, however many stored categories exist', async () => {
    await sync(page([ptxn('plaid-a', GROCERIES)]))
    const before = db.statements.length
    expect(await sync(page([]))).toBe(true)
    expect(db.statements.length - before).toBe(NO_INSERT_SYNC)
    expect(historyReads()).toBe(1) // the first sync's, none since
    expect(reads(SQL.categories, before)).toBe(0)
  })

  it('a modify with an unchanged category writes nothing extra (no pfc update statement)', async () => {
    await sync(page([ptxn('plaid-a', GROCERIES)]))
    const row = ptxn('plaid-a', { ...GROCERIES })
    const before = db.statements.length
    await sync(page([], [{ ...row, amount: 10.01 }]))
    expect(db.statements.slice(before).filter((s) => /SET pfc_primary/.test(s))).toHaveLength(0)
  })

  it('an idle pass is one read even when mapped rows carry a stored category', async () => {
    await sync(page([ptxn('plaid-a', GROCERIES)])) // filed by the hint: not a candidate any more
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await pass(budget)).toBe(0)
    expect(db.statements.length - before).toBe(1)
    expect(budget.used).toBe(1)
  })

  it('an idle tick (nothing due, minute 30) costs what it did at stage 1', async () => {
    run(`UPDATE bank_items SET status = 'needs_reconnect' WHERE id = ?`, ITEM)
    const before = db.statements.length
    await handleScheduled(env(), { fetch: stubFetch, now: () => t }, { waitUntil: () => undefined })
    expect(db.statements.length - before).toBe(IDLE_TICK_QUERIES)
  })
})
