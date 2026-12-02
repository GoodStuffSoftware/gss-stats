// migrations/gss-budget/0009_assets.sql (balance history, linked-account classification, manual assets) against a real SQLite
// (node:sqlite, D1's dialect), made-up values only: the chain applies in name order, it is additive, every CHECK and foreign key
// holds, the snapshot upsert is idempotent (newest run wins), and its own rollback block restores the pre-0009 schema.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const FILE = '0009_assets.sql'
const files = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
const read = (f: string): string => readFileSync(`migrations/gss-budget/${f}`, 'utf8')
const SQL_0009 = read(FILE)
const TABLES = ['bank_balance_days', 'bank_account_assets', 'manual_assets', 'manual_asset_values']

/** The upsert the banks Worker's refresh runs (plan section 2): one row per account per UTC day, the newest run wins. */
const UPSERT = `INSERT INTO bank_balance_days (bank_account_id, day, balance_cents, source, recorded_at) VALUES (?1, ?2, ?3, ?4, ?5)
  ON CONFLICT(bank_account_id, day) DO UPDATE SET balance_cents = excluded.balance_cents, source = excluded.source, recorded_at = excluded.recorded_at
  WHERE excluded.recorded_at > bank_balance_days.recorded_at`

const NOW = '2026-01-01T00:00:00.000Z'
const BA = 'b0123456789abcdef'
const BA2 = 'b0123456789abcde0'
const MA = 'm0123456789abcdef'

/** Every migration before 0009, in name order, foreign keys on (as D1 always has them). */
function through8(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.filter((f) => f < '0009_').forEach((f) => d.exec(read(f)))
  return d
}
/** The full chain, seeded: two people, one Item, two linked accounts. */
function chain(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.forEach((f) => d.exec(read(f)))
  d.exec(`INSERT INTO people (id, label) VALUES ('p1','Alex'), ('p2','Sam')`)
  d.exec(`INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, consent_version, consented_at, created_at, updated_at)
    VALUES ('i0123456789abcdef','user-a@example.com','sandbox','item_1','active','Zm9v','AAAAAAAAAAAAAAAA','abcdef01',1,'2026-01-01','2026-01-01','2026-01-01')`)
  d.exec(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, created_at, updated_at) VALUES
    ('${BA}','i0123456789abcdef','acct_1','Example Brokerage','investment','2026-01-01','2026-01-01'),
    ('${BA2}','i0123456789abcdef','acct_2','Sample Credit Union','depository','2026-01-01','2026-01-01')`)
  return d
}
const master = (d: DatabaseSync): unknown[] => d.prepare(`SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY type, name`).all()
const count = (d: DatabaseSync, t: string): number => (d.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n
const day = (d: DatabaseSync, id: string, x: string, bal = 100000, src = 'accounts'): void =>
  void d.exec(`INSERT INTO bank_balance_days (bank_account_id, day, balance_cents, source, recorded_at) VALUES ('${id}','${x}',${bal},'${src}','${NOW}')`)
const manual = (d: DatabaseSync, over: Record<string, string | number | null> = {}): void => {
  const r: Record<string, string | number | null> = { id: MA, label: 'Main home', asset_type: 'property', property_kind: 'home', tax_type: null, person_id: null, created_at: NOW, created_by: 'user-a@example.com', updated_at: NOW, updated_by: 'user-a@example.com', ...over }
  const k = Object.keys(r)
  d.prepare(`INSERT INTO manual_assets (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((c) => r[c]))
}
const value = (d: DatabaseSync, asset: string, asOf: string, cents: number | string): void =>
  void d.prepare(`INSERT INTO manual_asset_values (asset_id, as_of, value_cents, entered_at, entered_by) VALUES (?, ?, ?, ?, 'user-a@example.com')`).run(asset, asOf, cents, NOW)
const linked = (d: DatabaseSync, over = ''): void =>
  void d.exec(`INSERT INTO bank_account_assets (bank_account_id, updated_at, updated_by${over ? ', ' + over.split('|')[0] : ''}) VALUES ('${BA}','${NOW}','user-a@example.com'${over ? ', ' + over.split('|')[1] : ''})`)

describe('0009 assets', () => {
  it('sorts right after 0008 and applies over everything before it', () => {
    expect(files).toContain(FILE)
    expect(files.slice(0, files.indexOf(FILE)).at(-1)).toMatch(/^0008_/)
    const d = through8()
    d.exec(SQL_0009)
    const names = (d.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]).map((r) => r.name)
    expect(names).toEqual(expect.arrayContaining(TABLES))
    expect((d.prepare(`SELECT sql FROM sqlite_schema WHERE name = 'idx_bank_bal_day'`).get() as { sql: string }).sql).toContain('(day, bank_account_id, balance_cents)')
  })

  it('is additive: only the four tables and the one index appear, nothing earlier changes, and no row is seeded', () => {
    const d = through8()
    const before = master(d) as { name: string }[]
    d.exec(SQL_0009)
    const after = master(d) as { name: string }[]
    const kept = new Set(before.map((r) => r.name))
    expect(after.filter((r) => kept.has(r.name))).toEqual(before)
    expect(after.filter((r) => !kept.has(r.name)).map((r) => r.name).sort()).toEqual(['bank_account_assets', 'bank_balance_days', 'idx_bank_bal_day', 'manual_asset_values', 'manual_assets'])
    TABLES.forEach((t) => expect(count(d, t), t).toBe(0))
  })

  it('checks bank_balance_days: dates, integer cents, the range and the source', () => {
    const d = chain()
    day(d, BA, '2026-02-28')
    day(d, BA, '2026-03-01', -10000000000)
    day(d, BA, '2026-03-02', 10000000000)
    expect(count(d, 'bank_balance_days')).toBe(3)
    // Shape passes the GLOB but is not a real date: date(x) IS x rejects it.
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31', '2026-1-01', '2026-02-3x', '20260201', '2026-02-01T00:00']) {
      expect(() => day(d, BA, bad), bad).toThrow(/CHECK/)
    }
    for (const bad of ['10000000001', '-10000000001', `'12.5'`, `'abc'`, 'NULL']) {
      expect(() => d.exec(`INSERT INTO bank_balance_days VALUES ('${BA2}','2026-03-03',${bad},'accounts','${NOW}')`), bad).toThrow(/CHECK|NOT NULL/)
    }
    expect(() => d.exec(`INSERT INTO bank_balance_days VALUES ('${BA2}','2026-03-03',12.5,'accounts','${NOW}')`)).toThrow(/CHECK/)
    for (const src of ['plaid', '', 'Accounts']) expect(() => day(d, BA2, '2026-03-04', 1, src), src).toThrow(/CHECK/)
    ;['accounts', 'liabilities', 'balance'].forEach((src, i) => day(d, BA2, `2026-03-0${i + 5}`, 1, src))
    expect(count(d, 'bank_balance_days')).toBe(6)
  })

  it('bank_balance_days: one row per account per day, an unknown account is refused', () => {
    const d = chain()
    day(d, BA, '2026-03-01')
    expect(() => day(d, BA, '2026-03-01')).toThrow(/UNIQUE|PRIMARY/)
    day(d, BA2, '2026-03-01')
    expect(() => day(d, 'b0000000000000000', '2026-03-01')).toThrow(/FOREIGN KEY/)
  })

  it('checks bank_account_assets: types, counted, updated_by and the person key', () => {
    const d = chain()
    linked(d)
    d.exec(`DELETE FROM bank_account_assets`)
    linked(d, `asset_type, tax_type, person_id, counted|'retirement','retirement','p1',0`)
    d.exec(`DELETE FROM bank_account_assets`)
    for (const t of ['cash', 'savings', 'investment', 'retirement']) {
      linked(d, `asset_type|'${t}'`)
      d.exec(`DELETE FROM bank_account_assets`)
    }
    for (const bad of [`asset_type|'property'`, `asset_type|'brokerage'`, `tax_type|'free'`, `counted|2`, `counted|NULL`, `person_id|'nobody'`]) {
      expect(() => linked(d, bad), bad).toThrow(/CHECK|FOREIGN KEY|NOT NULL/)
    }
    for (const by of ['', 'x'.repeat(255)]) {
      expect(() => d.exec(`INSERT INTO bank_account_assets (bank_account_id, updated_at, updated_by) VALUES ('${BA}','${NOW}','${by}')`), `updated_by ${by.length}`).toThrow(/CHECK/)
    }
    linked(d)
    expect((d.prepare(`SELECT asset_type, tax_type, person_id, counted FROM bank_account_assets`).get() as Record<string, unknown>)).toEqual({ asset_type: null, tax_type: null, person_id: null, counted: 1 })
    expect(() => linked(d)).toThrow(/UNIQUE|PRIMARY/)
    expect(() => d.exec(`INSERT INTO bank_account_assets (bank_account_id, updated_at, updated_by) VALUES ('b0000000000000000','${NOW}','x')`)).toThrow(/FOREIGN KEY/)
  })

  it('checks manual_assets: id shape, label, type, and the property/tax rules', () => {
    const d = chain()
    manual(d) // property + home, no tax type
    manual(d, { id: 'm0123456789abcde0', label: 'Example Savings', asset_type: 'savings', property_kind: null, tax_type: 'taxable', person_id: 'p2' })
    ;['home', 'vehicle', 'other'].forEach((k, i) => manual(d, { id: `m00000000000000a${i}`, property_kind: k }))
    ;['cash', 'savings', 'investment', 'retirement'].forEach((t, i) => manual(d, { id: `m00000000000000b${i}`, asset_type: t, property_kind: null, tax_type: t === 'retirement' ? 'retirement' : 'taxable' }))
    // id: must be 'm' + 16 hex.
    for (const id of ['m0123456789abcde', 'm0123456789abcdefg', 'x0123456789abcdef', 'm0123456789ABCDEF', 'm0123456789abcdeg', '']) {
      expect(() => manual(d, { id }), id).toThrow(/CHECK/)
    }
    for (const label of ['', 'x'.repeat(41)]) expect(() => manual(d, { id: 'm1111111111111111', label })).toThrow(/CHECK/)
    // type values
    expect(() => manual(d, { id: 'm2222222222222222', asset_type: 'crypto', property_kind: null, tax_type: 'taxable' })).toThrow(/CHECK/)
    expect(() => manual(d, { id: 'm2222222222222222', property_kind: 'boat' })).toThrow(/CHECK/)
    expect(() => manual(d, { id: 'm2222222222222222', asset_type: 'cash', property_kind: null, tax_type: 'free' })).toThrow(/CHECK/)
    // property needs a kind and no tax type; a money type needs a tax type and no kind
    expect(() => manual(d, { id: 'm3333333333333333', property_kind: null })).toThrow(/CHECK/)
    expect(() => manual(d, { id: 'm3333333333333333', tax_type: 'taxable' })).toThrow(/CHECK/)
    expect(() => manual(d, { id: 'm3333333333333333', asset_type: 'cash', property_kind: 'home', tax_type: 'taxable' })).toThrow(/CHECK/)
    expect(() => manual(d, { id: 'm3333333333333333', asset_type: 'cash', property_kind: null, tax_type: null })).toThrow(/CHECK/)
    // flags, person, stamps
    expect(() => manual(d, { id: 'm4444444444444444', archived: 2 })).toThrow(/CHECK/)
    expect(() => manual(d, { id: 'm4444444444444444', person_id: 'nobody' })).toThrow(/FOREIGN KEY/)
    expect(() => manual(d, { id: 'm4444444444444444', created_by: null })).toThrow(/NOT NULL/)
    expect(() => manual(d)).toThrow(/UNIQUE|PRIMARY/)
    expect(d.prepare(`SELECT archived, sort FROM manual_assets WHERE id = '${MA}'`).get()).toEqual({ archived: 0, sort: 0 })
  })

  it('checks manual_asset_values: dates, integer cents from 0, stamps, one value per asset per day', () => {
    const d = chain()
    manual(d)
    value(d, MA, '2026-01-31', 0)
    value(d, MA, '2026-02-28', 45000000)
    value(d, MA, '2026-03-01', 10000000000)
    for (const bad of ['2026-02-30', '2026-13-01', '2026-04-31', '2026-1-01', '2026-02-3x', '2026-02-01T00:00']) expect(() => value(d, MA, bad, 1), bad).toThrow(/CHECK/)
    for (const bad of [-1, 10000000001, 1.5, 'abc']) expect(() => value(d, MA, '2026-04-01', bad), String(bad)).toThrow(/CHECK/)
    expect(() => value(d, MA, '2026-02-28', 1)).toThrow(/UNIQUE|PRIMARY/)
    expect(() => value(d, 'm0000000000000000', '2026-04-01', 1)).toThrow(/FOREIGN KEY/)
    expect(() => d.exec(`INSERT INTO manual_asset_values VALUES ('${MA}','2026-05-01',1,'${NOW}','')`)).toThrow(/CHECK/)
    expect(() => d.exec(`INSERT INTO manual_asset_values VALUES ('${MA}','2026-05-01',1,'${NOW}','${'x'.repeat(255)}')`)).toThrow(/CHECK/)
    // "the same day again replaces that day" is an upsert the API writes; the table just holds one row per day.
    d.prepare(`INSERT INTO manual_asset_values VALUES (?, '2026-02-28', 46000000, ?, 'user-b@example.com') ON CONFLICT(asset_id, as_of) DO UPDATE SET value_cents = excluded.value_cents, entered_at = excluded.entered_at, entered_by = excluded.entered_by`).run(MA, NOW)
    expect(d.prepare(`SELECT value_cents, entered_by FROM manual_asset_values WHERE as_of = '2026-02-28'`).get()).toEqual({ value_cents: 46000000, entered_by: 'user-b@example.com' })
    expect(count(d, 'manual_asset_values')).toBe(3)
  })

  it('cascades: a bank account takes its days and its asset row; a manual asset takes its values', () => {
    const d = chain()
    day(d, BA, '2026-03-01')
    day(d, BA, '2026-03-02')
    day(d, BA2, '2026-03-01')
    linked(d)
    manual(d)
    value(d, MA, '2026-03-01', 1000000)
    value(d, MA, '2026-03-02', 1100000)
    d.exec(`DELETE FROM bank_accounts WHERE id = '${BA}'`)
    expect(d.prepare(`SELECT bank_account_id FROM bank_balance_days`).all()).toEqual([{ bank_account_id: BA2 }])
    expect(count(d, 'bank_account_assets')).toBe(0)
    expect(count(d, 'manual_assets')).toBe(1)
    d.exec(`DELETE FROM manual_assets WHERE id = '${MA}'`)
    expect(count(d, 'manual_asset_values')).toBe(0)
    // Deleting the Item cascades through its accounts to their history too.
    d.exec(`DELETE FROM bank_items WHERE id = 'i0123456789abcdef'`)
    expect(count(d, 'bank_balance_days')).toBe(0)
  })

  it('refuses to delete a person who owns an asset (no cascade, no set-null)', () => {
    const d = chain()
    manual(d, { person_id: 'p1' })
    expect(() => d.exec(`DELETE FROM people WHERE id = 'p1'`)).toThrow(/FOREIGN KEY/)
    d.exec(`DELETE FROM manual_assets`)
    linked(d, `person_id|'p2'`)
    expect(() => d.exec(`DELETE FROM people WHERE id = 'p2'`)).toThrow(/FOREIGN KEY/)
    d.exec(`DELETE FROM bank_account_assets`)
    d.exec(`DELETE FROM people WHERE id IN ('p1','p2')`)
    expect(count(d, 'people')).toBe(0)
  })

  it('snapshot upsert: the same day twice is one row, the newer run wins, an older replay changes nothing', () => {
    const d = chain()
    const up = (id: string, x: string, bal: number, src: string, at: string): void => void d.prepare(UPSERT).run(id, x, bal, src, at)
    const row = (): unknown => d.prepare(`SELECT balance_cents, source, recorded_at FROM bank_balance_days WHERE bank_account_id = '${BA}' AND day = '2026-03-01'`).get()
    up(BA, '2026-03-01', 100000, 'accounts', '2026-03-01T08:00:00.000Z')
    expect(count(d, 'bank_balance_days')).toBe(1)
    up(BA, '2026-03-01', 125000, 'liabilities', '2026-03-01T20:00:00.000Z') // newer run wins, source follows
    expect(count(d, 'bank_balance_days')).toBe(1)
    expect(row()).toEqual({ balance_cents: 125000, source: 'liabilities', recorded_at: '2026-03-01T20:00:00.000Z' })
    up(BA, '2026-03-01', 999, 'accounts', '2026-03-01T08:00:00.000Z') // older replay: nothing changes
    up(BA, '2026-03-01', 999, 'accounts', '2026-03-01T20:00:00.000Z') // same instant: nothing changes either
    expect(row()).toEqual({ balance_cents: 125000, source: 'liabilities', recorded_at: '2026-03-01T20:00:00.000Z' })
    up(BA, '2026-03-02', 130000, 'accounts', '2026-03-02T08:00:00.000Z') // a new day adds a row
    up(BA2, '2026-03-01', 5000, 'accounts', '2026-03-01T08:00:00.000Z') // another account, same day
    expect(count(d, 'bank_balance_days')).toBe(3)
    expect(() => up(BA, '2026-02-30', 1, 'accounts', NOW)).toThrow(/CHECK/) // the upsert still goes through the CHECKs
  })

  it('has the trend read answer from the covering index alone', () => {
    const d = chain()
    const plan = (d.prepare(`EXPLAIN QUERY PLAN SELECT day, bank_account_id, balance_cents FROM bank_balance_days WHERE day BETWEEN '2026-01-01' AND '2026-03-31' ORDER BY day`).all() as { detail: string }[]).map((r) => r.detail).join('\n')
    expect(plan).toMatch(/USING COVERING INDEX idx_bank_bal_day/)
    expect(plan).not.toMatch(/SCAN bank_balance_days(?! USING)/)
  })

  it('rolls back with its own block, leaving the pre-0009 schema', () => {
    const d = through8()
    const base = master(d)
    d.exec(SQL_0009)
    expect(master(d)).not.toEqual(base)
    const lines = SQL_0009.split('\n').filter((l) => /^--   (DROP|DELETE)/.test(l)).map((l) => l.replace(/^--\s+/, ''))
    expect(lines.map((l) => l.split(' ')[0])).toEqual(['DROP', 'DROP', 'DROP', 'DROP', 'DELETE'])
    expect(lines.at(-1)).toContain(`DELETE FROM d1_migrations WHERE name = '${FILE}'`)
    // The in-memory chain has no d1_migrations; D1 does, so give it one holding the 0009 row and run the block exactly as written.
    d.exec(`CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)`)
    d.exec(`INSERT INTO d1_migrations (name) VALUES ('${FILE}')`)
    d.exec(lines.join('\n'))
    expect(count(d, 'd1_migrations')).toBe(0)
    expect(master(d)).toEqual(base)
  })

  it('rolls back with data in the tables (the drops cascade nothing into older tables)', () => {
    const d = chain()
    day(d, BA, '2026-03-01')
    linked(d)
    manual(d)
    value(d, MA, '2026-03-01', 100)
    const lines = SQL_0009.split('\n').filter((l) => /^--   DROP/.test(l)).map((l) => l.replace(/^--\s+/, ''))
    d.exec(lines.join('\n'))
    expect(count(d, 'bank_accounts')).toBe(2)
    expect(count(d, 'people')).toBe(2)
    TABLES.forEach((t) => expect(() => count(d, t), t).toThrow(/no such table/))
  })
})
