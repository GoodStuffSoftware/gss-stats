// migrations/gss-budget/0007_bank_txn_category.sql (Plaid category columns, name index) against a real SQLite (node:sqlite, D1's
// dialect), made-up values only: it applies over 0001-0006, is additive, checks the column shapes, rolls back with its own block,
// and the history read uses an index for both its key and its name lookup (EXPLAIN QUERY PLAN).
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SQL } from '../../workers/banks/src/apply'

const FILE = '0007_bank_txn_category.sql'
const files = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
const read = (f: string): string => readFileSync(`migrations/gss-budget/${f}`, 'utf8')
const SQL_0007 = read(FILE)
const through6 = (): DatabaseSync => { const d = new DatabaseSync(':memory:'); files.filter((f) => f < '0007_').forEach((f) => d.exec(read(f))); return d }
const master = (d: DatabaseSync): unknown[] => d.prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY type, name`).all()
const cols = (d: DatabaseSync, t: string): string[] => (d.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((r) => r.name)

describe('0007 bank_txn_category', () => {
  it('is the last migration and applies over 0001-0006', () => {
    expect(files.at(-1)).toBe(FILE)
    const d = through6()
    d.exec(SQL_0007)
    expect(cols(d, 'bank_txns').slice(-4)).toEqual(['pfc_primary', 'pfc_detailed', 'pfc_confidence', 'pfc_version'])
    expect(cols(d, 'bank_items').at(-1)).toBe('pfc_backfilled_at')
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
    expect(after.filter((r) => !kept.has(r.name)).map((r) => r.name)).toEqual(['idx_txn_mname'])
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
    expect(stmts).toHaveLength(6)
    stmts.forEach((s) => d.exec(s))
    expect(master(d)).toEqual(base)
  })

  it('has the history read use an index for the key lookup and for the name lookup', () => {
    const d = through6()
    d.exec(SQL_0007)
    const plan = (d.prepare(`EXPLAIN QUERY PLAN ${SQL.history}`).all() as { detail: string }[]).map((r) => r.detail).join('\n')
    expect(plan).toMatch(/idx_txn_merchant/)
    expect(plan).toMatch(/idx_txn_mname/)
    expect(plan).not.toMatch(/SCAN (transactions|t)\b(?! USING)/)
  })
})
