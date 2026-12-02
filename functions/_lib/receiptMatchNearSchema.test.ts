// migrations/gss-budget/0008_receipt_match_near.sql (receipt_matches.rule also allows 'near') against a real SQLite (node:sqlite,
// D1's dialect), made-up values only. The migration rebuilds the child table receipt_matches, so these tests prove: the whole
// 0001-0007 chain plus 0008 applies, every row survives, 'near' is accepted and a bogus rule is still rejected, every other
// object (index, trigger, FK, CHECK) is unchanged, no foreign key or trigger elsewhere points at the table, the banks Worker's
// txn_id lookup still uses idx_match_txn, the guard really fails the file, and the rollback block restores 0006's table.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const DIR = 'migrations/gss-budget'
const FILE = '0008_receipt_match_near.sql'
const read = (f: string): string => readFileSync(`${DIR}/${f}`, 'utf8').replaceAll('\r\n', '\n')
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const through7 = files.filter((f) => f < '0008_')
const SQL = read(FILE)

const NOW = '2026-12-05T10:00:00.000Z'
const CONN = 'c0123456789abcdef'
const rid = (n: number): string => `r${n.toString(16).padStart(16, '0')}`
const tid = (n: number): string => `t${String(n).padStart(31, '0')}`
type Row = Record<string, unknown>
const all = (d: DatabaseSync, sql: string, ...p: (string | number | null)[]): Row[] => d.prepare(sql).all(...p) as Row[]
const get = (d: DatabaseSync, sql: string, ...p: (string | number | null)[]): Row => all(d, sql, ...p)[0]
function put(d: DatabaseSync, table: string, row: Row): void {
  const keys = Object.keys(row)
  d.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => row[k] as string | number | null))
}
function rejects(fn: () => void, kind: 'CHECK' | 'UNIQUE' | 'FOREIGN KEY' = 'CHECK'): void {
  let msg = ''
  try { fn() } catch (e) { msg = String((e as Error).message) }
  expect(msg, 'the statement should have been rejected').not.toBe('')
  expect(msg).toContain(`${kind} constraint failed`)
}

const RULES = ['exact', 'split_charges', 'split_receipts', 'refund', 'decline_retry']
const match = (id: number, receipt: number, txn: number, over: Row = {}): Row => ({
  id, receipt_id: rid(receipt), txn_id: tid(txn), group_key: 'g' + id, rule: 'exact', share_cents: 1000, score: 90, status: 'suggested',
  txn_updated_at: NOW, created_at: NOW, ...over,
})

/** 0001-0007 (foreign keys on, as D1 always has them), seeded: eight bank rows, two receipts, one match per rule and status. */
function before(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  through7.forEach((f) => d.exec(read(f)))
  d.exec(`INSERT INTO accounts (id, label, kind) VALUES ('acc-1', 'Checking', 'checking');
          INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-1', 'test', '${NOW}', 'test', 5);`)
  for (let n = 1; n <= 8; n++) {
    put(d, 'transactions', { id: tid(n), account_id: 'acc-1', import_id: 'imp-1', posted_date: '2026-11-1' + (n % 10), amount_cents: -1000 * n, description: 'TEST SHOP', kind: 'spend', kind_source: 'auto', category_source: 'none', updated_at: NOW, updated_by: 'test' })
  }
  put(d, 'email_connections', { id: CONN, owner_email: 'user-a@example.com', google_sub: '1', status: 'active', token_ct: 'Y2lwaGVydGV4dA==', token_iv: 'aXZpdml2aXZpaQ==', key_id: '0a1b2c3d', scopes: 'gmail.readonly', consent_version: 1, consented_at: NOW, created_at: NOW, updated_at: NOW })
  for (const n of [1, 2]) put(d, 'receipts', { id: rid(n), connection_id: CONN, gmail_msg_id: `18c3f2a9b7d4e60${n}`, email_date: '2026-11-10', status: n === 1 ? 'applied' : 'suggested', total_cents: 1000, created_at: NOW, updated_at: NOW, updated_by: 'script:receipts' })
  put(d, 'receipt_matches', match(7, 1, 1, { status: 'applied', proposed_category_id: 'groceries', decided_at: NOW, decided_by: 'user-a@example.com' }))
  RULES.forEach((rule, i) => put(d, 'receipt_matches', match(20 + i, 2, 2 + i, { rule, group_key: 'k' + i, status: i % 2 ? 'rejected' : 'suggested', score: 60 + i })))
  return d
}

const objects = (d: DatabaseSync): Row[] => all(d, `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name`)
const rows = (d: DatabaseSync): string[] => all(d, 'SELECT * FROM receipt_matches ORDER BY id').map((r) => JSON.stringify(r))
const plan = (d: DatabaseSync, sql: string, ...p: (string | number)[]): string => all(d, `EXPLAIN QUERY PLAN ${sql}`, ...p).map((r) => r.detail).join(' | ')

describe('0008 receipt_match_near', () => {
  it('applies over 0001-0007 and keeps every row, value, id and the applied link', () => {
    const d = before()
    const rowsBefore = rows(d)
    expect(rowsBefore).toHaveLength(1 + RULES.length)
    d.exec(SQL)
    expect(rows(d)).toEqual(rowsBefore)
    expect(all(d, `SELECT name FROM sqlite_master WHERE name LIKE '\\_m8%' ESCAPE '\\'`)).toEqual([])
    expect(all(d, 'PRAGMA foreign_key_check')).toEqual([])
    expect(get(d, 'PRAGMA foreign_keys').foreign_keys).toBe(1)
    expect(get(d, `SELECT status FROM receipts WHERE id = '${rid(1)}'`).status).toBe('applied')
  })

  it('accepts near, still rejects a bogus rule, and keeps every other CHECK, UNIQUE and index', () => {
    const d = before()
    d.exec(SQL)
    put(d, 'receipt_matches', match(40, 2, 7, { rule: 'near', group_key: 'n40', score: 70 }))
    expect(get(d, 'SELECT rule FROM receipt_matches WHERE id = 40').rule).toBe('near')
    rejects(() => put(d, 'receipt_matches', match(41, 2, 8, { rule: 'nearby' })))
    rejects(() => put(d, 'receipt_matches', match(41, 2, 8, { rule: 'NEAR' })))
    rejects(() => put(d, 'receipt_matches', match(41, 2, 8, { status: 'maybe' })))
    rejects(() => put(d, 'receipt_matches', match(41, 2, 8, { score: 101 })))
    rejects(() => put(d, 'receipt_matches', match(41, 2, 8, { group_key: '' })))
    rejects(() => put(d, 'receipt_matches', match(41, 2, 7, { rule: 'near' })), 'UNIQUE')                       // (receipt_id, txn_id)
    rejects(() => put(d, 'receipt_matches', match(42, 2, 1, { status: 'applied' })), 'UNIQUE')                    // one applied per row
    rejects(() => put(d, 'receipt_matches', match(43, 9, 8)), 'FOREIGN KEY')
    expect(() => put(d, 'receipt_matches', match(44, 2, 8, { rule: 'near', status: 'rejected' }))).not.toThrow()
  })

  it('changes nothing but the rule list: same columns, other objects byte-identical, DDL equals 0006 with near added', () => {
    const d = before()
    const a = objects(d)
    d.exec(SQL)
    // 0008 also appends one additive partial index (idx_rcpt_open_age); everything else is compared object by object
    const all8 = objects(d)
    expect(all8.filter((o) => o.name === 'idx_rcpt_open_age')).toHaveLength(1)
    const b = all8.filter((o) => o.name !== 'idx_rcpt_open_age')
    expect(b.map((o) => o.name)).toEqual(a.map((o) => o.name))
    const changed = b.filter((o, i) => JSON.stringify(o) !== JSON.stringify(a[i])).map((o) => o.name)
    expect(changed).toEqual(['receipt_matches'])
    const old = String(a.find((o) => o.name === 'receipt_matches')!.sql)
    const now = String(b.find((o) => o.name === 'receipt_matches')!.sql)
    expect(old).toContain(`'decline_retry'))`)
    expect(now).toBe(old.replace(`'decline_retry'))`, `'decline_retry','near'))`))
    expect(all(d, `SELECT name FROM pragma_table_info('receipt_matches')`)).toEqual(all(before(), `SELECT name FROM pragma_table_info('receipt_matches')`))
    // the checklist: two indexes and the trigger, exactly as before
    for (const n of ['idx_match_txn', 'idx_match_applied', 'trg_match_applied_gone']) {
      expect(b.find((o) => o.name === n), n).toEqual(a.find((o) => o.name === n))
    }
  })

  it('has no foreign key, view or trigger elsewhere that refers to receipt_matches, so nothing can cascade or break', () => {
    const d = new DatabaseSync(':memory:')
    through7.forEach((f) => d.exec(read(f)))
    d.exec(SQL)
    const referrers = objects(d).filter((o) => o.name !== 'receipt_matches' && o.tbl_name !== 'receipt_matches' && /receipt_matches/i.test(String(o.sql)))
    expect(referrers.map((o) => o.name)).toEqual([])
    for (const t of all(d, `SELECT name FROM sqlite_master WHERE type = 'table'`)) {
      expect(all(d, `SELECT "table" FROM pragma_foreign_key_list('${t.name}') WHERE "table" = 'receipt_matches'`), String(t.name)).toEqual([])
    }
    expect(all(d, `SELECT "table", "on_delete" FROM pragma_foreign_key_list('receipt_matches') ORDER BY "table"`))
      .toEqual([{ table: 'categories', on_delete: 'SET NULL' }, { table: 'receipts', on_delete: 'CASCADE' }, { table: 'transactions', on_delete: 'CASCADE' }])
  })

  it('keeps the cascades and the applied-gone trigger working', () => {
    const d = before()
    d.exec(SQL)
    put(d, 'receipt_matches', match(40, 2, 7, { rule: 'near', group_key: 'n40', score: 70 }))
    d.exec(`DELETE FROM transactions WHERE id = '${tid(1)}'`)                       // cascades the applied match; the trigger reopens its receipt
    expect(all(d, 'SELECT id FROM receipt_matches WHERE id = 7')).toEqual([])
    expect(get(d, `SELECT status FROM receipts WHERE id = '${rid(1)}'`).status).toBe('unmatched')
    d.exec(`DELETE FROM receipts WHERE id = '${rid(2)}'`)                            // cascades its matches, near included
    expect(all(d, 'SELECT id FROM receipt_matches')).toEqual([])
  })

  it('keeps the banks Worker lookup on idx_match_txn (covering, by txn_id)', () => {
    const d = before()
    const q = `SELECT m.txn_id FROM receipt_matches m WHERE m.txn_id = ?`
    const p0 = plan(d, q, tid(2))
    d.exec(SQL)
    const p1 = plan(d, q, tid(2))
    expect(p1).toBe(p0)
    expect(p1).toContain('SEARCH m USING COVERING INDEX idx_match_txn (txn_id=?)')
    expect(plan(d, `SELECT m.id FROM receipt_matches m WHERE m.txn_id = ? AND m.status = 'applied'`, tid(2))).toContain('idx_match')
  })

  it('does not run twice: the precheck fails the file and leaves the table as it was', () => {
    const d = before()
    d.exec(SQL)
    const snap = rows(d)
    expect(() => d.exec(SQL)).toThrow(/CHECK constraint failed/)
    expect(rows(d)).toEqual(snap)
  })

  it('guard: a restore that would lose a row fails the file and leaves the copy', () => {
    const d = before()
    // the same file with an extra step before the guard that deletes one restored row
    const broken = SQL.replace('-- 6. Guard', `DELETE FROM receipt_matches WHERE id = 20;\n-- 6. Guard`)
    expect(broken).not.toBe(SQL)
    expect(() => d.exec(broken)).toThrow(/CHECK constraint failed/)
    expect(get(d, 'SELECT count(*) AS n FROM _m8_matches').n).toBe(1 + RULES.length)
  })

  describe('rollback block', () => {
    const lines = SQL.split('\n')
    const begin = lines.indexOf('-- ROLLBACK-SQL-BEGIN')
    const end = lines.indexOf('-- ROLLBACK-SQL-END')
    const rollbackSql = lines.slice(begin + 1, end).map((l) => l.replace(/^-- ?/, '')).join('\n')

    it('restores 0006 exactly: near rows gone, the rest kept, 0008 un-recorded, and 0008 applies again', () => {
      expect(begin).toBeGreaterThan(0)
      expect(end).toBeGreaterThan(begin)
      const d = before()
      const ref = objects(d)
      const rowsBefore = rows(d)
      d.exec(`CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`)
      d.exec(`INSERT INTO d1_migrations (name) VALUES ('0007_bank_txn_category.sql'), ('${FILE}')`)
      d.exec(SQL)
      put(d, 'receipt_matches', match(40, 2, 7, { rule: 'near', group_key: 'n40', score: 70 }))
      d.exec(`BEGIN;\n${rollbackSql}\nCOMMIT;`)
      expect(objects(d).filter((o) => o.name !== 'd1_migrations')).toEqual(ref.filter((o) => o.name !== 'd1_migrations'))
      expect(rows(d)).toEqual(rowsBefore)
      expect(all(d, 'SELECT name FROM d1_migrations ORDER BY id')).toEqual([{ name: '0007_bank_txn_category.sql' }])
      expect(all(d, 'PRAGMA foreign_key_check')).toEqual([])
      rejects(() => put(d, 'receipt_matches', match(41, 2, 8, { rule: 'near' })))
      d.exec(`DELETE FROM transactions WHERE id = '${tid(1)}'`)                      // the trigger is live again
      expect(get(d, `SELECT status FROM receipts WHERE id = '${rid(1)}'`).status).toBe('unmatched')
      d.exec(SQL)
      put(d, 'receipt_matches', match(45, 2, 8, { rule: 'near' }))
    })
  })
})

describe('0008 file', () => {
  it('is the next number after 0007 and is applied in name order', () => {
    const i = files.indexOf(FILE)
    expect(i).toBeGreaterThan(0)
    expect(files[i - 1]).toBe('0007_bank_txn_category.sql')
    expect(files.slice(i + 1).every((f) => f > FILE)).toBe(true)
  })

  it('names no private data and never turns foreign keys off or renames a table (neither works on D1)', () => {
    const code = SQL.replace(/--.*$/gm, '')
    expect(code).not.toMatch(/@[a-z0-9-]+\./i)
    expect(code).not.toMatch(/\b(walmart|target|costco|netflix|spotify|uber|doordash)\b/i)
    expect(code).not.toMatch(/PRAGMA|RENAME|BEGIN TRANSACTION|COMMIT/i)
  })
})
