// The re-categorize pass (recategorize.ts): bank-inserted rows that landed uncategorized, or in review for want of a category, get
// the category the shared classifier gives today. The rule these tests guard (Mike's): a person's edit is never overwritten, and a
// review reason that needs a person (possible duplicate, unknown transfer target) is never cleared by a guess. D1 is the fake over
// the real migrations; every merchant and amount is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { merchantKey } from '../../../src/lib/budget/merchant'
import { normalizeDescription } from '../../../src/lib/budget/normalize'
import { OTHER_TICK_QUERIES, TICK_QUERY_BUDGET } from '../src/sync'
import { CANDIDATES, RECAT_BATCH, RECAT_GUARD, RECAT_MAX_QUERIES, RECAT_MAX_WRITES, RECAT_READ_LIMIT, RECAT_UPDATE, recategorize } from '../src/recategorize'

const NOW = new Date('2026-11-27T12:30:00Z')
const ENV = 'sandbox'
const ITEM = 'i00000000000000a1'
const BA = 'b00000000000000a1'
const BA_CRD = 'b00000000000000a2'
const OLD = '2026-11-20T10:00:00.000Z'
const ZEBRA = 'ZEBRA WIDGETS'
const keyOf = (text: string) => merchantKey(normalizeDescription(text).clean)

let db: FakeBudgetDb
const run = (sql: string, ...v: unknown[]) => void (db.sqlite.prepare(sql) as any).run(...v)
const row = (id: string) => db.get<Record<string, any>>('SELECT * FROM transactions WHERE id = ?', id)!
let seq = 0
const nextId = () => String(++seq).padStart(32, '0')

function seedWorld(): void {
  run(`INSERT INTO accounts (id, label, kind) VALUES ('chk', 'Everyday Checking', 'checking'), ('crd', 'Everyday Card', 'card'), ('sav', 'Savings', 'savings')`)
  const item = (id: string, plaid: string, environment: string) => run(
    `INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, sync_cursor, initial_done,
       consent_version, consented_at, created_at, updated_at)
     VALUES (?, 'owner@example.com', ?, ?, 'active', 'QUJD', 'AAAAAAAAAAAAAAAA', 'abcdef01', 'cur-0', 1, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    id, environment, plaid)
  item(ITEM, 'item-plaid-001', ENV)
  item('i00000000000000a2', 'item-plaid-002', 'production')
  const ba = (id: string, itemId: string, plaid: string, acct: string) => run(
    `INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, account_id, sync, sync_from, created_at, updated_at)
     VALUES (?, ?, ?, 'Account', 'depository', ?, 'on', '2026-11-01', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`, id, itemId, plaid, acct)
  ba(BA, ITEM, 'acc-chk', 'chk')
  ba(BA_CRD, ITEM, 'acc-crd', 'crd')
  ba('b00000000000000a3', 'i00000000000000a2', 'acc-prod', 'sav')
  run(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-bank', 'Bank sync', '2026-11-05T00:00:00Z', 'sync:plaid', 1), ('imp-stmt', 'Statements', '2026-11-05T00:00:00Z', 'seed@example.com', 1)`)
}

let cents = 0 // a distinct amount per row so no row looks like a same-day duplicate of another
interface Over { [k: string]: unknown }
/** A bank-inserted row: what a sync wrote when it had no category for the merchant (low confidence, in review). */
function bankRow(desc: string, over: Over = {}, bank: { role?: string; state?: string; account?: string } = {}): string {
  const id = nextId()
  const mk = keyOf(desc)
  const r = {
    account_id: 'chk', posted_date: '2026-11-20', amount_cents: -(1000 + ++cents), kind: 'spend', kind_source: 'auto', category_id: null, category_source: 'none',
    confidence: 30, needs_review: 1, review_reason: 'low_confidence', included: 1, note: null, updated_by: 'sync:plaid', updated_at: OLD, ...over,
  }
  run(
    `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
       category_source, confidence, needs_review, review_reason, included, note, updated_at, updated_by)
     VALUES (?, ?, 'imp-bank', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, r.account_id, r.posted_date, r.amount_cents, desc, mk.key, mk.name, r.kind, r.kind_source, r.category_id, r.category_source, r.confidence,
    r.needs_review, r.review_reason, r.included, r.note, r.updated_at, r.updated_by)
  if (bank.role !== 'none') {
    run(`INSERT INTO bank_txns (plaid_txn_id, bank_account_id, txn_id, role, state, seen_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      `plaid-${id}`, bank.account ?? BA, id, bank.role ?? 'inserted', bank.state ?? 'live', OLD, OLD)
  }
  return id
}

/** Earlier purchases a person (or a rule) filed: the history evidence. A statement row, not a bank row. */
function evidence(desc: string, categoryId: string, source: 'manual' | 'rule' | 'auto', n = 1): void {
  const mk = keyOf(desc)
  for (let i = 0; i < n; i++) {
    run(
      `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
         category_source, confidence, needs_review, updated_at, updated_by) VALUES (?, 'chk', 'imp-stmt', '2026-10-05', ?, ?, ?, ?, 'spend', 'auto', ?, ?, 90, 0, ?, 'seed@example.com')`,
      nextId(), -(5000 + ++cents), desc, mk.key, mk.name, categoryId, source, OLD)
  }
}

function addRule(id: string, key: string, set: { category?: string; kind?: string; confidence?: number }): void {
  run(`INSERT INTO merchant_rules (id, merchant_key, set_category_id, set_kind, confidence, review, source, active, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, 0, 'edit', 1, ?, 'owner@example.com')`, id, key, set.category ?? null, set.kind ?? null, set.confidence ?? 90, OLD)
}

const rec = (budget = { used: 0 }) => recategorize(db.d1, ENV, NOW, budget)
/** D1 queries run since `before` (a batch is one query, however many statements it holds). */
const queriesSince = (before: number, batchSizes: number[] = []) => db.statements.length - before - batchSizes.reduce((a, b) => a + b, 0) + batchSizes.length

beforeEach(() => {
  seq = 0
  cents = 0
  db = undefined as unknown as FakeBudgetDb
})
beforeEach(async () => {
  db = await createBudgetDb({ seed: false })
  seedWorld()
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('what the pass writes', () => {
  it('files a low-confidence row under the merchant the person filed before, as auto, and clears the review', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const id = bankRow(ZEBRA)
    expect(await rec()).toBe(1)
    expect(row(id)).toMatchObject({ category_id: 'shopping', category_source: 'auto', confidence: 55, needs_review: 0, review_reason: null, updated_by: 'sync:recategorize' })
    expect(row(id).updated_at > OLD).toBe(true)
    // nothing else moved
    expect(row(id)).toMatchObject({ kind: 'spend', kind_source: 'auto', included: 1, note: null, posted_date: '2026-11-20', description: ZEBRA })
  })

  it('also fills a row that is uncategorized but not in review', async () => {
    evidence(ZEBRA, 'shopping', 'manual')
    const id = bankRow(ZEBRA, { needs_review: 0, review_reason: null })
    expect(await rec()).toBe(1)
    expect(row(id)).toMatchObject({ category_id: 'shopping', category_source: 'auto', needs_review: 0 })
  })

  it('a rule written later reaches an older row: category from the rule, rule id set', async () => {
    const mk = keyOf(ZEBRA)
    addRule('rule-zebra-000001', mk.key, { category: 'fuel' })
    const id = bankRow(ZEBRA)
    expect(await rec()).toBe(1)
    expect(row(id)).toMatchObject({ category_id: 'fuel', category_source: 'rule', rule_id: 'rule-zebra-000001', needs_review: 0, review_reason: null })
  })

  it('a hidden-merchant row is settled only when a rule now names it; without one it stays in review', async () => {
    const hidden = 'SQ *'
    expect(keyOf(hidden).aggregator).toBe(true)
    const stuck = bankRow(hidden, { review_reason: 'hidden_merchant' })
    expect(await rec()).toBe(0)
    expect(row(stuck)).toMatchObject({ category_id: null, needs_review: 1, review_reason: 'hidden_merchant' })
    addRule('rule-sq-000000001', keyOf(hidden).key, { category: 'shopping' })
    expect(await rec()).toBe(1)
    expect(row(stuck)).toMatchObject({ category_id: 'shopping', category_source: 'rule', needs_review: 0, review_reason: null })
  })

  it('history never settles a hidden-merchant row (no merchant to look up)', async () => {
    const hidden = 'SQ *'
    const mk = keyOf(hidden)
    run(`INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
           category_source, confidence, needs_review, updated_at, updated_by) VALUES (?, 'chk', 'imp-stmt', '2026-10-05', -700, ?, ?, ?, 'spend', 'auto', 'shopping', 'manual', 90, 0, ?, 'seed@example.com')`,
      nextId(), hidden, mk.key, mk.name, OLD)
    const id = bankRow(hidden, { review_reason: 'hidden_merchant' })
    expect(await rec()).toBe(0)
    expect(row(id)).toMatchObject({ category_id: null, needs_review: 1, review_reason: 'hidden_merchant' })
  })

  it('a row with no evidence and no rule stays exactly as it was (low confidence, in review)', async () => {
    const id = bankRow('QUOKKA SUPPLY CO')
    const before = row(id)
    expect(await rec()).toBe(0)
    expect(row(id)).toEqual(before)
  })

  it("'auto' rows are not evidence: a pile of auto-filed purchases does not file the next one", async () => {
    evidence(ZEBRA, 'shopping', 'auto', 10)
    const id = bankRow(ZEBRA)
    expect(await rec()).toBe(0)
    expect(row(id).category_id).toBeNull()
  })

  it('ambiguous evidence writes nothing', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 1)
    evidence(ZEBRA, 'dining', 'manual', 1)
    const id = bankRow(ZEBRA)
    expect(await rec()).toBe(0)
    expect(row(id).category_id).toBeNull()
  })

  it('never invents possible_duplicate: two identical same-day purchases synced apart are both filed and both leave review', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    // Same account, date and amount, different syncs: neither was flagged at insert. The candidates are only a slice of the day's
    // rows, so the pass must not call the later one a duplicate of the earlier (it would be an artifact of the read order).
    const a = bankRow(ZEBRA, { amount_cents: -4242 })
    const b = bankRow(ZEBRA, { amount_cents: -4242 })
    expect(await rec()).toBe(2)
    for (const id of [a, b]) expect(row(id)).toMatchObject({ category_id: 'shopping', category_source: 'auto', needs_review: 0, review_reason: null })
  })

  it('a stored possible_duplicate row is untouched, and its same-day twin is filed without being flagged', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const flagged = bankRow(ZEBRA, { amount_cents: -4242, review_reason: 'possible_duplicate' })
    const twin = bankRow(ZEBRA, { amount_cents: -4242 })
    const before = row(flagged)
    expect(await rec()).toBe(1)
    expect(row(flagged)).toEqual(before)
    expect(row(twin)).toMatchObject({ category_id: 'shopping', needs_review: 0, review_reason: null })
  })

  it('keeps the review, with its reason, when the fresh classification still raises one: a rule at low confidence', async () => {
    addRule('rule-lowconf-0001', keyOf(ZEBRA).key, { category: 'fuel', confidence: 30 })
    const id = bankRow(ZEBRA)
    expect(await rec()).toBe(1)
    // the category lands, the flag the classifier itself raises (confidence 30 < 40) stays
    expect(row(id)).toMatchObject({ category_id: 'fuel', category_source: 'rule', confidence: 30, needs_review: 1, review_reason: 'low_confidence' })
    expect(await rec()).toBe(0) // and it is stable: a re-read sees the same classification
  })

  it('keeps the review, with its reason, when the fresh classification still raises one: a hidden merchant Plaid now categorizes', async () => {
    const id = bankRow('SQ *', { review_reason: 'hidden_merchant' })
    run(`UPDATE bank_txns SET pfc_primary = 'FOOD_AND_DRINK', pfc_detailed = 'FOOD_AND_DRINK_GROCERIES', pfc_confidence = 'HIGH', pfc_version = 'v2' WHERE txn_id = ?`, id)
    expect(await rec()).toBe(1)
    expect(row(id)).toMatchObject({ category_id: 'groceries', category_source: 'auto', needs_review: 1, review_reason: 'hidden_merchant' })
    expect(await rec()).toBe(0)
  })

  it('clears the review only when the fresh classification raises none (a rule at full confidence)', async () => {
    addRule('rule-fullconf-001', keyOf(ZEBRA).key, { category: 'fuel', confidence: 90 })
    const id = bankRow(ZEBRA)
    expect(await rec()).toBe(1)
    expect(row(id)).toMatchObject({ category_id: 'fuel', category_source: 'rule', needs_review: 0, review_reason: null })
  })

  it('leaves a row whose kind the classifier now sees differently alone (that is not this pass\'s call)', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const mk = keyOf(ZEBRA)
    addRule('rule-kind-0000001', mk.key, { kind: 'income' })
    const id = bankRow(ZEBRA)
    expect(await rec()).toBe(0)
    expect(row(id)).toMatchObject({ kind: 'spend', category_id: null })
  })

  it('is idempotent: a second run writes nothing and costs only the candidate read', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    bankRow(ZEBRA); bankRow(ZEBRA); bankRow('QUOKKA SUPPLY CO')
    expect(await rec()).toBe(2)
    const snap = db.all('SELECT * FROM transactions ORDER BY id')
    const before = db.statements.length
    expect(await rec()).toBe(0)
    expect(db.all('SELECT * FROM transactions ORDER BY id')).toEqual(snap)
    // the stuck QUOKKA row is still a candidate: candidate read, accounts, rules, history read; no batch
    expect(queriesSince(before)).toBe(4)
    expect(db.statements.slice(before).some((s) => /^\s*UPDATE/i.test(s))).toBe(false)
  })
})

describe('what it costs', () => {
  it('idle: exactly one read', async () => {
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await rec(budget)).toBe(0)
    expect(db.statements.length - before).toBe(1)
    expect(db.statements[before]).toBe(CANDIDATES)
    expect(budget.used).toBe(1)
  })

  it('idle also when only guarded rows exist', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    bankRow(ZEBRA, { category_id: 'dining', category_source: 'manual' })
    bankRow(ZEBRA, {}, { role: 'matched' })
    const before = db.statements.length
    expect(await rec()).toBe(0)
    expect(db.statements.length - before).toBe(1)
  })

  it('with work: candidate read, accounts, rules, one history read, one batch; the budget never undercounts', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    for (let i = 0; i < 3; i++) bankRow(ZEBRA)
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await rec(budget)).toBe(3)
    const q = queriesSince(before, [3])
    expect(q).toBe(5)
    expect(budget.used).toBeGreaterThanOrEqual(q)
  })

  it('the history read is one query however many merchants the candidates name', async () => {
    for (let i = 0; i < 40; i++) { const d = `MERCHANT ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))} SHOP`; evidence(d, 'shopping', 'manual', 2); bankRow(d) }
    const before = db.statements.length
    expect(await rec()).toBe(40)
    expect(db.statements.slice(before).filter((s) => /json_each/.test(s))).toHaveLength(1)
  })

  it('writes at most RECAT_MAX_WRITES per pass, the rest on the next, within RECAT_MAX_QUERIES', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const total = RECAT_MAX_WRITES + 20
    run('BEGIN')
    for (let i = 0; i < total; i++) bankRow(ZEBRA)
    run('COMMIT')
    let before = db.statements.length
    let budget = { used: 0 }
    expect(await rec(budget)).toBe(RECAT_MAX_WRITES)
    const sizes = Array.from({ length: Math.ceil(RECAT_MAX_WRITES / RECAT_BATCH) }, () => RECAT_BATCH)
    const q1 = queriesSince(before, sizes)
    expect(q1).toBeLessThanOrEqual(RECAT_MAX_QUERIES)
    expect(budget.used).toBeGreaterThanOrEqual(q1)
    expect(budget.used).toBeLessThanOrEqual(RECAT_MAX_QUERIES)
    expect(db.get<{ n: number }>(`SELECT count(*) AS n FROM transactions WHERE category_source = 'auto'`)!.n).toBe(RECAT_MAX_WRITES)
    before = db.statements.length
    budget = { used: 0 }
    expect(await rec(budget)).toBe(20)
    expect(db.get<{ n: number }>(`SELECT count(*) AS n FROM transactions WHERE category_source = 'auto'`)!.n).toBe(total)
    expect(await rec()).toBe(0)
  })

  it('reads at most RECAT_READ_LIMIT candidate rows', async () => {
    run('BEGIN')
    for (let i = 0; i < RECAT_READ_LIMIT + 5; i++) bankRow('QUOKKA SUPPLY CO')
    run('COMMIT')
    expect(db.all(CANDIDATES.replace('?1', `'${ENV}'`)).length).toBe(RECAT_READ_LIMIT)
  })

  it('a full read of distinct merchants stays one history query and runs inside the fake D1 limits', async () => {
    run('BEGIN')
    for (let i = 0; i < RECAT_READ_LIMIT; i++) bankRow(`STORE${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))}${String.fromCharCode(97 + Math.floor(i / 676))} SHOP`)
    run('COMMIT')
    const before = db.statements.length
    await expect(rec()).resolves.toBe(0)
    expect(queriesSince(before)).toBe(4)
  })

  it('RECAT_MAX_QUERIES is small next to the tick reserve: sync budget + this pass + the other steps stay inside the 1,000-query invocation', () => {
    expect(RECAT_MAX_QUERIES).toBe(1 + 2 + 1 + 1 + RECAT_MAX_WRITES / RECAT_BATCH)
    expect(RECAT_MAX_QUERIES).toBeLessThanOrEqual(10)
    expect(TICK_QUERY_BUDGET + RECAT_MAX_QUERIES + OTHER_TICK_QUERIES).toBeLessThan(1000)
    expect(RECAT_BATCH).toBeLessThanOrEqual(100) // D1 batches this size comfortably; each statement has 10 params (limit 100)
  })
})

/** Rows no person has touched but for ONE thing; each must be left alone by the read and by the UPDATE. */
const GUARDED: Array<[string, (id: string) => void, Over?, { role?: string; state?: string; account?: string }?]> = [
  ['a manual category', () => undefined, { category_id: 'shopping', category_source: 'manual', needs_review: 0, review_reason: null }],
  ['a manual kind', () => undefined, { kind_source: 'manual' }],
  ['a category_edits row (the person looked at it)', (id) => run(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, edited_at, edited_by) VALUES (?, NULL, 'dining', ?, 'user-b@example.com')`, id, OLD)],
  ['a receipt match', (id) => {
    run(`INSERT INTO email_connections (id, owner_email, google_sub, status, token_ct, token_iv, key_id, scopes, consent_version, consented_at, created_at, updated_at)
         VALUES ('c00000000000000a1', 'mail@example.com', 'sub-1', 'active', 'QUJD', 'AAAAAAAAAAAAAAAA', 'abcdef01', 'read', 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')
         ON CONFLICT(id) DO NOTHING`)
    run(`INSERT INTO receipts (id, connection_id, gmail_msg_id, email_date, status, created_at, updated_at, updated_by)
         VALUES ('r00000000000000a1', 'c00000000000000a1', 'aabbccdd11', '2026-11-20', 'applied', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', 'x') ON CONFLICT(id) DO NOTHING`)
    run(`INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at)
         VALUES ('r00000000000000a1', ?, 'g1', 'exact', -1234, 90, 'applied', ?, ?)`, id, OLD, OLD)
  }],
  ['a note', () => undefined, { note: 'split with a friend' }],
  ['included = 0', () => undefined, { included: 0 }],
  ['an updated_by that is a person (has an @)', () => undefined, { updated_by: 'user-b@example.com' }],
  ['review reason possible_duplicate', () => undefined, { review_reason: 'possible_duplicate' }],
  ['review reason transfer_to_unknown_account', () => undefined, { review_reason: 'transfer_to_unknown_account' }],
  ['another review reason (ambiguous_store)', () => undefined, { review_reason: 'ambiguous_store' }],
  ['a category a rule set (rule source)', () => undefined, { category_id: 'shopping', category_source: 'rule' }],
  ['a transfer kind', () => undefined, { kind: 'transfer_external' }],
  ['a card payment kind', () => undefined, { kind: 'card_payment' }],
  ['a bank row that matched an existing row (role matched)', () => undefined, {}, { role: 'matched' }],
  ['a dropped bank row', () => undefined, {}, { state: 'dropped' }],
  ['a row of a Plaid item in another environment', () => undefined, {}, { account: 'b00000000000000a3' }],
]

describe('guards: a touched row is left alone, by the read and by the UPDATE', () => {
  beforeEach(() => evidence(ZEBRA, 'shopping', 'manual', 2))

  it.each(GUARDED)('%s', async (_name, setup, over = {}, bank = {}) => {
    const id = bankRow(ZEBRA, over, bank)
    setup(id)
    const control = bankRow(ZEBRA) // an untouched twin: proves the evidence does apply to a row without the guard
    const before = row(id)
    expect(await rec()).toBe(1) // only the control
    expect(row(id)).toEqual(before)
    expect(row(control)).toMatchObject({ category_id: 'shopping', category_source: 'auto' })
  })

  it('a statement row (no bank_txns row at all) is not this pass\'s', async () => {
    const id = bankRow(ZEBRA, {}, { role: 'none' })
    expect(await rec()).toBe(0)
    expect(row(id).category_id).toBeNull()
  })

  // The read is not the only guard: the UPDATE repeats every one, so a row that turned guarded after the read still loses.
  it.each(GUARDED.filter(([, , , bank]) => !bank || Object.keys(bank).length === 0))('the UPDATE alone refuses %s (current updated_at, still 0 rows)', (_name, setup, over = {}) => {
    const id = bankRow(ZEBRA, over)
    setup(id)
    const res = (db.sqlite.prepare(RECAT_UPDATE) as any).run(id, row(id).updated_at, 'shopping', 'auto', null, 55, 0, null, '2026-11-27T12:30:00.000Z', row(id).kind)
    expect(Number(res.changes)).toBe(0)
    expect(row(id).category_id).toBe(over.category_id ?? null)
  })

  it('the UPDATE does write an untouched row with the right updated_at (the guard tests are not vacuous)', () => {
    const id = bankRow(ZEBRA)
    const upd = (stamp: string, kind = 'spend') => Number(((db.sqlite.prepare(RECAT_UPDATE) as any).run(id, stamp, 'shopping', 'auto', null, 55, 0, null, '2026-11-27T12:30:00.000Z', kind)).changes)
    expect(upd('2020-01-01T00:00:00.000Z')).toBe(0) // wrong updated_at
    expect(upd(OLD, 'income')).toBe(0) // the kind changed since the read
    expect(upd(OLD)).toBe(1)
    expect(row(id)).toMatchObject({ category_id: 'shopping', updated_at: '2026-11-27T12:30:00.000Z' })
  })

  it('RECAT_GUARD names every person-touch column and both side tables', () => {
    const g = RECAT_GUARD('t.', 't.id')
    for (const frag of ['category_source IN', 'kind_source', "instr(t.updated_by,'@')", 't.note IS NULL', 't.included = 1', 'category_edits', 'receipt_matches', 'review_reason IN']) expect(g).toContain(frag)
    expect(CANDIDATES).toContain('i.environment = ?1')
    expect(CANDIDATES).toContain("b.role = 'inserted'")
    expect(CANDIDATES).toContain("b.state = 'live'")
  })
})

describe('compare-and-set: a person who edits between the read and the write wins', () => {
  /** A D1 whose batch first runs `edit` (the person saving, after the pass has read), then the pass's writes. */
  const racing = (edit: () => void): D1Database => ({
    prepare: (sql: string) => db.d1.prepare(sql),
    batch: async (stmts: any[]) => { edit(); return db.d1.batch(stmts) },
  }) as unknown as D1Database

  it('a manual edit after the read: the UPDATE matches 0 rows and the edit stands; the other rows still land', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const edited = bankRow(ZEBRA)
    const other = bankRow(ZEBRA)
    const written = await recategorize(racing(() => {
      run(`UPDATE transactions SET category_id = 'dining', category_source = 'manual', needs_review = 0, review_reason = NULL, updated_by = 'user-b@example.com',
             updated_at = '2026-11-27T12:29:00.000Z' WHERE id = ?`, edited)
      run(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, edited_at, edited_by) VALUES (?, NULL, 'dining', '2026-11-27T12:29:00.000Z', 'user-b@example.com')`, edited)
    }), ENV, NOW)
    expect(written).toBe(1)
    expect(row(edited)).toMatchObject({ category_id: 'dining', category_source: 'manual', updated_by: 'user-b@example.com', updated_at: '2026-11-27T12:29:00.000Z' })
    expect(row(other)).toMatchObject({ category_id: 'shopping', category_source: 'auto' })
  })

  it('any change to the row after the read (a new updated_at) also loses, even one the guards would not see', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const id = bankRow(ZEBRA)
    const written = await recategorize(racing(() => run(`UPDATE transactions SET updated_at = '2026-11-27T12:29:00.000Z' WHERE id = ?`, id)), ENV, NOW)
    expect(written).toBe(0)
    expect(row(id)).toMatchObject({ category_id: null, updated_at: '2026-11-27T12:29:00.000Z' })
    // the next pass sees the new stamp and files it
    expect(await rec()).toBe(1)
    expect(row(id).category_id).toBe('shopping')
  })

  it('writes a stamp strictly after the row\'s own updated_at', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const future = '2026-11-27T13:00:00.000Z' // later than NOW (clock skew)
    const id = bankRow(ZEBRA, { updated_at: future })
    expect(await rec()).toBe(1)
    expect(row(id).updated_at > future).toBe(true)
  })
})
