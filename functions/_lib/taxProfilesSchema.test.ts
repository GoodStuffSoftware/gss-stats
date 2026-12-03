// migrations/gss-budget/0012_tax_profiles.sql against a real SQLite (node:sqlite, D1's dialect), made-up values only: it sorts after
// 0011, it is additive (one table), every CHECK and foreign key holds, and its own rollback block restores the pre-0012 schema.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const FILE = '0012_tax_profiles.sql'
const files = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
const read = (f: string): string => readFileSync(`migrations/gss-budget/${f}`, 'utf8')
const SQL = read(FILE)
const NOW = '2026-12-01T00:00:00.000Z'

function through11(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.filter((f) => f < '0012_').forEach((f) => d.exec(read(f)))
  return d
}
function chain(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.forEach((f) => d.exec(read(f)))
  d.exec(`INSERT INTO people (id, label) VALUES ('p1','Alex'), ('p2','Sam')`)
  return d
}
const master = (d: DatabaseSync): unknown[] => d.prepare(`SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY type, name`).all()
const count = (d: DatabaseSync, t = 'tax_profiles'): number => (d.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n

const BASE: Record<string, string | number | null> = {
  person_id: 'p1', w2_year: 2025, filing_status: 'single', wages_cents: 6_000_000, state_wages_cents: null, state_tax_cents: null,
  spouse_id: null, birth_year: null, updated_at: NOW, updated_by: 'user-a@example.com',
}
const put = (d: DatabaseSync, over: Record<string, string | number | null> = {}): void => {
  const r = { ...BASE, ...over }
  const k = Object.keys(r)
  d.prepare(`INSERT INTO tax_profiles (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((c) => r[c]))
}

describe('0012 tax_profiles', () => {
  it('sorts right after 0011 and applies over everything before it', () => {
    expect(files).toContain(FILE)
    expect(files.slice(0, files.indexOf(FILE)).at(-1)).toMatch(/^0011_/)
    const d = through11()
    d.exec(SQL)
    expect(count(d)).toBe(0)
  })

  it('is additive: only tax_profiles appears, nothing earlier changes, no row is seeded', () => {
    const d = through11()
    const before = master(d) as { name: string }[]
    d.exec(SQL)
    const after = master(d) as { name: string }[]
    const kept = new Set(before.map((r) => r.name))
    expect(after.filter((r) => kept.has(r.name))).toEqual(before)
    expect(after.filter((r) => !kept.has(r.name)).map((r) => r.name)).toEqual(['tax_profiles'])
    expect(count(d)).toBe(0)
  })

  it('accepts a full row and the range edges', () => {
    const d = chain()
    put(d, { person_id: 'p1', w2_year: 2020, wages_cents: 0 })
    put(d, { person_id: 'p2', w2_year: 2100, wages_cents: 10_000_000_000, filing_status: 'mfj', state_wages_cents: 6_000_000, state_tax_cents: 240_000, spouse_id: 'p1', birth_year: 1970 })
    expect(count(d)).toBe(2)
  })

  it('checks each column: year, status, wages, state boxes, birth year, updated_by', () => {
    const bad: Array<[string, Record<string, string | number | null>]> = [
      ['year low', { w2_year: 2019 }], ['year high', { w2_year: 2101 }], ['year fraction', { w2_year: 2025.5 }], ['year text', { w2_year: '2025x' }],
      ['status', { filing_status: 'widow' }], ['status case', { filing_status: 'Single' }],
      ['wages negative', { wages_cents: -1 }], ['wages high', { wages_cents: 10_000_000_001 }], ['wages fraction', { wages_cents: 12.5 }], ['wages text', { wages_cents: 'abc' }], ['wages null', { wages_cents: null }],
      ['state wages zero', { state_wages_cents: 0, state_tax_cents: 0 }], ['state wages high', { state_wages_cents: 10_000_000_001, state_tax_cents: 0 }],
      ['state tax negative', { state_wages_cents: 100, state_tax_cents: -1 }], ['state tax fraction', { state_wages_cents: 100, state_tax_cents: 1.5 }],
      ['birth low', { birth_year: 1899 }], ['birth high', { birth_year: 2101 }], ['birth fraction', { birth_year: 1970.5 }],
      ['by empty', { updated_by: '' }], ['by long', { updated_by: 'x'.repeat(255) }], ['at null', { updated_at: null }],
    ]
    for (const [name, over] of bad) {
      const d = chain()
      expect(() => put(d, over), name).toThrow(/CHECK|NOT NULL/)
      expect(count(d), name).toBe(0)
    }
  })

  it('checks the cross-column rules: both state boxes or neither, tax at most wages, spouse only on mfj and not self', () => {
    const d = chain()
    expect(() => put(d, { state_wages_cents: 100, state_tax_cents: null })).toThrow(/CHECK/)
    expect(() => put(d, { state_wages_cents: null, state_tax_cents: 100 })).toThrow(/CHECK/)
    expect(() => put(d, { state_wages_cents: 100, state_tax_cents: 101 })).toThrow(/CHECK/)
    put(d, { state_wages_cents: 100, state_tax_cents: 100 })
    d.exec('DELETE FROM tax_profiles')
    expect(() => put(d, { spouse_id: 'p2', filing_status: 'single' })).toThrow(/CHECK/)
    expect(() => put(d, { spouse_id: 'p2', filing_status: 'mfs' })).toThrow(/CHECK/)
    expect(() => put(d, { spouse_id: 'p1', filing_status: 'mfj' })).toThrow(/CHECK/)
    put(d, { spouse_id: 'p2', filing_status: 'mfj' })
    expect(count(d)).toBe(1)
  })

  it('keeps one profile per person and holds the foreign keys: unknown person or spouse refused, a profiled person cannot be deleted', () => {
    const d = chain()
    put(d)
    expect(() => put(d)).toThrow(/UNIQUE|PRIMARY/)
    expect(() => put(d, { person_id: 'nobody' })).toThrow(/FOREIGN KEY/)
    expect(() => put(d, { person_id: 'p2', filing_status: 'mfj', spouse_id: 'nobody' })).toThrow(/FOREIGN KEY/)
    expect(() => d.exec(`DELETE FROM people WHERE id = 'p1'`)).toThrow(/FOREIGN KEY/)
    put(d, { person_id: 'p2', filing_status: 'mfj', spouse_id: 'p1' })
    expect(() => d.exec(`DELETE FROM people WHERE id = 'p1'`)).toThrow(/FOREIGN KEY/) // named as a spouse
    d.exec('DELETE FROM tax_profiles')
    d.exec(`DELETE FROM people WHERE id = 'p1'`)
    expect(count(d, 'people')).toBe(1)
  })

  it('rolls back with its own block, leaving the pre-0012 schema', () => {
    const d = through11()
    const base = master(d)
    d.exec(SQL)
    expect(master(d)).not.toEqual(base)
    const lines = SQL.split('\n').filter((l) => /^--   (DROP|DELETE)/.test(l)).map((l) => l.replace(/^--\s+/, ''))
    expect(lines.map((l) => l.split(' ')[0])).toEqual(['DROP', 'DELETE'])
    expect(lines.at(-1)).toContain(`DELETE FROM d1_migrations WHERE name = '${FILE}'`)
    d.exec(`CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)`)
    d.exec(`INSERT INTO d1_migrations (name) VALUES ('${FILE}')`)
    d.exec(lines.join('\n'))
    expect(count(d, 'd1_migrations')).toBe(0)
    expect(master(d)).toEqual(base)
  })
})
