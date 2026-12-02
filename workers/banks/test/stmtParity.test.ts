// One merchant, three doors, one answer. A bank-synced row (apply.ts decide, no Plaid category), a statement row planned at load time
// (import.ts planImportDetailed, with the history read the load tool makes and turned into evidence by historyFromRows), and a
// statement row already in the database that the hourly pass re-categorizes (recategorize.ts): all must get the same category id and
// confidence, because they share one classifier and one history layer. If one door drifts (a different order, a different
// confidence), a person sees the same store filed two ways. D1 is the fake over the real migrations; every merchant, amount and
// id here is made up.
import { beforeEach, describe, expect, it } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { merchantKey } from '../../../src/lib/budget/merchant'
import { normalizeDescription } from '../../../src/lib/budget/normalize'
import { HISTORY_SQL, historyArgs, historyFromRows } from '../../../src/lib/budget/historyRead'
import { planImportDetailed } from '../../../src/lib/budget/import'
import { SQL, accountsOf, decide, rulesOf, type State } from '../src/apply'
import { recategorizeStatements } from '../src/recategorize'
import type { BankTxn } from '../src/sync'

const NOW = new Date('2026-12-02T05:05:00Z')
const OLD = '2026-11-20T10:00:00.000Z'
const POSTED = '2026-11-25'
const keyOf = (text: string) => merchantKey(normalizeDescription(text).clean)

const GROCER = 'MADE UP GROCER #4417' // no keyword the keyword map knows: only the history or a rule can file it
const SUPERMARKET = 'MADE UP SUPERMARKET' // the keyword map says groceries; a person filed it under shopping twice
const QUIET = 'MADE UP QUIET SHOP' // nothing says anything about it

type Rows = Array<Record<string, unknown>>
let db: FakeBudgetDb
let seq = 0
const run = (sql: string, ...v: unknown[]) => void (db.sqlite.prepare(sql) as any).run(...v)
const nextId = () => String(++seq).padStart(32, '0')

/** Earlier purchases a person (or a rule) filed: the evidence every door reads. */
function evidence(desc: string, categoryId: string, source: 'manual' | 'rule' | 'auto', n: number): void {
  const mk = keyOf(desc)
  for (let i = 0; i < n; i++) {
    run(
      `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
         category_source, confidence, needs_review, updated_at, updated_by) VALUES (?, 'chk', 'imp-old', '2026-10-05', ?, ?, ?, ?, 'spend', 'auto', ?, ?, 90, 0, ?, 'seed@example.com')`,
      nextId(), -(5000 + seq), desc, mk.key, mk.name, categoryId, source, OLD)
  }
}

beforeEach(async () => {
  seq = 0
  db = await createBudgetDb({ seed: false })
  run(`INSERT INTO accounts (id, label, kind) VALUES ('chk', 'Everyday Checking', 'checking')`)
  run(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-old', 'Statements', '2026-11-05T00:00:00Z', 'seed@example.com', 1),
       ('imp-new', 'Statements', '2026-11-25T00:00:00Z', 'seed@example.com', 1)`)
})

interface Answer { categoryId: string | null; confidence: number }

const read = async (sql: string, ...binds: unknown[]): Promise<Rows> => (await db.d1.prepare(sql).bind(...binds).all<Record<string, unknown>>()).results ?? []
/** The accounts, the rules and the history evidence for one text, read the way both the Worker and the load tool read them. */
async function world(desc: string) {
  const accounts = accountsOf(await read(SQL.accounts))
  const rules = rulesOf(await read(SQL.rules))
  const args = historyArgs([desc], rules)
  const history = historyFromRows(args ? await read(HISTORY_SQL, JSON.stringify(args.keys), JSON.stringify(args.names)) : [])
  return { accounts, rules, history }
}

/** Door 1: a synced row, Plaid sent no category (pfc null). */
async function viaDecide(desc: string, cents: number): Promise<Answer> {
  const w = await world(desc)
  const txn: BankTxn = {
    plaidTxnId: `plaid-${seq++}`, plaidAccountId: 'acc-chk', amountCents: cents, postedDate: POSTED, txnDate: null, pending: 0, pendingTransactionId: null,
    bankRef: 'ref-1', description: desc, merchantName: null, pfc: null,
  }
  const st: State = {
    now: NOW, accounts: new Map([['acc-chk', { id: 'b00000000000000a1', plaidAccountId: 'acc-chk', accountId: 'chk', sync: 'on', syncFrom: null }]]),
    budgetAccounts: w.accounts, rules: w.rules, mapped: new Map(), candidates: new Map(), removedFacts: new Map(), history: w.history, categories: [], queries: 0,
  }
  const plan = await decide({ added: [txn], modified: [], removed: [], skipped: 0 }, st)
  expect(plan.inserts).toHaveLength(1)
  return { categoryId: plan.inserts[0].categoryId, confidence: plan.inserts[0].confidence }
}

/** Door 2: a statement row planned at load time, with the history the tool reads (`--context`) turned into evidence by historyFromRows. */
async function viaImport(desc: string, cents: number): Promise<Answer> {
  const w = await world(desc)
  const { plan } = await planImportDetailed(
    { importId: 'imp-par', sourceLabel: 's', statements: [{ accountId: 'chk', periodStart: '2026-11-01', periodEnd: '2026-11-30', rows: [{ postedDate: POSTED, amountCents: cents, description: desc }] }] },
    { accounts: w.accounts, rules: w.rules, pairCandidates: [], existingIds: new Set(), history: w.history }, 'tester@example.com', NOW.toISOString())
  expect(plan.txns).toHaveLength(1)
  return { categoryId: plan.txns[0].categoryId, confidence: plan.txns[0].confidence }
}

/** Door 3: a statement row the earlier load left uncategorized and in review, re-categorized by the hourly pass. */
async function viaPass(desc: string, cents: number): Promise<Answer> {
  const mk = keyOf(desc)
  const id = nextId()
  run(
    `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
       category_source, confidence, needs_review, review_reason, included, updated_at, updated_by, statement_end)
     VALUES (?, 'chk', 'imp-new', ?, ?, ?, ?, ?, 'spend', 'auto', NULL, 'none', 30, 1, 'low_confidence', 1, ?, 'tool:build-load-sql', '2026-11-30')`,
    id, POSTED, cents, desc, mk.key, mk.name, OLD)
  await recategorizeStatements(db.d1, 'production', NOW, { used: 0 })
  const r = db.get<{ category_id: string | null; confidence: number }>('SELECT category_id, confidence FROM transactions WHERE id = ?', id)!
  return { categoryId: r.category_id, confidence: r.confidence }
}

describe('a synced row, a statement row at load and a statement row in the pass agree', () => {
  it('a merchant a person filed twice before: the same category and the same confidence', async () => {
    evidence(GROCER, 'shopping', 'manual', 2)
    const a = await viaDecide(GROCER, -1234)
    expect(a).toEqual({ categoryId: 'shopping', confidence: 55 })
    expect(await viaImport(GROCER, -1235)).toEqual(a)
    expect(await viaPass(GROCER, -1236)).toEqual(a)
  })

  it('a merchant the keyword map knows but a person filed elsewhere: the person wins at every door', async () => {
    evidence(SUPERMARKET, 'shopping', 'manual', 2)
    const a = await viaDecide(SUPERMARKET, -2234)
    expect(a.categoryId).toBe('shopping')
    expect(await viaImport(SUPERMARKET, -2235)).toEqual(a)
    expect(await viaPass(SUPERMARKET, -2236)).toEqual(a)
  })

  it('a merchant with a rule: the rule beats the history at every door', async () => {
    evidence(GROCER, 'shopping', 'manual', 3)
    run(`INSERT INTO merchant_rules (id, merchant_key, set_category_id, confidence, review, source, active, created_at, created_by)
         VALUES ('rule-par-00000001', ?, 'fuel', 90, 0, 'edit', 1, ?, 'owner@example.com')`, keyOf(GROCER).key, OLD)
    const a = await viaDecide(GROCER, -3234)
    expect(a.categoryId).toBe('fuel')
    expect(await viaImport(GROCER, -3235)).toEqual(a)
    expect(await viaPass(GROCER, -3236)).toEqual(a)
  })

  it('a merchant nothing knows: no door invents a category', async () => {
    expect((await viaDecide(QUIET, -4234)).categoryId).toBeNull()
    expect((await viaImport(QUIET, -4235)).categoryId).toBeNull()
    expect((await viaPass(QUIET, -4236)).categoryId).toBeNull()
  })

  it('one earlier row a rule filed is not enough, one a person filed is, at every door', async () => {
    evidence(GROCER, 'shopping', 'rule', 1)
    expect((await viaDecide(GROCER, -5234)).categoryId).toBeNull()
    expect((await viaImport(GROCER, -5235)).categoryId).toBeNull()
    expect((await viaPass(GROCER, -5236)).categoryId).toBeNull()
    evidence(GROCER, 'shopping', 'manual', 1)
    const a = await viaDecide(GROCER, -5237)
    expect(a.categoryId).toBe('shopping')
    expect(await viaImport(GROCER, -5238)).toEqual(a)
    expect(await viaPass(GROCER, -5239)).toEqual(a)
  })
})
