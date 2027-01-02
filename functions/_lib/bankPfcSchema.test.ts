// migrations/gss-budget/0007_bank_txn_category.sql (Plaid category columns, name index) against a real SQLite (node:sqlite, D1's
// dialect), made-up values only: it applies over 0001-0006, is additive, checks the column shapes, rolls back with its own block,
// and the history read uses an index for both its key and its name lookup (EXPLAIN QUERY PLAN).
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SQL } from '../../workers/banks/src/apply'
import { CANDIDATES } from '../../workers/banks/src/recategorize'

const FILE = '0007_bank_txn_category.sql'
const files = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
const read = (f: string): string => readFileSync(`migrations/gss-budget/${f}`, 'utf8')
const SQL_0007 = read(FILE)
const through6 = (): DatabaseSync => { const d = new DatabaseSync(':memory:'); files.filter((f) => f < '0007_').forEach((f) => d.exec(read(f))); return d }
const master = (d: DatabaseSync): unknown[] => d.prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY type, name`).all()
const cols = (d: DatabaseSync, t: string): string[] => (d.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((r) => r.name)

describe('0007 bank_txn_category', () => {
  it('is the next number after 0006, sorts before anything newer, and applies over 0001-0006', () => {
    // Later migrations may follow it (0008 does); it must still sit right after 0006.
    const i = files.indexOf(FILE)
    expect(i).toBeGreaterThan(0)
    expect(files[i - 1]).toBe('0006_receipt_uploads.sql')
    expect(files.slice(i + 1).every((f) => f > FILE)).toBe(true)
    const d = through6()
    d.exec(SQL_0007)
    expect(cols(d, 'bank_txns').slice(-4)).toEqual(['pfc_primary', 'pfc_detailed', 'pfc_confidence', 'pfc_version'])
    expect(cols(d, 'bank_items').slice(-2)).toEqual(['pfc_backfilled_at', 'pfc_backfill_tried_at'])
    expect((d.prepare(`SELECT sql FROM sqlite_master WHERE name = 'idx_txn_mname'`).get() as { sql: string }).sql).toContain('lower(merchant_name)')
  })

  it('is additive: nothing earlier changes, and old-style inserts still work', () => {
    const d = through6()
    const before = master(d)
    d.exec(SQL_0007)
    const after = master(d) as { name: string; sql: string }[]
    const kept = new Set((before as { name: string }[]).map((r) => r.name))
    const changed = after.filter((r) => kept.has(r.name) && JSON.stringify(before.find((b) => (b as { name: string }).name === r.name)) !== JSON.stringify(r)).map((r) => r.name)
    expect(changed.sort()).toEqual(['bank_items', 'bank_txns'])
    expect(after.filter((r) => !kept.has(r.name)).map((r) => r.name).sort()).toEqual(['idx_txn_mname', 'idx_txn_recat'])
  })

  it('checks the shapes of the new columns and accepts NULL', () => {
    const d = through6()
    d.exec(SQL_0007)
    d.exec(`INSERT INTO accounts (id, label, kind, in_spending) VALUES ('a1','Acct','checking',1)`)
    d.exec(`INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, consent_version, consented_at, created_at, updated_at)
      VALUES ('i0123456789abcdef','user-a@example.com','sandbox','item_1','active','Zm9v','AAAAAAAAAAAAAAAA','abcdef01',1,'2026-01-01','2026-01-01','2026-01-01')`)
    d.exec(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, created_at, updated_at) VALUES ('b0123456789abcdef','i0123456789abcdef','acct_1','Main','depository','2026-01-01','2026-01-01')`)
    d.exec(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp1','Bank sync','2026-01-01','sync:plaid',1)`)
    d.exec(`INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, kind, kind_source, category_source, updated_at, updated_by)
      VALUES ('t1000000000000000000000000000000','a1','imp1','2026-01-02',-500,'Made Up Cafe','spend','auto','none','2026-01-02','bank-sync')`)
    const ins = (p: string, extra: string): void => void d.exec(`INSERT INTO bank_txns (plaid_txn_id, bank_account_id, txn_id, role, seen_at, updated_at${extra ? ', ' + extra.split('=')[0] : ''})
      VALUES ('${p}','b0123456789abcdef','t1000000000000000000000000000000','inserted','x','x'${extra ? ', ' + extra.split('=')[1] : ''})`)
    ins('p_null', '')
    d.exec(`DELETE FROM bank_txns`)
    ins('p_ok', `pfc_primary='FOOD_AND_DRINK'`)
    d.exec(`DELETE FROM bank_txns`)
    for (const bad of [`pfc_primary='food'`, `pfc_detailed='FOOD AND DRINK'`, `pfc_confidence='high'`, `pfc_version='2'`, `pfc_version='v2x'`, `pfc_primary=''`]) {
      expect(() => ins('p_bad', bad), bad).toThrow(/CHECK/)
    }
    d.exec(`UPDATE bank_txns SET pfc_version = 'v2' WHERE 0`)
  })

  it('rolls back with its own block', () => {
    const d = through6()
    const base = master(d)
    d.exec(SQL_0007)
    const stmts = SQL_0007.split('\n').filter((l) => /^--   (DROP|ALTER)/.test(l)).map((l) => l.replace(/^--\s+/, ''))
    expect(stmts).toHaveLength(8)
    stmts.forEach((s) => d.exec(s))
    expect(master(d)).toEqual(base)
  })

  it('has the history read use an index for the key lookup and for the name lookup', () => {
    const d = through6()
    d.exec(SQL_0007)
    d.exec("ALTER TABLE accounts ADD COLUMN purpose TEXT NOT NULL DEFAULT 'personal'") // 0016, which the read needs
    const plan = (d.prepare(`EXPLAIN QUERY PLAN ${SQL.history}`).all() as { detail: string }[]).map((r) => r.detail).join('\n')
    expect(plan).toMatch(/idx_txn_merchant/)
    expect(plan).toMatch(/idx_txn_mname/)
    expect(plan).not.toMatch(/SCAN (transactions|t)\b(?! USING)/)
  })
})

// ---- the two reads that run on a schedule, planned over a table of realistic size (made-up rows) ----------------------------------
// ~3,000 transactions: several kinds, most of the spending ones categorized, a few percent unsettled, most rows synced. The plan is
// checked on a schema WITHOUT sqlite_stat1 and again after ANALYZE, because the planner's choice differs between the two (D1's
// state is unknown from here), and the reads must be indexed either way. PRINT_PLANS=1 prints the raw plan text for the record.
function bigDb(analyze: boolean): { d: DatabaseSync; unsettled: number; total: number } {
  const d = new DatabaseSync(':memory:')
  files.forEach((f) => d.exec(read(f)))
  d.exec(`INSERT INTO accounts (id, label, kind, in_spending) VALUES ('a1','Checking','checking',1),('a2','Card','card',1)`)
  d.exec(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-bank','Bank sync','2026-01-01','sync:plaid',1),('imp-stmt','Statements','2026-01-01','seed@example.com',1)`)
  d.exec(`INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, consent_version, consented_at, created_at, updated_at)
    VALUES ('i0123456789abcdef','user-a@example.com','sandbox','item_1','active','Zm9v','AAAAAAAAAAAAAAAA','abcdef01',1,'2026-01-01','2026-01-01','2026-01-01')`)
  d.exec(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, account_id, created_at, updated_at)
    VALUES ('b0123456789abcdef','i0123456789abcdef','acct_1','Main','depository','a1','2026-01-01','2026-01-01')`)
  let seed = 12345
  const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
  const KINDS: Array<[string, number]> = [['spend', 62], ['transfer', 10], ['income', 6], ['card_payment', 6], ['refund', 4], ['fee', 3], ['other', 4], ['loan_payment', 3], ['interest_charged', 2]]
  const kindOf = (): string => { let x = rnd() * 100; for (const [k, w] of KINDS) { if ((x -= w) < 0) return k } return 'spend' }
  const CATS = ['groceries', 'fuel', 'dining', 'shopping', 'utilities', 'health', 'transport', 'subscriptions']
  const insT = d.prepare(`INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source,
    category_id, category_source, confidence, needs_review, review_reason, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,'auto',?,?,?,?,?,'2026-06-01T00:00:00.000Z',?)`)
  const insB = d.prepare(`INSERT INTO bank_txns (plaid_txn_id, bank_account_id, txn_id, role, seen_at, updated_at) VALUES (?,'b0123456789abcdef',?,'inserted','x','x')`)
  const total = 3000
  let unsettled = 0
  d.exec('BEGIN')
  for (let i = 0; i < total; i++) {
    const id = String(i + 1).padStart(32, '0')
    const kind = kindOf()
    const m = Math.floor(rnd() * 160)
    const spendish = kind === 'spend' || kind === 'refund' || kind === 'fee'
    let cat: string | null = null, src = 'none', conf = 0, review = 0, reason: string | null = null
    if (spendish) {
      const x = rnd()
      if (x < 0.95) { cat = pick(CATS); src = rnd() < 0.5 ? 'auto' : pick(['manual', 'rule']); conf = 90 }
      else { conf = 30; review = rnd() < 0.7 ? 1 : 0; reason = review ? pick(['low_confidence', 'hidden_merchant']) : null; unsettled++ }
      if (i % 97 === 0 && cat) { review = 1; reason = 'possible_duplicate' }
    }
    const day = new Date(Date.UTC(2025, 0, 1) + (i % 700) * 86400000).toISOString().slice(0, 10)
    const synced = i < 2700
    insT.run(id, 'a1', synced ? 'imp-bank' : 'imp-stmt', day, -(100 + i), `SHOP ${m} #${i}`, `mk${m}`, `Shop ${m}`, kind, cat, src, conf, review, reason, synced ? 'sync:plaid' : 'seed@example.com')
    if (synced) insB.run(`plaid_${i}`, id)
  }
  d.exec('COMMIT')
  if (analyze) d.exec('ANALYZE')
  return { d, unsettled, total }
}
const planOf = (d: DatabaseSync, sql: string): string => (d.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { id: number; parent: number; detail: string }[]).map((r) => `${r.id} (parent ${r.parent}) ${r.detail}`).join('\n')

describe.each([['without ANALYZE', false], ['with ANALYZE (sqlite_stat1)', true]] as const)('scheduled reads over ~3,000 rows, %s', (_label, analyze) => {
  const { d, unsettled, total } = bigDb(analyze)
  const show = (name: string, plan: string): void => { if (process.env.PRINT_PLANS) console.log(`### ${name} (${_label})\n${plan}`) }

  it('has the shape the plans are judged on (stats present or absent as named, a few percent unsettled)', () => {
    const stat = d.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'sqlite_stat1'`).get() as { n: number }
    expect(stat.n).toBe(analyze ? 1 : 0)
    expect((d.prepare('SELECT count(*) AS n FROM transactions').get() as { n: number }).n).toBe(total)
    expect(unsettled).toBeGreaterThan(30)
    expect(unsettled / total).toBeLessThan(0.08)
  })

  it('the re-categorize candidate read is driven by the partial index: rows read follow the unsettled rows, not the table', () => {
    const plan = planOf(d, CANDIDATES)
    show('CANDIDATES', plan)
    // each personal account's range of the partial index (the unsettled rows only, 0018); every other table is reached by a keyed lookup
    expect(plan).toMatch(/SEARCH t USING INDEX idx_txn_recat_sync_acct \(account_id=\?/)
    expect(plan).toMatch(/SEARCH b USING INDEX idx_bank_txn_txn/)
    expect(plan).toMatch(/LIST SUBQUERY/) // the environment's accounts, read once
    expect(plan).not.toMatch(/idx_txn_kind|SCAN (b|transactions)\b|SCAN t\b(?! USING INDEX idx_txn_recat)/)
    // the index holds only the unsettled spending rows: that is the most the read can touch from transactions
    const held = (d.prepare('SELECT count(*) AS n FROM transactions INDEXED BY idx_txn_recat WHERE kind IN (\'spend\',\'refund\',\'fee\') AND (category_id IS NULL OR (needs_review = 1 AND review_reason IN (\'low_confidence\',\'hidden_merchant\')))').get() as { n: number }).n
    expect(held).toBeLessThan(total * 0.08)
    expect(held).toBeGreaterThanOrEqual(unsettled * 0.7)
    // and it returns the unsettled rows of the sandbox environment, newest first
    const rows = d.prepare(CANDIDATES).all('sandbox') as { posted_date: string }[]
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThanOrEqual(held)
    expect(rows.map((r) => r.posted_date)).toEqual([...rows.map((r) => r.posted_date)].sort().reverse())
  })

  it('the history read uses idx_txn_merchant for the key branch and idx_txn_mname for the name branch, never a kind scan', () => {
    const plan = planOf(d, SQL.history)
    show('SQL.history', plan)
    expect(plan).toMatch(/SEARCH transactions USING INDEX idx_txn_merchant \(merchant_key=\?\)/)
    expect(plan).toMatch(/SEARCH transactions USING INDEX idx_txn_mname/)
    expect(plan).not.toMatch(/idx_txn_kind|SCAN transactions(?! USING)/)
  })
})
