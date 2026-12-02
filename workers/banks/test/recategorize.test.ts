// The re-categorize pass (recategorize.ts): bank-inserted rows that landed uncategorized, or in review for want of a category, get
// the category the shared classifier gives today. The rule these tests guard (Mike's): a person's edit is never overwritten, and a
// review reason that needs a person (possible duplicate, unknown transfer target) is never cleared by a guess. D1 is the fake over
// the real migrations; every merchant and amount is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { merchantKey } from '../../../src/lib/budget/merchant'
import { normalizeDescription } from '../../../src/lib/budget/normalize'
import { OTHER_TICK_QUERIES, TICK_QUERY_BUDGET } from '../src/sync'
import { SQL } from '../src/apply'
import { HISTORY_SQL } from '../../../src/lib/budget/historyRead'
import {
  CANDIDATES, RECAT_BATCH, RECAT_GUARD, RECAT_MAX_QUERIES, RECAT_MAX_WRITES, RECAT_READ_LIMIT, RECAT_STMT_ENV, RECAT_UPDATE, STMT_ACCOUNTS_MAX, STMT_ACCOUNTS_SQL, STMT_CURSOR_SQL,
  STMT_LOOKUPS_MAX, STMT_MAX_QUERIES, STMT_MERCHANT_ROWS_MAX, STMT_RULES_MAX, STMT_RULES_SQL, STMT_ROW_LOOKUPS_MAX, STMT_ROWS_READ_MAX, STMT_SIZE_SQL, STMT_START, STMT_WINDOW,
  STMT_WINDOW_SQL, recategorize, recategorizeStatements, statementsDue, stmtRowsReadMax,
} from '../src/recategorize'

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
    account_id: 'chk', posted_date: '2026-11-20', amount_cents: -(1000 + ++cents), kind: 'spend', kind_source: 'auto', category_id: null, category_source: 'none', statement_end: null,
    confidence: 30, needs_review: 1, review_reason: 'low_confidence', included: 1, note: null, updated_by: 'sync:plaid', updated_at: OLD, ...over,
  }
  run(
    `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
       category_source, confidence, needs_review, review_reason, included, note, updated_at, updated_by, statement_end)
     VALUES (?, ?, 'imp-bank', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, r.account_id, r.posted_date, r.amount_cents, desc, mk.key, mk.name, r.kind, r.kind_source, r.category_id, r.category_source, r.confidence,
    r.needs_review, r.review_reason, r.included, r.note, r.updated_at, r.updated_by, r.statement_end)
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
    expect(db.all(CANDIDATES.replace('?1', `'${ENV}'`).replace('?2', '0')).length).toBe(RECAT_READ_LIMIT)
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

  it('a statement row (statement_end set, no bank_txns row) and a row with no mapping at all are not for the synced pass', async () => {
    const stmt = bankRow(ZEBRA, { statement_end: '2026-11-30' }, { role: 'none' })
    const orphan = bankRow(ZEBRA, {}, { role: 'none' }) // a synced row whose mapping was deleted: 0.93.0 never touched it either
    expect(await rec()).toBe(0)
    expect(row(stmt).category_id).toBeNull()
    expect(row(orphan).category_id).toBeNull()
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

// ---- statement rows (statement-imports-use-past-purchases, stage B) ----------------------------------------------------------------
// A statement row is a transaction with no bank_txns row, or one whose role is not 'inserted' (a 'matched' row). The pass includes them
// only with opts.statements AND the 'production' environment, in the hourly slot; same order and same guards as for synced rows.
describe('statement rows', () => {
  const PROD = 'production'
  const BA_PROD = 'b00000000000000a3'
  const QUOKKA = 'QUOKKA SUPPLY CO'
  const recS = (environment = PROD, statements = true, budget = { used: 0 }) => recategorize(db.d1, environment, NOW, budget, { statements })
  /** A statement row as the load tool wrote it: no bank_txns row, updated_by without an '@'. */
  const stmtRow = (desc: string, over: Over = {}) => bankRow(desc, { updated_by: 'tool:build-load-sql', ...over }, { role: 'none' })
  const matchedRow = (desc: string, over: Over = {}) => bankRow(desc, { updated_by: 'tool:build-load-sql', ...over }, { role: 'matched', account: BA_PROD })
  const setPfc = (id: string) => run(`UPDATE bank_txns SET pfc_primary = 'FOOD_AND_DRINK', pfc_detailed = 'FOOD_AND_DRINK_GROCERIES', pfc_confidence = 'HIGH', pfc_version = 'v2' WHERE txn_id = ?`, id)
  const snap = (ids: string[]) => ids.map((id) => row(id))

  /** The synced half of the world: a production synced row (with a high Plaid category) next to the evidence. */
  const syncedWorld = () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const syncedZebra = bankRow(ZEBRA, {}, { account: BA_PROD })
    const syncedPfc = bankRow(QUOKKA, {}, { account: BA_PROD })
    setPfc(syncedPfc)
    return { syncedZebra, syncedPfc }
  }
  /** The statement half: written after the synced half so the ids of the synced rows do not depend on it. */
  const statementWorld = () => {
    const plain = stmtRow(ZEBRA)
    const matchedHist = matchedRow(ZEBRA)
    const matchedPfc = matchedRow('WOMBAT DEPOT')
    setPfc(matchedPfc)
    // A manual row that IS a candidate (no category, in review for low confidence), so only the category_source guard keeps it out: delete that guard and this fails.
    const manual = stmtRow(ZEBRA, { category_id: null, category_source: 'manual', needs_review: 1, review_reason: 'low_confidence' })
    const edited = stmtRow(ZEBRA)
    run(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, edited_at, edited_by) VALUES (?, NULL, 'dining', ?, 'user-b@example.com')`, edited, OLD)
    const noted = stmtRow(ZEBRA, { note: 'split with a friend' })
    const dup = stmtRow(ZEBRA, { review_reason: 'possible_duplicate' })
    const unknownTransfer = stmtRow(ZEBRA, { review_reason: 'transfer_to_unknown_account' })
    const touchedBy = stmtRow(ZEBRA, { updated_by: 'user-b@example.com' })
    return { plain, matchedHist, matchedPfc, manual, edited, noted, dup, unknownTransfer, touchedBy }
  }
  const untouched = (w: ReturnType<typeof statementWorld>) => [w.manual, w.edited, w.noted, w.dup, w.unknownTransfer, w.touchedBy]

  it('statements on, production: statement rows with unambiguous history are filed, as auto, stamped sync:recategorize, with the review cleared', async () => {
    const s = syncedWorld()
    const w = statementWorld()
    const guarded = snap(untouched(w))
    const pfcBefore = row(w.matchedPfc)
    // synced zebra, synced quokka (Plaid), plain statement row, matched statement row with history
    expect(await recS()).toBe(4)
    for (const id of [w.plain, w.matchedHist, s.syncedZebra]) {
      expect(row(id)).toMatchObject({ category_id: 'shopping', category_source: 'auto', confidence: 55, needs_review: 0, review_reason: null, updated_by: 'sync:recategorize' })
      expect(row(id).updated_at > OLD).toBe(true)
    }
    // a synced row still takes Plaid's category (the stage 2 hint), and the categories were read for it
    expect(row(s.syncedPfc)).toMatchObject({ category_id: 'groceries', category_source: 'auto', updated_by: 'sync:recategorize' })
    // a statement row never takes Plaid's category, not even a matched row's stored pfc_*
    expect(row(w.matchedPfc)).toEqual(pfcBefore)
    expect(row(w.matchedPfc).category_id).toBeNull()
    // every guarded statement row is byte-equal
    expect(snap(untouched(w))).toEqual(guarded)
    // nothing else moved on a written row
    expect(row(w.plain)).toMatchObject({ kind: 'spend', kind_source: 'auto', included: 1, note: null, posted_date: '2026-11-20', description: ZEBRA })
  })

  it('is idempotent: the second run writes nothing', async () => {
    syncedWorld(); statementWorld()
    expect(await recS()).toBe(4)
    const all = db.all('SELECT * FROM transactions ORDER BY id')
    expect(await recS()).toBe(0)
    expect(db.all('SELECT * FROM transactions ORDER BY id')).toEqual(all)
  })

  it('statements off: only synced rows are written, and their results equal the pass over a database with no statement rows (0.93.0 behaviour)', async () => {
    const s = syncedWorld()
    const w = statementWorld()
    const stmtBefore = snap(Object.values(w))
    expect(await recS(PROD, false)).toBe(2)
    expect(snap(Object.values(w))).toEqual(stmtBefore)
    const withStatements = snap([s.syncedZebra, s.syncedPfc])

    // The same world without statement rows (same order, so the same ids), run the same way.
    seq = 0; cents = 0
    db = await createBudgetDb({ seed: false })
    seedWorld()
    const s2 = syncedWorld()
    expect(await recS(PROD, false)).toBe(2)
    expect([s2.syncedZebra, s2.syncedPfc]).toEqual([s.syncedZebra, s.syncedPfc])
    expect(snap([s2.syncedZebra, s2.syncedPfc])).toEqual(withStatements)
  })

  it('opts omitted behaves as statements off', async () => {
    syncedWorld()
    const w = statementWorld()
    const before = snap(Object.values(w))
    await recategorize(db.d1, PROD, NOW)
    expect(snap(Object.values(w))).toEqual(before)
  })

  it('a sandbox Worker never writes statement rows, even with statements on (and still files its own synced rows)', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const syncedSandbox = bankRow(ZEBRA)
    const w = statementWorld()
    const before = snap(Object.values(w))
    expect(RECAT_STMT_ENV).toBe('production')
    expect(await recS('sandbox', true)).toBe(1)
    expect(row(syncedSandbox).category_id).toBe('shopping')
    expect(snap(Object.values(w))).toEqual(before)
    expect(await recS('', true)).toBe(0) // an unset environment is not production either
    expect(snap(Object.values(w))).toEqual(before)
  })

  it('the categories read is for synced rows only: a statement row with a stored Plaid category does not cause it', async () => {
    const m = matchedRow('WOMBAT DEPOT')
    setPfc(m)
    stmtRow('QUOKKA SUPPLY CO')
    const before = db.statements.length
    expect(await recS()).toBe(0)
    expect(db.statements.slice(before)).not.toContain(SQL.categories)
    // and with a synced candidate that has one, it is read once
    const synced = bankRow('NARWHAL MART', {}, { account: BA_PROD })
    setPfc(synced)
    const before2 = db.statements.length
    await recS()
    expect(db.statements.slice(before2).filter((s) => s === SQL.categories)).toHaveLength(1)
  })

  it('a rule written later reaches a statement row, and a statement row is classified by the keyword map when nothing else speaks', async () => {
    addRule('rule-zebra-000001', keyOf(ZEBRA).key, { category: 'fuel' })
    const ruled = stmtRow(ZEBRA)
    const keyword = stmtRow('MADE UP GROCERY STORE')
    expect(await recS()).toBe(2)
    expect(row(ruled)).toMatchObject({ category_id: 'fuel', category_source: 'rule', rule_id: 'rule-zebra-000001', needs_review: 0, updated_by: 'sync:recategorize' })
    expect(row(keyword)).toMatchObject({ category_id: 'groceries', category_source: 'auto', updated_by: 'sync:recategorize' })
  })

  it('a statement row with no evidence stays exactly as it was', async () => {
    const id = stmtRow(QUOKKA)
    const before = row(id)
    expect(await recS()).toBe(0)
    expect(row(id)).toEqual(before)
  })

  it('keeps the review, with its reason, while the fresh classification still raises one (a rule at low confidence), and is stable', async () => {
    addRule('rule-lowconf-0001', keyOf(ZEBRA).key, { category: 'fuel', confidence: 30 })
    const id = stmtRow(ZEBRA)
    expect(await recS()).toBe(1)
    expect(row(id)).toMatchObject({ category_id: 'fuel', category_source: 'rule', confidence: 30, needs_review: 1, review_reason: 'low_confidence' })
    expect(await recS()).toBe(0)
  })

  it('a statement row held for a person (possible duplicate) leaves its same-day twin filed and unflagged', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const flagged = stmtRow(ZEBRA, { amount_cents: -4242, review_reason: 'possible_duplicate' })
    const twin = stmtRow(ZEBRA, { amount_cents: -4242 })
    const before = row(flagged)
    expect(await recS()).toBe(1)
    expect(row(flagged)).toEqual(before)
    expect(row(twin)).toMatchObject({ category_id: 'shopping', needs_review: 0, review_reason: null })
  })

  it('compare-and-set: a person who edits a statement row between the read and the write wins; the other rows still land', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const edited = stmtRow(ZEBRA)
    const other = stmtRow(ZEBRA)
    const racing = {
      prepare: (sql: string) => db.d1.prepare(sql),
      batch: async (stmts: any[]) => {
        run(`UPDATE transactions SET category_id = 'dining', category_source = 'manual', needs_review = 0, review_reason = NULL, updated_by = 'user-b@example.com',
               updated_at = '2026-11-27T12:29:00.000Z' WHERE id = ?`, edited)
        run(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, edited_at, edited_by) VALUES (?, NULL, 'dining', '2026-11-27T12:29:00.000Z', 'user-b@example.com')`, edited)
        return db.d1.batch(stmts)
      },
    } as unknown as D1Database
    expect(await recategorize(racing, PROD, NOW, { used: 0 }, { statements: true })).toBe(1)
    expect(row(edited)).toMatchObject({ category_id: 'dining', category_source: 'manual', updated_by: 'user-b@example.com', updated_at: '2026-11-27T12:29:00.000Z' })
    expect(row(other)).toMatchObject({ category_id: 'shopping', category_source: 'auto', updated_by: 'sync:recategorize' })
  })

  it('a dropped synced row and a synced row of the other environment are not statement rows', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const dropped = bankRow(ZEBRA, {}, { state: 'dropped', account: BA_PROD })
    const otherEnv = bankRow(ZEBRA, {}, { account: BA }) // a sandbox item's row, seen by a production pass
    const before = snap([dropped, otherEnv])
    expect(await recS()).toBe(0)
    expect(snap([dropped, otherEnv])).toEqual(before)
  })

  it('the log line counts the statement candidates and carries no row text', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    evidence(ZEBRA, 'shopping', 'manual', 2)
    bankRow(ZEBRA, {}, { account: BA_PROD })
    stmtRow(ZEBRA); stmtRow(QUOKKA)
    await recS()
    const line = lines.find((l) => l.includes('"recategorize"'))!
    expect(JSON.parse(line)).toMatchObject({ event: 'recategorize', candidates: 3, statements: 2, planned: 2, written: 2 })
    expect(line).not.toMatch(/ZEBRA|QUOKKA/i)
  })

  it('the log line carries the measured rows_read, counts only', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    evidence(ZEBRA, 'shopping', 'manual', 2)
    stmtRow(ZEBRA)
    await recS()
    const parsed = JSON.parse(lines.find((l) => l.includes('"recategorize"'))!)
    expect(Number.isInteger(parsed.rows_read)).toBe(true)
    expect(parsed.rows_read).toBeGreaterThan(3)
  })

  it('costs the same query shape as a synced pass: candidate read, accounts, rules, one history read, one batch', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    for (let i = 0; i < 3; i++) stmtRow(ZEBRA)
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await recS(PROD, true, budget)).toBe(3)
    const q = queriesSince(before, [3])
    expect(q).toBe(5)
    expect(budget.used).toBeGreaterThanOrEqual(q)
    expect(db.statements[before]).toBe(CANDIDATES)
  })

  it('writes at most RECAT_MAX_WRITES statement rows per pass, within RECAT_MAX_QUERIES; the rest wait for the next pass', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const total = RECAT_MAX_WRITES + 20
    run('BEGIN')
    for (let i = 0; i < total; i++) stmtRow(ZEBRA)
    run('COMMIT')
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await recS(PROD, true, budget)).toBe(RECAT_MAX_WRITES)
    const sizes = Array.from({ length: Math.ceil(RECAT_MAX_WRITES / RECAT_BATCH) }, () => RECAT_BATCH)
    expect(queriesSince(before, sizes)).toBeLessThanOrEqual(RECAT_MAX_QUERIES)
    expect(budget.used).toBeLessThanOrEqual(RECAT_MAX_QUERIES)
    expect(await recS()).toBe(20)
    expect(await recS()).toBe(0)
  })

  it('statementsDue is the hourly slot: UTC minute under 10', () => {
    expect(statementsDue(new Date('2026-11-27T13:00:00Z'))).toBe(true)
    expect(statementsDue(new Date('2026-11-27T13:09:59Z'))).toBe(true)
    expect(statementsDue(new Date('2026-11-27T13:10:00Z'))).toBe(false)
    expect(statementsDue(new Date('2026-11-27T08:30:00Z'))).toBe(false)
  })
})

describe('the candidate read plan (statement rows included)', () => {
  const QUOKKA = 'QUOKKA SUPPLY CO'
  const plan = (statements: 0 | 1): string[] => (db.sqlite.prepare(`EXPLAIN QUERY PLAN ${CANDIDATES}`) as any).all(ENV, statements).map((r: { detail: string }) => r.detail)
  const check = (label: string): void => {
    for (const flag of [0, 1] as const) {
      const lines = plan(flag)
      const text = lines.join('\n')
      // every SCAN of transactions is the walk over the partial index (the unsettled rows only); no table scan
      expect(lines.filter((l) => /^SCAN t\b/.test(l)), `${label}: ${text}`).toEqual(['SCAN t USING INDEX idx_txn_recat'])
      expect(text, label).toMatch(/SEARCH b USING INDEX idx_bank_txn_txn \(txn_id=\?\)/)
      expect(text, label).toMatch(/SEARCH m USING (COVERING )?INDEX idx_match_txn \(txn_id=\?\)/) // the guard's receipt_matches probe
      expect(text, label).toMatch(/SEARCH e USING (COVERING )?INDEX idx_edits_txn \(txn_id=\?\)/)
      expect(text, label).not.toMatch(/SCAN (b|m|e|transactions|bank_txns|receipt_matches)\b/)
    }
  }

  it('uses idx_txn_recat, idx_bank_txn_txn and idx_match_txn with no unindexed SCAN t, before and after ANALYZE', () => {
    check('empty')
    evidence(ZEBRA, 'shopping', 'manual', 2)
    run('BEGIN')
    for (let i = 0; i < 400; i++) { bankRow(i % 2 ? ZEBRA : QUOKKA, {}, { role: i % 3 ? 'inserted' : 'none' }); bankRow(`SETTLED ${i}`, { category_id: 'shopping', category_source: 'auto', needs_review: 0, review_reason: null }) }
    run('COMMIT')
    check('rows, no ANALYZE')
    ;(db.sqlite as any).exec('ANALYZE')
    check('rows, after ANALYZE')
  })
})
