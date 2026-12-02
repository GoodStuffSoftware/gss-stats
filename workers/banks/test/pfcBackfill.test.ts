// Stage 2b: the one-time Plaid category backfill (workers/banks/src/pfcBackfill.ts). Plaid is a stub (/transactions/get only; any other
// URL throws), D1 is the fake over the real migrations, every id, merchant and amount is made up. No Plaid or production call anywhere.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { handleScheduled } from '../src/index'
import { createPlaidClient } from '../src/plaid'
import {
  DONE_SQL, FILL_SQL, PFC_BATCH, PFC_MAX_PAGES, PFC_MAX_QUERIES, PFC_MAX_WRITES, PFC_PAGE_SIZE, PFC_PICK_LIMIT, PFC_RETRY_MS, PICK_SQL, ROWS_SQL, STAMP_SQL,
  pfcBackfillTick, pfcDailyRowsRead,
} from '../src/pfcBackfill'
import { RECAT_MAX_QUERIES } from '../src/recategorize'
import { OTHER_TICK_QUERIES } from '../src/sync'
import { sealToken, type Keys } from '../src/store'
import type { Env } from '../src/env'

const secret = (v: string) => ({ get: async () => v })
const GET = 'https://sandbox.plaid.com/transactions/get'
const ACCESS = 'access-sandbox-test-token'
const KEY = btoa('0123456789abcdef0123456789abcdef')
const KEYS: Keys = { current: KEY, old: null }
const OWNER = 'owner@example.com'
const ITEM = 'i00000000000000a1'
const ITEM2 = 'i00000000000000a2'
const ITEM_PROD = 'i00000000000000a3'
const BA = 'b00000000000000a1'
const BA2 = 'b00000000000000a2'
const BA_PROD = 'b00000000000000a3'
const OLD = '2026-11-20T10:00:00.000Z'

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
const pfcOf = (primary: string, detailed: string, confidence: string, version = 'v2') => ({ personal_finance_category: { primary, detailed, confidence_level: confidence, version } })
const GROCERIES = pfcOf('FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'HIGH')
const DINING = pfcOf('FOOD_AND_DRINK', 'FOOD_AND_DRINK_RESTAURANT', 'VERY_HIGH')
const GAS = pfcOf('TRANSPORTATION', 'TRANSPORTATION_GAS', 'MEDIUM')

let db: FakeBudgetDb
let now: Date
let seq = 0
let plaidCalls: Array<Record<string, any>>
let answers: Array<() => Response>

const env = (over: Partial<Env> = {}): Env => ({
  BUDGET_DB: db.d1, PLAID_CLIENT_ID: secret('client-id-sandbox-test'), PLAID_SECRET: secret('secret-value-sandbox-test'),
  BANKS_TOKEN_KEY: secret(KEY), PLAID_ENV: 'sandbox', ...over,
})
const stubFetch = ((url: string | URL | Request, init?: RequestInit) => {
  if (String(url) !== GET) throw new Error(`unexpected fetch ${String(url)}`)
  plaidCalls.push(JSON.parse(String(init?.body)))
  const next = answers.shift()
  if (!next) throw new Error('no answer queued')
  return Promise.resolve(next())
}) as typeof fetch
const client = () => createPlaidClient({ env: env(), fetch: stubFetch, now: () => now })

const run = (sql: string, ...v: unknown[]) => void (db.sqlite.prepare(sql) as any).run(...v)
const one = <T = Record<string, any>>(sql: string, ...v: unknown[]) => db.get<T>(sql, ...v)
const stored = (plaidId: string) => one('SELECT pfc_primary, pfc_detailed, pfc_confidence, pfc_version FROM bank_txns WHERE plaid_txn_id = ?', plaidId)
const NONE = { pfc_primary: null, pfc_detailed: null, pfc_confidence: null, pfc_version: null }
const triedAt = (item: string) => one<{ d: string | null }>('SELECT pfc_backfill_tried_at AS d FROM bank_items WHERE id = ?', item)!.d
const later = (ms = PFC_RETRY_MS): void => { now = new Date(now.getTime() + ms) }
const doneAt = (item: string) => one<{ d: string | null }>('SELECT pfc_backfilled_at AS d FROM bank_items WHERE id = ?', item)!.d
const count = (table: string) => one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n
const reads = (sql: string, since = 0) => db.statements.slice(since).filter((s) => s === sql).length

async function seedItem(id: string, bankAccount: string, environment = 'sandbox', status = 'active', plaidItem = `item-${id}`): Promise<void> {
  const enc = await sealToken(ACCESS, id, KEYS)
  run(
    `INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, sync_cursor, initial_done,
       consent_version, consented_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'cur-0', 1, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    id, OWNER, environment, plaidItem, status, enc.token_ct, enc.token_iv, enc.key_id,
  )
  run(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, account_id, sync, sync_from, created_at, updated_at)
       VALUES (?, ?, ?, 'Everyday Checking', 'depository', NULL, 'off', NULL, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`, bankAccount, id, `acc-${bankAccount}`)
}

/** A synced row as 0.92 left it: a Budget transaction plus its mapping, with no Plaid category. */
function seedRow(bankAccount: string, plaidId: string, date = '2026-11-20', over: { pfc?: [string, string, string, string]; category?: string | null; source?: string; accountId?: string } = {}): string {
  const id = String(++seq).padStart(32, '0')
  const category = over.category === undefined ? null : over.category
  run(
    `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
       category_source, confidence, needs_review, review_reason, updated_at, updated_by) VALUES (?, 'chk', 'imp-bank', ?, ?, ?, '', '', 'spend', 'auto', ?, ?, 0, ?, ?, ?, 'sync:plaid')`,
    id, date, -(1000 + seq), `Zebra Widgets ${seq}`, category, over.source ?? 'none', category === null ? 1 : 0, category === null ? 'low_confidence' : null, OLD)
  const p = over.pfc ?? [null, null, null, null]
  run(`INSERT INTO bank_txns (plaid_txn_id, bank_account_id, txn_id, role, state, seen_at, updated_at, pfc_primary, pfc_detailed, pfc_confidence, pfc_version)
       VALUES (?, ?, ?, 'inserted', 'live', ?, ?, ?, ?, ?, ?)`, plaidId, bankAccount, id, OLD, OLD, ...p)
  return id
}
const txnRow = (id: string) => one('SELECT * FROM transactions WHERE id = ?', id)!

const getPage = (txns: Array<Record<string, unknown>>, total = txns.length) => () => json({ transactions: txns, total_transactions: total })
const ptxn = (id: string, extra: Record<string, unknown> = {}) => ({ transaction_id: id, account_id: 'acc-x', amount: 12.34, date: '2026-11-20', name: 'Zebra Widgets', ...extra })
const tick = (budget = { used: 0 }, e = env(), t = now) => pfcBackfillTick(db.d1, createPlaidClient({ env: e, fetch: stubFetch, now: () => t }), KEYS, e.PLAID_ENV ?? '', t, budget)

beforeEach(async () => {
  seq = 0
  plaidCalls = []
  answers = []
  db = await createBudgetDb({ seed: false })
  now = new Date('2026-11-27T12:30:00Z')
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  run(`INSERT INTO accounts (id, label, kind) VALUES ('chk', 'Everyday Checking', 'checking')`)
  run(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-bank', 'Bank', '2026-11-05T00:00:00Z', 'seed@example.com', 1)`)
  await seedItem(ITEM, BA)
})
afterEach(() => vi.restoreAllMocks())

describe('what it fills', () => {
  it('fills only rows whose category is still NULL, leaves a stored one, ignores ids it does not have, and never touches the Budget row', async () => {
    const a = seedRow(BA, 'plaid-a')
    const b = seedRow(BA, 'plaid-b')
    const c = seedRow(BA, 'plaid-c', '2026-11-20', { pfc: ['TRANSPORTATION', 'TRANSPORTATION_GAS', 'MEDIUM', 'v1'] })
    const d = seedRow(BA, 'plaid-d') // Plaid sends no category for this one
    const before = [a, b, c, d].map(txnRow)
    const txnsBefore = count('transactions')
    answers.push(getPage([ptxn('plaid-a', GROCERIES), ptxn('plaid-b', DINING), ptxn('plaid-c', GROCERIES), ptxn('plaid-d'), ptxn('plaid-unknown', GROCERIES)]))
    const n = await tick()
    expect(n).toBe(2)
    expect(stored('plaid-a')).toEqual({ pfc_primary: 'FOOD_AND_DRINK', pfc_detailed: 'FOOD_AND_DRINK_GROCERIES', pfc_confidence: 'HIGH', pfc_version: 'v2' })
    expect(stored('plaid-b')).toMatchObject({ pfc_detailed: 'FOOD_AND_DRINK_RESTAURANT', pfc_confidence: 'VERY_HIGH' })
    expect(stored('plaid-c')).toEqual({ pfc_primary: 'TRANSPORTATION', pfc_detailed: 'TRANSPORTATION_GAS', pfc_confidence: 'MEDIUM', pfc_version: 'v1' }) // kept
    expect(stored('plaid-d')).toEqual(NONE)
    expect(one('SELECT 1 AS x FROM bank_txns WHERE plaid_txn_id = ?', 'plaid-unknown')).toBeUndefined() // never inserts
    expect(count('transactions')).toBe(txnsBefore)
    expect(count('bank_txns')).toBe(4)
    expect([a, b, c, d].map(txnRow)).toEqual(before) // category_*, updated_at, everything on the Budget row unchanged
    expect(doneAt(ITEM)).toBe(now.toISOString())
  })

  it('writes with a statement that checks the row still has no category (a sync that stored one meanwhile wins)', async () => {
    seedRow(BA, 'plaid-a')
    answers.push(() => {
      // the sync stores a category between the read and the write
      run(`UPDATE bank_txns SET pfc_primary = 'INCOME', pfc_detailed = 'INCOME_WAGES', pfc_confidence = 'HIGH', pfc_version = 'v2' WHERE plaid_txn_id = 'plaid-a'`)
      return getPage([ptxn('plaid-a', GROCERIES)])()
    })
    await tick()
    expect(stored('plaid-a')).toMatchObject({ pfc_detailed: 'INCOME_WAGES' })
    expect(FILL_SQL).toMatch(/pfc_primary IS NULL AND pfc_detailed IS NULL AND pfc_confidence IS NULL AND pfc_version IS NULL/)
  })

  it('asks Plaid read-only: /transactions/get with count 500, offset 0 and a date range that covers the stored rows', async () => {
    seedRow(BA, 'plaid-a', '2026-10-03')
    seedRow(BA, 'plaid-b', '2026-11-20')
    answers.push(getPage([ptxn('plaid-a', GROCERIES)]))
    await tick()
    expect(plaidCalls).toHaveLength(1)
    expect(plaidCalls[0]).toMatchObject({ access_token: ACCESS, start_date: '2026-09-26', end_date: '2026-11-27', options: { count: 500, offset: 0 } })
    expect(db.statements.some((s) => /^\s*(INSERT|DELETE|REPLACE)/i.test(s))).toBe(false)
  })

  it('an Item with nothing to fill is marked done with no Plaid call', async () => {
    seedRow(BA, 'plaid-a', '2026-11-20', { pfc: ['FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', 'HIGH', 'v2'] })
    expect(await tick()).toBe(0)
    expect(plaidCalls).toHaveLength(0)
    expect(doneAt(ITEM)).toBe(now.toISOString())
  })

  it('a done Item is never backfilled again', async () => {
    seedRow(BA, 'plaid-a')
    answers.push(getPage([ptxn('plaid-a', GROCERIES)]))
    await tick()
    seedRow(BA, 'plaid-late') // a row without a category after the marker: not this one-time job's business
    expect(await tick()).toBe(0)
    expect(plaidCalls).toHaveLength(1)
    expect(stored('plaid-late')).toEqual(NONE)
  })
})

describe('paging', () => {
  it('pages past 500 with offset and stops at total_transactions', async () => {
    const ids = Array.from({ length: 1100 }, (_, i) => `plaid-${i}`)
    for (const id of ids) seedRow(BA, id)
    const mk = (from: number, to: number) => ids.slice(from, to).map((id) => ptxn(id, GROCERIES))
    answers.push(getPage(mk(0, 500), 1100), getPage(mk(500, 1000), 1100), getPage(mk(1000, 1100), 1100))
    expect(await tick()).toBe(1100)
    expect(plaidCalls.map((c) => c.options.offset)).toEqual([0, 500, 1000])
    expect(one<{ n: number }>(`SELECT COUNT(*) AS n FROM bank_txns WHERE pfc_detailed IS NOT NULL`)!.n).toBe(1100)
    expect(doneAt(ITEM)).not.toBeNull()
  })

  it('an empty page ends the loop even if total_transactions says more', async () => {
    seedRow(BA, 'plaid-a')
    answers.push(getPage([ptxn('plaid-a', GROCERIES)], 9999), getPage([], 9999))
    await tick()
    expect(plaidCalls).toHaveLength(2)
    expect(doneAt(ITEM)).not.toBeNull()
  })

  it('stops at PFC_MAX_PAGES: what it read is written, the Item is NOT marked, and the next tick continues from the remaining NULL rows', async () => {
    for (let i = 0; i < 3; i++) seedRow(BA, `plaid-${i}`)
    const filler = (p: number) => Array.from({ length: PFC_PAGE_SIZE }, (_, i) => ptxn(`other-${p}-${i}`))
    for (let p = 0; p < PFC_MAX_PAGES; p++) answers.push(getPage(p === 0 ? [ptxn('plaid-0', GROCERIES), ...filler(p).slice(1)] : filler(p), 1_000_000))
    expect(await tick()).toBe(1)
    expect(plaidCalls).toHaveLength(PFC_MAX_PAGES)
    expect(doneAt(ITEM)).toBeNull()
    expect(stored('plaid-0')).not.toEqual(NONE)
    answers.push(getPage([ptxn('plaid-1', GROCERIES), ptxn('plaid-2', DINING)]))
    expect(await tick()).toBe(2)
    expect(doneAt(ITEM)).not.toBeNull()
  })

  it('the write cap leaves the rest for the next tick', async () => {
    const n = PFC_MAX_WRITES + 5
    for (let i = 0; i < n; i++) seedRow(BA, `plaid-${i}`)
    const all = Array.from({ length: n }, (_, i) => ptxn(`plaid-${i}`, GROCERIES))
    for (let o = 0; o < n; o += PFC_PAGE_SIZE) answers.push(getPage(all.slice(o, o + PFC_PAGE_SIZE), n))
    const budget = { used: 0 }
    expect(await tick(budget)).toBe(PFC_MAX_WRITES)
    expect(doneAt(ITEM)).toBeNull()
    expect(budget.used).toBeLessThanOrEqual(PFC_MAX_QUERIES)
    // the next tick: the 5 left (the others now have a category, so they are not read again)
    answers.length = 0
    answers.push(getPage(all, n))
    expect(await tick()).toBe(5)
    expect(doneAt(ITEM)).not.toBeNull()
  })
})

describe('failure', () => {
  const failures: Array<[string, () => Response]> = [
    ['ITEM_LOGIN_REQUIRED', () => json({ error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'secret detail' }, 400)],
    ['rate limit', () => json({ error_type: 'RATE_LIMIT_EXCEEDED', error_code: 'TRANSACTIONS_LIMIT', error_message: 'x' }, 429)],
    ['PRODUCT_NOT_READY', () => json({ error_type: 'ITEM_ERROR', error_code: 'PRODUCT_NOT_READY', error_message: 'x' }, 400)],
    ['a non-JSON answer', () => new Response('<html>', { status: 502 })],
    ['a malformed answer', () => json({ nothing: true })],
  ]
  it.each(failures)('%s: nothing is written or marked, the Item stays NULL, and it is retried after the backoff', async (_n, bad) => {
    seedRow(BA, 'plaid-a')
    answers.push(bad)
    expect(await tick()).toBe(0)
    expect(doneAt(ITEM)).toBeNull()
    expect(stored('plaid-a')).toEqual(NONE)
    expect(one<{ status: string; last_error: string | null }>('SELECT status, last_error FROM bank_items WHERE id = ?', ITEM)).toEqual({ status: 'active', last_error: null })
    expect(triedAt(ITEM)).toBe(now.toISOString())
    later()
    answers.push(getPage([ptxn('plaid-a', GROCERIES)]))
    expect(await tick()).toBe(1)
    expect(doneAt(ITEM)).not.toBeNull()
  })

  it('a failure in the second page writes nothing from the first and does not mark', async () => {
    for (let i = 0; i < 600; i++) seedRow(BA, `plaid-${i}`)
    answers.push(getPage(Array.from({ length: 500 }, (_, i) => ptxn(`plaid-${i}`, GROCERIES)), 600), () => json({ error_type: 'API_ERROR', error_code: 'INTERNAL_SERVER_ERROR' }, 500))
    expect(await tick()).toBe(0)
    expect(doneAt(ITEM)).toBeNull()
    expect(one<{ n: number }>(`SELECT COUNT(*) AS n FROM bank_txns WHERE pfc_detailed IS NOT NULL`)!.n).toBe(0)
  })

  it('a failing Item does not stop the next one in the same tick; one Item is backfilled per tick', async () => {
    await seedItem(ITEM2, BA2)
    seedRow(BA, 'plaid-a')
    seedRow(BA2, 'plaid-b')
    answers.push(failures[0][1], getPage([ptxn('plaid-b', DINING)]))
    expect(await tick()).toBe(1)
    expect(doneAt(ITEM)).toBeNull()
    expect(doneAt(ITEM2)).not.toBeNull()
    later() // the failed Item is in its backoff until then
    answers.push(getPage([ptxn('plaid-a', GROCERIES)]))
    expect(await tick()).toBe(1)
    expect(doneAt(ITEM)).not.toBeNull()
  })

  it('two healthy Items take two ticks (at most one per tick)', async () => {
    await seedItem(ITEM2, BA2)
    seedRow(BA, 'plaid-a')
    seedRow(BA2, 'plaid-b')
    answers.push(getPage([ptxn('plaid-a', GROCERIES)]), getPage([ptxn('plaid-b', DINING)]))
    await tick()
    expect([doneAt(ITEM), doneAt(ITEM2)].filter((x) => x !== null)).toHaveLength(1)
    expect(plaidCalls).toHaveLength(1)
    await tick()
    expect([doneAt(ITEM), doneAt(ITEM2)].filter((x) => x !== null)).toHaveLength(2)
  })

  it('logs counts and fixed codes only: no id, token, amount, name or Plaid message', async () => {
    seedRow(BA, 'plaid-a')
    answers.push(failures[0][1])
    await tick()
    later()
    answers.push(getPage([ptxn('plaid-a', GROCERIES)]))
    await tick()
    const lines = (console.log as any).mock.calls.map((c: unknown[]) => String(c[0])).join('\n')
    expect(lines).toContain('pfc_backfill_failed')
    expect(lines).toContain('ITEM_LOGIN_REQUIRED')
    for (const bad of ['plaid-a', ACCESS, 'secret detail', 'Zebra', OWNER, 'client-id', 'secret-value']) expect(lines).not.toContain(bad)
  })
})

describe('backoff and paging shifts', () => {
  it('a failed Item is stamped and not read again on the next tick; after PFC_RETRY_MS it is tried once more', async () => {
    seedRow(BA, 'plaid-a')
    answers.push(() => json({ error_type: 'API_ERROR', error_code: 'INTERNAL_SERVER_ERROR' }, 500))
    await tick()
    expect(triedAt(ITEM)).toBe(now.toISOString())
    later(10 * 60_000) // the next cron tick
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await tick(budget)).toBe(0)
    expect(db.statements.slice(before)).toEqual([PICK_SQL]) // one cheap read, no rows read, no Plaid call
    expect(budget.used).toBe(1)
    expect(plaidCalls).toHaveLength(1)
    later(PFC_RETRY_MS - 10 * 60_000)
    answers.push(getPage([ptxn('plaid-a', GROCERIES)]))
    expect(await tick()).toBe(1)
    expect(plaidCalls).toHaveLength(2)
  })

  it('a failed Item is stamped (once) and the next Item is backfilled on the same tick; only the failed one is in backoff', async () => {
    await seedItem(ITEM2, BA2)
    seedRow(BA, 'plaid-a')
    seedRow(BA2, 'plaid-b')
    answers.push(() => json({ error_type: 'API_ERROR', error_code: 'INTERNAL_SERVER_ERROR' }, 500), getPage([ptxn('plaid-b', DINING)]))
    expect(await tick()).toBe(1)
    expect(triedAt(ITEM)).not.toBeNull()
    expect(triedAt(ITEM2)).toBeNull()
    expect(db.statements.filter((x) => x === STAMP_SQL)).toHaveLength(1)
  })

  it('a run that reads every page and fills nothing without finishing is stamped; one that wrote rows and hit a cap is not', async () => {
    seedRow(BA, 'plaid-0')
    const filler = (p: number) => Array.from({ length: PFC_PAGE_SIZE }, (_, i) => ptxn(`other-${p}-${i}`))
    for (let p = 0; p < PFC_MAX_PAGES; p++) answers.push(getPage(filler(p), 1_000_000))
    expect(await tick()).toBe(0)
    expect(doneAt(ITEM)).toBeNull()
    expect(triedAt(ITEM)).toBe(now.toISOString())
  })

  it('a total that changes between pages (a transaction came or went mid-paging) keeps what was read, does NOT mark the Item done, and the retry reads only the rows still without a category', async () => {
    const ids = Array.from({ length: 600 }, (_, i) => `plaid-${i}`)
    for (const id of ids) seedRow(BA, id)
    const mk = (from: number, to: number) => ids.slice(from, to).map((id) => ptxn(id, GROCERIES))
    // page 2 reports one transaction fewer than page 1 did: every row after it shifted up, plaid-599 was never seen
    answers.push(getPage(mk(0, 500), 600), getPage(mk(500, 599), 599))
    expect(await tick()).toBe(599)
    expect(plaidCalls.map((c) => c.options.offset)).toEqual([0, 500])
    expect(doneAt(ITEM)).toBeNull()
    expect(triedAt(ITEM)).toBe(now.toISOString())
    expect(stored('plaid-599')).toEqual(NONE)
    // within the backoff: nothing; after it: only the one row left is read, and now the paging is stable
    expect(await tick()).toBe(0)
    expect(plaidCalls).toHaveLength(2)
    later()
    answers.push(getPage([ptxn('plaid-599', DINING)], 1))
    expect(await tick()).toBe(1)
    expect(plaidCalls).toHaveLength(3)
    expect(doneAt(ITEM)).not.toBeNull()
  })

  it('a steady total is marked done as before (the check only fires on a change)', async () => {
    for (let i = 0; i < 600; i++) seedRow(BA, `plaid-${i}`)
    const all = Array.from({ length: 600 }, (_, i) => ptxn(`plaid-${i}`, GROCERIES))
    answers.push(getPage(all.slice(0, 500), 600), getPage(all.slice(500), 600))
    expect(await tick()).toBe(600)
    expect(doneAt(ITEM)).not.toBeNull()
    expect(triedAt(ITEM)).toBeNull()
  })

  it('bound: an Item that stays active and fails on every try reads under 1% of the 5,000,000 daily rows (50,000), over a whole day of 10-minute ticks', async () => {
    const N = 2000
    for (let i = 0; i < N; i++) seedRow(BA, `plaid-${i}`)
    const attempts = Math.ceil(86_400_000 / PFC_RETRY_MS)
    expect(attempts).toBe(4)
    expect(attempts * (2 * N + 20)).toBe(pfcDailyRowsRead(N))
    expect(pfcDailyRowsRead(N)).toBe(16_080)
    expect(pfcDailyRowsRead(N)).toBeLessThan(50_000)
    expect(pfcDailyRowsRead(N) * PFC_PICK_LIMIT).toBeLessThan(50_000) // even three such Items
    for (let i = 0; i < 144; i++) answers.push(() => json({ error_type: 'API_ERROR', error_code: 'INTERNAL_SERVER_ERROR' }, 500))
    const before = db.statements.length
    for (let t = 0; t < 144; t++) { await tick(); later(10 * 60_000) }
    expect(reads(ROWS_SQL, before)).toBe(attempts) // the only statement that reads the Item's rows
    expect(plaidCalls).toHaveLength(attempts)
    expect(reads(PICK_SQL, before)).toBe(144)
  })

  it('the backfill stops starting Items once the tick has no room left, also between Items of one tick', async () => {
    await seedItem(ITEM2, BA2)
    seedRow(BA, 'plaid-a')
    seedRow(BA2, 'plaid-b')
    // room for one Item only (the gate is 1000 minus the reserve for the pass, reconnect check and liabilities)
    const budget = { used: 1000 - OTHER_TICK_QUERIES - PFC_MAX_QUERIES - 2 }
    answers.push(() => json({ error_type: 'API_ERROR', error_code: 'INTERNAL_SERVER_ERROR' }, 500))
    expect(await tick(budget)).toBe(0)
    expect(plaidCalls).toHaveLength(1) // the second Item was not started
    expect(doneAt(ITEM2)).toBeNull()
  })
})

describe('which Items', () => {
  it('only this PLAID_ENV: an Item of the other environment is neither read nor marked', async () => {
    run(`UPDATE bank_items SET pfc_backfilled_at = '2026-11-26T00:00:00Z' WHERE id = ?`, ITEM)
    await seedItem(ITEM_PROD, BA_PROD, 'production')
    seedRow(BA_PROD, 'plaid-prod')
    expect(await tick()).toBe(0)
    expect(plaidCalls).toHaveLength(0)
    expect(doneAt(ITEM_PROD)).toBeNull()
    expect(stored('plaid-prod')).toEqual(NONE)
    // and the production Worker never touches the sandbox Item's rows
    run(`UPDATE bank_items SET pfc_backfilled_at = NULL WHERE id = ?`, ITEM)
    seedRow(BA, 'plaid-sbx')
    const e = env({ PLAID_ENV: 'production' })
    const calls: string[] = []
    const prodFetch = ((url: string | URL | Request) => { calls.push(String(url)); return Promise.resolve(getPage([ptxn('plaid-prod', GROCERIES)])()) }) as typeof fetch
    await pfcBackfillTick(db.d1, createPlaidClient({ env: e, fetch: prodFetch, now: () => now }), KEYS, 'production', now, { used: 0 })
    expect(calls.every((u) => u.startsWith('https://production.plaid.com'))).toBe(true)
    expect(stored('plaid-sbx')).toEqual(NONE)
    expect(doneAt(ITEM)).toBeNull()
    expect(doneAt(ITEM_PROD)).not.toBeNull()
  })

  it('an Item that needs a reconnect is not tried', async () => {
    run(`UPDATE bank_items SET status = 'needs_reconnect' WHERE id = ?`, ITEM)
    seedRow(BA, 'plaid-a')
    expect(await tick()).toBe(0)
    expect(plaidCalls).toHaveLength(0)
    expect(doneAt(ITEM)).toBeNull()
  })
})

describe('D1 and subrequest budgets', () => {
  it('idle (every Item done): exactly one read, no Plaid call, budget +1', async () => {
    run(`UPDATE bank_items SET pfc_backfilled_at = '2026-11-26T00:00:00Z'`)
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await tick(budget)).toBe(0)
    expect(db.statements.slice(before)).toEqual([PICK_SQL])
    expect(budget.used).toBe(1)
    expect(plaidCalls).toHaveLength(0)
  })

  it('a handleScheduled tick with every Item done adds exactly that one read', async () => {
    run(`UPDATE bank_items SET status = 'needs_reconnect', pfc_backfilled_at = '2026-11-26T00:00:00Z', last_sync_at = ?, liabilities_at = ?`, now.toISOString(), now.toISOString())
    const before = db.statements.length
    await handleScheduled(env(), { fetch: stubFetch, now: () => now }, { waitUntil: () => undefined })
    expect(reads(PICK_SQL, before)).toBe(1)
    expect(db.statements.length - before).toBe(4) // the sync pick, the reconnect pick, the liabilities pick and this one
  })

  it('one Item in a normal size: the statements are the pick, the rows read, the fill updates and the done marker in one batch', async () => {
    for (let i = 0; i < 3; i++) seedRow(BA, `plaid-${i}`)
    answers.push(getPage([0, 1, 2].map((i) => ptxn(`plaid-${i}`, GROCERIES))))
    const before = db.statements.length
    const budget = { used: 0 }
    await tick(budget)
    const s = db.statements.slice(before)
    expect(s.filter((x) => x === PICK_SQL)).toHaveLength(1)
    expect(s.filter((x) => x === ROWS_SQL)).toHaveLength(1)
    expect(s.filter((x) => x === FILL_SQL)).toHaveLength(3)
    expect(s.filter((x) => x === DONE_SQL)).toHaveLength(1)
    expect(s[s.length - 1]).toBe(DONE_SQL)
    expect(s).toHaveLength(1 + 1 + 3 + 1)
    expect(budget.used).toBe(1 + 1 + 1 + 1 + 1) // pick, rows, reseal estimate, one page, one batch
  })

  it('the worst case is a constant that fits the tick with room: PFC_MAX_QUERIES with the pass and the other halves stays under 1,000', () => {
    expect(PFC_MAX_QUERIES).toBe(1 + 1 + PFC_MAX_PAGES + Math.ceil((PFC_MAX_WRITES + 1) / PFC_BATCH) + 1) // 2,000 fills + the done statement = 2,001 = 21 batches
    expect(600 + PFC_MAX_QUERIES + RECAT_MAX_QUERIES + OTHER_TICK_QUERIES).toBeLessThan(1000)
    expect(PFC_MAX_PAGES).toBeLessThanOrEqual(30) // Plaid: 30 /transactions/get per minute per Item
  })

  it('a full-size run (every page, every write) never costs more than PFC_MAX_QUERIES', async () => {
    const n = PFC_MAX_WRITES
    for (let i = 0; i < n; i++) seedRow(BA, `plaid-${i}`)
    const all = Array.from({ length: n }, (_, i) => ptxn(`plaid-${i}`, GROCERIES))
    for (let o = 0; o < n; o += PFC_PAGE_SIZE) answers.push(getPage(all.slice(o, o + PFC_PAGE_SIZE), n))
    const before = db.statements.length
    const budget = { used: 0 }
    expect(await tick(budget)).toBe(n)
    const batches = Math.ceil((n + 1) / PFC_BATCH)
    const queries = 1 + 1 + n / PFC_PAGE_SIZE + batches // pick, rows, pages, batches (a batch is one query)
    expect(db.statements.length - before).toBe(1 + 1 + n + 1)
    expect(budget.used).toBeGreaterThanOrEqual(queries)
    expect(budget.used).toBeLessThanOrEqual(PFC_MAX_QUERIES)
  })

  it('does not start when the tick has no room left', async () => {
    seedRow(BA, 'plaid-a')
    const budget = { used: 1000 - PFC_MAX_QUERIES + 1 }
    const before = db.statements.length
    expect(await tick(budget)).toBe(0)
    expect(db.statements.length).toBe(before)
    expect(plaidCalls).toHaveLength(0)
  })
})

describe('with the re-categorize pass (handleScheduled)', () => {
  it('a backfilled row is filed by the pass on the same tick, with the same guards; a touched row is not', async () => {
    run(`UPDATE bank_items SET last_ok_at = ?, liabilities_at = ?`, now.toISOString(), now.toISOString()) // nothing else is due this tick
    const a = seedRow(BA, 'plaid-a')
    const person = seedRow(BA, 'plaid-b', '2026-11-20', { category: 'dining', source: 'manual' })
    answers.push(getPage([ptxn('plaid-a', GROCERIES), ptxn('plaid-b', GROCERIES)]))
    await handleScheduled(env(), { fetch: stubFetch, now: () => now }, { waitUntil: () => undefined })
    expect(stored('plaid-a')).toMatchObject({ pfc_detailed: 'FOOD_AND_DRINK_GROCERIES' })
    expect(txnRow(a)).toMatchObject({ category_id: 'groceries', category_source: 'auto' })
    expect(txnRow(person)).toMatchObject({ category_id: 'dining', category_source: 'manual' })
  })
})
