// migrations/gss-budget/0019_recat_state_backlog.sql (recat_state widened for the business backlog walk's cursor rows) against a
// real SQLite (node:sqlite, D1's dialect), made-up values only. The walk itself: workers/banks/test/recategorize.test.ts.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { BACKLOG_DONE, BACKLOG_PREFIX, STMT_CURSOR_SQL, STMT_CURSOR_WRITE } from '../../workers/banks/src/recategorize'

const FILE = '0019_recat_state_backlog.sql'
const files = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
const read = (f: string): string => readFileSync(`migrations/gss-budget/${f}`, 'utf8')
const UP = read(FILE)
const NOW = '2026-12-02T00:00:00.000Z'

const put = (d: DatabaseSync, name: string | null, pd: string | null, rid: number | null): void => {
  d.prepare('INSERT OR REPLACE INTO recat_state (name, posted_date, rid, updated_at) VALUES (?, ?, ?, ?)').run(name, pd, rid, NOW)
}
const upTo18 = (): DatabaseSync => {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.filter((f) => f < FILE).forEach((f) => d.exec(read(f)))
  put(d, 'statements', '2026-11-20', 7)
  return d
}
const migrated = (): DatabaseSync => { const d = upTo18(); d.exec(UP); return d }
const all = (d: DatabaseSync, sql: string): Array<Record<string, unknown>> => d.prepare(sql).all() as never
const state = (d: DatabaseSync) => all(d, 'SELECT name, posted_date, rid, updated_at FROM recat_state ORDER BY name')
const others = (d: DatabaseSync) => all(d, `SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('d1_migrations', 'recat_state') ORDER BY type, name`)
const columns = (d: DatabaseSync) => all(d, `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('recat_state')`)
const ddl = (d: DatabaseSync): string => String(all(d, `SELECT sql FROM sqlite_master WHERE name = 'recat_state'`)[0]!.sql).replace(/\s+/g, ' ')
const REFUSED = /CHECK constraint failed|NOT NULL constraint failed/

describe('0019 recat_state for the business backlog walk', () => {
  it('is in the series and applies over 0001-0018, keeping the statement cursor', () => {
    expect(files).toContain(FILE)
    const d = upTo18()
    const was = { rows: state(d), cols: columns(d), others: others(d) }
    d.exec(UP)
    expect(state(d)).toEqual(was.rows)
    expect(columns(d)).toEqual(was.cols.map((c) => (c.name === 'name' ? { ...c, notnull: 1 } : c)))
    expect(all(d, `SELECT name FROM sqlite_master WHERE tbl_name = 'recat_state' ORDER BY name`).map((r) => r.name))
      .toEqual(['recat_state', 'sqlite_autoindex_recat_state_1'])
    expect(others(d)).toEqual(was.others) // nothing else changed, no _m19_* left
  })

  it('code from before 0019 still reads and writes its row', () => {
    const d = migrated()
    ;(d.prepare(STMT_CURSOR_WRITE) as any).run('2026-10-01', 9, NOW)
    expect(d.prepare(STMT_CURSOR_SQL).get()).toEqual({ posted_date: '2026-10-01', rid: 9 })
    expect(all(d, `EXPLAIN QUERY PLAN ${STMT_CURSOR_SQL}`).map((r) => r.detail)).toEqual(['SEARCH recat_state USING INDEX sqlite_autoindex_recat_state_1 (name=?)'])
  })

  it('accepts a backlog cursor per account id form, as a position or as done', () => {
    const d = migrated()
    for (const id of ['crd', 'bk-0a1b2c3d4e5f', 'a'.repeat(32)]) {
      put(d, BACKLOG_PREFIX + id, '2026-10-01', 9)
      put(d, BACKLOG_PREFIX + id, ...BACKLOG_DONE)
    }
    expect(state(d)).toHaveLength(4)
  })

  it('refuses every other name and shape', () => {
    const d = migrated()
    for (const name of ['other', 'statementsx', 'business_backlog:', `business_backlog:${'a'.repeat(33)}`, 'Business_backlog:crd', 'business_backlog:_x', 'business_backlog_crd', null]) {
      expect(() => put(d, name, '2026-10-01', 9), String(name)).toThrow(REFUSED)
    }
    expect(() => put(d, 'business_backlog:crd', null, null)).toThrow(REFUSED) // a backlog row always holds a position
    expect(() => put(d, 'business_backlog:crd', '0000-00-00', 0)).toThrow(REFUSED)
    expect(() => put(d, 'statements', null, null)).not.toThrow() // the statement pass's wrap
  })

  it('runs again without harm, keeping cursor rows', () => {
    const d = migrated()
    put(d, 'business_backlog:crd', '2026-10-01', 9)
    put(d, 'business_backlog:biz', '0000-00-00', 1)
    const was = state(d)
    d.exec(UP)
    expect(state(d)).toEqual(was)
  })

  it('the rollback block runs with cursor rows present, and 0019 applies again', () => {
    const lines = UP.split(/\r?\n/)
    const begin = lines.indexOf('-- ROLLBACK-SQL-BEGIN')
    const end = lines.indexOf('-- ROLLBACK-SQL-END')
    expect(begin).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(begin)
    const rollback = lines.slice(begin + 1, end).map((l) => l.replace(/^-- ?/, '')).join('\n')

    const before = upTo18()
    const d = migrated()
    d.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)')
    d.exec(`INSERT INTO d1_migrations (name) VALUES ('${FILE}')`)
    put(d, 'business_backlog:crd', '2026-10-01', 9)
    put(d, 'business_backlog:biz', '0000-00-00', 1)
    d.exec(`BEGIN;\n${rollback}\nCOMMIT;`)
    expect(state(d)).toEqual(state(before))
    expect(ddl(d)).toBe(ddl(before)) // whitespace collapsed: a Windows checkout has CRLF in 0010
    expect(all(d, 'SELECT * FROM d1_migrations')).toEqual([])
    expect(others(d)).toEqual(others(before))
    expect(() => put(d, 'business_backlog:crd', '2026-10-01', 9)).toThrow(REFUSED)
    d.exec(UP)
    expect(() => put(d, 'business_backlog:crd', '2026-10-01', 9)).not.toThrow()
  })
})
