// The re-categorize pass (recategorize.ts): bank-inserted rows that landed uncategorized, or in review for want of a category, get
// the category the shared classifier gives today. The rule these tests guard (Mike's): a person's edit is never overwritten, and a
// review reason that needs a person (possible duplicate, unknown transfer target) is never cleared by a guess. D1 is the fake over
// the real migrations; every merchant and amount is made up.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { merchantKey } from '../../../src/lib/budget/merchant'
import { normalizeDescription } from '../../../src/lib/budget/normalize'
import { OTHER_TICK_QUERIES, TICK_QUERY_BUDGET, dailySlotDue } from '../src/sync'
import { SQL } from '../src/apply'
import { HISTORY_SQL } from '../../../src/lib/budget/historyRead'
import { SPENDING_KINDS } from '../../../src/lib/budget/types'
import {
  CANDIDATES, MISFILED_DAYS, RECAT_BATCH, RECAT_GUARD, RECAT_MAX_QUERIES, RECAT_MAX_WRITES, RECAT_READ_LIMIT, RECAT_STMT_ENV, RECAT_UPDATE, STMT_ACCOUNTS_MAX, STMT_ACCOUNTS_SQL, STMT_CURSOR_SQL, STMT_CURSOR_WRITE,
  EVIDENCE, STMT_EVIDENCE_ENDS, STMT_EVIDENCE_SQL, STMT_KEY_LOOKUPS_MAX, STMT_MAX_QUERIES, STMT_NAME_LOOKUPS_MAX, STMT_RULES_MAX, STMT_RULES_SQL, STMT_ROWS_READ_MAX, STMT_START, STMT_WINDOW,
  STMT_WINDOW_SQL, recategorize, recategorizeStatements,
  BACKLOG_ACCOUNTS_MAX, BACKLOG_BANK_ACCOUNTS_COUNTED, BACKLOG_CURSOR_SQL, BACKLOG_ITEMS_COUNTED, BACKLOG_DONE, BACKLOG_PREFIX, BACKLOG_ROWS_READ_MAX, BACKLOG_WALK_SQL, BACKLOG_WINDOW, backlogRowsReadMax, statementsDue, stmtRowsReadMax,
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
    expect(RECAT_MAX_QUERIES).toBe(1 + 2 + 1 + 1 + 3 + RECAT_MAX_WRITES / RECAT_BATCH) // 3: the backlog walk
    expect(RECAT_MAX_QUERIES).toBeLessThanOrEqual(13)
    expect(TICK_QUERY_BUDGET + RECAT_MAX_QUERIES + OTHER_TICK_QUERIES).toBeLessThan(1000)
    expect(RECAT_MAX_QUERIES + 120).toBeLessThanOrEqual(OTHER_TICK_QUERIES) // 120: reconnect check and liabilities, in the same reserve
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

describe('the write counter on the budget', () => {
  it('counts what each batch wrote as it goes, so a pass that fails after a batch has still counted it', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const n = RECAT_BATCH + 20
    run('BEGIN')
    for (let i = 0; i < n; i++) bankRow(ZEBRA)
    run('COMMIT')
    let calls = 0
    const failing = {
      prepare: (sql: string) => db.d1.prepare(sql),
      batch: async (stmts: any[]) => { if (++calls === 2) throw new Error('second batch failed'); return db.d1.batch(stmts) },
    } as unknown as D1Database
    const budget: { used: number; written?: number } = { used: 0 }
    await expect(recategorize(failing, ENV, NOW, budget)).rejects.toThrow('second batch failed')
    expect(budget.written).toBe(RECAT_BATCH)
  })

  it('a clean pass adds exactly the rows it returns', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    for (let i = 0; i < 3; i++) bankRow(ZEBRA)
    const budget: { used: number; written?: number } = { used: 0 }
    expect(await recategorize(db.d1, ENV, NOW, budget)).toBe(3)
    expect(budget.written).toBe(3)
  })
})

// ---- statement rows: the capped hourly pass (recategorizeStatements) -----------------------------------------------------------------
// A statement row has statement_end set (what the statement import writes; the sync never does): no bank_txns row, or a 'matched' one.
// The pass handles one window of them a run, from a cursor in recat_state, in the production Worker only; same order and same guards as for
// synced rows. Statement fixtures below always set statement_end; synced fixtures (bankRow) keep it NULL.
const PROD = 'production'
const BA_PROD = 'b00000000000000a3'
const QUOKKA = 'QUOKKA SUPPLY CO'
const SE = '2026-11-30'
const recS = (environment = PROD, budget = { used: 0 }, writesLeft = RECAT_MAX_WRITES) => recategorizeStatements(db.d1, environment, NOW, budget, writesLeft)
/** A statement row as the load tool wrote it: statement_end set, no bank_txns row, updated_by without an '@'. */
const stmtRow = (desc: string, over: Over = {}) => bankRow(desc, { updated_by: 'tool:build-load-sql', statement_end: SE, ...over }, { role: 'none' })
const matchedRow = (desc: string, over: Over = {}) => bankRow(desc, { updated_by: 'tool:build-load-sql', statement_end: SE, ...over }, { role: 'matched', account: BA_PROD })
const setPfc = (id: string) => run(`UPDATE bank_txns SET pfc_primary = 'FOOD_AND_DRINK', pfc_detailed = 'FOOD_AND_DRINK_GROCERIES', pfc_confidence = 'HIGH', pfc_version = 'v2' WHERE txn_id = ?`, id)
const snap = (ids: string[]) => ids.map((id) => row(id))
const cursorRow = () => db.get<{ posted_date: string | null; rid: number | null }>(`SELECT posted_date, rid FROM recat_state WHERE name = 'statements'`)
/** A distinct made-up merchant per number (a leading code the merchant key keeps; trailing short words are dropped by the key). */
const shop = (i: number) => `${String.fromCharCode(65 + (i % 26), 65 + (Math.floor(i / 26) % 26))}Q HOWLER STORE`

let lines: string[] = []
beforeEach(() => { lines = []; vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' '))) })
const stmtLogs = (): Array<Record<string, unknown>> => lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === 'recategorize_statements')

describe('statement rows', () => {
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

  it('production: statement rows with unambiguous history are filed, as auto, stamped sync:recategorize, with the review cleared', async () => {
    const s = syncedWorld()
    const w = statementWorld()
    const guarded = snap(untouched(w))
    const synced = snap([s.syncedZebra, s.syncedPfc])
    const pfcBefore = row(w.matchedPfc)
    expect(await recS()).toBe(2) // the plain row and the matched row with history
    for (const id of [w.plain, w.matchedHist]) {
      expect(row(id)).toMatchObject({ category_id: 'shopping', category_source: 'auto', confidence: 55, needs_review: 0, review_reason: null, updated_by: 'sync:recategorize' })
      expect(row(id).updated_at > OLD).toBe(true)
    }
    // a statement row never takes Plaid's category, not even a matched row's stored pfc_*
    expect(row(w.matchedPfc)).toEqual(pfcBefore)
    expect(row(w.matchedPfc).category_id).toBeNull()
    // every guarded statement row is byte-equal
    expect(snap(untouched(w))).toEqual(guarded)
    // the synced rows are the synced pass's: this pass does not walk them
    expect(snap([s.syncedZebra, s.syncedPfc])).toEqual(synced)
    // nothing else moved on a written row
    expect(row(w.plain)).toMatchObject({ kind: 'spend', kind_source: 'auto', included: 1, note: null, posted_date: '2026-11-20', description: ZEBRA })
  })

  it('is idempotent: the second run writes nothing', async () => {
    syncedWorld(); statementWorld()
    expect(await recS()).toBe(2)
    const all = db.all('SELECT * FROM transactions ORDER BY id')
    expect(await recS()).toBe(0)
    expect(db.all('SELECT * FROM transactions ORDER BY id')).toEqual(all)
  })

  it.each(GUARDED.filter(([, , , bank]) => !bank || Object.keys(bank).length === 0))('a statement row with %s is left alone, its untouched twin is filed', async (_name, setup, over = {}) => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const id = stmtRow(ZEBRA, over)
    setup(id)
    const control = stmtRow(ZEBRA)
    const before = row(id)
    expect(await recS()).toBe(1)
    expect(row(id)).toEqual(before)
    expect(row(control)).toMatchObject({ category_id: 'shopping', category_source: 'auto' })
  })

  it('the synced pass is unaffected by statement rows: its results equal the pass over a database with no statement rows (0.93.0 behaviour)', async () => {
    const s = syncedWorld()
    const w = statementWorld()
    const stmtBefore = snap(Object.values(w))
    expect(await recategorize(db.d1, PROD, NOW)).toBe(2)
    expect(snap(Object.values(w))).toEqual(stmtBefore)
    const withStatements = snap([s.syncedZebra, s.syncedPfc])
    expect(row(s.syncedPfc)).toMatchObject({ category_id: 'groceries', category_source: 'auto' }) // a synced row still takes Plaid's category

    // The same world without statement rows (same order, so the same ids), run the same way.
    seq = 0; cents = 0
    db = await createBudgetDb({ seed: false })
    seedWorld()
    const s2 = syncedWorld()
    expect(await recategorize(db.d1, PROD, NOW)).toBe(2)
    expect([s2.syncedZebra, s2.syncedPfc]).toEqual([s.syncedZebra, s.syncedPfc])
    expect(snap([s2.syncedZebra, s2.syncedPfc])).toEqual(withStatements)
  })

  it('a sandbox Worker never writes or reads statement rows (and an unset environment is not production)', async () => {
    const w = statementWorld()
    const before = snap(Object.values(w))
    const stmts = db.statements.length
    expect(RECAT_STMT_ENV).toBe('production')
    expect(await recS('sandbox')).toBe(0)
    expect(await recS('')).toBe(0)
    expect(db.statements.length).toBe(stmts) // not even the cursor read
    expect(snap(Object.values(w))).toEqual(before)
  })

  it('the categories read is never made for statement rows: a matched row with a stored Plaid category does not cause it', async () => {
    const m = matchedRow('WOMBAT DEPOT')
    setPfc(m)
    stmtRow(QUOKKA)
    const before = db.statements.length
    expect(await recS()).toBe(0)
    expect(db.statements.slice(before)).not.toContain(SQL.categories)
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

  it('a statement row held for a person (possible duplicate) leaves its same-day twin filed and unflagged; the pass never sets or clears possible_duplicate', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const flagged = stmtRow(ZEBRA, { amount_cents: -4242, review_reason: 'possible_duplicate' })
    const twin = stmtRow(ZEBRA, { amount_cents: -4242 })
    const before = row(flagged)
    expect(await recS()).toBe(1)
    expect(row(flagged)).toEqual(before)
    expect(row(twin)).toMatchObject({ category_id: 'shopping', needs_review: 0, review_reason: null })
    expect(db.all(`SELECT id FROM transactions WHERE review_reason = 'possible_duplicate'`)).toEqual([{ id: flagged }])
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
    expect(await recategorizeStatements(racing, PROD, NOW, { used: 0 })).toBe(1)
    expect(row(edited)).toMatchObject({ category_id: 'dining', category_source: 'manual', updated_by: 'user-b@example.com', updated_at: '2026-11-27T12:29:00.000Z' })
    expect(row(other)).toMatchObject({ category_id: 'shopping', category_source: 'auto', updated_by: 'sync:recategorize' })
  })

  it('a synced row is never walked: one that carries statement_end is only passed over, not written', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const odd = bankRow(ZEBRA, { statement_end: SE }, { account: BA_PROD }) // role inserted, so not a statement row whatever its statement_end says
    const synced = bankRow(ZEBRA, {}, { account: BA_PROD })
    const before = snap([odd, synced])
    expect(await recS()).toBe(0)
    expect(snap([odd, synced])).toEqual(before)
  })

  it('the log line counts the window and carries no row text', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    stmtRow(ZEBRA); stmtRow(QUOKKA)
    await recS()
    const line = lines.find((l) => l.includes('"recategorize_statements"'))!
    expect(JSON.parse(line)).toMatchObject({ event: 'recategorize_statements', window: 2, taken: 2, stopped: 0, key_lookups: 2, name_lookups: 2, planned: 1, written: 1, wrapped: 0 })
    expect(Number.isInteger(JSON.parse(line).rows_read)).toBe(true)
    expect(JSON.parse(line).rows_read).toBeGreaterThan(3)
    expect(line).not.toMatch(/ZEBRA|QUOKKA/i)
  })

  it('a run with work: cursor, window, accounts, rules, one evidence read, one batch; the budget never undercounts', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    for (let i = 0; i < 3; i++) stmtRow(ZEBRA)
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await recS(PROD, budget)).toBe(3)
    const q = queriesSince(before, [3])
    expect(q).toBe(6) // the window is short: the cursor stays at the start and is not written
    expect(budget.used).toBeGreaterThanOrEqual(q)
    expect(db.statements.slice(before, before + 5)).toEqual([STMT_CURSOR_SQL, STMT_WINDOW_SQL, STMT_ACCOUNTS_SQL, STMT_RULES_SQL, STMT_EVIDENCE_SQL])
  })

  it('idle: the cursor and the (empty) window only, and no write', async () => {
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await recS(PROD, budget)).toBe(0)
    expect(db.statements.slice(before)).toEqual([STMT_CURSOR_SQL, STMT_WINDOW_SQL])
    expect(budget.used).toBe(2)
    expect(cursorRow()).toBeUndefined()
  })

  it('writes at most one window (STMT_WINDOW rows) per run, the cursor moves, the rest follow on the next runs; a full run is STMT_MAX_QUERIES', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const ids: string[] = []
    run('BEGIN')
    for (let i = 0; i < STMT_WINDOW + 5; i++) ids.push(stmtRow(ZEBRA))
    run('COMMIT')
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await recS(PROD, budget)).toBe(STMT_WINDOW)
    expect(queriesSince(before, [STMT_WINDOW])).toBe(STMT_MAX_QUERIES)
    expect(budget.used).toBe(STMT_MAX_QUERIES)
    const filed = ids.filter((id) => row(id).category_id === 'shopping')
    expect(filed).toHaveLength(STMT_WINDOW)
    // newest first within the day (rowid descending): the 40 newest rows are the ones filed
    expect(filed).toEqual(ids.slice(5))
    expect(cursorRow()).toEqual({ posted_date: '2026-11-20', rid: db.get<{ r: number }>('SELECT rowid AS r FROM transactions WHERE id = ?', ids[5])!.r })
    expect(await recS()).toBe(5) // the five older rows; the short window wraps the cursor
    expect(cursorRow()).toEqual({ posted_date: null, rid: null })
    expect(await recS()).toBe(0)
    expect(stmtLogs().map((l) => l.wrapped)).toEqual([0, 1, 0]) // the walk wrapped once, on the second run; the empty third run starts from the top
  })

  it('skips the whole part (no read at all) when the synced pass left fewer writes than a window, or the invocation is short of queries', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const id = stmtRow(ZEBRA)
    const before = db.statements.length
    expect(await recS(PROD, { used: 0 }, STMT_WINDOW)).toBe(0)
    expect(stmtLogs().pop()).toMatchObject({ skipped: 1, code: 'writes' })
    expect(await recS(PROD, { used: 1000 - OTHER_TICK_QUERIES - STMT_MAX_QUERIES + 1 })).toBe(0)
    expect(stmtLogs().pop()).toMatchObject({ skipped: 1, code: 'queries' })
    expect(db.statements.length).toBe(before)
    expect(row(id).category_id).toBeNull()
    expect(await recS(PROD, { used: 1000 - OTHER_TICK_QUERIES - STMT_MAX_QUERIES }, STMT_WINDOW + 1)).toBe(1) // exactly enough on both counts
  })

  it('a missing recat_state table (migration 0010 not applied) logs no_state and skips: no throw, no write, the rows untouched', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const id = stmtRow(ZEBRA)
    run('DROP TABLE recat_state')
    const before = db.statements.length
    await expect(recS()).resolves.toBe(0)
    expect(db.statements.slice(before)).toEqual([STMT_CURSOR_SQL])
    expect(stmtLogs()).toEqual([{ event: 'recategorize_statements', skipped: 1, code: 'no_state' }])
    expect(row(id).category_id).toBeNull()
  })

  it('more accounts or rules than the caps skips the part and leaves the cursor and the rows alone', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const id = stmtRow(ZEBRA)
    run('BEGIN')
    for (let i = 3; i <= STMT_ACCOUNTS_MAX; i++) run(`INSERT INTO accounts (id, label, kind) VALUES (?, ?, 'checking')`, `extra-${i}`, `Account ${i}`)
    run('COMMIT')
    expect(await recS()).toBe(0)
    expect(stmtLogs().pop()).toMatchObject({ skipped: 1, code: 'accounts_cap' })
    run('DELETE FROM accounts WHERE id LIKE ?', 'extra-%')
    run('BEGIN')
    for (let i = 0; i <= STMT_RULES_MAX; i++) addRule(`rule-cap-${String(i).padStart(8, '0')}`, `${shop(i).toLowerCase().replace(/ /g, '-')}`, { category: 'fuel' })
    run('COMMIT')
    expect(await recS()).toBe(0)
    expect(stmtLogs().pop()).toMatchObject({ skipped: 1, code: 'rules_cap' })
    expect(row(id).category_id).toBeNull()
    expect(cursorRow()).toBeUndefined()
  })

  it('big merchants get the full order too: a rule first, then their history (even over a keyword), no rules-only path; counts only in the log', async () => {
    const BIG = shop(900)
    const BIG_KEYWORD = 'BIG GROCERY STORE' // history (dining) beats the keyword (groceries), as for any other merchant
    const BIG_RULED = shop(901)
    run('BEGIN')
    for (const d of [BIG, BIG_KEYWORD, BIG_RULED]) evidence(d, 'dining', 'manual', 200)
    run('COMMIT')
    evidence(ZEBRA, 'shopping', 'manual', 2)
    addRule('rule-big-00000001', keyOf(BIG_RULED).key, { category: 'fuel' })
    const big = stmtRow(BIG)
    const bigKeyword = stmtRow(BIG_KEYWORD)
    const bigRuled = stmtRow(BIG_RULED)
    const small = stmtRow(ZEBRA)
    const before = db.statements.length
    expect(await recS()).toBe(4)
    expect(row(big)).toMatchObject({ category_id: 'dining', category_source: 'auto', needs_review: 0 })
    expect(row(bigKeyword)).toMatchObject({ category_id: 'dining', category_source: 'auto' })
    expect(row(bigRuled)).toMatchObject({ category_id: 'fuel', category_source: 'rule', needs_review: 0 })
    expect(row(small)).toMatchObject({ category_id: 'shopping', category_source: 'auto' })
    const log = stmtLogs().pop()!
    expect(log).toMatchObject({ window: 4, taken: 4, stopped: 0, planned: 4, written: 4 })
    expect(log).not.toHaveProperty('big_rows')
    expect(lines.join('\n')).not.toMatch(/HOWLER|GROCERY|ZEBRA/i)
    // one evidence read for all four, never HISTORY_SQL
    expect(db.statements.slice(before).filter((s) => s === STMT_EVIDENCE_SQL)).toHaveLength(1)
    expect(db.statements.slice(before)).not.toContain(HISTORY_SQL)
  })

  it('statementsDue is the hourly slot: UTC minute under 10', () => {
    expect(statementsDue(new Date('2026-11-27T13:00:00Z'))).toBe(true)
    expect(statementsDue(new Date('2026-11-27T13:09:59Z'))).toBe(true)
    expect(statementsDue(new Date('2026-11-27T13:10:00Z'))).toBe(false)
    expect(statementsDue(new Date('2026-11-27T08:30:00Z'))).toBe(false)
  })
})

// ---- the backlog: every stuck row is retried across runs, however many there are -------------------------------------------------------
describe('statement backlog across runs', () => {
  it('more stuck rows than a window, the unfilable ones newest: the older fillable rows are still reached within the bound, and the cursor wraps', async () => {
    const names = Array.from({ length: 90 }, (_, i) => shop(i))
    expect(new Set(names.map((n) => keyOf(n).key)).size).toBe(90) // distinct merchants, so each costs its own history lookups
    const fillable = [500, 501, 502, 503].map((k) => { evidence(shop(k), 'shopping', 'manual', 2); return stmtRow(shop(k), { posted_date: '2026-01-05' }) })
    run('BEGIN')
    const stuck = names.map((n, i) => stmtRow(n, { posted_date: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}` }))
    run('COMMIT')
    const stuckBefore = snap(stuck)
    const unsettled = fillable.length + stuck.length
    const q = Math.min(STMT_KEY_LOOKUPS_MAX, STMT_NAME_LOOKUPS_MAX) // each row adds at most one key and one name
    const bound = 2 * (Math.ceil(unsettled / q) + 1) // ADR 0009: any row is attempted within this many runs
    let runs = 0
    const filed = () => fillable.every((id) => row(id).category_id === 'shopping')
    while (!filed() && runs < bound) { await recS(); runs++ }
    expect(filed()).toBe(true)
    expect(runs).toBeGreaterThan(1) // more than one window was needed
    expect(runs).toBeLessThanOrEqual(bound)
    while (cursorRow()?.posted_date != null && runs < bound) { await recS(); runs++ }
    expect(cursorRow()).toEqual({ posted_date: null, rid: null }) // wrapped to the newest
    expect(stmtLogs().some((l) => l.wrapped === 1)).toBe(true)
    expect(snap(stuck)).toEqual(stuckBefore) // nothing to say about them: not one is written
    // and it keeps going round: the next run starts from the newest again (reads the same stuck rows, writes nothing)
    expect(await recS()).toBe(0)
    expect(cursorRow()?.posted_date).not.toBeNull()
  })

  it('rows held for a person fill a whole window and only pass: the cursor moves on, no history is read, the older fillable rows are reached next run', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const held: string[] = []
    run('BEGIN')
    for (let i = 0; i < STMT_WINDOW + 5; i++) held.push(stmtRow(ZEBRA, { review_reason: 'possible_duplicate' }))
    run('COMMIT')
    const old = [1, 2, 3].map(() => stmtRow(ZEBRA, { posted_date: '2026-01-05' }))
    const heldBefore = snap(held)
    const before = db.statements.length
    expect(await recS()).toBe(0)
    expect(db.statements.slice(before)).toEqual([STMT_CURSOR_SQL, STMT_WINDOW_SQL, STMT_ACCOUNTS_SQL, STMT_RULES_SQL, STMT_CURSOR_WRITE]) // no evidence read, no batch
    expect(cursorRow()?.posted_date).toBe('2026-11-20')
    expect(await recS()).toBe(3)
    expect(old.every((id) => row(id).category_id === 'shopping')).toBe(true)
    expect(snap(held)).toEqual(heldBefore)
    expect(cursorRow()).toEqual({ posted_date: null, rid: null })
  })
})

// ---- the bound: caps, indexes, LIMITs ---------------------------------------------------------------------------------------------------
describe('the statement pass bound', () => {
  it('every cap constant is pinned', () => {
    expect({ STMT_WINDOW, STMT_ACCOUNTS_MAX, STMT_RULES_MAX, STMT_KEY_LOOKUPS_MAX, STMT_NAME_LOOKUPS_MAX, STMT_EVIDENCE_ENDS, STMT_MAX_QUERIES, STMT_ROWS_READ_MAX })
      .toEqual({ STMT_WINDOW: 40, STMT_ACCOUNTS_MAX: 100, STMT_RULES_MAX: 400, STMT_KEY_LOOKUPS_MAX: 12, STMT_NAME_LOOKUPS_MAX: 12, STMT_EVIDENCE_ENDS: 30, STMT_MAX_QUERIES: 7, STMT_ROWS_READ_MAX: 3684 })
    expect(STMT_START).toEqual(['9999-99-99', 0])
    expect(stmtRowsReadMax()).toBe(STMT_ROWS_READ_MAX) // the worst case is computed from the caps
    expect(STMT_ROWS_READ_MAX * 24).toBe(88416) // rows a day: the statement pass runs only in the hourly slot (statementsDue, 24 runs)
    expect(STMT_ROWS_READ_MAX * 24 / 5_000_000).toBeLessThan(0.02) // 1.77% of the 5M daily read budget
    expect([RECAT_READ_LIMIT, RECAT_BATCH, RECAT_MAX_WRITES, RECAT_MAX_QUERIES]).toEqual([2000, 100, 500, 13])
    expect(TICK_QUERY_BUDGET + RECAT_MAX_QUERIES + STMT_MAX_QUERIES + OTHER_TICK_QUERIES).toBeLessThanOrEqual(1000)
  })

  it('the statement bound assumes 24 runs a day and the full misfiled check 1 (the ten-minute cron)', () => {
    const ticks = Array.from({ length: 144 }, (_, i) => new Date(Date.UTC(2026, 11, 6, 0, i * 10)))
    expect(ticks.filter(statementsDue)).toHaveLength(24)
    expect(ticks.filter(dailySlotDue)).toHaveLength(1)
  })

  it('the statement SQL names its limits: three on the window, one on accounts, one on rules, four on the evidence read (two ends of two lookups)', () => {
    const count = (sql: string, n: number) => (sql.match(new RegExp(`LIMIT ${n}\\b`, 'g')) ?? []).length
    expect(count(STMT_WINDOW_SQL, STMT_WINDOW)).toBe(3) // each branch, then the merged window
    expect(count(STMT_ACCOUNTS_SQL, STMT_ACCOUNTS_MAX + 1)).toBe(1)
    expect(count(STMT_RULES_SQL, STMT_RULES_MAX + 1)).toBe(1)
    expect(count(STMT_EVIDENCE_SQL, STMT_EVIDENCE_ENDS)).toBe(4)
    expect(count(CANDIDATES, RECAT_READ_LIMIT)).toBe(1)
    for (const sql of [STMT_WINDOW_SQL, STMT_ACCOUNTS_SQL, STMT_RULES_SQL, STMT_EVIDENCE_SQL, CANDIDATES]) expect(sql.match(/LIMIT \d+/g)!.length).toBeGreaterThan(0)
  })

  it('removing a LIMIT lets the read run past its cap (this test goes red when one is removed): each read stops at its cap, and the same read without it does not', () => {
    const noLimit = (sql: string) => sql.replace(/LIMIT \d+/g, '')
    const all = (sql: string, ...p: unknown[]) => (db.sqlite.prepare(sql) as any).all(...p) as Array<Record<string, any>>
    run('BEGIN')
    for (let i = 0; i < STMT_WINDOW + 10; i++) stmtRow(shop(i))
    for (let i = 3; i < STMT_ACCOUNTS_MAX + 10; i++) run(`INSERT INTO accounts (id, label, kind) VALUES (?, ?, 'checking')`, `extra-${i}`, `Account ${i}`)
    for (let i = 0; i < STMT_RULES_MAX + 10; i++) addRule(`rule-lim-${String(i).padStart(8, '0')}`, `${shop(i).toLowerCase().replace(/ /g, '-')}`, { category: 'fuel' })
    for (let i = 0; i < 2 * STMT_EVIDENCE_ENDS + 10; i++) evidence('QZQ HOWLER STORE', i % 2 ? 'shopping' : 'fuel', 'manual')
    for (let i = 0; i < RECAT_READ_LIMIT + 10; i++) bankRow(shop(i + 1000))
    run('COMMIT')
    const key = keyOf('QZQ HOWLER STORE').key
    const cases: Array<[string, string, unknown[], (rows: Array<Record<string, any>>) => number, number]> = [
      ['window', STMT_WINDOW_SQL, ['9999-99-99', 0], (r) => r.length, STMT_WINDOW],
      ['accounts', STMT_ACCOUNTS_SQL, [], (r) => r.length, STMT_ACCOUNTS_MAX + 1],
      ['rules', STMT_RULES_SQL, [], (r) => r.length, STMT_RULES_MAX + 1],
      ['evidence, first end', STMT_EVIDENCE_SQL, [JSON.stringify([key]), '[]'], (r) => (JSON.parse(String(r[0].lo)) as unknown[]).length, STMT_EVIDENCE_ENDS],
      ['evidence, last end', STMT_EVIDENCE_SQL, [JSON.stringify([key]), '[]'], (r) => (JSON.parse(String(r[0].hi)) as unknown[]).length, STMT_EVIDENCE_ENDS],
      ['synced candidates', CANDIDATES, [ENV], (r) => r.length, RECAT_READ_LIMIT],
    ]
    for (const [label, sql, params, measure, cap] of cases) {
      expect(measure(all(sql, ...params)), `${label} with its LIMIT`).toBe(cap)
      expect(measure(all(noLimit(sql), ...params)), `${label} without its LIMIT`).toBeGreaterThan(cap)
    }
  })

  /** The 0.93.0 synced candidate read (git show cebb624b), as text. */
  const OLD_093 = `SELECT t.id, t.account_id, t.posted_date, t.amount_cents, t.description, t.kind, t.category_id, t.category_source,
    t.rule_id, t.confidence, t.needs_review, t.review_reason, t.updated_at, b.pfc_primary, b.pfc_detailed, b.pfc_confidence, b.pfc_version
  FROM transactions t INDEXED BY idx_txn_recat CROSS JOIN bank_txns b ON b.txn_id = t.id
  WHERE t.kind IN (${SPENDING_KINDS.map((k) => `'${k}'`).join(',')}) AND (t.category_id IS NULL OR (t.needs_review = 1 AND t.review_reason IN ('low_confidence','hidden_merchant')))
    AND b.role = 'inserted' AND b.state = 'live'
    AND b.bank_account_id IN (SELECT a.id FROM bank_accounts a JOIN bank_items i ON i.id = a.item_id WHERE i.environment = ?1)
    AND ${RECAT_GUARD('t.', 't.id')}
  ORDER BY t.posted_date DESC, t.id LIMIT 2000`
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

  it('the synced candidate read is the 0.93.0 text except the personal-account join, the index it names and the statement_end term, plus the misfiled business branch', () => {
    const [first, order] = OLD_093
      .replace('FROM transactions t INDEXED BY idx_txn_recat ', 'FROM accounts p CROSS JOIN transactions t INDEXED BY idx_txn_recat_sync_acct ON t.account_id = p.id ')
      .replace('WHERE t.kind IN', "WHERE p.purpose = 'personal' AND t.statement_end IS NULL AND t.kind IN").split('ORDER BY ')
    expect(norm(CANDIDATES).startsWith(norm(`SELECT * FROM (${first} UNION ALL SELECT`))).toBe(true)
    expect(norm(CANDIDATES).endsWith(norm(`) ORDER BY ${order.replace(/t\./g, '')}`))).toBe(true)
  })

  it('on a mixed fixture the synced candidates are the rows 0.93.0 returned, in the same order; statement rows are not among them', () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    run('BEGIN')
    for (let i = 0; i < 30; i++) {
      bankRow(i % 2 ? ZEBRA : QUOKKA, { posted_date: `2026-11-${String(1 + (i % 20)).padStart(2, '0')}` })
      stmtRow(i % 2 ? ZEBRA : QUOKKA, { posted_date: `2026-11-${String(1 + (i % 20)).padStart(2, '0')}` })
      matchedRow(ZEBRA, { posted_date: `2026-11-${String(1 + (i % 20)).padStart(2, '0')}` })
      bankRow(shop(i), { category_id: 'shopping', category_source: 'auto', needs_review: 0, review_reason: null })
      bankRow(ZEBRA, { kind: 'income' }, { account: BA_PROD })
      bankRow(ZEBRA, { posted_date: '2026-11-10' }, { account: BA_PROD })
    }
    run('COMMIT')
    const ids = (sql: string, ...p: unknown[]) => ((db.sqlite.prepare(sql) as any).all(...p) as Array<{ id: string }>).map((r) => r.id)
    for (const env of [ENV, PROD]) {
      const old = ids(OLD_093, env)
      expect(old.length).toBeGreaterThan(20)
      expect(ids(CANDIDATES, env)).toEqual(old)
    }
    const stmtIds = new Set(db.all<{ id: string }>('SELECT id FROM transactions WHERE statement_end IS NOT NULL').map((r) => r.id))
    expect(ids(CANDIDATES, ENV).some((id) => stmtIds.has(id))).toBe(false)
  })
})

// ---- the plans: every statement-pass query names its index, before and after ANALYZE -----------------------------------------------------
describe('the query plans (synced candidates and the statement pass)', () => {
  const plan = (sql: string, ...p: unknown[]): string[] => (db.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`) as any).all(...p).map((r: { detail: string }) => r.detail)
  const count = (text: string, re: RegExp) => (text.match(new RegExp(re.source, 'g')) ?? []).length
  const NO_SCAN = /\bSCAN (t|b|m|e|x|y|transactions|bank_txns|receipt_matches|category_edits)\b(?! VIRTUAL)/
  const check = (label: string): void => {
    const key = JSON.stringify([keyOf(ZEBRA).key])
    const name = JSON.stringify([ZEBRA.toLowerCase()])

    const cand = plan(CANDIDATES, ENV)
    const candText = cand.join('\n')
    expect(cand.filter((l) => /^SCAN t\b/.test(l)), `CAND ${label}: ${candText}`).toEqual([])
    expect(candText, `CAND ${label}`).toMatch(/SEARCH t USING INDEX idx_txn_recat_sync_acct \(account_id=\?\)/) // the synced branch
    expect(candText, `CAND ${label}`).toMatch(/SEARCH t USING INDEX idx_txn_account \(account_id=\? AND posted_date>\?\)/) // the misfiled business branch
    expect(candText, `CAND ${label}`).toMatch(/SEARCH b USING INDEX idx_bank_txn_txn \(txn_id=\?\)/)
    expect(candText, `CAND ${label}`).toMatch(/SEARCH m USING (COVERING )?INDEX idx_match_txn \(txn_id=\?\)/)
    expect(candText, `CAND ${label}`).toMatch(/SEARCH e USING (COVERING )?INDEX idx_edits_txn \(txn_id=\?\)/)
    expect(candText, `CAND ${label}`).not.toMatch(/SCAN (b|m|e|transactions|bank_txns|receipt_matches)\b/)

    const win = plan(STMT_WINDOW_SQL, STMT_START[0], STMT_START[1]).join('\n')
    expect(count(win, /SEARCH t USING INDEX idx_txn_recat_stmt/), `WIN ${label}: ${win}`).toBe(2) // two branches, both on the statement index
    expect(win, `WIN ${label}`).toMatch(/SEARCH t USING INDEX idx_txn_recat_stmt \(posted_date=\? AND rowid<\?\)/)
    expect(win, `WIN ${label}`).toMatch(/SEARCH t USING INDEX idx_txn_recat_stmt \(posted_date<\?\)/)
    expect(win, `WIN ${label}`).toMatch(/SEARCH t USING INTEGER PRIMARY KEY \(rowid=\?\)/)
    expect(win, `WIN ${label}`).toMatch(/SEARCH b USING INDEX idx_bank_txn_txn \(txn_id=\?\) LEFT-JOIN/)
    expect(win, `WIN ${label}`).toMatch(/SEARCH e USING (COVERING )?INDEX idx_edits_txn/)
    expect(win, `WIN ${label}`).toMatch(/SEARCH m USING (COVERING )?INDEX idx_match_txn/)
    expect(win, `WIN ${label}`).not.toMatch(NO_SCAN)

    const evid = plan(STMT_EVIDENCE_SQL, key, name)
    const evidText = evid.join('\n')
    expect(evidText, `EVID ${label}: ${evidText}`).not.toMatch(/TEMP B-TREE/) // a sort would read the whole range before the LIMIT
    expect(evidText, `EVID ${label}`).not.toMatch(/\bSCAN (x|transactions)\b/) // every read of transactions is a SEARCH of an evidence index
    expect(evid.filter((l) => l === 'SCAN e'), `EVID ${label}: ${evidText}`).toHaveLength(4) // only the four co-routine results (at most STMT_EVIDENCE_ENDS entries each) are scanned
    // ... and each is a CO-ROUTINE, not a MATERIALIZE: a co-routine stops at its LIMIT, a materialized subquery may read more (the ADR's read bound assumes the former)
    expect(evid.filter((l) => l === 'CO-ROUTINE e'), `EVID ${label}: ${evidText}`).toHaveLength(4)
    expect(evidText, `EVID ${label}`).not.toMatch(/MATERIALIZE/)
    expect(evid.filter((l) => /SEARCH x USING/.test(l)), `EVID ${label}: ${evidText}`).toHaveLength(4) // first and last end of the key and of the name
    // COVERING is required for the key ends: the read bound counts index entries only
    expect(evid.filter((l) => /idx_txn_evid_key/.test(l)).every((l) => /SEARCH x USING COVERING INDEX idx_txn_evid_key_acct \(merchant_key=\? AND category_id>\?\)/.test(l)), `EVID ${label}: ${evidText}`).toBe(true)
    expect(count(evidText, /idx_txn_evid_key_acct/), `EVID ${label}`).toBe(2)
    expect(count(evidText, /idx_txn_evid_name/), `EVID ${label}`).toBe(2)
    expect(evid.filter((l) => /idx_txn_evid_name/.test(l)).every((l) => /SEARCH x USING (COVERING )?INDEX idx_txn_evid_name \(<expr>=\? AND category_id>\?\)/.test(l)), `EVID ${label}: ${evidText}`).toBe(true)
    expect(count(evidText, /SCAN [km] VIRTUAL TABLE INDEX/), `EVID ${label}`).toBe(2) // the two json_each lists

    const hist = plan(HISTORY_SQL, key, name).join('\n')
    expect(hist, `HIST ${label}: ${hist}`).toMatch(/SEARCH transactions USING (COVERING )?INDEX idx_txn_merchant \(merchant_key=\?\)/)
    expect(hist, `HIST ${label}`).toMatch(/SEARCH transactions USING (COVERING )?INDEX idx_txn_mname/)
    expect(hist, `HIST ${label}`).not.toMatch(/SCAN transactions\b/)

    expect(plan(STMT_RULES_SQL), `RULES ${label}`).toEqual(['SCAN merchant_rules USING INDEX idx_rules_merchant'])
    expect(plan(STMT_CURSOR_SQL), `CUR ${label}`).toEqual(['SEARCH recat_state USING INDEX sqlite_autoindex_recat_state_1 (name=?)'])
    expect(plan(STMT_ACCOUNTS_SQL), `ACC ${label}`).toEqual(['SCAN accounts'])
  }

  it('name their indexes with no unindexed scan of transactions, before and after ANALYZE', () => {
    check('empty')
    evidence(ZEBRA, 'shopping', 'manual', 2)
    addRule('rule-eqp-00000001', keyOf(QUOKKA).key, { category: 'fuel' })
    run('BEGIN')
    for (let i = 0; i < 300; i++) {
      bankRow(i % 2 ? ZEBRA : QUOKKA, {}, { role: 'inserted' })
      stmtRow(i % 2 ? ZEBRA : QUOKKA)
      matchedRow(shop(i))
      bankRow(`SETTLED ${i}`, { category_id: 'shopping', category_source: 'auto', needs_review: 0, review_reason: null })
    }
    run('COMMIT')
    check('rows, no ANALYZE')
    ;(db.sqlite as any).exec('ANALYZE')
    check('rows, after ANALYZE')
  })
})

// ---- the worst case: rows read in one run -----------------------------------------------------------------------------------------------
describe('the worst-case run', () => {
  // D1 bills the rows a query reads; the fake reports the rows each query returns (meta.rows_read = results.length), and the pass sums them
  // into its log line. The index and table rows read behind a LIMITed probe are bounded by the plan tests above and the formula in ADR 0009.
  it.each([200, 10])('a full window, 100 accounts, 400 rules and 12 merchants with %i evidence rows each reads at most STMT_ROWS_READ_MAX rows, in at most STMT_MAX_QUERIES queries', async (history) => {
    run('BEGIN')
    for (let i = 3; i < STMT_ACCOUNTS_MAX; i++) run(`INSERT INTO accounts (id, label, kind) VALUES (?, ?, 'checking')`, `extra-${i}`, `Account ${i}`)
    for (let i = 0; i < STMT_RULES_MAX; i++) addRule(`rule-max-${String(i).padStart(8, '0')}`, `rulefill-${i}`, { category: 'fuel' })
    for (let m = 0; m < STMT_KEY_LOOKUPS_MAX; m++) evidence(shop(m), 'shopping', 'manual', history)
    for (let i = 0; i < STMT_WINDOW; i++) stmtRow(shop(i % STMT_KEY_LOOKUPS_MAX))
    run('COMMIT')
    expect(db.get<{ n: number }>('SELECT count(*) AS n FROM accounts')!.n).toBe(STMT_ACCOUNTS_MAX)
    const before = db.statements.length
    const budget = { used: 0 }
    await recS(PROD, budget)
    const log = stmtLogs().pop()!
    expect(log.skipped).toBeUndefined() // neither cap was hit: the whole run happened
    expect(log.window).toBe(STMT_WINDOW)
    expect(log.taken).toBe(STMT_WINDOW) // 12 merchants: 12 key and 12 name lookups, within both caps
    expect(log.key_lookups).toBe(STMT_KEY_LOOKUPS_MAX)
    expect(log.name_lookups).toBe(STMT_NAME_LOOKUPS_MAX)
    expect(Number(log.rows_read)).toBeGreaterThanOrEqual(STMT_WINDOW + STMT_ACCOUNTS_MAX + STMT_RULES_MAX) // the fixture really is the adversarial one
    expect(Number(log.rows_read)).toBeLessThanOrEqual(STMT_ROWS_READ_MAX)
    expect(budget.used).toBeLessThanOrEqual(STMT_MAX_QUERIES)
    expect(queriesSince(before, [Number(log.planned)])).toBe(budget.used) // the budget counts what the database saw
    expect(db.statements.filter((s) => s === STMT_EVIDENCE_SQL)).toHaveLength(1) // one evidence read for the whole run
    // every merchant, big or small, gets history: no rules-only path, no big_rows
    expect(log).not.toHaveProperty('big_rows')
    expect(Number(log.written)).toBeGreaterThan(0)
  })

  it('the evidence read of a 200-row merchant returns two ends of STMT_EVIDENCE_ENDS entries, not the 200', () => {
    evidence(ZEBRA, 'shopping', 'manual', 200)
    const mk = keyOf(ZEBRA)
    const r = (db.sqlite.prepare(STMT_EVIDENCE_SQL) as any).all(JSON.stringify([mk.key]), JSON.stringify([mk.name.toLowerCase()])) as Array<Record<string, any>>
    expect(r).toHaveLength(2) // one row per lookup
    for (const x of r) {
      expect((JSON.parse(String(x.lo)) as unknown[]).length).toBe(STMT_EVIDENCE_ENDS)
      expect((JSON.parse(String(x.hi)) as unknown[]).length).toBe(STMT_EVIDENCE_ENDS)
    }
  })

  it("the evidence WHERE of both partial indexes in migration 0010 is EVIDENCE('') word for word", () => {
    const sql = readFileSync(fileURLToPath(new URL('../../../migrations/gss-budget/0010_recat_state.sql', import.meta.url).href), 'utf8').replace(/\s+/g, ' ')
    const where = EVIDENCE('').replace(/\s+/g, ' ')
    expect(sql.split(`WHERE ${where}`).length - 1).toBe(2) // idx_txn_evid_key and idx_txn_evid_name
  })

  it("migration 0018's synced candidate index has the WHERE of migration 0010's idx_txn_recat_sync word for word", () => {
    const where = (file: string, index: string): string => {
      const sql = readFileSync(fileURLToPath(new URL(`../../../migrations/gss-budget/${file}`, import.meta.url).href), 'utf8').replace(/\s+/g, ' ')
      return new RegExp(`CREATE INDEX IF NOT EXISTS ${index} ON transactions \\([^)]*\\) (WHERE [^;]+);`).exec(sql)![1]!
    }
    const old = where('0010_recat_state.sql', 'idx_txn_recat_sync')
    expect(old).toContain('statement_end IS NULL')
    expect(where('0018_business_categories.sql', 'idx_txn_recat_sync_acct')).toBe(old)
  })

  it("migration 0017's index is idx_txn_evid_key plus account_id, with EVIDENCE('') word for word", () => {
    const sql = readFileSync(fileURLToPath(new URL('../../../migrations/gss-budget/0017_evid_key_account.sql', import.meta.url).href), 'utf8').replace(/\s+/g, ' ')
    expect(sql).toContain('ON transactions (merchant_key, category_id, category_source, kind, account_id)')
    expect(sql.split(`WHERE ${EVIDENCE('').replace(/\s+/g, ' ')}`).length - 1).toBe(1)
  })
})

// ---- business accounts (ADR 0015): only evidence and categories of the row's purpose ------------------------------------------------
describe('business accounts', () => {
  // Every business account's misfiled rows are read at the daily slot tick.
  const DAILY = new Date('2026-12-06T10:50:00Z')
  const rec = (at = DAILY) => recategorize(db.d1, ENV, at, { used: 0 })
  const editRow = (id: string) => run(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, old_kind, new_kind, rule_id, edited_at, edited_by)
    VALUES (?, NULL, 'shopping', 'spend', 'spend', NULL, ?, 'owner@example.com')`, id, OLD)
  beforeEach(() => {
    run(`UPDATE accounts SET purpose = 'business' WHERE id = 'crd'`)
    run(`INSERT INTO categories (id, label, sort) VALUES ('bu-supplies', 'Supplies', 200)`)
  })
  const onBusiness = (over: Over = {}, account = BA_CRD) => bankRow(ZEBRA, { account_id: 'crd', category_id: 'shopping', category_source: 'auto', needs_review: 0, review_reason: null, ...over }, { account })
  const businessEvidence = (desc: string, n: number) => {
    evidence(desc, 'bu-supplies', 'manual', n)
    run(`UPDATE transactions SET account_id = 'crd' WHERE category_id = 'bu-supplies' AND account_id = 'chk'`)
  }

  it('business rows auto-filed with a household category are re-picked, and wait in Needs review when nothing fits', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const id = onBusiness()
    await rec()
    expect(row(id)).toMatchObject({ category_id: null, category_source: 'none', needs_review: 1, review_reason: 'low_confidence' })
    const after = row(id)
    await rec() // nothing left to clear
    expect(row(id)).toEqual(after)
  })

  it('a business row takes its category from business filings only', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 5)
    businessEvidence(ZEBRA, 2)
    const id = onBusiness()
    const home = bankRow(ZEBRA)
    await rec()
    expect(row(id).category_id).toBe('bu-supplies')
    expect(row(home).category_id).toBe('shopping')
  })

  it('a manual or person-edited category on a business row is never changed or cleared', async () => {
    const ids = [
      onBusiness({ category_source: 'manual' }),
      onBusiness({ category_source: 'manual', needs_review: 1, review_reason: 'low_confidence' }),
      onBusiness({ updated_by: 'owner@example.com', needs_review: 1, review_reason: 'low_confidence' }),
      onBusiness({ note: 'kept' }),
      onBusiness(),
      stmtRow(ZEBRA, { account_id: 'crd', category_id: 'shopping', category_source: 'manual', needs_review: 1 }),
    ]
    editRow(ids[4])
    const before = snap(ids)
    await rec()
    await recS(ENV)
    expect(snap(ids)).toEqual(before)
  })

  it('a settled statement row with a household category is unfiled too, by the production Worker only', async () => {
    const id = stmtRow(ZEBRA, { account_id: 'crd', category_id: 'shopping', category_source: 'auto', needs_review: 0, review_reason: null })
    await rec()
    expect(row(id).category_id).toBe('shopping')
    await recategorize(db.d1, PROD, DAILY, { used: 0 })
    expect(row(id)).toMatchObject({ category_id: null, category_source: 'none', needs_review: 1 })
  })

  const HOURLY = new Date('2026-12-06T12:05:00Z')
  const markedBusiness = (account: string, at: string) => run(`UPDATE accounts SET purpose = 'business', purpose_at = ? WHERE id = ?`, at, account)

  it('outside the daily slot, an account marked Business long ago keeps its misfiled row', async () => {
    markedBusiness('crd', '2026-12-05T11:00:00.000Z') // 25 hours before
    const id = onBusiness()
    await rec(HOURLY)
    expect(row(id).category_id).toBe('shopping')
  })

  it('the daily slot tick clears the misfiled rows of every business account', async () => {
    markedBusiness('crd', OLD)
    const id = onBusiness()
    await rec(DAILY)
    expect(row(id).category_id).toBeNull()
  })

  it('an account just marked Business is cleared at the next hourly slot, and only that account', async () => {
    markedBusiness('crd', '2026-12-06T11:35:00.000Z') // 30 minutes before
    markedBusiness('chk', OLD)
    const fresh = onBusiness()
    const old = bankRow(ZEBRA, { category_id: 'shopping', category_source: 'auto', needs_review: 0, review_reason: null })
    await rec(HOURLY)
    expect(row(fresh).category_id).toBeNull()
    expect(row(old).category_id).toBe('shopping')
  })

  it('the daily misfiled check looks back MISFILED_DAYS: an older misfiled row is left, unless the account was just marked', async () => {
    markedBusiness('crd', OLD)
    const recent = onBusiness({ posted_date: '2026-11-26' }) // 10 days before DAILY
    const older = onBusiness({ posted_date: '2026-10-07' }) // 60 days before
    await rec(DAILY)
    expect(row(recent).category_id).toBeNull()
    expect(row(older).category_id).toBe('shopping')
    markedBusiness('crd', '2026-12-06T10:20:00.000Z') // 30 minutes before DAILY
    await rec(DAILY)
    expect(row(older).category_id).toBeNull()
  })

  it('uncategorized business rows are no candidates at any count: the synced branch walks personal accounts first', async () => {
    const mine = [bankRow(QUOKKA), bankRow(QUOKKA), bankRow(QUOKKA)]
    const ids = async () => {
      const r = await db.d1.prepare(CANDIDATES).bind(ENV, 1, '2026-12-05T10:50:00.000Z', '2026-10-22').all<{ id: string }>()
      return (r.results ?? []).map((x) => x.id).sort()
    }
    let have = 0
    for (const count of [0, 500, 5_000]) {
      run('BEGIN')
      for (; have < count; have++) bankRow('ACME HOSTING', { account_id: 'crd' }, { account: BA_CRD })
      run('COMMIT')
      expect(await ids(), `${count} business rows`).toEqual([...mine].sort())
    }
    // The stand-in counts no rows read, so the cost is pinned by the plan: the accounts loop (which drops business accounts)
    // is outside the walk of `transactions`, and that walk is by account, so a business account's rows are never visited.
    const plan = (db.sqlite.prepare(`EXPLAIN QUERY PLAN ${CANDIDATES}`) as any).all(ENV).map((r: { detail: string }) => r.detail) as string[]
    const walks = plan.filter((l) => /idx_txn_recat_sync/.test(l))
    expect(walks).toEqual([expect.stringMatching(/^SEARCH t USING INDEX idx_txn_recat_sync_acct \(account_id=\?\)/)])
    // A SEARCH by purpose, not a SCAN: a purpose test run row by row would walk every business account's rows.
    const accounts = plan.findIndex((l) => /^SEARCH p USING (COVERING )?INDEX idx_accounts_purpose \(purpose=\?\)/.test(l))
    expect(accounts, plan.join('\n')).toBeGreaterThanOrEqual(0)
    expect(accounts, plan.join('\n')).toBeLessThan(plan.indexOf(walks[0]!))
  })

  it('the sweep and the misfiled check pass 2% of the daily reads at about 1,470 business rows in MISFILED_DAYS', () => {
    // ADR 0009: the pessimistic figure for a run (the read bound plus the guarded writes), 24 runs, then 2 rows read for each
    // business row posted in the last MISFILED_DAYS. Older business rows add nothing.
    const pessimisticRun = STMT_ROWS_READ_MAX + 360
    expect(pessimisticRun).toBe(4_044)
    expect(Math.floor((0.02 * 5_000_000 - 24 * pessimisticRun) / 2)).toBe(1_472)
    // while the backlog walk runs, its daily bound comes out of the same 2%
    expect(Math.floor((0.02 * 5_000_000 - 24 * pessimisticRun - BACKLOG_ROWS_READ_MAX) / 2)).toBe(1_114)
    expect(MISFILED_DAYS).toBe(45)
  })

  const internet = (id: string) => run(`UPDATE bank_txns SET pfc_primary = 'RENT_AND_UTILITIES', pfc_detailed = 'RENT_AND_UTILITIES_INTERNET_AND_CABLE', pfc_confidence = 'HIGH', pfc_version = 'v2' WHERE txn_id = ?`, id)

  it('a misfiled business row moves straight to its Schedule C line from its Plaid code', async () => {
    const id = onBusiness()
    internet(id)
    await rec()
    expect(row(id)).toMatchObject({ category_id: 'sc-utilities', category_source: 'auto', confidence: 50, needs_review: 0, review_reason: null })
  })

  it('a misfiled business row with a household-only code is only cleared', async () => {
    const id = onBusiness()
    setPfc(id) // groceries: no business line
    await rec()
    expect(row(id)).toMatchObject({ category_id: null, needs_review: 1 })
  })

  it('statement evidence ignores other-purpose entries', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 3)
    businessEvidence(QUOKKA, 3)
    const business = stmtRow(ZEBRA, { account_id: 'crd' })
    const personal = stmtRow(QUOKKA)
    const misfiled = stmtRow(ZEBRA, { account_id: 'crd', category_id: 'shopping', category_source: 'auto' })
    await recS()
    expect(row(business).category_id).toBeNull()
    expect(row(personal).category_id).toBeNull()
    expect(row(misfiled)).toMatchObject({ category_id: null, category_source: 'none', needs_review: 1 })
  })

  it('the key ends sample by account within a category, and a cut lookup holding both purposes decides nothing', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 80)
    run(`UPDATE transactions SET account_id = 'crd' WHERE rowid IN (SELECT rowid FROM transactions WHERE category_id = 'shopping' ORDER BY rowid LIMIT 40)`)
    const [key] = (db.sqlite.prepare(STMT_EVIDENCE_SQL) as any).all(JSON.stringify([keyOf(ZEBRA).key]), '[]') as Array<Record<string, any>>
    const accountsIn = (end: unknown) => (JSON.parse(String(end)) as unknown[][]).map((e) => e[3])
    expect(accountsIn(key!.lo)).toEqual(Array(STMT_EVIDENCE_ENDS).fill('chk'))
    expect(accountsIn(key!.hi)).toEqual(Array(STMT_EVIDENCE_ENDS).fill('crd'))
    const business = stmtRow(ZEBRA, { account_id: 'crd' })
    const personal = stmtRow(ZEBRA)
    await recS()
    expect(row(business).category_id).toBeNull()
    expect(row(personal).category_id).toBeNull()
  })

  it('a history sample split across both purposes decides nothing', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 35)
    businessEvidence(ZEBRA, 35)
    const business = stmtRow(ZEBRA, { account_id: 'crd' })
    const personal = stmtRow(ZEBRA)
    await recS()
    expect(row(business).category_id).toBeNull()
    expect(row(personal).category_id).toBeNull()
  })
})

// ---- the one-time business backlog walk (migration 0019) --------------------------------------------------------------------------------
describe('the business backlog walk', () => {
  const SLOT = new Date('2026-12-06T10:50:00Z')
  const walk = (budget = { used: 0 }, at = SLOT, env = PROD) => recategorize(db.d1, env, at, budget)
  const cursors = () => db.all<{ name: string; posted_date: string; rid: number }>(`SELECT name, posted_date, rid FROM recat_state WHERE name <> 'statements' ORDER BY name`)
  const done = (id: string) => ({ name: BACKLOG_PREFIX + id, posted_date: BACKLOG_DONE[0], rid: BACKLOG_DONE[1] })
  const plaid = (id: string, primary: string, detailed: string) => run(`UPDATE bank_txns SET pfc_primary = ?, pfc_detailed = ?, pfc_confidence = 'HIGH', pfc_version = 'v2' WHERE txn_id = ?`, primary, detailed, id)
  const internet = (id: string) => plaid(id, 'RENT_AND_UTILITIES', 'RENT_AND_UTILITIES_INTERNET_AND_CABLE')
  const waiting = (over: Over = {}, bank: { role?: string; state?: string; account?: string } = {}) => bankRow('ACME HOSTING', { account_id: 'crd', posted_date: '2026-08-01', ...over }, { account: BA_CRD, ...bank })
  const many = (n: number, over: Over = {}, account = BA_CRD) => { run('BEGIN'); const ids = Array.from({ length: n }, () => waiting(over, { account })); run('COMMIT'); return ids }
  const logs = () => vi.mocked(console.log).mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>).filter((l) => l.event === 'recategorize_backlog')
  beforeEach(() => {
    run(`UPDATE bank_items SET environment = 'production' WHERE id = ?`, ITEM)
    run(`UPDATE accounts SET purpose = 'business' WHERE id = 'crd'`)
    run(`INSERT INTO categories (id, label, sort) VALUES ('bu-web-hosting', 'Web hosting', 200)`)
  })

  it('files an old business row from its Plaid code at the daily slot, and marks the account done', async () => {
    const id = waiting()
    internet(id)
    const budget = { used: 0 }
    expect(await walk(budget)).toBe(1)
    expect(row(id)).toMatchObject({ category_id: 'sc-utilities', category_source: 'auto', confidence: 50, needs_review: 0, review_reason: null })
    expect(cursors()).toEqual([done('crd')])
    expect(budget.used).toBeLessThanOrEqual(RECAT_MAX_QUERIES)
    // the stand-in reports the rows a query returns: 1 cursor row, 1 window row, none for the write
    expect(logs()).toEqual([{ event: 'recategorize_backlog', window: 1, eligible: 1, done: 1, rows_read: 2 }])
  })

  it('business filings beat the Plaid code', async () => {
    evidence('ACME HOSTING', 'bu-web-hosting', 'manual', 2)
    run(`UPDATE transactions SET account_id = 'crd' WHERE category_id = 'bu-web-hosting'`)
    const id = waiting()
    internet(id)
    await walk()
    expect(row(id).category_id).toBe('bu-web-hosting')
  })

  it('never puts a household category on a business row', async () => {
    evidence('ACME HOSTING', 'shopping', 'manual', 5)
    addRule('rule-hom-00000001', keyOf('ACME HOSTING').key, { category: 'fuel' })
    const id = waiting()
    plaid(id, 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES')
    await walk()
    expect(row(id)).toMatchObject({ category_id: null, needs_review: 1 })
  })

  it('never changes a manual or person-touched row', async () => {
    const ids = [
      waiting({ category_id: 'shopping', category_source: 'manual' }),
      waiting({ category_source: 'manual' }),
      waiting({ updated_by: 'owner@example.com' }),
      waiting({ note: 'kept' }),
      waiting(),
      waiting({ kind_source: 'manual' }),
    ]
    run(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, old_kind, new_kind, rule_id, edited_at, edited_by) VALUES (?, NULL, 'shopping', 'spend', 'spend', NULL, ?, 'owner@example.com')`, ids[4], OLD)
    ids.forEach(internet)
    const before = snap(ids)
    await walk()
    expect(snap(ids)).toEqual(before)
    expect(cursors()).toEqual([done('crd')])
  })

  it('never runs outside the daily slot or in a sandbox Worker', async () => {
    const id = waiting()
    internet(id)
    await walk({ used: 0 }, new Date('2026-12-06T12:05:00Z'))
    await walk({ used: 0 }, SLOT, 'sandbox')
    expect(row(id).category_id).toBeNull()
    expect(cursors()).toEqual([])
    expect(db.statements).not.toContain(BACKLOG_CURSOR_SQL)
  })

  it('walks 50 rows a day, moves its cursor past rows it cannot file, and stops when done', async () => {
    const ids = many(120) // no Plaid code and no history: nothing can be filed
    await walk()
    expect(cursors()).toEqual([expect.objectContaining({ name: BACKLOG_PREFIX + 'crd', posted_date: '2026-08-01' })])
    const first = cursors()[0]!.rid
    await walk()
    expect(cursors()[0]!.rid).toBe(first - BACKLOG_WINDOW)
    await walk()
    expect(cursors()).toEqual([done('crd')])
    expect(logs().map((l) => [l.window, l.done])).toEqual([[50, 0], [50, 0], [20, 1]])
    const before = db.statements.length
    await walk()
    expect(db.statements.slice(before)).toEqual([CANDIDATES, BACKLOG_CURSOR_SQL])
    expect(ids.map((id) => row(id).category_id).filter(Boolean)).toEqual([])
  })

  it('resumes below its cursor, across days of posting', async () => {
    const newer = waiting({ posted_date: '2026-09-01' })
    const older = waiting({ posted_date: '2026-07-01' })
    ;[newer, older].forEach(internet)
    const rid = db.get<{ rid: number }>('SELECT rowid AS rid FROM transactions WHERE id = ?', newer)!.rid
    run(`INSERT INTO recat_state (name, posted_date, rid, updated_at) VALUES (?, '2026-09-01', ?, ?)`, BACKLOG_PREFIX + 'crd', rid, OLD)
    await walk()
    expect(row(newer).category_id).toBeNull()
    expect(row(older).category_id).toBe('sc-utilities')
  })

  it('does not walk rows synced after the account was done', async () => {
    waiting()
    await walk()
    const late = waiting({ posted_date: '2026-06-01' })
    internet(late)
    await walk()
    expect(row(late).category_id).toBeNull()
  })

  it('walks one account a day, and reaches the sixth and seventh business accounts', async () => {
    const accounts = ['biz1', 'biz2', 'biz3', 'biz4', 'biz5', 'biz6']
    for (const a of accounts) run(`INSERT INTO accounts (id, label, kind, purpose) VALUES (?, ?, 'checking', 'business')`, a, a)
    const ids = [...accounts, 'crd'].map((a) => { const id = waiting({ account_id: a }); internet(id); return id })
    for (let day = 0; day < 7; day++) await walk()
    expect(ids.map((id) => row(id).category_id)).toEqual(Array(7).fill('sc-utilities'))
    expect(cursors()).toEqual([...accounts, 'crd'].map(done))
    const before = db.statements.length
    await walk()
    expect(db.statements.slice(before)).toEqual([CANDIDATES, BACKLOG_CURSOR_SQL])
  })

  it('files its rows even when the synced candidates alone would fill the write cap', async () => {
    evidence(ZEBRA, 'shopping', 'manual', 2)
    run('BEGIN')
    for (let i = 0; i < RECAT_MAX_WRITES + 5; i++) bankRow(ZEBRA)
    run('COMMIT')
    const id = waiting()
    internet(id)
    const budget = { used: 0 }
    expect(await walk(budget)).toBe(RECAT_MAX_WRITES)
    expect(row(id).category_id).toBe('sc-utilities')
    expect(budget.used).toBeLessThanOrEqual(RECAT_MAX_QUERIES)
  })

  it('a missing idx_accounts_purpose logs no_index and the synced part still runs', async () => {
    run('DROP INDEX idx_accounts_purpose')
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const home = bankRow(ZEBRA)
    await expect(walk()).resolves.toBe(1)
    expect(row(home).category_id).toBe('shopping')
    expect(logs()).toEqual([{ event: 'recategorize_backlog', code: 'no_index' }])
  })

  it('without migration 0019 it logs state_check, keeps no cursor, and the synced part still runs', async () => {
    run('DROP TABLE recat_state')
    ;(db.sqlite as any).exec(readFileSync(fileURLToPath(new URL('../../../migrations/gss-budget/0010_recat_state.sql', import.meta.url).href), 'utf8'))
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const home = bankRow(ZEBRA)
    const id = waiting()
    internet(id)
    await expect(walk()).resolves.toBe(2)
    expect(row(home).category_id).toBe('shopping')
    expect(cursors()).toEqual([])
    expect(logs()).toEqual([expect.objectContaining({ code: 'state_check' })])
  })

  it('a missing recat_state table logs no_state and the synced part still runs', async () => {
    run('DROP TABLE recat_state')
    evidence(ZEBRA, 'shopping', 'manual', 2)
    const home = bankRow(ZEBRA)
    await expect(walk()).resolves.toBe(1)
    expect(row(home).category_id).toBe('shopping')
    expect(logs()).toEqual([{ event: 'recategorize_backlog', code: 'no_state' }])
  })

  it('its caps and rows-read bound are pinned', () => {
    expect({ BACKLOG_WINDOW, BACKLOG_ACCOUNTS_MAX, BACKLOG_ITEMS_COUNTED, BACKLOG_BANK_ACCOUNTS_COUNTED, BACKLOG_PREFIX, BACKLOG_DONE, BACKLOG_ROWS_READ_MAX })
      .toEqual({ BACKLOG_WINDOW: 50, BACKLOG_ACCOUNTS_MAX: 5, BACKLOG_ITEMS_COUNTED: 10, BACKLOG_BANK_ACCOUNTS_COUNTED: 40, BACKLOG_PREFIX: 'business_backlog:', BACKLOG_DONE: ['0000-00-00', 1], BACKLOG_ROWS_READ_MAX: 716 })
    expect(backlogRowsReadMax()).toBe(BACKLOG_ROWS_READ_MAX)
  })

  it('reads by index: the window walks idx_txn_recat_sync_acct with no scan of transactions, before and after ANALYZE', () => {
    const plan = (sql: string, ...p: unknown[]): string[] => (db.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`) as any).all(...p).map((r: { detail: string }) => r.detail)
    const check = (label: string): void => {
      const w = plan(BACKLOG_WALK_SQL, STMT_START[0], STMT_START[1], 'crd', PROD).join('\n')
      expect(w, `${label}: ${w}`).toContain('SEARCH t USING INDEX idx_txn_recat_sync_acct (account_id=? AND posted_date=? AND rowid<?)')
      expect(w, label).toContain('SEARCH t USING INDEX idx_txn_recat_sync_acct (account_id=? AND posted_date<?)')
      expect(w, label).toContain('SEARCH t USING INTEGER PRIMARY KEY (rowid=?)')
      expect(w, label).not.toMatch(/SCAN (t|b|m|e|transactions|bank_txns|receipt_matches|category_edits)\b/)
      // the list of the environment's bank accounts, which the cost figure counts: every linked bank, then its accounts
      expect(w, label).toContain('SCAN i')
      // after ANALYZE SQLite may scan the accounts once instead: fewer rows than the 2 per account counted
      expect(w, label).toMatch(/SEARCH a USING INDEX idx_bank_acct_item \(item_id=\?\)|SCAN a\b/)
      expect(plan(BACKLOG_CURSOR_SQL), label).toEqual([
        expect.stringMatching(/^SEARCH p USING INDEX idx_accounts_purpose \(purpose=\?\)/),
        'SEARCH s USING INDEX sqlite_autoindex_recat_state_1 (name=?) LEFT-JOIN',
        'USE TEMP B-TREE FOR ORDER BY',
      ])
    }
    check('empty')
    many(300)
    check('rows')
    ;(db.sqlite as any).exec('ANALYZE')
    check('after ANALYZE')
  })
})
