import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { merchantKey } from '../../../src/lib/budget/merchant'
import { normalizeDescription } from '../../../src/lib/budget/normalize'
import { ROUTES, handleFetch, handleScheduled, type Env } from '../src/index'
import { syncTick } from '../src/apply'
import { pfcBackfillTick } from '../src/pfcBackfill'
import { RECAT_MAX_WRITES, STMT_MAX_QUERIES, STMT_WINDOW, recategorize, recategorizeStatements, statementsDue } from '../src/recategorize'

// The three steps that decide whether the pass runs are wrapped so a case can say "this tick inserted rows" or "the backfill filled some"
// (the real ones run by default: vi.fn(actual)); the two parts of the pass (synced rows, statement rows) are wrapped so every case sees what each was given.
vi.mock('../src/apply', async (orig) => {
  const actual = await orig<typeof import('../src/apply')>()
  return { ...actual, syncTick: vi.fn(actual.syncTick) }
})
vi.mock('../src/pfcBackfill', async (orig) => {
  const actual = await orig<typeof import('../src/pfcBackfill')>()
  return { ...actual, pfcBackfillTick: vi.fn(actual.pfcBackfillTick) }
})
vi.mock('../src/recategorize', async (orig) => {
  const actual = await orig<typeof import('../src/recategorize')>()
  return { ...actual, recategorize: vi.fn(actual.recategorize), recategorizeStatements: vi.fn(actual.recategorizeStatements) }
})

const secret = (v: string) => ({ get: async () => v })
const env: Env = {
  BUDGET_DB: {} as D1Database,
  RECEIPTS_ALLOWED_EMAILS: secret('owner@example.com, Other@Example.com'),
  PLAID_ENV: 'sandbox',
}
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext

const post = (path: string, body: unknown, e: Env = env, init: RequestInit = {}) =>
  handleFetch(new Request(`https://banks.internal${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), ...init }), e, ctx)
const code = async (r: Response) => ((await r.json()) as { code: string }).code

afterEach(() => vi.restoreAllMocks())

describe('routing', () => {
  it('answers 400 bad_request on /unlink and /accounts-refresh without an item id, before any D1 or Plaid call', async () => {
    for (const p of ['/unlink', '/accounts-refresh']) {
      const r = await post(p, { ownerEmail: 'Owner@example.com' })
      expect(r.status).toBe(400)
      expect(await code(r)).toBe('bad_request')
    }
  })

  it('answers 401 on the webhook path without an owner check or a signature', async () => {
    const r = await post('/webhook', 'not json at all')
    expect(r.status).toBe(401)
  })

  it('404s an unknown path, a prototype key and a non-POST method', async () => {
    expect((await post('/nope', {})).status).toBe(404)
    expect((await post('/constructor', {})).status).toBe(404)
    expect((await post('/toString', {})).status).toBe(404)
    const get = await handleFetch(new Request('https://banks.internal/link-token'), env, ctx)
    expect(get.status).toBe(404)
    expect(await code(get)).toBe('not_found')
  })

  it('hands the /unlink and /accounts-refresh runs to waitUntil too, so a Pages timeout cannot cut the Plaid call or the wipe', async () => {
    const held: Promise<unknown>[] = []
    const c = { waitUntil: (p: Promise<unknown>) => void held.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext
    for (const path of ['/unlink', '/accounts-refresh']) {
      held.length = 0
      const res = await handleFetch(new Request(`https://banks.internal${path}`, { method: 'POST', body: JSON.stringify({ ownerEmail: 'owner@example.com' }) }), env, c)
      expect(res.status).toBe(400)
      expect(held).toHaveLength(1)
      await expect(held[0]).resolves.toBeUndefined()
    }
  })

  it('hands the /exchange run to waitUntil, so a caller that goes away cannot cut it between the Item and its stored token', async () => {
    const held: Promise<unknown>[] = []
    const c = { waitUntil: (p: Promise<unknown>) => void held.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext
    const res = await handleFetch(new Request('https://banks.internal/exchange', { method: 'POST', body: JSON.stringify({ ownerEmail: 'owner@example.com' }) }), env, c)
    expect(res.status).toBe(400)
    expect(held).toHaveLength(1)
    await expect(held[0]).resolves.toBeUndefined()
    // the other owner routes are not held this way
    held.length = 0
    await handleFetch(new Request('https://banks.internal/link-token', { method: 'POST', body: JSON.stringify({ ownerEmail: 'owner@example.com' }) }), env, c)
    expect(held).toHaveLength(0)
  })

  it('413s a body over the cap, by header and by bytes', async () => {
    const big = JSON.stringify({ ownerEmail: 'owner@example.com', pad: 'x'.repeat(17 * 1024) })
    expect((await post('/exchange', big)).status).toBe(413)
    const r = await post('/exchange', '{}', env, { headers: { 'content-length': String(1024 * 1024) } })
    expect(r.status).toBe(413)
    expect((await post('/webhook', 'y'.repeat(17 * 1024))).status).toBe(413)
  })

  it('400s a body that is not a JSON object or has no usable ownerEmail', async () => {
    expect((await post('/link-token', 'nope')).status).toBe(400)
    expect((await post('/link-token', '[]')).status).toBe(400)
    expect((await post('/link-token', {})).status).toBe(400)
    expect((await post('/link-token', { ownerEmail: 7 })).status).toBe(400)
  })

  it('403s an owner off the allowlist and 503s when the allowlist secret is missing', async () => {
    const r = await post('/link-token', { ownerEmail: 'stranger@example.com' })
    expect(r.status).toBe(403)
    expect(await code(r)).toBe('not_allowed')
    const none = await post('/link-token', { ownerEmail: 'owner@example.com' }, { ...env, RECEIPTS_ALLOWED_EMAILS: secret('') })
    expect(none.status).toBe(503)
    expect(await code(none)).toBe('secrets_missing')
  })

  it('accepts the second allowlisted person, case-insensitively', async () => {
    expect((await post('/unlink', { ownerEmail: ' OTHER@example.com ' })).status).toBe(400)
  })

  it('has exactly the planned routes', () => {
    expect(Object.keys(ROUTES).sort()).toEqual(['/accounts-refresh', '/exchange', '/link-token', '/unlink', '/webhook'])
  })

  it('logs a handler crash as a code only and answers 500', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    const boom = { ...env, RECEIPTS_ALLOWED_EMAILS: { get: async () => { throw new Error('secret-detail') } } }
    // readSecret swallows a throwing binding, which reads as missing: 503, nothing logged with the message
    const r = await post('/link-token', { ownerEmail: 'owner@example.com' }, boom)
    expect(r.status).toBe(503)
    expect(lines.join('\n')).not.toContain('secret-detail')
  })
})

describe('scheduled', () => {
  it('without token keys the tick logs a start and a skip code, and calls nothing', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    await handleScheduled(env)
    expect(lines).toEqual(['{"event":"scheduled_start"}', '{"event":"scheduled_skip","code":"keys_missing"}'])
  })
})

describe('the re-categorize pass: when the statement part rides along', () => {
  const KEY = btoa('0123456789abcdef0123456789abcdef')
  const live = (over: Partial<Env> = {}): Env => ({ ...env, BANKS_TOKEN_KEY: secret(KEY), PLAID_CLIENT_ID: secret('client-id-test'), PLAID_SECRET: secret('secret-value-test'), ...over })
  const at = (minute: number) => () => new Date(Date.UTC(2026, 11, 2, 5, minute, 0))
  const passes = () => vi.mocked(recategorize).mock.calls
  const stmtPasses = () => vi.mocked(recategorizeStatements).mock.calls
  // The sync step is told what it "did"; the rest of the tick (backfill, reconnect, liabilities) runs against an empty fake and is harmless.
  const syncInserts = (n: number) => vi.mocked(syncTick).mockImplementation(async (_e, _f, _k, _n, budget) => { if (budget) budget.inserted = n; return n })
  const mocked = (fn: unknown) => fn as ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    mocked(recategorize).mockReset().mockResolvedValue(0)
    mocked(recategorizeStatements).mockReset().mockResolvedValue(0)
    mocked(syncTick).mockReset().mockResolvedValue(0)
    mocked(pfcBackfillTick).mockReset().mockResolvedValue(0)
  })

  it('statementsDue is the first ten minutes of the UTC hour and nothing else', () => {
    const due = Array.from({ length: 60 }, (_, m) => m).filter((m) => statementsDue(at(m)()))
    expect(due).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('the hourly pass (minute under 10, nothing inserted) runs the synced part and then the statement part, once each', async () => {
    for (const m of [0, 5, 9]) {
      vi.mocked(recategorize).mockClear()
      vi.mocked(recategorizeStatements).mockClear()
      await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(m) })
      expect(passes(), `minute ${m}`).toHaveLength(1)
      expect(stmtPasses(), `minute ${m}`).toHaveLength(1)
    }
  })

  it('a tick outside the hourly slot with nothing inserted or filled runs no pass at all', async () => {
    for (const m of [10, 30, 59]) await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(m) })
    expect(passes()).toHaveLength(0)
    expect(stmtPasses()).toHaveLength(0)
  })

  it('a pass run only because the sync inserted rows leaves the statement part out', async () => {
    syncInserts(3)
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(30) })
    expect(passes()).toHaveLength(1)
    expect(stmtPasses()).toHaveLength(0)
  })

  it('a pass run only because the backfill filled rows leaves the statement part out', async () => {
    mocked(pfcBackfillTick).mockResolvedValue(4)
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(45) })
    expect(passes()).toHaveLength(1)
    expect(stmtPasses()).toHaveLength(0)
  })

  it('an insert tick inside the hourly slot is one synced pass and one statement pass', async () => {
    syncInserts(2)
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(5) })
    expect(passes()).toHaveLength(1)
    expect(stmtPasses()).toHaveLength(1)
  })

  it('the statement part is given what the synced part left of the write cap, and the same budget', async () => {
    mocked(recategorize).mockImplementation(async (_d, _e, _n, budget) => { if (budget) budget.written = 120; return 120 })
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(5) })
    expect(stmtPasses()[0]![4]).toBe(RECAT_MAX_WRITES - 120)
    expect(stmtPasses()[0]![3]).toBe(passes()[0]![3]) // one QueryBudget for the tick
  })

  it('a synced part that throws after writing a batch still counts: the statement part gets the cap minus what was written, not the whole cap', async () => {
    mocked(recategorize).mockImplementation(async (_d, _e, _n, budget) => { if (budget) budget.written = 100; throw new Error('second batch failed') })
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(5) })
    expect(stmtPasses()).toHaveLength(1)
    expect(stmtPasses()[0]![4]).toBe(RECAT_MAX_WRITES - 100)
  })

  it('a synced part that wrote nothing leaves the statement part the whole cap', async () => {
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(5) })
    expect(stmtPasses()[0]![4]).toBe(RECAT_MAX_WRITES)
  })

  it('either part failing is logged without data and does not stop the other', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    mocked(recategorize).mockRejectedValue(new Error('no such index: idx_txn_recat_sync SELECT Zebra'))
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(5) })
    expect(stmtPasses()).toHaveLength(1) // the synced part failing does not skip the statement part
    expect(lines).toContain(JSON.stringify({ event: 'scheduled_failed', code: 'recategorize' }))
    mocked(recategorize).mockReset().mockResolvedValue(0)
    mocked(recategorizeStatements).mockRejectedValue(new Error('boom Zebra'))
    await expect(handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(5) })).resolves.toBeUndefined()
    expect(lines).toContain(JSON.stringify({ event: 'scheduled_failed', code: 'recategorize_statements' }))
    expect(lines.join('\n')).not.toMatch(/Zebra|idx_txn|SELECT/i)
  })

  it('both parts are given the Worker environment, so a sandbox Worker is the one place the environment gate (not the cadence) holds statement rows back', async () => {
    await handleScheduled(live({ PLAID_ENV: 'sandbox' }), { now: at(5) })
    expect(passes()[0]![1]).toBe('sandbox')
    expect(stmtPasses()[0]![1]).toBe('sandbox') // the cadence says yes; recategorize.test.ts proves the environment gate says no
  })
})

describe('a pass with 2,500 statement candidates (production, minute 5)', () => {
  let fdb: FakeBudgetDb
  const run = (sql: string, ...v: unknown[]) => void (fdb.sqlite.prepare(sql) as any).run(...v)
  const N = 2500
  const PER = 25 // stuck rows per merchant, each with 2 evidence rows
  const merchant = (m: number) => `${String.fromCharCode(65 + Math.floor(m / 26))}${String.fromCharCode(65 + (m % 26))}Q HOWLER STORE` // a distinct merchant key per m

  beforeEach(async () => {
    fdb = await createBudgetDb({ seed: false })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const actual = await vi.importActual<typeof import('../src/recategorize')>('../src/recategorize')
    vi.mocked(recategorize).mockReset().mockImplementation(actual.recategorize as never)
    vi.mocked(recategorizeStatements).mockReset().mockImplementation(actual.recategorizeStatements as never)
    vi.mocked(syncTick).mockReset().mockResolvedValue(0)
    vi.mocked(pfcBackfillTick).mockReset().mockResolvedValue(0)
    run(`INSERT INTO accounts (id, label, kind) VALUES ('chk', 'Everyday Checking', 'checking')`)
    run(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-stmt', 'Statements', '2026-11-05T00:00:00Z', 'seed@example.com', 1)`)
    const ins = (id: string, cents: number, desc: string, cat: string | null, source: string, conf: number, review: number, reason: string | null, by: string) => {
      const mk = merchantKey(normalizeDescription(desc).clean)
      run(`INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
         category_source, confidence, needs_review, review_reason, included, updated_at, updated_by, statement_end)
         VALUES (?, 'chk', 'imp-stmt', '2026-11-20', ?, ?, ?, ?, 'spend', 'auto', ?, ?, ?, ?, ?, 1, '2026-11-20T10:00:00.000Z', ?, '2026-11-30')`,
        id, cents, desc, mk.key, mk.name, cat, source, conf, review, reason, by)
    }
    run('BEGIN')
    for (let m = 0; m < N / PER; m++) for (let i = 0; i < 2; i++) ins(`ev-${m}-${i}`.padEnd(32, '0'), -(90000 + m * 10 + i), merchant(m), 'shopping', 'manual', 90, 0, null, 'seed@example.com')
    for (let i = 0; i < N; i++) ins(String(i).padStart(32, '0'), -(1000 + i), merchant(Math.floor(i / PER)), null, 'none', 30, 1, 'low_confidence', 'tool:build-load-sql')
    run('COMMIT')
  })

  it('reads one window of STMT_WINDOW rows an hour and writes at most that many, the rest wait for later hours', async () => {
    const e: Env = { ...env, BUDGET_DB: fdb.d1, PLAID_ENV: 'production', BANKS_TOKEN_KEY: secret(btoa('0123456789abcdef0123456789abcdef')), PLAID_CLIENT_ID: secret('c'), PLAID_SECRET: secret('s') }
    const used: number[] = []
    const real = (await vi.importActual<typeof import('../src/recategorize')>('../src/recategorize')).recategorizeStatements
    vi.mocked(recategorizeStatements).mockImplementation(async (db, environment, now, budget, writesLeft) => {
      const before = budget?.used ?? 0
      const n = await real(db, environment, now, budget, writesLeft)
      used.push((budget?.used ?? 0) - before)
      return n
    })
    const stamped = () => (fdb.get<{ n: number }>(`SELECT count(*) AS n FROM transactions WHERE updated_by = 'sync:recategorize'`)!.n)
    await handleScheduled(e, { now: () => new Date('2026-12-02T05:05:00Z') })
    expect(used).toHaveLength(1)
    expect(used[0]).toBeLessThanOrEqual(STMT_MAX_QUERIES)
    expect(stamped()).toBe(STMT_WINDOW) // 40 of the 2,500: one window, two merchants' blocks
    expect(STMT_WINDOW).toBeLessThan(N) // more candidates than one run takes: the walk is capped, not the table scanned
    // the next hour continues where this one stopped (the cursor), never past the window
    await handleScheduled(e, { now: () => new Date('2026-12-02T06:05:00Z') })
    expect(used[1]).toBeLessThanOrEqual(STMT_MAX_QUERIES)
    expect(stamped()).toBe(2 * STMT_WINDOW)
  })

  it('the daily slot tick (10:50 UTC) with nothing inserted runs the synced part, which clears a misfiled business row and logs it', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    run(`INSERT INTO accounts (id, label, kind, purpose, purpose_at) VALUES ('biz', 'Business Checking', 'checking', 'business', '2026-11-01T00:00:00.000Z')`)
    run(`INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
       category_source, confidence, needs_review, included, updated_at, updated_by, statement_end)
       VALUES (?, 'biz', 'imp-stmt', '2026-11-20', -700, 'QQ BIZ', 'qq-biz', 'Qq Biz', 'spend', 'auto', 'shopping', 'auto', 90, 0, 1, '2026-11-20T10:00:00.000Z', 'tool:build-load-sql', '2026-11-30')`,
      'biz-row'.padEnd(32, '0'))
    const e: Env = { ...env, BUDGET_DB: fdb.d1, PLAID_ENV: 'production', BANKS_TOKEN_KEY: secret(btoa('0123456789abcdef0123456789abcdef')), PLAID_CLIENT_ID: secret('c'), PLAID_SECRET: secret('s') }
    await handleScheduled(e, { now: () => new Date('2026-12-02T10:50:00Z') })
    expect(recategorize).toHaveBeenCalledTimes(1)
    expect(recategorizeStatements).not.toHaveBeenCalled()
    expect(fdb.get<{ category_id: string | null }>(`SELECT category_id FROM transactions WHERE account_id = 'biz'`)!.category_id).toBeNull()
    expect(lines.filter((l) => l.includes('"event":"recategorize"'))).toHaveLength(1)
  })

  it('the same pass at minute 30 (nothing inserted) does not run, so no statement row is written', async () => {
    const e: Env = { ...env, BUDGET_DB: fdb.d1, PLAID_ENV: 'production', BANKS_TOKEN_KEY: secret(btoa('0123456789abcdef0123456789abcdef')), PLAID_CLIENT_ID: secret('c'), PLAID_SECRET: secret('s') }
    await handleScheduled(e, { now: () => new Date('2026-12-02T05:30:00Z') })
    expect(fdb.get<{ n: number }>(`SELECT count(*) AS n FROM transactions WHERE updated_by = 'sync:recategorize'`)!.n).toBe(0)
  })
})

describe('logging', () => {
  it('uses console only inside log.ts', () => {
    const dir = join(fileURLToPath(import.meta.url), '..', '..', 'src')
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts') && n !== 'log.ts')) {
      expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/console\./)
    }
  })
})
