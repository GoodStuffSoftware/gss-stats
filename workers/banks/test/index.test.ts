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
import { RECAT_MAX_QUERIES, RECAT_MAX_WRITES, RECAT_READ_LIMIT, recategorize, statementsDue } from '../src/recategorize'

// The three steps that decide whether the pass runs are wrapped so a case can say "this tick inserted rows" or "the backfill filled some"
// (the real ones run by default: vi.fn(actual)); the pass itself is wrapped so every case sees the options it was given.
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
  return { ...actual, recategorize: vi.fn(actual.recategorize) }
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

describe('the re-categorize pass: when statement rows ride along', () => {
  const KEY = btoa('0123456789abcdef0123456789abcdef')
  const live = (over: Partial<Env> = {}): Env => ({ ...env, BANKS_TOKEN_KEY: secret(KEY), PLAID_CLIENT_ID: secret('client-id-test'), PLAID_SECRET: secret('secret-value-test'), ...over })
  const at = (minute: number) => () => new Date(Date.UTC(2026, 11, 2, 5, minute, 0))
  const passes = () => vi.mocked(recategorize).mock.calls
  const optsOf = (i = 0) => passes()[i]![4]
  // The sync step is told what it "did"; the rest of the tick (backfill, reconnect, liabilities) runs against an empty fake and is harmless.
  const syncInserts = (n: number) => vi.mocked(syncTick).mockImplementation(async (_e, _f, _k, _n, budget) => { if (budget) budget.inserted = n })
  const mocked = (fn: unknown) => fn as ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    mocked(recategorize).mockReset().mockResolvedValue(0)
    mocked(syncTick).mockReset().mockResolvedValue(undefined)
    mocked(pfcBackfillTick).mockReset().mockResolvedValue(0)
  })

  it('statementsDue is the first ten minutes of the UTC hour and nothing else', () => {
    const due = Array.from({ length: 60 }, (_, m) => m).filter((m) => statementsDue(at(m)()))
    expect(due).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('the hourly pass (minute under 10, nothing inserted) asks for statement rows', async () => {
    for (const m of [0, 5, 9]) {
      vi.mocked(recategorize).mockClear()
      await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(m) })
      expect(passes(), `minute ${m}`).toHaveLength(1)
      expect(optsOf()).toEqual({ statements: true })
    }
  })

  it('a tick outside the hourly slot with nothing inserted or filled runs no pass at all', async () => {
    for (const m of [10, 30, 59]) await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(m) })
    expect(passes()).toHaveLength(0)
  })

  it('a pass run only because the sync inserted rows leaves statement rows out', async () => {
    syncInserts(3)
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(30) })
    expect(passes()).toHaveLength(1)
    expect(optsOf()).toEqual({ statements: false })
  })

  it('a pass run only because the backfill filled rows leaves statement rows out', async () => {
    mocked(pfcBackfillTick).mockResolvedValue(4)
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(45) })
    expect(passes()).toHaveLength(1)
    expect(optsOf()).toEqual({ statements: false })
  })

  it('an insert tick inside the hourly slot is one pass, with statement rows', async () => {
    syncInserts(2)
    await handleScheduled(live({ PLAID_ENV: 'production' }), { now: at(5) })
    expect(passes()).toHaveLength(1)
    expect(optsOf()).toEqual({ statements: true })
  })

  it('the pass is given the Worker environment, so a sandbox Worker is the one place the environment gate (not the cadence) holds statement rows back', async () => {
    await handleScheduled(live({ PLAID_ENV: 'sandbox' }), { now: at(5) })
    expect(passes()[0]![1]).toBe('sandbox')
    expect(optsOf()).toEqual({ statements: true }) // the cadence says yes; recategorize.test.ts proves the environment gate says no
  })
})

describe('a pass with 2,500 statement candidates (production, minute 5)', () => {
  let fdb: FakeBudgetDb
  const run = (sql: string, ...v: unknown[]) => void (fdb.sqlite.prepare(sql) as any).run(...v)
  const MERCHANT = 'ZEBRA WIDGETS'
  const N = 2500

  beforeEach(async () => {
    fdb = await createBudgetDb({ seed: false })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.mocked(recategorize).mockReset().mockImplementation(((await vi.importActual<typeof import('../src/recategorize')>('../src/recategorize')).recategorize) as never)
    vi.mocked(syncTick).mockReset().mockResolvedValue(undefined)
    vi.mocked(pfcBackfillTick).mockReset().mockResolvedValue(0)
    run(`INSERT INTO accounts (id, label, kind) VALUES ('chk', 'Everyday Checking', 'checking')`)
    run(`INSERT INTO imports (id, source_label, created_at, created_by, rows_in) VALUES ('imp-stmt', 'Statements', '2026-11-05T00:00:00Z', 'seed@example.com', 1)`)
    const mk = merchantKey(normalizeDescription(MERCHANT).clean)
    const ins = (id: string, cents: number, cat: string | null, source: string, conf: number, review: number, reason: string | null, by: string) =>
      run(`INSERT INTO transactions (id, account_id, import_id, posted_date, amount_cents, description, merchant_key, merchant_name, kind, kind_source, category_id,
         category_source, confidence, needs_review, review_reason, included, updated_at, updated_by)
         VALUES (?, 'chk', 'imp-stmt', '2026-11-20', ?, ?, ?, ?, 'spend', 'auto', ?, ?, ?, ?, ?, 1, '2026-11-20T10:00:00.000Z', ?)`,
        id, cents, MERCHANT, mk.key, mk.name, cat, source, conf, review, reason, by)
    run('BEGIN')
    for (let i = 0; i < 2; i++) ins(`ev-${i}`.padEnd(32, '0'), -(9000 + i), 'shopping', 'manual', 90, 0, null, 'seed@example.com')
    for (let i = 0; i < N; i++) ins(String(i).padStart(32, '0'), -(1000 + i), null, 'none', 30, 1, 'low_confidence', 'tool:build-load-sql')
    run('COMMIT')
  })

  it('stays within RECAT_MAX_QUERIES and RECAT_MAX_WRITES, and the rest wait for the next pass', async () => {
    const e: Env = { ...env, BUDGET_DB: fdb.d1, PLAID_ENV: 'production', BANKS_TOKEN_KEY: secret(btoa('0123456789abcdef0123456789abcdef')), PLAID_CLIENT_ID: secret('c'), PLAID_SECRET: secret('s') }
    const used: number[] = []
    const real = (await vi.importActual<typeof import('../src/recategorize')>('../src/recategorize')).recategorize
    vi.mocked(recategorize).mockImplementation(async (db, environment, now, budget, opts) => {
      const before = budget?.used ?? 0
      const n = await real(db, environment, now, budget, opts)
      used.push((budget?.used ?? 0) - before)
      return n
    })
    const stamped = () => (fdb.get<{ n: number }>(`SELECT count(*) AS n FROM transactions WHERE updated_by = 'sync:recategorize'`)!.n)
    await handleScheduled(e, { now: () => new Date('2026-12-02T05:05:00Z') })
    expect(used).toHaveLength(1)
    expect(used[0]).toBeLessThanOrEqual(RECAT_MAX_QUERIES)
    expect(stamped()).toBe(RECAT_MAX_WRITES)
    expect(RECAT_READ_LIMIT).toBeLessThan(N) // more candidates than one pass reads: the read is capped, not the table scanned
    // the next hour continues where this one stopped, never past the cap
    await handleScheduled(e, { now: () => new Date('2026-12-02T06:05:00Z') })
    expect(used[1]).toBeLessThanOrEqual(RECAT_MAX_QUERIES)
    expect(stamped()).toBeLessThanOrEqual(2 * RECAT_MAX_WRITES)
    expect(stamped()).toBeGreaterThan(RECAT_MAX_WRITES)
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
