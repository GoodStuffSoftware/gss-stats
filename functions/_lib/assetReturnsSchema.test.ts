// migrations/gss-budget/0015_asset_returns.sql against a real SQLite (node:sqlite, D1's dialect), made-up values only: it sorts after
// 0014 and adds one table and one index, every CHECK rejects its bad value, the private load's SQL is safe to run twice, other writes
// leave the rows alone, deleting the account is refused, and the rollback block restores the earlier schema.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const FILE = '0015_asset_returns.sql'
const files = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
const read = (f: string): string => readFileSync(`migrations/gss-budget/${f}`, 'utf8')
const SQL = read(FILE)
const NOW = '2026-12-01T00:00:00.000Z'
const BA = 'b0123456789abcdef'

function through14(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.filter((f) => f < '0015_').forEach((f) => d.exec(read(f)))
  return d
}
function chain(): DatabaseSync {
  const d = through14()
  d.exec(SQL)
  d.exec(`INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, consent_version, consented_at, created_at, updated_at)
    VALUES ('i0123456789abcdef','user-a@example.com','sandbox','item_1','active','Zm9v','AAAAAAAAAAAAAAAA','abcdef01',1,'2026-01-01','2026-01-01','2026-01-01')`)
  d.exec(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, subtype, created_at, updated_at)
    VALUES ('${BA}','i0123456789abcdef','acct_1','Example 401(k)','investment','401k','2026-01-01','2026-01-01')`)
  return d
}
const master = (d: DatabaseSync): unknown[] => d.prepare(`SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY type, name`).all()
const rows = (d: DatabaseSync): unknown[] => d.prepare('SELECT * FROM asset_returns ORDER BY id').all()

const GOOD: Record<string, string | number | null> = {
  bank_account_id: BA, return_bp: 1234, basis: 'per_year', period: '1y', from_on: null, to_on: null, as_of: null, method: 'time_weighted',
  source_label: 'Example performance page', read_on: '2026-12-12', loaded_at: NOW, loaded_by: 'import:example-returns',
}
const insert = (d: DatabaseSync, over: Record<string, string | number | null> = {}): void => {
  const r = { ...GOOD, ...over }
  const k = Object.keys(r)
  d.prepare(`INSERT INTO asset_returns (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((c) => r[c]))
}

// The private load's shape: ON CONFLICT DO NOTHING, one live 401(k) or nothing. `readOn` is the day the page was read.
const load = (readOn = '2026-12-12', extra = ''): string => `INSERT INTO asset_returns (bank_account_id, return_bp, basis, period, from_on, to_on, as_of, method, source_label, read_on, loaded_at, loaded_by)
WITH acct AS (
  SELECT MIN(b.id) AS id FROM bank_accounts b JOIN bank_items i ON i.id = b.item_id
  WHERE b.type = 'investment' AND lower(b.subtype) = '401k' AND i.status IN ('active','needs_reconnect','pending_disconnect')
  HAVING COUNT(*) = 1
), v (ord, bp, basis, period, from_on, to_on, label) AS (VALUES
  (1, 1234, 'per_year', '1y',              NULL, NULL, 'Example performance page'),
  (2,  810, 'per_year', '3y',              NULL, NULL, 'Example performance page'),
  (3,  905, 'per_year', '5y',              NULL, NULL, 'Example performance page'),
  (4,  -70, 'per_year', 'since_inception', NULL, NULL, 'Example performance page')${extra}
)
SELECT acct.id, v.bp, v.basis, v.period, v.from_on, v.to_on, NULL, 'time_weighted', v.label, '${readOn}', '${readOn}T00:00:00.000Z', 'import:example-returns'
FROM acct CROSS JOIN v WHERE true ORDER BY v.ord
ON CONFLICT DO NOTHING`

describe('0015 asset returns', () => {
  it('sorts right after 0014 and applies over everything before it', () => {
    expect(files).toContain(FILE)
    expect(files.slice(0, files.indexOf(FILE)).at(-1)).toMatch(/^0014_/)
    through14().exec(SQL)
  })

  it('is additive: one table and one index, no row seeded', () => {
    const d = through14()
    const before = (master(d) as { name: string }[]).map((r) => r.name)
    d.exec(SQL)
    const after = master(d) as { name: string }[]
    expect(after.map((r) => r.name).filter((n) => !before.includes(n)).sort()).toEqual(['asset_returns', 'idx_asset_returns_once'])
    expect(after.length).toBe(before.length + 2)
    expect(rows(d)).toEqual([])
  })

  it('accepts a good row of each shape', () => {
    const d = chain()
    insert(d)
    insert(d, { period: 'range', from_on: '2024-01-01', to_on: '2024-12-31', basis: 'total', return_bp: 1150, source_label: 'Example statement' })
    insert(d, { period: '3y', as_of: '2026-11-30', return_bp: -10000 })
    insert(d, { period: '5y', return_bp: 100000 })
    expect(rows(d).length).toBe(4)
  })

  it.each([
    ['return_bp a decimal', { return_bp: 12.5 }],
    ['return_bp text', { return_bp: 'twelve' }],
    ['return_bp below -10000', { return_bp: -10001 }],
    ['return_bp above 100000', { return_bp: 100001 }],
    ['basis outside the list', { basis: 'monthly' }],
    ['period outside the list', { period: '2y' }],
    ['method outside the list', { method: 'guess' }],
    ['a named period with a from date', { from_on: '2024-01-01' }],
    ['a named period with a to date', { to_on: '2024-12-31' }],
    ['a range with no dates', { period: 'range' }],
    ['a range with one date', { period: 'range', from_on: '2024-01-01' }],
    ['a range out of order', { period: 'range', from_on: '2024-12-31', to_on: '2024-01-01' }],
    ['a range with an as_of', { period: 'range', from_on: '2024-01-01', to_on: '2024-12-31', as_of: '2024-12-31' }],
    ['Feb 30 as the as_of', { as_of: '2026-02-30' }],
    ['a badly shaped as_of', { as_of: '12/01/2026' }],
    ['Feb 30 as read_on', { read_on: '2026-02-30' }],
    ['read_on empty', { read_on: '' }],
    ['source_label empty', { source_label: '' }],
    ['source_label over 80', { source_label: 'x'.repeat(81) }],
    ['loaded_by empty', { loaded_by: '' }],
    ['no such account', { bank_account_id: 'b_missing' }],
  ])('rejects %s', (_n, over) => {
    const d = chain()
    expect(() => insert(d, over as Record<string, string | number | null>)).toThrow()
    expect(rows(d)).toEqual([])
  })

  it('the unique index: the same figure from the same source on the same date is one row; a later undated read is a new one', () => {
    const d = chain()
    insert(d)
    expect(() => insert(d)).toThrow(/UNIQUE/)
    insert(d, { read_on: '2027-12-12' })
    insert(d, { as_of: '2026-11-30' })
    expect(() => insert(d, { as_of: '2026-11-30', read_on: '2027-01-01' })).toThrow(/UNIQUE/)
    const range = { period: 'range', from_on: '2024-01-01', to_on: '2024-12-31', basis: 'total' }
    insert(d, range)
    expect(() => insert(d, { ...range, read_on: '2027-01-01' })).toThrow(/UNIQUE/)
    insert(d, { ...range, source_label: 'Another source' })
    expect(rows(d).length).toBe(5)
  })

  it('the private load run twice leaves identical rows; a later read adds rows and changes none', () => {
    const d = chain()
    d.exec(load())
    const once = rows(d)
    expect(once.length).toBe(4)
    d.exec(load())
    expect(rows(d)).toEqual(once)
    // a later read of the same page: the undated figures are new rows, the old ones stay as they were
    d.exec(load('2027-03-01'))
    const later = rows(d)
    expect(later.length).toBe(8)
    expect(later.slice(0, 4)).toEqual(once)
    // a statement range read twice is still one row
    const range = ",\n  (5, 1150, 'total', 'range', '2024-01-01', '2024-12-31', 'Example statement')"
    d.exec(load('2027-03-01', range)); d.exec(load('2027-03-01', range))
    expect(rows(d).length).toBe(9)
  })

  it('zero or two live 401(k)s write nothing', () => {
    const none = chain()
    none.exec(`UPDATE bank_accounts SET subtype = 'checking', type = 'depository'`)
    none.exec(load())
    expect(rows(none)).toEqual([])
    const two = chain()
    two.exec(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, subtype, created_at, updated_at)
      VALUES ('b1123456789abcdef','i0123456789abcdef','acct_2','Example 401(k) two','investment','401k','2026-01-01','2026-01-01')`)
    two.exec(load())
    expect(rows(two)).toEqual([])
  })

  it('a balance refresh and a bank_account_assets upsert leave the rows alone', () => {
    const d = chain()
    d.exec(load())
    const before = rows(d)
    d.exec(`UPDATE bank_accounts SET balance_cents = 123456, balance_as_of = '${NOW}', updated_at = '${NOW}' WHERE id = '${BA}'`)
    d.exec(`INSERT INTO bank_account_assets (bank_account_id, rate_bp, updated_at, updated_by) VALUES ('${BA}', 500, '${NOW}', 'user-a@example.com')
      ON CONFLICT(bank_account_id) DO UPDATE SET rate_bp = excluded.rate_bp`)
    expect(rows(d)).toEqual(before)
  })

  it('deleting the account is refused while it has returns', () => {
    const d = chain()
    insert(d)
    expect(() => d.exec(`DELETE FROM bank_accounts WHERE id = '${BA}'`)).toThrow(/FOREIGN KEY/)
    expect(rows(d).length).toBe(1)
  })

  it('its own rollback block restores the earlier schema', () => {
    const d = through14()
    const before = master(d)
    d.exec(SQL)
    const block = SQL.split('\n').filter((l) => /^--\s{3}\S/.test(l) && /;\s*$/.test(l)).map((l) => l.replace(/^--\s+/, ''))
    expect(block).toHaveLength(2)
    expect(block[0]).toBe('DROP TABLE asset_returns;')
    d.exec('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)')
    d.exec(`INSERT INTO d1_migrations (name) VALUES ('${FILE}')`)
    d.exec(block.join('\n'))
    expect(master(d)).toEqual(before)
    expect(d.prepare('SELECT COUNT(*) AS n FROM d1_migrations').get()).toEqual({ n: 0 })
  })
})
