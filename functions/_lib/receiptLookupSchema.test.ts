// migrations/gss-budget/0013_receipt_email_lookup.sql against a real SQLite (node:sqlite, D1's dialect) through the shared budgetDb
// harness (migrations 0001-0013 applied), made-up values only. It proves: the chain applies, the file is additive (six new tables, no
// existing object changes), every CHECK holds, the cascades work (transaction, connection, receipt, match, rule), receipt_lookup_spend
// outlives a connection, the spend upsert and the one count query work, the FK child lookups use an index, the rollback block restores
// the pre-0013 schema, and a re-apply of the file fails cleanly.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { KNOWN_IDS_SQL, RETRY_SQL } from '../../workers/receipts/src/store'
import { createBudgetDb } from './testing/budgetDb'

const DIR = 'migrations/gss-budget'
const FILE = '0013_receipt_email_lookup.sql'
const read = (f: string): string => readFileSync(`${DIR}/${f}`, 'utf8').replaceAll('\r\n', '\n')
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const SQL = read(FILE)
const NOW = '2026-12-05T10:00:00.000Z'
const CONN = 'c0123456789abcdef'
const CONN2 = 'c0123456789abcde0'
const TXN = 't' + '1'.padStart(31, '0')
const TXN2 = 't' + '2'.padStart(31, '0')
const RCPT = 'r' + '1'.padStart(16, '0')
const RULE = 'r' + 'b'.repeat(16)
type P = string | number | null
type Row = Record<string, P>

const master = (d: DatabaseSync): Array<{ type: string; name: string; sql: string }> =>
  d.prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'd1_migrations' ORDER BY type, name`).all() as never
const count = (d: DatabaseSync, t: string): number => (d.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n
function put(d: DatabaseSync, table: string, row: Row): void {
  const k = Object.keys(row)
  d.prepare(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((c) => row[c]))
}
const through12 = (): DatabaseSync => {
  const d = new DatabaseSync(':memory:')
  d.exec('PRAGMA foreign_keys = ON')
  files.filter((f) => f < '0013_').forEach((f) => d.exec(read(f)))
  return d
}

/** The full chain 0001-0013 via the harness (empty), plus one account, two bank rows, two connections, one receipt and one match. */
async function seeded(): Promise<DatabaseSync> {
  const d = (await createBudgetDb({ seed: false })).sqlite
  d.exec(`INSERT INTO accounts (id, label, kind) VALUES ('acc-1', 'Checking', 'checking');
          INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-1', 'test', '${NOW}', 'test', 2);`)
  for (const id of [TXN, TXN2]) {
    put(d, 'transactions', { id, account_id: 'acc-1', import_id: 'imp-1', posted_date: '2026-12-01', amount_cents: -999, description: 'TEST SHOP', kind: 'spend', kind_source: 'auto', category_source: 'none', updated_at: NOW, updated_by: 'test' })
  }
  for (const [id, who] of [[CONN, 'user-a@example.com'], [CONN2, 'user-b@example.com']] as const) {
    put(d, 'email_connections', { id, owner_email: who, google_sub: id, status: 'active', token_ct: 'Y2lwaGVydGV4dA==', token_iv: 'aXZpdml2aXZpaQ==', key_id: '0a1b2c3d', scopes: 'gmail.readonly', consent_version: 3, consented_at: NOW, created_at: NOW, updated_at: NOW })
  }
  put(d, 'receipts', { id: RCPT, connection_id: CONN, gmail_msg_id: '18c3f2a9b7d4e601', email_date: '2026-12-01', status: 'applied', total_cents: 999, created_at: NOW, updated_at: NOW, updated_by: 'script:receipts' })
  put(d, 'receipt_matches', { id: 7, receipt_id: RCPT, txn_id: TXN, group_key: 'g7', rule: 'exact', share_cents: 999, score: 95, status: 'applied', txn_updated_at: NOW, created_at: NOW })
  return d
}

const lookup = (over: Row = {}): Row => ({ txn_id: TXN, connection_id: CONN, state: 'pending', next_at: NOW, created_at: NOW, updated_at: NOW, ...over })
const stash = (over: Row = {}): Row => ({
  match_id: 7, txn_id: TXN, receipt_id: RCPT, prev_category_source: 'none', new_category_id: 'groceries', category_basis: 'seller_rule',
  applied_stamp: NOW, applied_at: NOW, ...over,
})
const spend = (over: Row = {}): Row => ({ day: '2026-12-05', connection_id: CONN, tier: 'backlog', updated_at: NOW, ...over })

describe('0013 receipt_email_lookup', () => {
  it('sorts right after 0012 and applies over 0001-0012', () => {
    expect(files).toContain(FILE)
    expect(files.slice(0, files.indexOf(FILE)).at(-1)).toMatch(/^0012_/)
    const d = through12()
    d.exec(SQL)
    for (const t of ['txn_email_lookups', 'receipt_lookup_spend', 'receipt_review_applies', 'receipt_settle_rules', 'receipt_lookup_beat', 'receipt_lookup_seen']) expect(count(d, t)).toBe(0)
  })

  it('is additive: six new tables and two indexes appear, nothing earlier changes, no row is seeded', () => {
    const d = through12()
    const before = master(d)
    d.exec(SQL)
    const after = master(d)
    const kept = new Set(before.map((r) => r.name))
    expect(after.filter((r) => kept.has(r.name))).toEqual(before)
    expect(after.filter((r) => !kept.has(r.name)).map((r) => r.name).sort()).toEqual([
      'idx_rra_receipt', 'idx_rra_txn', 'receipt_lookup_beat', 'receipt_lookup_seen', 'receipt_lookup_spend', 'receipt_review_applies', 'receipt_settle_rules', 'txn_email_lookups',
    ])
    expect(SQL).not.toMatch(/^\s*(ALTER|INSERT|UPDATE|DELETE|DROP)\b/m)
  })

  it('txn_email_lookups: accepts full rows and rejects each bad value', async () => {
    const d = await seeded()
    put(d, 'txn_email_lookups', lookup())
    put(d, 'txn_email_lookups', lookup({ txn_id: TXN2, state: 'found', next_at: null, tries: 10, strikes: 10, first_done_at: NOW, last_code: 'amount_only_2', listed: 3, ingested: 1, model_calls: 2, in_tokens: 2200, out_tokens: 1200 }))
    expect(count(d, 'txn_email_lookups')).toBe(2)
    const bad: Array<[string, Row]> = [
      ['state', { state: 'done' }], ['state case', { state: 'Pending' }],
      ['tries high', { tries: 11 }], ['tries negative', { tries: -1 }], ['strikes high', { strikes: 11 }],
      ['pending without next_at', { state: 'pending', next_at: null }],
      ['last_code empty', { last_code: '' }], ['last_code long', { last_code: 'a'.repeat(41) }], ['last_code upper', { last_code: 'Bad' }],
      ['last_code digit lead', { last_code: '1abc' }], ['last_code space', { last_code: 'no way' }],
      ['listed negative', { listed: -1 }], ['ingested negative', { ingested: -1 }],
      ['calls negative', { model_calls: -1 }], ['in negative', { in_tokens: -1 }], ['out negative', { out_tokens: -1 }],
      ['created null', { created_at: null }], ['updated null', { updated_at: null }],
      ['unknown txn', { txn_id: 'nobody' }], ['unknown connection', { connection_id: 'cffffffffffffffff' }],
    ]
    for (const [name, over] of bad) {
      expect(() => put(d, 'txn_email_lookups', lookup({ txn_id: 't' + '3'.padStart(31, '0'), ...over })), name).toThrow(/CHECK|NOT NULL|FOREIGN KEY/)
    }
    expect(() => put(d, 'txn_email_lookups', lookup())).toThrow(/UNIQUE|PRIMARY/)
    put(d, 'txn_email_lookups', lookup({ connection_id: CONN2 })) // one row per (txn, connection)
    expect(count(d, 'txn_email_lookups')).toBe(3)
  })

  it('receipt_lookup_spend: day, tier and counts are checked; the upsert accumulates; the count query reads per day and tier', async () => {
    const d = await seeded()
    const bad: Array<[string, Row]> = [
      ['day short', { day: '2026-12-5' }], ['day text', { day: 'yesterday!' }], ['day shape', { day: '2026/12/05' }],
      ['tier', { tier: 'other' }], ['rows negative', { rows_searched: -1 }], ['calls negative', { model_calls: -1 }],
      ['in negative', { in_tokens: -1 }], ['out negative', { out_tokens: -1 }], ['usd negative', { usd_micros: -1 }], ['updated null', { updated_at: null }],
    ]
    for (const [name, over] of bad) expect(() => put(d, 'receipt_lookup_spend', spend(over)), name).toThrow(/CHECK|NOT NULL/)
    const UPSERT = `INSERT INTO receipt_lookup_spend (day, connection_id, tier, rows_searched, model_calls, in_tokens, out_tokens, usd_micros, updated_at)
      VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?) ON CONFLICT(day, connection_id, tier) DO UPDATE SET rows_searched = rows_searched + 1,
      model_calls = model_calls + excluded.model_calls, in_tokens = in_tokens + excluded.in_tokens, out_tokens = out_tokens + excluded.out_tokens,
      usd_micros = usd_micros + excluded.usd_micros, updated_at = excluded.updated_at`
    const run = (day: string, c: string, tier: string, calls: number, tin: number, tout: number, usd: number): void => { d.prepare(UPSERT).run(day, c, tier, calls, tin, tout, usd, NOW) }
    run('2026-12-05', CONN, 'backlog', 2, 2200, 1200, 8200)
    run('2026-12-05', CONN, 'backlog', 1, 1100, 600, 4100)
    run('2026-12-05', CONN2, 'backlog', 3, 3300, 1800, 12300)
    run('2026-12-05', CONN, 'fresh', 1, 1100, 600, 4100)
    run('2026-12-06', CONN, 'fresh', 1, 1100, 600, 4100)
    expect(count(d, 'receipt_lookup_spend')).toBe(4)
    expect({ ...(d.prepare(`SELECT rows_searched, model_calls, usd_micros FROM receipt_lookup_spend WHERE day = '2026-12-05' AND connection_id = ? AND tier = 'backlog'`).get(CONN) as object) }).toEqual({ rows_searched: 2, model_calls: 3, usd_micros: 12300 })
    // the cap read: today's USD and one mailbox's calls
    expect({ ...(d.prepare(`SELECT coalesce(sum(usd_micros),0) AS usd, coalesce(sum(CASE WHEN connection_id = ?2 THEN model_calls END),0) AS calls FROM receipt_lookup_spend WHERE day = ?1`).get('2026-12-05', CONN) as object) }).toEqual({ usd: 28700, calls: 4 })
    // the one count query
    const q = (d.prepare(`SELECT day, tier, sum(model_calls) AS calls, sum(in_tokens) AS tin, sum(out_tokens) AS tout, round(sum(usd_micros)/1e6, 3) AS usd
      FROM receipt_lookup_spend WHERE day >= '2026-12-04' GROUP BY day, tier ORDER BY day, tier`).all() as object[]).map((r) => ({ ...r }))
    expect(q).toEqual([
      { day: '2026-12-05', tier: 'backlog', calls: 6, tin: 6600, tout: 3600, usd: 0.025 },
      { day: '2026-12-05', tier: 'fresh', calls: 1, tin: 1100, tout: 600, usd: 0.004 },
      { day: '2026-12-06', tier: 'fresh', calls: 1, tin: 1100, tout: 600, usd: 0.004 },
    ])
  })

  it('receipt_review_applies: values are checked and each match is stashed once', async () => {
    const d = await seeded()
    put(d, 'receipt_review_applies', stash({ prev_category_id: 'dining', prev_category_source: 'auto', prev_rule_id: RULE, prev_confidence: 55, prev_review_reason: 'low_confidence', undone_at: NOW, undone_by: 'user-a@example.com' }))
    expect(count(d, 'receipt_review_applies')).toBe(1)
    expect(() => put(d, 'receipt_review_applies', stash())).toThrow(/UNIQUE|PRIMARY/)
    const bad: Array<[string, Row]> = [
      ['source', { prev_category_source: 'manual' }], ['basis', { category_basis: 'items' }],
      ['confidence high', { prev_confidence: 101 }], ['confidence low', { prev_confidence: -1 }],
      ['undone_at alone', { undone_at: NOW }], ['undone_by alone', { undone_by: 'user-a@example.com' }],
      ['new category null', { new_category_id: null }], ['stamp null', { applied_stamp: null }], ['applied_at null', { applied_at: null }],
      ['unknown match', { match_id: 99 }], ['unknown txn', { txn_id: 'nobody' }], ['unknown receipt', { receipt_id: 'rnobody' }],
    ]
    for (const [name, over] of bad) {
      const e = await seeded()
      expect(() => put(e, 'receipt_review_applies', stash(over)), name).toThrow(/CHECK|NOT NULL|FOREIGN KEY/)
    }
    for (const b of ['seller_rule', 'seller_history', 'receipt_hint', 'broad', 'kept']) {
      const e = await seeded()
      put(e, 'receipt_review_applies', stash({ category_basis: b }))
      expect(count(e, 'receipt_review_applies')).toBe(1)
    }
    // no FK on the previous category or rule: undo re-checks them
    const e = await seeded()
    put(e, 'receipt_review_applies', stash({ prev_category_id: 'gone-category', prev_rule_id: 'gone-rule', new_category_id: 'gone-too' }))
    expect(count(e, 'receipt_review_applies')).toBe(1)
  })

  it('receipt_settle_rules and receipt_lookup_beat: FK to merchant_rules; the beat is one row', async () => {
    const d = await seeded()
    expect(() => put(d, 'receipt_settle_rules', { rule_id: RULE, added_at: NOW, added_by: 'user-a@example.com' })).toThrow(/FOREIGN KEY/)
    put(d, 'merchant_rules', { id: RULE, merchant_key: 'testshop', review: 1, review_reason: 'rule', source: 'edit', created_at: NOW, created_by: 'test' })
    put(d, 'receipt_settle_rules', { rule_id: RULE, added_at: NOW, added_by: 'user-a@example.com' })
    expect(() => put(d, 'receipt_settle_rules', { rule_id: RULE, added_at: NOW, added_by: 'x' })).toThrow(/UNIQUE|PRIMARY/)
    d.exec(`DELETE FROM merchant_rules WHERE id = '${RULE}'`)
    expect(count(d, 'receipt_settle_rules')).toBe(0)
    put(d, 'receipt_lookup_beat', { id: 1, beat_at: NOW })
    expect(() => put(d, 'receipt_lookup_beat', { id: 2, beat_at: NOW })).toThrow(/CHECK/)
    expect(() => put(d, 'receipt_lookup_beat', { id: 1, beat_at: NOW })).toThrow(/UNIQUE|PRIMARY/)
    d.exec(`UPDATE receipt_lookup_beat SET beat_at = '2026-12-05T10:05:00.000Z' WHERE id = 1`)
    expect(count(d, 'receipt_lookup_beat')).toBe(1)
  })

  it('receipt_lookup_seen claim: insert-or-ignore wins once per (connection, id), the id is checked, the cascade drops it', async () => {
    const d = await seeded()
    const CLAIM = `INSERT OR IGNORE INTO receipt_lookup_seen (connection_id, gmail_msg_id, seen_at) VALUES (?, ?, ?)`
    const claim = (c: string, id: string): number => Number((d.prepare(CLAIM).run(c, id, NOW) as { changes: number | bigint }).changes)
    expect(claim(CONN, '18c3f2a9b7d4e601')).toBe(1)
    expect(claim(CONN, '18c3f2a9b7d4e601')).toBe(0)
    expect(claim(CONN2, '18c3f2a9b7d4e601')).toBe(1) // another mailbox may hold the same id
    expect(count(d, 'receipt_lookup_seen')).toBe(2)
    // OR IGNORE also swallows a CHECK failure: a malformed id claims nothing (changes 0, no row), so the caller treats it as seen (fail closed)
    for (const id of ['XYZ', 'abcdef0', 'a'.repeat(33), '18C3F2A9B7D4E601', '18c3f2a9b7d4e60g', '']) {
      expect(claim(CONN, id), `bad id ${id}`).toBe(0)
    }
    expect(count(d, 'receipt_lookup_seen')).toBe(2)
    expect(() => d.prepare(`INSERT INTO receipt_lookup_seen (connection_id, gmail_msg_id, seen_at) VALUES (?, ?, ?)`).run(CONN, 'XYZ', NOW)).toThrow(/CHECK/)
    expect(claim(CONN, 'a'.repeat(32))).toBe(1) // the 32-char edge
    expect(claim(CONN, 'a'.repeat(8))).toBe(1) // the 8-char edge
    expect(() => claim('cffffffffffffffff', '18c3f2a9b7d4e601')).toThrow(/FOREIGN KEY/)
    d.exec(`DELETE FROM email_connections WHERE id = '${CONN2}'`)
    expect(count(d, 'receipt_lookup_seen')).toBe(3)
    d.exec(`DELETE FROM email_connections WHERE id = '${CONN}'`)
    expect(count(d, 'receipt_lookup_seen')).toBe(0)
  })

  it('cascades: a deleted transaction, connection, receipt or match drops its state; the spend history stays', async () => {
    const fill = async (): Promise<DatabaseSync> => {
      const d = await seeded()
      put(d, 'txn_email_lookups', lookup())
      put(d, 'txn_email_lookups', lookup({ connection_id: CONN2 }))
      put(d, 'receipt_review_applies', stash())
      put(d, 'receipt_lookup_spend', spend())
      return d
    }
    let d = await fill()
    d.exec(`DELETE FROM transactions WHERE id = '${TXN}'`)
    expect([count(d, 'txn_email_lookups'), count(d, 'receipt_review_applies'), count(d, 'receipt_lookup_spend')]).toEqual([0, 0, 1])

    d = await fill()
    d.exec(`DELETE FROM email_connections WHERE id = '${CONN2}'`)
    expect(count(d, 'txn_email_lookups')).toBe(1)
    d.exec(`DELETE FROM email_connections WHERE id = '${CONN}'`) // cascades its receipts, matches, stash and lookup
    expect([count(d, 'txn_email_lookups'), count(d, 'receipt_review_applies'), count(d, 'receipt_lookup_spend')]).toEqual([0, 0, 1])

    d = await fill()
    d.exec(`DELETE FROM receipts WHERE id = '${RCPT}'`)
    expect([count(d, 'receipt_review_applies'), count(d, 'txn_email_lookups')]).toEqual([0, 2])

    d = await fill()
    d.exec(`DELETE FROM receipt_matches WHERE id = 7`)
    expect(count(d, 'receipt_review_applies')).toBe(0)
  })

  it('reads the foreign-key children and the lookup state through an index, with no table scan', async () => {
    const d = await seeded()
    const plan = (sql: string, ...p: P[]): string => (d.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...p) as Array<{ detail: string }>).map((r) => r.detail).join(' | ')
    const byReceipt = plan('SELECT 1 FROM receipt_review_applies WHERE receipt_id = ?', RCPT)
    expect(byReceipt).toContain('idx_rra_receipt')
    expect(plan('SELECT 1 FROM receipt_review_applies WHERE txn_id = ?', TXN)).toContain('idx_rra_txn')
    expect(plan('SELECT state FROM txn_email_lookups WHERE txn_id = ?', TXN)).toContain('PRIMARY KEY')
    expect(plan(`SELECT 1 FROM receipt_lookup_spend WHERE day = ?`, '2026-12-05')).toContain('PRIMARY KEY')
    expect(byReceipt).not.toMatch(/SCAN receipt_review_applies/)
  })

  it('the dedupe and retry statements seek receipt_lookup_seen by its primary key, with no table scan', async () => {
    const d = await seeded()
    const plan = (sql: string, ...p: P[]): string => (d.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...p) as Array<{ detail: string }>).map((r) => r.detail).join(' | ')
    const known = plan(KNOWN_IDS_SQL, CONN, '["18c3f2a9b7d4e601"]')
    expect(known).toMatch(/SEARCH receipt_lookup_seen USING (COVERING )?(INDEX|PRIMARY KEY)/)
    expect(known).not.toMatch(/SCAN receipt_lookup_seen/)
    const retry = plan(RETRY_SQL, CONN, 10)
    expect(retry).toMatch(/SEARCH s USING (COVERING )?(INDEX|PRIMARY KEY)|SEARCH receipt_lookup_seen USING (COVERING )?(INDEX|PRIMARY KEY)/)
    expect(retry).not.toMatch(/SCAN (s|receipt_lookup_seen)\b/)
  })

  it('rolls back with its own block, leaving the pre-0013 schema, and the file does not re-apply', () => {
    const d = through12()
    const base = master(d)
    d.exec(SQL)
    expect(master(d)).not.toEqual(base)
    expect(() => d.exec(SQL)).toThrow(/already exists/)
    const m = /-- ROLLBACK-SQL-BEGIN\n([\s\S]*?)-- ROLLBACK-SQL-END/.exec(SQL)
    expect(m).not.toBeNull()
    const stmts = m![1].split('\n').filter((l) => l.trim() !== '').map((l) => l.replace(/^--\s+/, ''))
    expect(stmts.map((l) => l.split(' ')[0])).toEqual(['DROP', 'DROP', 'DROP', 'DROP', 'DROP', 'DROP', 'DELETE'])
    expect(stmts.at(-1)).toContain(`DELETE FROM d1_migrations WHERE name = '${FILE}'`)
    d.exec(`CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)`)
    d.exec(`INSERT INTO d1_migrations (name) VALUES ('${FILE}')`)
    d.exec(stmts.join('\n'))
    expect(count(d, 'd1_migrations')).toBe(0)
    expect(master(d)).toEqual(base)
    d.exec(SQL) // and it applies again after a rollback
    expect(count(d, 'txn_email_lookups')).toBe(0)
    expect(stmts[0]).toContain('receipt_lookup_seen')
    expect(master(d).some((r) => r.name === 'receipt_lookup_seen')).toBe(true)
  })
})
