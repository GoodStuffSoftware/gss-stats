// migrations/gss-budget/0018_business_categories.sql against a real SQLite (node:sqlite, D1's dialect), with made-up rows only.
// Covers: the 26 Schedule C seed rows, the parent_id / tax_line CHECKs, the two indexes, and the rollback block with a re-apply.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { isBusinessCategory } from './business'

const DIR = 'migrations/gss-budget'
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const FILE_0018 = '0018_business_categories.sql'
const sql = (f: string): string => readFileSync(`${DIR}/${f}`, 'utf8')
const M18 = sql(FILE_0018)

// The 2026 Schedule C lines as the seed carries them, in sort order.
const LINES: [string, string][] = [
  ['sc-advertising', '8'], ['sc-car', '9'], ['sc-commissions', '10'], ['sc-contract', '11'], ['sc-depletion', '12'],
  ['sc-depreciation', '13'], ['sc-benefits', '14'], ['sc-insurance', '15'], ['sc-int-mortgage', '16a'], ['sc-int-vehicle', '16b'],
  ['sc-int-other', '16c'], ['sc-legal', '17'], ['sc-office', '18'], ['sc-pension', '19'], ['sc-rent-equip', '20a'],
  ['sc-rent-other', '20b'], ['sc-repairs', '21'], ['sc-supplies', '22'], ['sc-taxes', '23'], ['sc-travel', '24a'], ['sc-meals', '24b'],
  ['sc-utilities', '25'], ['sc-wages', '26'], ['sc-energy', '27a'], ['sc-other', '27b'], ['sc-home', '30'],
]

const upTo17 = (): DatabaseSync => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  for (const f of FILES.filter((f) => f < FILE_0018)) db.exec(sql(f))
  return db
}
const migrated = (): DatabaseSync => {
  const db = upTo17()
  db.exec(M18)
  return db
}
const schema = (db: DatabaseSync): string =>
  JSON.stringify(db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all())
const cols = (db: DatabaseSync): string[] =>
  (db.prepare("SELECT name FROM pragma_table_info('categories') ORDER BY cid").all() as { name: string }[]).map((r) => r.name)
const categories = (db: DatabaseSync): unknown[] => db.prepare('SELECT id, label, sort FROM categories ORDER BY id').all()

/** One business category-only rule, one business-filed row and one child category: what the rollback has to undo. */
const useBusiness = (db: DatabaseSync): void => {
  db.exec("INSERT INTO categories (id, label, sort, parent_id) VALUES ('bu-web-hosting', 'Web hosting', 3000, 'sc-utilities')")
  db.exec("INSERT INTO accounts (id, label, kind, sort) VALUES ('chk-biz', 'Made Up Business Checking', 'checking', 1)")
  db.exec("INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('i1', 'made up', '2026-12-01T00:00:00Z', 'test', 1)")
  db.exec(`INSERT INTO merchant_rules (id, merchant_key, set_category_id, source, created_at, created_by)
    VALUES ('r0000000000000001', 'acme hosting', 'bu-web-hosting', 'edit', '2026-12-01T00:00:00Z', 'test')`)
  db.exec(`INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, kind, kind_source,
      category_id, category_source, rule_id, updated_at, updated_by)
    VALUES ('${'a'.repeat(32)}', 'chk-biz', 'i1', '2026-12-01', -1200, 'ACME HOSTING', 'spend', 'auto',
      'sc-utilities', 'manual', 'r0000000000000001', '2026-12-01T00:00:00Z', 'test')`)
}

describe('0018_business_categories.sql', () => {
  it('seeds exactly the 26 Schedule C lines, each a business id with its printed line and a short label', () => {
    const rows = migrated().prepare("SELECT id, label, sort, tax_line, parent_id, color, archived FROM categories WHERE id GLOB 'sc-*' OR id GLOB 'bu-*' ORDER BY sort")
      .all() as { id: string; label: string; sort: number; tax_line: string; parent_id: string | null; color: string | null; archived: number }[]
    expect(rows.map((r) => [r.id, r.tax_line])).toEqual(LINES)
    expect(rows.map((r) => r.sort)).toEqual(LINES.map((_, i) => 2008 + i))
    for (const r of rows) {
      expect(isBusinessCategory(r.id)).toBe(true)
      expect(r.label.length).toBeLessThanOrEqual(40)
      expect([r.parent_id, r.color, r.archived]).toEqual([null, null, 0])
    }
  })

  it('the categories already there keep their rows, with no parent and no line', () => {
    const before = categories(upTo17())
    const db = migrated()
    expect(db.prepare("SELECT id, label, sort FROM categories WHERE id NOT GLOB 'sc-*' ORDER BY id").all()).toEqual(before)
    expect(db.prepare("SELECT COUNT(*) AS n FROM categories WHERE id NOT GLOB 'sc-*' AND (parent_id IS NOT NULL OR tax_line IS NOT NULL)").get())
      .toEqual({ n: 0 })
    expect(cols(db)).toEqual([...cols(upTo17()), 'parent_id', 'tax_line'])
  })

  it('refuses a line on a household id, a parent on a non-bu id and a parent that is not a line', () => {
    const db = migrated()
    const add = (id: string, col: 'parent_id' | 'tax_line', v: string) => () =>
      db.exec(`INSERT INTO categories (id, label, sort, ${col}) VALUES ('${id}', 'Made up', 1, '${v}')`)
    expect(add('u-made-up', 'tax_line', '8')).toThrow(/CHECK constraint failed/)
    expect(add('u-made-up', 'parent_id', 'sc-office')).toThrow(/CHECK constraint failed/)
    expect(add('sc-made-up', 'parent_id', 'sc-office')).toThrow(/CHECK constraint failed/)
    expect(add('bu-made-up', 'parent_id', 'bu-software')).toThrow(/CHECK constraint failed/)
    expect(add('bu-made-up', 'tax_line', '18')).toThrow(/CHECK constraint failed/)
    expect(add('bu-made-up', 'parent_id', 'sc-office')).not.toThrow()
  })

  it('adds the parent index and the account-led synced candidate index, and keeps idx_txn_recat_sync', () => {
    const db = migrated()
    const index = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
    for (const name of ['idx_categories_parent', 'idx_txn_recat_sync_acct', 'idx_txn_recat_sync']) expect(index.get(name)).toBeTruthy()
  })

  it('the rollback block runs with business rows and a rule in use, restores the schema, and the file applies again', () => {
    const rollback = M18.split(/\r?\n/).filter((l) => /^--\s{3}(UPDATE|DROP|ALTER|DELETE)/.test(l)).map((l) => l.replace(/^--\s{3}/, ''))
    expect(rollback.join('\n')).toContain('DROP INDEX idx_txn_recat_sync_acct')
    const db = migrated()
    useBusiness(db)
    db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)')
    db.exec(`INSERT INTO d1_migrations (name) VALUES ('${FILE_0018}')`)
    db.exec(rollback.join('\n'))
    expect(db.prepare('SELECT COUNT(*) AS n FROM d1_migrations').get()).toEqual({ n: 0 })
    db.exec('DROP TABLE d1_migrations')
    expect(db.prepare('SELECT category_id FROM transactions').get()).toEqual({ category_id: null })
    expect(db.prepare('SELECT set_category_id, active FROM merchant_rules').get()).toEqual({ set_category_id: null, active: 0 })
    const base = upTo17()
    expect(schema(db)).toBe(schema(base))
    expect(cols(db)).toEqual(cols(base))
    expect(categories(db)).toEqual(categories(base))
    expect(() => db.exec(M18)).not.toThrow()
  })
})
