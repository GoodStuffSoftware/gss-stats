// migrations/gss-budget/0016_account_purpose.sql against a real SQLite (node:sqlite, D1's dialect), with made-up rows only.
// Covers: existing rows read personal, new rows default to personal, the CHECKs, and the rollback block with a re-apply.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const DIR = 'migrations/gss-budget'
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const FILE_0016 = '0016_account_purpose.sql'
const sql = (f: string): string => readFileSync(`${DIR}/${f}`, 'utf8')
const M16 = sql(FILE_0016)

/** Every migration before 0016, with one made-up account already in the table. */
const upTo15 = (): DatabaseSync => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  for (const f of FILES.filter((f) => f < FILE_0016)) db.exec(sql(f))
  db.exec(`INSERT INTO accounts (id, label, kind, sort) VALUES ('chk-old', 'Made Up Checking', 'checking', 1)`)
  return db
}
const migrated = (): DatabaseSync => {
  const db = upTo15()
  db.exec(M16)
  return db
}
const schema = (db: DatabaseSync): string =>
  JSON.stringify(db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all())
const cols = (db: DatabaseSync): string[] =>
  (db.prepare("SELECT name FROM pragma_table_info('accounts') ORDER BY cid").all() as { name: string }[]).map((r) => r.name)

describe('0016_account_purpose.sql', () => {
  it('a row that was there already reads personal, with no writer recorded', () => {
    const db = migrated()
    expect(db.prepare("SELECT purpose, purpose_by, purpose_at FROM accounts WHERE id = 'chk-old'").get())
      .toEqual({ purpose: 'personal', purpose_by: null, purpose_at: null })
  })
  it('adds three columns and the index, and a new row that names none of them is personal', () => {
    const base = upTo15()
    const db = migrated()
    expect(cols(db)).toEqual([...cols(base), 'purpose', 'purpose_by', 'purpose_at'])
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_accounts_purpose'").get()).toBeTruthy()
    db.exec(`INSERT INTO accounts (id, label, kind, sort) VALUES ('chk-new', 'New Made Up', 'checking', 2)`)
    expect(db.prepare("SELECT purpose FROM accounts WHERE id = 'chk-new'").get()).toEqual({ purpose: 'personal' })
  })
  it('accepts business and personal, refuses anything else, NULL and an empty writer', () => {
    const db = migrated()
    const set = (col: string, v: string) => () => db.exec(`UPDATE accounts SET ${col} = ${v} WHERE id = 'chk-old'`)
    expect(set('purpose', "'business'")).not.toThrow()
    expect(set('purpose', "'personal'")).not.toThrow()
    expect(set('purpose', "'shared'")).toThrow(/CHECK constraint failed/)
    expect(set('purpose', 'NULL')).toThrow(/NOT NULL constraint failed/)
    expect(set('purpose_by', "''")).toThrow(/CHECK constraint failed/)
  })
  it('the rollback block runs, leaves the schema as before, and the file applies again', () => {
    const rollback = M16.split(/\r?\n/).filter((l) => /^--\s{3}(DROP|ALTER|DELETE)/.test(l)).map((l) => l.replace(/^--\s{3}/, ''))
    expect(rollback.join('\n')).toContain('DROP INDEX idx_accounts_purpose')
    const db = migrated()
    db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)')
    db.exec(`INSERT INTO d1_migrations (name) VALUES ('${FILE_0016}')`)
    db.exec(rollback.join('\n'))
    expect(db.prepare('SELECT COUNT(*) AS n FROM d1_migrations').get()).toEqual({ n: 0 })
    db.exec('DROP TABLE d1_migrations')
    const base = upTo15()
    expect(schema(db)).toBe(schema(base))
    expect(cols(db)).toEqual(cols(base))
    expect(() => db.exec(M16)).not.toThrow()
  })
})
