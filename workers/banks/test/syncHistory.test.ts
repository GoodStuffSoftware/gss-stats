// The sync's history step and the cron's two follow-ups (stage 1 of the categorization fix): a row the sync inserts is filed under
// what a person or a rule filed the same merchant under before; the history read is skipped when nothing is inserted; the re-categorize
// gate and the receipts rematch call hang off the same insert count. Plaid is a stub, D1 is the fake over the real migrations, every
// value is made up. (The re-categorize pass itself: recategorize.test.ts; the sync's other rules: apply.test.ts.)
import { beforeEach, afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { merchantKey } from '../../../src/lib/budget/merchant'
import { normalizeDescription } from '../../../src/lib/budget/normalize'
import { syncItem } from '../src/apply'
import { handleScheduled } from '../src/index'
import { createPlaidClient } from '../src/plaid'
import { sealToken, type Keys } from '../src/store'
import { CANDIDATES } from '../src/recategorize'
import type { Env } from '../src/env'

const secret = (v: string) => ({ get: async () => v })
const SYNC = 'https://sandbox.plaid.com/transactions/sync'
const MIN = 60_000
const ACCESS = 'access-sandbox-test-token'
const KEY = btoa('0123456789abcdef0123456789abcdef')
const KEYS: Keys = { current: KEY, old: null }
const OWNER = 'owner@example.com'
const ITEM = 'i00000000000000a1'
const BA_CHK = 'b00000000000000a1'
const OLD = '2026-11-20T10:00:00.000Z'
const keyOf = (text: string) => merchantKey(normalizeDescription(text).clean)

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
const page = (added: unknown[] = []) => json({ added, modified: [], removed: [], next_cursor: 'cur-1', has_more: false })
const ptxn = (id: string, over: Record<string, unknown> = {}) => ({
  transaction_id: id, account_id: 'acc-chk', amount: 12.34, iso_currency_code: 'USD', date: '2026-11-20', authorized_date: null,
  name: 'Zebra Widgets', merchant_name: null, pending: false, pending_transaction_id: null, ...over,
})

let db: FakeBudgetDb
let t: Date
let queue: Array<() => Response>

const env = (over: Partial<Env> = {}): Env => ({
  BUDGET_DB: db.d1, PLAID_CLIENT_ID: secret('client-id-sandbox-test'), PLAID_SECRET: secret('secret-value-sandbox-test'),
  BANKS_TOKEN_KEY: secret(KEY), PLAID_ENV: 'sandbox', ...over,
})
const stubFetch = ((url: string | URL | Request) => {
  if (String(url) !== SYNC) throw new Error(`unexpected fetch ${String(url)}`)
  const next = queue.shift()
  if (!next) throw new Error('no response queued')
  return Promise.resolve(next())
}) as typeof fetch

const run = (sql: string, ...v: unknown[]) => void (db.sqlite.prepare(sql) as any).run(...v)
const one = <T = Record<string, any>>(sql: string, ...v: unknown[]) => db.get<T>(sql, ...v)
const txnOf = (plaidId: string) => one<{ txn_id: string }>('SELECT txn_id FROM bank_txns WHERE plaid_txn_id = ?', plaidId)?.txn_id
const txn = (id: string) => one('SELECT * FROM transactions WHERE id = ?', id)!
const historyReads = () => db.statements.filter((s) => /json_each/.test(s) && /category_source IN \('manual','rule'\)/.test(s)).length
const recatReads = () => db.statements.filter((s) => s === CANDIDATES).length

async function seedWorld(): Promise<void> {
  const enc = await sealToken(ACCESS, ITEM, KEYS)
  run(`INSERT INTO accounts (id, label, kind) VALUES ('chk', 'Everyday Checking', 'checking')`)
  run(
    `INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, sync_cursor, initial_done,
       consent_version, consented_at, last_ok_at, liabilities_at, created_at, updated_at)
     VALUES (?, ?, 'sandbox', 'item-plaid-001', 'active', ?, ?, ?, 'cur-0', 1, 1, '2026-11-01T00:00:00Z', NULL, ?, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    ITEM, OWNER, enc.token_ct, enc.token_iv, enc.key_id, t.toISOString(), // liabilities fresh: these cases are about the sync
  )
  run(`INSERT INTO bank_accounts (id, item_id, plaid_account_id, name, type, account_id, sync, sync_from, created_at, updated_at)
       VALUES (?, ?, 'acc-chk', 'Everyday Checking', 'depository', 'chk', 'on', '2026-11-10', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`, BA_CHK, ITEM)
  run(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-stmt', 'Statements', '2026-11-05T00:00:00Z', 'seed@example.com', 1)`)
}

let seq = 0
/** An earlier purchase of `desc` that a person ('manual') or a rule filed under `categoryId`: the history evidence. */
function evidence(desc: string, categoryId: string, source: 'manual' | 'rule' | 'auto'): void {
  const mk = keyOf(desc)
  run(
    `INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
       category_source, confidence, needs_review, updated_at, updated_by) VALUES (?, 'chk', 'imp-stmt', '2026-10-05', ?, ?, ?, ?, 'spend', 'auto', ?, ?, 90, 0, ?, 'seed@example.com')`,
    String(++seq).padStart(32, '0'), -(5000 + seq), desc, mk.key, mk.name, categoryId, source, OLD)
}

/** One sync of the item through syncItem (20 minutes after the last; the claim window is 15). */
async function sync(res: Response): Promise<boolean> {
  queue.push(() => res)
  t = new Date(t.getTime() + 20 * MIN)
  return syncItem(db.d1, env(), createPlaidClient({ env: env(), fetch: stubFetch, now: () => t }), KEYS, ITEM, t)
}

beforeEach(async () => {
  seq = 0
  db = await createBudgetDb({ seed: false })
  t = new Date('2026-11-27T12:30:00Z') // minute 30: the hourly re-categorize window (minute < 10) is closed
  queue = []
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('a sync that inserts a row uses history', () => {
  beforeEach(() => seedWorld())

  it.each(['manual', 'rule'] as const)('a %s evidence row for the same merchant key files the new row, as auto and out of review', async (source) => {
    // One manual pick is enough evidence; rule-filed rows need two that agree (history.ts: at least 80% of at least 2 rows).
    evidence('Zebra Widgets', 'groceries', source)
    if (source === 'rule') evidence('Zebra Widgets', 'groceries', source)
    expect(await sync(page([ptxn('plaid-z')]))).toBe(true)
    expect(txn(txnOf('plaid-z')!)).toMatchObject({ category_id: 'groceries', category_source: 'auto', needs_review: 0 })
    expect(historyReads()).toBe(1)
  })

  it('without evidence the same row stays uncategorized and in review for low confidence (the control)', async () => {
    expect(await sync(page([ptxn('plaid-z')]))).toBe(true)
    expect(txn(txnOf('plaid-z')!)).toMatchObject({ category_id: null, category_source: 'none', needs_review: 1, review_reason: 'low_confidence' })
  })

  it('an auto-filed earlier row is not evidence', async () => {
    evidence('Zebra Widgets', 'groceries', 'auto')
    await sync(page([ptxn('plaid-z')]))
    expect(txn(txnOf('plaid-z')!)).toMatchObject({ category_id: null, category_source: 'none' })
  })

  it('reads history once for the whole update, however many rows it inserts', async () => {
    evidence('Zebra Widgets', 'groceries', 'manual')
    await sync(page([ptxn('plaid-z1'), ptxn('plaid-z2', { amount: 7.5 }), ptxn('plaid-z3', { amount: 9.25, name: 'Corner Cafe' })]))
    expect(historyReads()).toBe(1)
    expect(txn(txnOf('plaid-z2')!).category_id).toBe('groceries')
  })

  it('skips the history read when every row of the update is one the sync will not insert (posted before sync_from, or sync off)', async () => {
    evidence('Zebra Widgets', 'groceries', 'manual')
    expect(await sync(page([ptxn('plaid-old', { date: '2026-11-01' })]))).toBe(true) // sync_from is 2026-11-10
    expect(historyReads()).toBe(0)
    expect(txnOf('plaid-old')).toBeUndefined()
    run(`UPDATE bank_accounts SET sync = 'off' WHERE id = ?`, BA_CHK)
    await sync(page([ptxn('plaid-off')]))
    expect(historyReads()).toBe(0)
    run(`UPDATE bank_accounts SET sync = 'on', sync_from = '2026-11-10' WHERE id = ?`, BA_CHK)
    await sync(page([ptxn('plaid-ok')])) // the control: the same account on again does read history, once
    expect(historyReads()).toBe(1)
    expect(txnOf('plaid-ok')).toBeTruthy()
  })

  it('skips the history read when the update inserts nothing', async () => {
    evidence('Zebra Widgets', 'groceries', 'manual')
    expect(await sync(page([]))).toBe(true)
    expect(historyReads()).toBe(0)
  })

  it('the Plaid merchant_name categorizes when the description key misses', async () => {
    evidence('Zebra Widgets', 'groceries', 'manual')
    const noisy = { name: 'QQXV Holdings 7731' }
    await sync(page([ptxn('plaid-miss', noisy)]))
    expect(txn(txnOf('plaid-miss')!)).toMatchObject({ category_id: null, category_source: 'none' })
    await sync(page([ptxn('plaid-hint', { ...noisy, amount: 8.1, merchant_name: 'Zebra Widgets' })]))
    expect(txn(txnOf('plaid-hint')!)).toMatchObject({ category_id: 'groceries', category_source: 'auto', needs_review: 0 })
  })
})

describe('the cron: re-categorize gate and receipts rematch', () => {
  const REMATCH = ['https://receipts/rematch', { method: 'POST' }]
  const deps = () => ({ fetch: stubFetch, now: () => t })
  let ctx: { waitUntil: Mock<(p: Promise<any>) => void> }
  beforeEach(async () => {
    await seedWorld()
    ctx = { waitUntil: vi.fn<(p: Promise<any>) => void>() }
  })

  it('an insert: runs the re-categorize pass and fires the rematch once, through ctx.waitUntil', async () => {
    const receipts = { fetch: vi.fn(async () => new Response('{}')) }
    queue.push(() => page([ptxn('plaid-z')]))
    await handleScheduled(env({ RECEIPTS: receipts }), deps(), ctx)
    expect(txnOf('plaid-z')).toBeTruthy()
    expect(receipts.fetch).toHaveBeenCalledTimes(1)
    expect(receipts.fetch).toHaveBeenCalledWith(...REMATCH)
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1)
    expect(recatReads()).toBe(1)
  })

  it('no insert: no rematch call, and at minute 30 no re-categorize read', async () => {
    const receipts = { fetch: vi.fn(async () => new Response('{}')) }
    queue.push(() => page([]))
    await handleScheduled(env({ RECEIPTS: receipts }), deps(), ctx)
    expect(receipts.fetch).not.toHaveBeenCalled()
    expect(ctx.waitUntil).not.toHaveBeenCalled()
    expect(recatReads()).toBe(0)
  })

  it('no sync at all (nothing due): still no rematch', async () => {
    run(`UPDATE bank_items SET status = 'needs_reconnect' WHERE id = ?`, ITEM)
    const receipts = { fetch: vi.fn(async () => new Response('{}')) }
    await handleScheduled(env({ RECEIPTS: receipts }), deps(), ctx)
    expect(receipts.fetch).not.toHaveBeenCalled()
  })

  it('a missing RECEIPTS binding is a no-op: the insert stands and the tick finishes', async () => {
    queue.push(() => page([ptxn('plaid-z')]))
    await expect(handleScheduled(env(), deps(), ctx)).resolves.toBeUndefined()
    expect(txnOf('plaid-z')).toBeTruthy()
    expect(ctx.waitUntil).not.toHaveBeenCalled()
  })

  it('a rejected rematch fetch does not fail the tick, nor the promise handed to waitUntil', async () => {
    const receipts = { fetch: vi.fn(() => Promise.reject(new Error('binding down'))) }
    queue.push(() => page([ptxn('plaid-z')]))
    await expect(handleScheduled(env({ RECEIPTS: receipts }), deps(), ctx)).resolves.toBeUndefined()
    expect(receipts.fetch).toHaveBeenCalledTimes(1)
    await expect(ctx.waitUntil.mock.calls[0][0]).resolves.toBeUndefined()
  })

  it('a rematch fetch that throws synchronously does not fail the tick', async () => {
    const receipts = { fetch: vi.fn(() => { throw new Error('boom') }) }
    queue.push(() => page([ptxn('plaid-z')]))
    await expect(handleScheduled(env({ RECEIPTS: receipts }), deps(), ctx)).resolves.toBeUndefined()
    expect(receipts.fetch).toHaveBeenCalledTimes(1)
    expect(txnOf('plaid-z')).toBeTruthy()
  })

  it('a non-2xx answer (a receipts Worker without the route) is logged by status only, and its body is released', async () => {
    const res = new Response('nope', { status: 404 })
    const cancel = vi.spyOn(res.body!, 'cancel')
    const receipts = { fetch: vi.fn(async () => res) }
    queue.push(() => page([ptxn('plaid-z')]))
    await expect(handleScheduled(env({ RECEIPTS: receipts }), deps(), ctx)).resolves.toBeUndefined()
    await expect(ctx.waitUntil.mock.calls[0][0]).resolves.toBeUndefined()
    expect(cancel).toHaveBeenCalled()
    const logged = (console.log as Mock).mock.calls.map((c) => String(c[0]))
    expect(logged).toContain(JSON.stringify({ event: 'rematch_status', status: 404 }))
    expect(logged.join('\n')).not.toContain('nope')
  })

  it('a 2xx answer is not logged as a problem', async () => {
    const receipts = { fetch: vi.fn(async () => new Response('{}')) }
    queue.push(() => page([ptxn('plaid-z')]))
    await handleScheduled(env({ RECEIPTS: receipts }), deps(), ctx)
    await ctx.waitUntil.mock.calls[0][0]
    expect((console.log as Mock).mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('rematch_status')
  })

  it('the re-categorize pass failing (migration 0018 not applied: no idx_txn_recat_sync_acct) is logged without data and breaks nothing', async () => {
    run('DROP INDEX idx_txn_recat_sync_acct')
    const receipts = { fetch: vi.fn(async () => new Response('{}')) }
    queue.push(() => page([ptxn('plaid-z', { name: 'Zebra Widgets' })]))
    await expect(handleScheduled(env({ RECEIPTS: receipts }), deps(), ctx)).resolves.toBeUndefined()
    expect(txnOf('plaid-z')).toBeTruthy() // the sync's insert stands
    expect(receipts.fetch).toHaveBeenCalledTimes(1) // the later steps still run
    const logged = (console.log as Mock).mock.calls.map((c) => String(c[0]))
    expect(logged).toContain(JSON.stringify({ event: 'scheduled_failed', code: 'recategorize' }))
    // no row text, no SQL, no error message in any line
    expect(logged.join('\n')).not.toMatch(/Zebra|idx_txn_recat|no such index|SELECT/i)
  })

  it('the re-categorize gate: off at minute 30 with no insert, on in the first 10 minutes of the hour', async () => {
    queue.push(() => page([]))
    await handleScheduled(env(), deps(), ctx)
    expect(recatReads()).toBe(0)

    t = new Date('2026-11-27T13:09:00Z')
    run('UPDATE bank_items SET last_ok_at = NULL WHERE id = ?', ITEM)
    queue.push(() => page([]))
    await handleScheduled(env(), deps(), ctx)
    expect(recatReads()).toBe(1)

    t = new Date('2026-11-27T13:10:00Z')
    queue.push(() => page([]))
    await handleScheduled(env(), deps(), ctx)
    expect(recatReads()).toBe(1) // minute 10 is closed again
  })
})
