// migrations/gss-budget/0014_asset_rates.sql against a real SQLite (node:sqlite, D1's dialect), made-up values only: it sorts after
// 0013, it is additive (five nullable columns), every CHECK holds, the 0009 insert shapes still work, and its own rollback block
// restores the pre-0014 schema.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const FILE = '0014_asset_rates.sql'
const files = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
const read = (f: string): string => readFileSync(`migrations/gss-budget/${f}`, 'utf8')
const SQL = read(FILE)
const NOW = '2026-12-01T00:00:00.000Z'
const BA = 'b0123456789abcdef'
const MA = 'm0123456789abcdef'

function through13(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.filter((f) => f < '0014_').forEach((f) => d.exec(read(f)))
  return d
}
function chain(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.forEach((f) => d.exec(read(f)))
  d.exec(`INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, consent_version, consented_at, created_at, updated_at)
    VALUES ('i0123456789abcdef','user-a@example.com','sandbox','item_1','active','Zm9v','AAAAAAAAAAAAAAAA','abcdef01',1,'2026-01-01','2026-01-01','2026-01-01')`)
  d.exec(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, created_at, updated_at)
    VALUES ('${BA}','i0123456789abcdef','acct_1','Example Savings','depository','2026-01-01','2026-01-01')`)
  return d
}
const master = (d: DatabaseSync): unknown[] => d.prepare(`SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY type, name`).all()
const cols = (d: DatabaseSync, t: string): string[] => (d.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((r) => r.name)

const setApy = (d: DatabaseSync, v: number | string | null): void => void d.prepare(`UPDATE bank_accounts SET apy_bp = ? WHERE id = '${BA}'`).run(v)
const linked = (d: DatabaseSync, col: string, v: number | string | null): void => {
  d.exec(`DELETE FROM bank_account_assets`)
  d.prepare(`INSERT INTO bank_account_assets (bank_account_id, updated_at, updated_by, ${col}) VALUES ('${BA}', '${NOW}', 'user-a@example.com', ?)`).run(v)
}
const manual = (d: DatabaseSync, over: Record<string, string | number | null> = {}): void => {
  const r: Record<string, string | number | null> = { id: MA, label: 'Main home', asset_type: 'property', property_kind: 'home', tax_type: null, person_id: null, created_at: NOW, created_by: 'user-a@example.com', updated_at: NOW, updated_by: 'user-a@example.com', ...over }
  const k = Object.keys(r)
  d.prepare(`INSERT INTO manual_assets (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((c) => r[c]))
}

describe('0014 asset rates', () => {
  it('sorts right after 0013 and applies over everything before it', () => {
    expect(files).toContain(FILE)
    expect(files.slice(0, files.indexOf(FILE)).at(-1)).toMatch(/^0013_/)
    const d = through13()
    d.exec(SQL)
    expect(cols(chain(), 'bank_accounts')).toContain('apy_bp')
  })

  it('is additive: five nullable columns, no new table or index, no row seeded', () => {
    const d = through13()
    const before = master(d) as { name: string }[]
    d.exec(SQL)
    const after = master(d) as { name: string }[]
    expect(after.map((r) => r.name)).toEqual(before.map((r) => r.name))
    expect(cols(d, 'bank_accounts').filter((c) => !cols(through13(), 'bank_accounts').includes(c))).toEqual(['apy_bp'])
    expect(cols(d, 'bank_account_assets').slice(-2)).toEqual(['withdrawable', 'rate_bp'])
    expect(cols(d, 'manual_assets').slice(-2)).toEqual(['withdrawable', 'rate_bp'])
    const notNull = d.prepare(`SELECT m.name AS t, p.name AS c FROM sqlite_schema m, pragma_table_info(m.name) p WHERE m.type = 'table' AND p.name IN ('apy_bp','withdrawable','rate_bp') AND (p."notnull" = 1 OR p.dflt_value IS NOT NULL)`).all()
    expect(notNull).toEqual([])
  })

  it('keeps existing rows and the 0009 insert shapes working, all five columns reading NULL', () => {
    const d = through13()
    d.exec(`INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, consent_version, consented_at, created_at, updated_at)
      VALUES ('i0123456789abcdef','user-a@example.com','sandbox','item_1','active','Zm9v','AAAAAAAAAAAAAAAA','abcdef01',1,'2026-01-01','2026-01-01','2026-01-01')`)
    d.exec(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, created_at, updated_at) VALUES ('${BA}','i0123456789abcdef','acct_1','Example Savings','depository','2026-01-01','2026-01-01')`)
    d.exec(`INSERT INTO bank_account_assets (bank_account_id, updated_at, updated_by) VALUES ('${BA}','${NOW}','user-a@example.com')`)
    manual(d)
    d.exec(SQL)
    expect(d.prepare(`SELECT apy_bp FROM bank_accounts`).get()).toEqual({ apy_bp: null })
    expect(d.prepare(`SELECT withdrawable, rate_bp FROM bank_account_assets`).get()).toEqual({ withdrawable: null, rate_bp: null })
    expect(d.prepare(`SELECT withdrawable, rate_bp FROM manual_assets`).get()).toEqual({ withdrawable: null, rate_bp: null })
    const c = chain()
    c.exec(`INSERT INTO bank_account_assets (bank_account_id, updated_at, updated_by) VALUES ('${BA}','${NOW}','user-a@example.com')`)
    manual(c, { id: 'm0123456789abcde0', label: 'Example IRA', asset_type: 'retirement', property_kind: null, tax_type: 'retirement' })
    expect(c.prepare(`SELECT count(*) AS n FROM manual_assets`).get()).toEqual({ n: 1 })
  })

  it('checks apy_bp: whole basis points 0..10000, or NULL', () => {
    const d = chain()
    for (const v of [0, 425, 10_000, null]) expect(() => setApy(d, v), String(v)).not.toThrow()
    for (const v of [-1, 10_001, 4.25, '4.25', 'x']) expect(() => setApy(d, v), String(v)).toThrow(/CHECK/)
  })

  it('checks withdrawable: NULL, 0 or 1 only, on both asset tables', () => {
    const d = chain()
    for (const v of [null, 0, 1]) {
      expect(() => linked(d, 'withdrawable', v), String(v)).not.toThrow()
      d.exec('DELETE FROM manual_assets')
      expect(() => manual(d, { withdrawable: v }), String(v)).not.toThrow()
    }
    for (const v of [2, -1, 'yes']) {
      expect(() => linked(d, 'withdrawable', v), String(v)).toThrow(/CHECK/)
      d.exec('DELETE FROM manual_assets')
      expect(() => manual(d, { withdrawable: v }), String(v)).toThrow(/CHECK/)
    }
  })

  it('checks rate_bp: whole basis points -2000..3000, or NULL, on both asset tables', () => {
    const d = chain()
    for (const v of [-2000, -250, 0, 500, 3000, null]) {
      expect(() => linked(d, 'rate_bp', v), String(v)).not.toThrow()
      d.exec('DELETE FROM manual_assets')
      expect(() => manual(d, { rate_bp: v }), String(v)).not.toThrow()
    }
    for (const v of [-2001, 3001, 1.5, 'x']) {
      expect(() => linked(d, 'rate_bp', v), String(v)).toThrow(/CHECK/)
      d.exec('DELETE FROM manual_assets')
      expect(() => manual(d, { rate_bp: v }), String(v)).toThrow(/CHECK/)
    }
  })

  it('rolls back with its own block, leaving the pre-0014 schema', () => {
    const d = through13()
    const base = master(d)
    d.exec(SQL)
    expect(master(d)).not.toEqual(base)
    const lines = SQL.split('\n').filter((l) => /^--   (ALTER|DELETE)/.test(l)).map((l) => l.replace(/^--\s+/, ''))
    expect(lines.map((l) => l.split(' ')[0])).toEqual(['ALTER', 'ALTER', 'ALTER', 'DELETE'])
    expect(lines.at(-1)).toContain(`DELETE FROM d1_migrations WHERE name = '${FILE}'`)
    d.exec(`CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)`)
    d.exec(`INSERT INTO d1_migrations (name) VALUES ('${FILE}')`)
    d.exec(lines.join('\n'))
    expect(d.prepare(`SELECT count(*) AS n FROM d1_migrations`).get()).toEqual({ n: 0 })
    expect(cols(d, 'bank_accounts')).not.toContain('apy_bp')
    for (const t of ['bank_account_assets', 'manual_assets']) expect(cols(d, t)).not.toContain('rate_bp')
    expect(cols(d, 'manual_assets')).not.toContain('withdrawable')
    expect(master(d)).toEqual(base)
  })
})
