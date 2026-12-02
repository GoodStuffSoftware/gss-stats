// migrations/gss-budget/0010_recat_state.sql (the statement pass's cursor table and its two partial indexes) against a real SQLite
// (node:sqlite, D1's dialect), made-up values only: it applies over 0001-0007, is additive, checks the cursor's shape, and is
// idempotent. How the indexes are used by the pass's queries: workers/banks/test/recategorize.test.ts (EXPLAIN QUERY PLAN).
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const FILE = '0010_recat_state.sql'
const files = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
const read = (f: string): string => readFileSync(`migrations/gss-budget/${f}`, 'utf8')
const SQL_0010 = read(FILE)
const before = (): DatabaseSync => { const d = new DatabaseSync(':memory:'); files.filter((f) => f < FILE).forEach((f) => d.exec(read(f))); return d }
const master = (d: DatabaseSync): Array<{ type: string; name: string; sql: string }> =>
  d.prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY type, name`).all() as never

describe('0010 recat_state', () => {
  it('is the newest file here, applies over everything before it, and is additive (only the table and two indexes are new)', () => {
    expect(files.at(-1)).toBe(FILE)
    const d = before()
    const was = master(d)
    d.exec(SQL_0010)
    const now = master(d)
    const kept = new Set(was.map((r) => r.name))
    expect(now.filter((r) => kept.has(r.name))).toEqual(was) // nothing earlier changed (idx_txn_recat stays)
    expect(now.filter((r) => !kept.has(r.name)).map((r) => r.name).sort()).toEqual(['idx_txn_recat_stmt', 'idx_txn_recat_sync', 'recat_state'])
    expect(was.map((r) => r.name)).toContain('idx_txn_recat')
  })

  it('is idempotent (every statement is IF NOT EXISTS) and states its rollback', () => {
    const d = before()
    d.exec(SQL_0010)
    expect(() => d.exec(SQL_0010)).not.toThrow()
    expect(SQL_0010).toMatch(/ROLLBACK[\s\S]*DROP INDEX idx_txn_recat_stmt;[\s\S]*DROP INDEX idx_txn_recat_sync;[\s\S]*DROP TABLE recat_state;[\s\S]*DELETE FROM d1_migrations WHERE name = '0010_recat_state\.sql'/)
  })

  it('the two indexes hold the same columns and unsettled-row terms as idx_txn_recat, split on statement_end', () => {
    const d = before()
    d.exec(SQL_0010)
    const sqlOf = (n: string): string => (d.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(n) as { sql: string }).sql.replace(/\s+/g, ' ')
    const terms = (s: string): string => s.slice(s.indexOf('kind IN'))
    expect(sqlOf('idx_txn_recat_sync')).toContain('ON transactions (posted_date)')
    expect(sqlOf('idx_txn_recat_stmt')).toContain('ON transactions (posted_date)')
    expect(sqlOf('idx_txn_recat_sync')).toContain('WHERE statement_end IS NULL AND kind IN')
    expect(sqlOf('idx_txn_recat_stmt')).toContain('WHERE statement_end IS NOT NULL AND kind IN')
    expect(terms(sqlOf('idx_txn_recat_sync'))).toBe(terms(sqlOf('idx_txn_recat')))
    expect(terms(sqlOf('idx_txn_recat_stmt'))).toBe(terms(sqlOf('idx_txn_recat')))
  })

  it('the cursor table accepts one named row with a date and a rowid (or both NULL) and nothing else', () => {
    const d = before()
    d.exec(SQL_0010)
    const put = (name: string, pd: string | null, rid: number | null): void => { d.prepare(`INSERT OR REPLACE INTO recat_state (name, posted_date, rid, updated_at) VALUES (?, ?, ?, '2026-12-02T00:00:00.000Z')`).run(name, pd, rid) }
    put('statements', '2026-11-20', 7)
    put('statements', null, null)
    expect(d.prepare('SELECT count(*) AS n FROM recat_state').get()).toEqual({ n: 1 })
    expect(() => put('other', null, null)).toThrow() // only the one name
    expect(() => put('statements', '2026-11-20', null)).toThrow() // date and rowid go together
    expect(() => put('statements', null, 5)).toThrow()
    expect(() => put('statements', 'yesterday', 5)).toThrow() // a date, not text
    expect(() => put('statements', '2026-11-20', 0)).toThrow() // a positive rowid
  })
})
