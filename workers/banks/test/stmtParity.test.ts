// One merchant, three doors, one answer. A bank-synced row (apply.ts decide, no Plaid category), a statement row planned at load time
// (import.ts planImportDetailed, with the history read the load tool makes and turned into evidence by historyFromRows), and a
// statement row already in the database that the hourly pass re-categorizes (recategorize.ts): all must get the same category id and
// confidence, because they share one classifier and one history layer. If one door drifts (a different order, a different
// confidence), a person sees the same store filed two ways. D1 is the fake over the real migrations; every merchant, amount and
// id here is made up.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { merchantKey, storeNameKey } from '../../../src/lib/budget/merchant'
import { lookupHistory, lookupOf } from '../../../src/lib/budget/history'
import { normalizeDescription } from '../../../src/lib/budget/normalize'
import { HISTORY_SQL, historyArgs, historyFromEnds, historyFromRows } from '../../../src/lib/budget/historyRead'
import { planImportDetailed } from '../../../src/lib/budget/import'
import { SQL, accountsOf, decide, rulesOf, type State } from '../src/apply'
import { STMT_EVIDENCE_ENDS, STMT_EVIDENCE_SQL, nameUnreadable, recategorizeStatements } from '../src/recategorize'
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
    budgetAccounts: w.accounts, rules: w.rules, mapped: new Map(), candidates: new Map(), removedFacts: new Map(), history: w.history, businessHistory: historyFromRows([], 'business'), categories: [], queries: 0,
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

// ---- the statement pass reads a bounded sample of the evidence (STMT_EVIDENCE_SQL), not all of it: what that costs in answers -------------------
// The reference is the exact tally (HISTORY_SQL, which the load tool and the synced pass read). The statement pass's sample is the first and
// last STMT_EVIDENCE_ENDS entries of the merchant's evidence index range. Contract (ADR 0009 "Amended 0.94.0"): it is exact for a merchant with
// fewer than 2 x STMT_EVIDENCE_ENDS evidence rows; for more, it never files a category the exact tally would not (EDGE-S: it may give
// none when the other categories hold more than 12 rows), and it gives the exact category whenever they hold 12 or fewer.
type Spec = { cat: string | null; src: 'manual' | 'rule' | 'auto' | 'none'; kind?: string }
const mkRows = (n: number, spec: Spec): Spec[] => Array.from({ length: n }, () => spec)

/** Evidence-index rows (or any rows) for a merchant: one transaction per spec, in order; `as` overrides the stored merchant key and name. */
function seedRows(desc: string, specs: readonly Spec[], as?: { key?: string; name?: string }): void {
  const mk = keyOf(desc)
  for (const s of specs) {
    run(
      `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
         category_source, confidence, needs_review, updated_at, updated_by) VALUES (?, 'chk', 'imp-old', '2026-10-05', ?, ?, ?, ?, ?, 'auto', ?, ?, 90, 0, ?, 'seed@example.com')`,
      nextId(), -(5000 + seq), desc, as?.key ?? mk.key, as?.name ?? mk.name, s.kind ?? 'spend', s.cat, s.src, OLD)
  }
}

/** The exact answer: HISTORY_SQL over the same data, tallied by the history layer, looked up as the classifier looks it up. */
async function exact(desc: string): Promise<{ categoryId: string; tier: string } | null> {
  const mk = lookupOf(desc)
  const args = historyArgs([desc], [])
  const h = historyFromRows(args ? await read(HISTORY_SQL, JSON.stringify(args.keys), JSON.stringify(args.names)) : [])
  return lookupHistory(h, [mk.key], [mk.name])
}
/** The statement pass's answer: STMT_EVIDENCE_SQL for the one key and the one shown name, tallied by historyFromEnds. */
async function sampled(desc: string): Promise<{ categoryId: string; tier: string } | null> {
  const mk = lookupOf(desc)
  const rows = await read(STMT_EVIDENCE_SQL, JSON.stringify(mk.key === '' ? [] : [mk.key]), JSON.stringify([storeNameKey(mk.name)]))
  return lookupHistory(historyFromEnds(rows), [mk.key], [mk.name])
}

const BIG = 'MADE UP BIG MERCHANT'
const manual = (cat: string, n: number): Spec[] => mkRows(n, { cat, src: 'manual' })

describe('the bounded evidence read gives the exact answer, or none (the safe side)', () => {
  it.each([
    ['500 auto rows and 3 a person filed as groceries (the old rules-only case)', [...mkRows(500, { cat: 'shopping', src: 'auto' }), ...manual('groceries', 3)], 'groceries'],
    ['300 filed under one category', manual('shopping', 300), 'shopping'],
    ['300 under one category and one stray', [...manual('shopping', 150), ...manual('fuel', 1), ...manual('shopping', 150)], 'shopping'],
    ['59 rows, 5 strays (a short range: both ends overlap)', [...manual('shopping', 54), ...manual('dining', 5)], 'shopping'],
    ['60 rows, 5 strays (the ends just meet)', [...manual('shopping', 55), ...manual('dining', 5)], 'shopping'],
    ['61 rows, 5 strays (one row unread)', [...manual('shopping', 56), ...manual('dining', 5)], 'shopping'],
    ['100 rows and exactly 12 others, 6 below and 6 above in the index order (exact)', [...manual('dining', 6), ...manual('groceries', 88), ...manual('shopping', 6)], 'groceries'],
    ['a single row a person filed', manual('fuel', 1), 'fuel'],
    ['a single row a rule filed', mkRows(1, { cat: 'fuel', src: 'rule' }), null],
    ['a 3-2 split', [...manual('fuel', 3), ...manual('shopping', 2)], null],
    ['50 transfers a person filed as groceries do not count; the one spend row does', [...mkRows(50, { cat: 'groceries', src: 'manual', kind: 'transfer' }), ...manual('shopping', 1)], 'shopping'],
    ['evidence of a rule and of a person agree', [...mkRows(40, { cat: 'groceries', src: 'rule' }), ...manual('groceries', 40)], 'groceries'],
    ['no evidence at all, only auto rows', mkRows(200, { cat: 'groceries', src: 'auto' }), null],
  ] as Array<[string, Spec[], string | null]>)('%s', async (_label, specs, want) => {
    run('BEGIN')
    seedRows(BIG, specs)
    run('COMMIT')
    expect((await exact(BIG))?.categoryId ?? null, 'the exact tally').toBe(want)
    expect((await sampled(BIG))?.categoryId ?? null, 'the bounded read').toBe(want)
  })

  it('EDGE-S: 13 others among 60 winners is the one place the bounded read gives none where the exact tally gives a category (never another category)', async () => {
    run('BEGIN')
    seedRows(BIG, [...manual('dining', 7), ...manual('groceries', 60), ...manual('shopping', 6)])
    run('COMMIT')
    expect((await exact(BIG))?.categoryId).toBe('groceries') // 60 of 73
    expect(await sampled(BIG)).toBeNull() // the ends hold 47 of 60 (78%)
  })

  it('EDGE-S, in the pass: a cut-short lookup that stays undecided files no keyword the exact answer would have overridden; a rule still speaks; the log counts it', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    run('BEGIN')
    seedRows(SUPERMARKET, [...manual('dining', 7), ...manual('fuel', 6), ...manual('shopping', 60)]) // 60 of 73 a person filed as shopping
    run('COMMIT')
    expect((await exact(SUPERMARKET))?.categoryId).toBe('shopping') // HISTORY_SQL: 82%
    expect(await sampled(SUPERMARKET)).toBeNull() // the ends hold 47 of 60 (78%): undecided, and the keyword map says groceries
    expect((await viaDecide(SUPERMARKET, -7001)).categoryId).toBe('shopping') // the synced door reads the whole range
    expect((await viaPass(SUPERMARKET, -7002)).categoryId).toBeNull() // never the keyword's groceries; the row stays as it is
    const line = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'recategorize_statements')!
    expect(line).toMatchObject({ taken: 1, key_only: 0, cut_short: 1, planned: 0, written: 0 })
    run(`INSERT INTO merchant_rules (id, merchant_key, set_category_id, confidence, review, source, active, created_at, created_by)
         VALUES ('rule-edges-000001', ?, 'fuel', 90, 0, 'edit', 1, ?, 'owner@example.com')`, keyOf(SUPERMARKET).key, OLD)
    expect((await viaPass(SUPERMARKET, -7003)).categoryId).toBe('fuel') // rules come first
  })

  it('a key with evidence and no clear answer stops there: it does not fall through to a clear shown-name range', async () => {
    run('BEGIN')
    seedRows(BIG, [...manual('fuel', 3), ...manual('shopping', 2)]) // the key's own evidence: split
    seedRows(BIG, manual('groceries', 100), { key: 'other-key' }) // the same shown name, another key: a clear range
    run('COMMIT')
    expect(await exact(BIG)).toBeNull()
    expect(await sampled(BIG)).toBeNull()
  })

  it('a key with no evidence and a big shown-name range: the name decides', async () => {
    run('BEGIN')
    seedRows(BIG, manual('groceries', 100), { key: 'other-key' })
    run('COMMIT')
    expect(await exact(BIG)).toEqual({ categoryId: 'groceries', tier: 'name' })
    expect(await sampled(BIG)).toEqual({ categoryId: 'groceries', tier: 'name' })
  })

  it('a property over 300 made-up merchants with 0 to 200 evidence rows of mixed sources, kinds and strays: the bounded answer is the exact answer, or none only on the EDGE-S side', async () => {
    let state = 20260202
    const rnd = (): number => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
    const CATS = ['groceries', 'shopping', 'fuel', 'dining'] as const
    const PURITY = [1, 0.99, 0.97, 0.94, 0.9, 0.8, 0.6, 0.5] as const
    const merchants: Array<{ desc: string; cats: Array<string | null> }> = []
    run('BEGIN')
    for (let i = 0; i < 300; i++) {
      const desc = `${String.fromCharCode(65 + (i % 26), 65 + (Math.floor(i / 26) % 26))}Q PROPERTY STORE`
      const t = rnd() < 0.15 ? Math.floor(rnd() * 6) : Math.floor(rnd() * 201)
      const purity = pick(PURITY)
      const dominant = pick(CATS)
      const cats: Array<string | null> = []
      const specs: Spec[] = []
      for (let r = 0; r < t; r++) {
        const src = pick(['manual', 'manual', 'manual', 'rule', 'rule', 'auto', 'none'] as const)
        const kind = pick(['spend', 'spend', 'spend', 'spend', 'spend', 'refund', 'fee', 'transfer'] as const)
        const cat = src === 'none' ? null : rnd() < purity ? dominant : pick(CATS.filter((c) => c !== dominant))
        specs.push({ cat, src, kind })
        cats.push(src !== 'manual' && src !== 'rule' || kind === 'transfer' || cat === null ? null : cat) // null = not evidence
      }
      seedRows(desc, specs)
      merchants.push({ desc, cats })
    }
    run('COMMIT')
    let exactHits = 0, edgeS = 0, big = 0
    for (const m of merchants) {
      const evidenceCats = m.cats.filter((c): c is string => c !== null)
      const want = await exact(m.desc)
      const got = await sampled(m.desc)
      if (evidenceCats.length >= 2 * STMT_EVIDENCE_ENDS) big++
      if (got !== null) { expect(got, `${m.desc} (${evidenceCats.length} evidence rows): a category the exact tally does not give`).toEqual(want); exactHits++ }
      if (got === null && want !== null) {
        // the safe side is only allowed where the sample is a sample: 60 or more evidence rows, and the others hold more than 12
        const others = evidenceCats.filter((c) => c !== want.categoryId).length
        expect(evidenceCats.length, `${m.desc}: gave none for a ${evidenceCats.length}-row merchant`).toBeGreaterThanOrEqual(2 * STMT_EVIDENCE_ENDS)
        expect(others, `${m.desc}: gave none with only ${others} other rows`).toBeGreaterThan(12)
        edgeS++
      }
      if (evidenceCats.length < 2 * STMT_EVIDENCE_ENDS) expect(got, `${m.desc}: short ranges are exact`).toEqual(want)
    }
    expect(big, 'the fixture has big merchants').toBeGreaterThan(80)
    expect(exactHits, 'the fixture has answers').toBeGreaterThan(100)
    expect(edgeS, 'the fixture reaches the safe side too (else the property proves less than it says)').toBeGreaterThan(0)
  }, 60000)
})

// ---- EDGE-N: what the shown-name range cannot read exactly (ADR 0009 "Amended 0.94.0") ------------------------------------------------------
// HISTORY_SQL reaches the rows an active rule of ANOTHER key filed through that rule's key (historyKeysFor) and counts them under
// storeNameKey(merchant_name), the rule's display name. The pass's name range (lower(merchant_name) = the shown name) finds them only when the
// display name is already in the form SQLite's lower() gives. When it is not (a double space here), the pass must not name a category from a
// subset: it files nothing from history, and no keyword guess the exact answer would have overridden.
describe('EDGE-N: a rule of another key whose display name is not in the folded form', () => {
  const SHOP = 'MADE UP CORNER SHOP' // no keyword knows it
  const RULE_KEY = 'made-up-edge-n-rule-key'
  const addRule = (display: string, key = RULE_KEY, cat = 'dining') => run(
    `INSERT INTO merchant_rules (id, merchant_key, set_category_id, confidence, review, source, active, created_at, created_by, display_name)
     VALUES (?, ?, ?, 90, 0, 'edit', 1, ?, 'owner@example.com', ?)`, `rule-edgen-${String(++seq).padStart(6, '0')}`, key, cat, OLD, display)
  /** 20 purchases the rule filed (stored under its display name), and 2 a person filed under the same shown name with another key. */
  function seed(desc: string, display: string): void {
    run('BEGIN')
    seedRows(desc, mkRows(20, { cat: 'dining', src: 'rule' }), { key: RULE_KEY, name: display })
    seedRows(desc, manual('groceries', 2), { key: 'made-up-other-key' })
    run('COMMIT')
    addRule(display)
  }
  /** HISTORY_SQL with the rules, as the synced pass and the load tool read it. */
  async function exactWithRules(desc: string): Promise<{ categoryId: string; tier: string } | null> {
    const w = await world(desc)
    const mk = lookupOf(desc)
    return lookupHistory(w.history, [mk.key], [mk.name])
  }
  const doubled = (desc: string): string => lookupOf(desc).name.replace(' ', '  ')

  it('a display name already in the folded form: the name range reaches the rule rows, the pass agrees with HISTORY_SQL', async () => {
    seed(SHOP, lookupOf(SHOP).name)
    expect(await exactWithRules(SHOP)).toEqual({ categoryId: 'dining', tier: 'name' }) // 20 of 22
    expect((await viaPass(SHOP, -6001)).categoryId).toBe('dining')
  })

  it('a double-spaced display name: HISTORY_SQL says dining; the bare name range would say groceries from a subset; the pass says nothing', async () => {
    const display = doubled(SHOP)
    expect(storeNameKey(display)).toBe(storeNameKey(lookupOf(SHOP).name)) // the same shown name once folded
    seed(SHOP, display)
    expect(await exactWithRules(SHOP)).toEqual({ categoryId: 'dining', tier: 'name' })
    // the hazard is real: the bare bounded read of the name range finds only the 2 manual rows
    const bare = lookupHistory(historyFromEnds(await read(STMT_EVIDENCE_SQL, '[]', JSON.stringify([storeNameKey(lookupOf(SHOP).name)]))), [], [lookupOf(SHOP).name])
    expect(bare?.categoryId).toBe('groceries')
    expect((await viaPass(SHOP, -6002)).categoryId).toBeNull() // never groceries, and not a keyword either
  })

  it('a keyword the exact answer would have overridden is not said either', async () => {
    seed(SUPERMARKET, doubled(SUPERMARKET)) // the keyword map says groceries; HISTORY_SQL says dining
    expect((await exactWithRules(SUPERMARKET))?.categoryId).toBe('dining')
    expect((await viaPass(SUPERMARKET, -6003)).categoryId).toBeNull()
  })

  it('the row\'s own key evidence is exact and still decides; so does a rule of its own key', async () => {
    seed(SHOP, doubled(SHOP))
    evidence(SHOP, 'fuel', 'manual', 2) // the key tier: stops the lookup before any name
    expect((await exactWithRules(SHOP))?.categoryId).toBe('fuel')
    expect((await viaPass(SHOP, -6004)).categoryId).toBe('fuel')
    addRule('Own Rule Store', keyOf(SHOP).key, 'shopping') // rules come first
    expect((await viaPass(SHOP, -6005)).categoryId).toBe('shopping')
  })

  // Edge spaces: the one reason besides double spaces that a rule can raise today (a display name is at most 60 characters, so the 120-character reason
  // cannot arise, and a shown name from a description is ASCII, so neither can the non-ASCII one; the unit test below pins those two as guards). Rows of
  // the rule's key carry the name in a form SQLite's lower() does not fold to the shown name, so the bare name range would tally a subset (2 manual
  // groceries) and say groceries.
  /** 20 dining rows the rule filed (stored under `stored`), 2 manual groceries under another key (stored in the folded form); then the rule. */
  function seedCase(desc: string, display: string, stored: string): void {
    run('BEGIN')
    seedRows(desc, mkRows(20, { cat: 'dining', src: 'rule' }), { key: RULE_KEY, name: stored })
    seedRows(desc, manual('groceries', 2), { key: 'made-up-other-key', name: storeNameKey(lookupOf(desc).name) })
    run('COMMIT')
    addRule(display)
  }
  async function bareName(desc: string): Promise<string | undefined> {
    const n = storeNameKey(lookupOf(desc).name)
    return lookupHistory(historyFromEnds(await read(STMT_EVIDENCE_SQL, '[]', JSON.stringify([n]))), [], [lookupOf(desc).name])?.categoryId
  }
  const LONG = `made up ${('qzxjkv' + 'wpbnmhgdtrflscyaeiou'.repeat(6)).slice(0, 112)}` // 120 characters, lower case
  it('edge spaces: HISTORY_SQL says dining, the bare range says groceries, the pass says nothing', async () => {
    const display = ` ${lookupOf(SHOP).name} `
    expect(storeNameKey(display), 'the display folds to the shown name').toBe(storeNameKey(lookupOf(SHOP).name))
    seedCase(SHOP, display, display)
    expect((await exactWithRules(SHOP))?.categoryId).toBe('dining')
    expect(await bareName(SHOP)).toBe('groceries')
    expect((await viaPass(SHOP, -6006)).categoryId).toBeNull()
  })

  it('nameUnreadable: each reason flags a rule, and a display name in the folded form does not', () => {
    const rule = (displayName: string, key = 'made-up-key') => ({ id: 'r', merchantKey: key, displayName, active: true }) as unknown as Parameters<typeof nameUnreadable>[0][number]
    const flagged = (d: string): boolean => nameUnreadable([rule(d)]).size === 1
    expect(flagged('Made Up Corner'), 'title case: SQLite lower() folds it').toBe(false)
    expect(flagged('MADE UP CORNER'), 'upper case ASCII: lower() folds it').toBe(false)
    expect(flagged('made up'.padEnd(119, 'x')), '119 characters').toBe(false)
    expect(flagged('Made  Up'), 'a double space').toBe(true)
    expect(flagged(' Made Up '), 'edge spaces').toBe(true)
    expect(flagged('made up caf\u00e9'), 'a non-ASCII character in an already lower-case name').toBe(true)
    expect(flagged('made up\u2019s'), 'a non-ASCII punctuation mark').toBe(true)
    expect(flagged(LONG), '120 characters').toBe(true)
    expect(nameUnreadable([{ ...rule(' Made Up '), active: false }]).size, 'an inactive rule says nothing').toBe(0)
    expect([...nameUnreadable([rule('Made  Up', 'k1'), rule(' made up', 'k2')]).get('made up') ?? []].sort(), 'keys per shown name').toEqual(['k1', 'k2'])
  })

  // Two defences cover this and each covers the other's gap: the batch's name history is emptied for a risky row (ctxKeyOnly), and planUpdate's key-only
  // gate refuses a keyword. Removing one alone leaves this and the keyword test green; removing both turns both red.
  it('a risky row reads the key only: another row of the batch that reads the same shown name does not give it a name history', async () => {
    // A (MADE UP) is risky: the rule of key B displays its name with a double space. B (SP MADE UP) is the rule key's own row, not risky,
    // and reads the same shown name; the batch's name read must not reach A.
    const A = 'MADE UP'
    const B = 'SP MADE UP'
    expect(lookupOf(A).name).toBe(lookupOf(B).name)
    expect(lookupOf(A).key).not.toBe(lookupOf(B).key)
    run('BEGIN')
    seedRows(B, mkRows(20, { cat: 'dining', src: 'rule' }), { name: doubled(A) }) // stored under B's own key, in the display's form
    seedRows(A, manual('groceries', 2), { key: 'made-up-other-key' })
    run('COMMIT')
    addRule(doubled(A), lookupOf(B).key)
    const ids = [A, B].map((d, i) => {
      const id = nextId(), mk = keyOf(d)
      run(`INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
         category_source, confidence, needs_review, review_reason, included, updated_at, updated_by, statement_end)
         VALUES (?, 'chk', 'imp-new', ?, ?, ?, ?, ?, 'spend', 'auto', NULL, 'none', 30, 1, 'low_confidence', 1, ?, 'tool:build-load-sql', '2026-11-30')`,
        id, POSTED, -(6100 + i), d, mk.key, mk.name, OLD)
      return id
    })
    await recategorizeStatements(db.d1, 'production', NOW, { used: 0 })
    const cat = (id: string) => db.get<{ category_id: string | null }>('SELECT category_id FROM transactions WHERE id = ?', id)!.category_id
    expect(cat(ids[1]), 'B: its own key has evidence').toBe('dining')
    expect(cat(ids[0]), 'A: key-only, no key evidence, no keyword: nothing, not the groceries of the name range').toBeNull()
  })
})
