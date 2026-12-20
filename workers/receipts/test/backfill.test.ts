// The email-copy backfill and the disconnect purge (lightbox S3) against the real budget schema (node:sqlite), a fake Gmail and a
// fake KV. Every value is made up. The backfill reads Gmail and writes KV only: no Claude call, no D1 write.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { backfillMayFollow, backfillOriginals, MAX_DEFERRALS, MAX_STOPS, RESCAN_MS } from '../src/backfill'
import { handleDisconnect } from '../src/disconnect'
import { handleFetch, handleScheduled, purgeRevoked } from '../src/index'
import { fillKey, historyKey, originalKey, PURGE_MAX_OPS, purgeOriginals } from '../src/originalStore'
import type { Env } from '../src/run'
import * as S from '../src/store'
import { encryptToken } from '../src/tokenCrypto'

const NOW = new Date('2026-12-05T10:00:00.000Z')
const MAIL_TICK = new Date('2026-12-05T11:23:00.000Z') // the one tick a day that reads Gmail
const DAY = 86_400_000
const CONN = 'c0123456789abcdef'
const CONN_B = 'cfedcba9876543210'
const OWNER = 'user-a@example.com'
const REFRESH = 'fake-refresh-token-0000'
const sec = (v: string) => ({ get: async () => v })
const makeKey = (): string => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const b64url = (s: string): string => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const ctx = { waitUntil() {} } as unknown as ExecutionContext

let db: FakeBudgetDb
let KEY = ''

// ---------- fakes ----------
interface MemKv { kv: KVNamespace; map: Map<string, string>; puts: Array<{ key: string; opts: unknown }>; deletes: string[]; ops: number; failDelete: boolean; lagDeletes: boolean; lagged: Set<string> }
function memKv(): MemKv {
  const m: MemKv = { map: new Map(), puts: [], deletes: [], ops: 0, failDelete: false, lagDeletes: false, lagged: new Set(), kv: undefined as never }
  m.kv = {
    put: async (k: string, v: string, opts?: unknown) => { m.ops++; m.puts.push({ key: k, opts }); m.map.set(k, v) },
    get: async (k: string, type?: string) => {
      const v = m.map.get(k)
      if (v === undefined) return null
      if (type === 'stream') return new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode(v)); c.close() } })
      return v
    },
    delete: async (k: string) => { m.ops++; if (m.failDelete) throw new Error('kv down'); m.deletes.push(k); m.map.delete(k); if (m.lagDeletes) m.lagged.add(k) },
    // Cursor = the last key returned; with `lagDeletes` a deleted key still shows in later lists (KV list is eventually consistent).
    list: async (o: { prefix?: string; limit?: number; cursor?: string } = {}) => {
      m.ops++
      const all = [...new Set([...m.map.keys(), ...m.lagged])].filter((k) => k.startsWith(o.prefix ?? '') && (o.cursor === undefined || k > o.cursor)).sort()
      const limit = o.limit ?? 1000
      const keys = all.slice(0, limit).map((name) => ({ name }))
      const complete = all.length <= limit
      return complete ? { keys, list_complete: true } : { keys, list_complete: false, cursor: keys[keys.length - 1].name }
    },
  } as unknown as KVNamespace
  return m
}

async function addConn(id = CONN, status = 'active'): Promise<void> {
  const e = await encryptToken(REFRESH, id, KEY)
  db.sqlite.prepare(`INSERT INTO email_connections (id, owner_email, google_sub, status, token_ct, token_iv, key_id, scopes, consent_version, consented_at, created_at, updated_at)
    VALUES (?, ?, '1234567890', ?, ?, ?, ?, 'gmail.readonly', 2, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`)
    .run(id, id === CONN ? OWNER : 'user-b@example.com', status === 'revoked' ? 'active' : status, e.token_ct, e.token_iv, e.key_id)
  if (status === 'revoked') setStatus(id, 'revoked')
}

let seq = 0
const rid = (n: number): string => `r${(0xa00000000000n + BigInt(n)).toString(16).padStart(16, '0')}`
const gid = (n: number): string => (0x18c3f2a9b7d40000n + BigInt(n)).toString(16).padStart(16, '0')
/** A made-up receipt row; `n` fixes both its id and its Gmail id. Returns the row's ids. */
function addRcpt(o: { status?: string; emailDate?: string; createdAt?: Date; conn?: string; n?: number } = {}): { id: string; gmail: string } {
  const n = o.n ?? ++seq
  const at = (o.createdAt ?? new Date(NOW.getTime() - DAY)).toISOString()
  db.sqlite.prepare(`INSERT INTO receipts (id, connection_id, gmail_msg_id, email_date, status, created_at, updated_at, updated_by, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'system:receipts', 'email')`).run(rid(n), o.conn ?? CONN, gid(n), o.emailDate ?? '2026-12-01', o.status ?? 'applied', at, at)
  return { id: rid(n), gmail: gid(n) }
}

interface Net {
  fetch: typeof fetch
  gets: string[] // Gmail ids fetched, in order
  urls: string[]
  /** per Gmail id: an HTTP status to answer, or a payload to return */
  plan: Map<string, number | { payload: unknown }>
  onGet?: (id: string, n: number) => void
}
const TEXT_PAYLOAD = { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Fake Mart <orders@shop.example.com>' }], body: { data: b64url('Thanks for your order from Fake Mart.') } }
function makeNet(): Net {
  const net: Net = { gets: [], urls: [], plan: new Map(), fetch: undefined as never }
  net.fetch = vi.fn(async (url: string | URL | Request) => {
    const u = String(url)
    net.urls.push(u)
    if (u.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'fake-access-token-1111' }))
    const get = /\/messages\/([0-9a-f]+)\?format=full/.exec(u)
    if (!get) return new Response('{}', { status: 500 })
    const id = get[1]
    net.gets.push(id)
    net.onGet?.(id, net.gets.length)
    const p = net.plan.get(id)
    if (typeof p === 'number') return new Response('{}', { status: p })
    return new Response(JSON.stringify({ id, internalDate: String(NOW.getTime()), payload: p ? p.payload : TEXT_PAYLOAD }))
  }) as unknown as typeof fetch
  return net
}

const makeEnv = (m: MemKv, over: Partial<Env> = {}): Env => ({
  BUDGET_DB: db.d1, RECEIPT_IMAGES_KV: m.kv, RECEIPTS_ORIGINALS: '1', RECEIPTS_IMAGE_KEEP_DAYS: '183', RECEIPTS_ORIGINALS_PER_RUN: '20',
  RECEIPTS_GMAIL_CLIENT_ID: sec('fake-client-id'), RECEIPTS_GMAIL_CLIENT_SECRET: sec('fake-client-secret'), RECEIPTS_TOKEN_KEY: sec(KEY),
  RECEIPTS_ALLOWED_EMAILS: sec(OWNER), ...over,
})
const fill = (env: Env, net: Net, now: Date = NOW, id = CONN) => backfillOriginals(env, id, { fetch: net.fetch, now: () => now })
const stateOf = (m: MemKv, id = CONN) => JSON.parse(m.map.get(fillKey(id)) ?? 'null') as { stage: number; emailDate: string; id: string; doneAt?: string; defer?: Record<string, number> } | null
const copyOf = (m: MemKv, receiptId: string, id = CONN) => JSON.parse(m.map.get(originalKey(id, receiptId)) ?? 'null') as { v: number; kind: string; body?: string } | null
/** A disconnect (revoked) clears the token columns, as the schema requires; paused and active keep them. */
const setStatus = (id: string, status: string): void => {
  if (status === 'revoked') db.exec(`UPDATE email_connections SET status = 'revoked', token_ct = NULL, token_iv = NULL, key_id = NULL WHERE id = '${id}'`)
  else db.exec(`UPDATE email_connections SET status = '${status}' WHERE id = '${id}'`)
}

beforeEach(async () => {
  db = await createBudgetDb()
  KEY = makeKey()
  seq = 0
  await addConn()
})

// ---------- the backfill ----------
describe('backfill order and page', () => {
  it('goes applied, then suggested, then unmatched (then the rest), each newest first', async () => {
    const m = memKv()
    const un = addRcpt({ status: 'unmatched', emailDate: '2026-11-20' })
    const su = addRcpt({ status: 'suggested', emailDate: '2026-11-25' })
    const apOld = addRcpt({ status: 'applied', emailDate: '2026-11-01' })
    const apNew = addRcpt({ status: 'applied', emailDate: '2026-11-28' })
    const nt = addRcpt({ status: 'no_total', emailDate: '2026-11-29' })
    const dm = addRcpt({ status: 'dismissed', emailDate: '2026-11-30' })
    const net = makeNet()
    const out = await fill(makeEnv(m), net)
    expect(net.gets).toEqual([apNew.gmail, apOld.gmail, su.gmail, un.gmail, nt.gmail, dm.gmail])
    expect(out).toMatchObject({ examined: 6, stored: 6, markers: 0, code: null })
    expect(copyOf(m, apNew.id)).toMatchObject({ v: 1, kind: 'text', body: expect.stringContaining('Fake Mart') })
    expect(stateOf(m)).toMatchObject({ stage: S.BACKFILL_STATUSES.length, doneAt: NOW.toISOString() })
  })

  it('breaks ties on the same email date by id, newest first', async () => {
    const m = memKv()
    const a = addRcpt({ emailDate: '2026-11-10', n: 1 })
    const b = addRcpt({ emailDate: '2026-11-10', n: 2 })
    const net = makeNet()
    await fill(makeEnv(m), net)
    expect(net.gets).toEqual([b.gmail, a.gmail])
  })

  it('copies nothing for a connection still on consent v1, and starts once it is v2', async () => {
    const m = memKv()
    const r = addRcpt({ status: 'applied', emailDate: '2026-11-28' })
    db.exec(`UPDATE email_connections SET consent_version = 1 WHERE id = '${CONN}'`)
    const net = makeNet()
    expect(await fill(makeEnv(m), net)).toMatchObject({ examined: 0, stored: 0, markers: 0, code: null })
    expect(net.gets).toEqual([])
    expect(m.map.size).toBe(0)
    db.exec(`UPDATE email_connections SET consent_version = 2 WHERE id = '${CONN}'`)
    const net2 = makeNet()
    expect(await fill(makeEnv(m), net2)).toMatchObject({ examined: 1, stored: 1 })
    expect(copyOf(m, r.id)).toMatchObject({ v: 1, kind: 'text' })
  })

  it('examines at most RECEIPTS_ORIGINALS_PER_RUN (20) per run and picks up where it stopped', async () => {
    const m = memKv()
    const rows = Array.from({ length: 25 }, (_, i) => addRcpt({ emailDate: `2026-11-${String(i + 1).padStart(2, '0')}`, n: 100 + i })).reverse() // newest first
    const net = makeNet()
    const first = await fill(makeEnv(m), net)
    expect(first.examined).toBe(20)
    expect(net.gets).toEqual(rows.slice(0, 20).map((r) => r.gmail))
    expect(stateOf(m)).toMatchObject({ stage: 0, emailDate: '2026-11-06', id: rows[19].id })
    const net2 = makeNet()
    const second = await fill(makeEnv(m), net2, new Date(NOW.getTime() + 3_600_000))
    expect(net2.gets).toEqual(rows.slice(20).map((r) => r.gmail))
    expect(second.examined).toBe(5)
    expect(stateOf(m)?.stage).toBe(S.BACKFILL_STATUSES.length)
  })

  it('honours a smaller RECEIPTS_ORIGINALS_PER_RUN and clamps a huge one to 50', async () => {
    const m = memKv()
    for (let i = 0; i < 60; i++) addRcpt({ emailDate: '2026-11-01', n: 200 + i })
    const small = makeNet()
    await fill(makeEnv(m, { RECEIPTS_ORIGINALS_PER_RUN: '3' }), small)
    expect(small.gets).toHaveLength(3)
    const m2 = memKv()
    const big = makeNet()
    await fill(makeEnv(m2, { RECEIPTS_ORIGINALS_PER_RUN: '9999' }), big)
    expect(big.gets).toHaveLength(50)
  })

  it('never reads skipped, pending or error receipts, another connection, an upload, or one past its retention', async () => {
    const m = memKv()
    await addConn(CONN_B)
    const ok = addRcpt({ status: 'applied' })
    addRcpt({ status: 'skipped' })
    addRcpt({ status: 'pending' })
    addRcpt({ status: 'error' })
    addRcpt({ conn: CONN_B })
    addRcpt({ emailDate: '2026-05-01' }) // dated more than 183 days before NOW (stored recently: retention counts from the email's date)
    db.sqlite.prepare(`INSERT INTO receipts (id, uploader_email, email_date, status, created_at, updated_at, updated_by, source, image_sha256)
      VALUES (?, ?, '2026-12-01', 'applied', ?, ?, 'u', 'upload', ?)`).run(rid(900), OWNER, NOW.toISOString(), NOW.toISOString(), 'a'.repeat(64))
    const net = makeNet()
    const out = await fill(makeEnv(m), net)
    expect(net.gets).toEqual([ok.gmail])
    expect(out.examined).toBe(1)
  })

  it('does not fetch a message again when its copy or marker already exists, and still moves on', async () => {
    const m = memKv()
    const had = addRcpt({ emailDate: '2026-11-20' })
    const todo = addRcpt({ emailDate: '2026-11-10' })
    m.map.set(originalKey(CONN, had.id), JSON.stringify({ v: 1, kind: 'none', at: NOW.toISOString() }))
    const net = makeNet()
    const out = await fill(makeEnv(m), net)
    expect(net.gets).toEqual([todo.gmail])
    expect(out.examined).toBe(2)
    expect(copyOf(m, had.id)?.kind).toBe('none') // untouched
  })

  it('stores each copy with the receipt\'s own absolute expiry (183 days after the email date)', async () => {
    const m = memKv()
    const created = new Date('2026-11-20T00:00:00.000Z')
    const r = addRcpt({ emailDate: '2026-11-20' })
    await fill(makeEnv(m), makeNet())
    const put = m.puts.find((p) => p.key === originalKey(CONN, r.id))!
    expect(put.opts).toEqual({ expiration: Math.floor(created.getTime() / 1000) + 183 * 86_400 })
  })
})

describe('backfill cursor and weekly rescan', () => {
  it('writes the cursor only when something moved, and a finished pass waits a week', async () => {
    const m = memKv()
    addRcpt()
    const net = makeNet()
    await fill(makeEnv(m), net)
    const done = stateOf(m)!
    expect(done.stage).toBe(S.BACKFILL_STATUSES.length)
    expect(done.doneAt).toBe(NOW.toISOString())
    // within the week: no D1 read, no Gmail call, no KV write
    const putsBefore = m.puts.length
    const stmtsBefore = db.statements.length
    const net2 = makeNet()
    const out = await fill(makeEnv(m), net2, new Date(NOW.getTime() + RESCAN_MS - 1000))
    expect(out).toMatchObject({ examined: 0, stored: 0, markers: 0 })
    expect(net2.urls).toEqual([])
    expect(m.puts).toHaveLength(putsBefore)
    expect(db.statements).toHaveLength(stmtsBefore)
  })

  it('rescans after a week: refetches a message whose copy is missing, skips one that has it, and finishes again', async () => {
    const m = memKv()
    const a = addRcpt({ emailDate: '2026-11-20' })
    const b = addRcpt({ emailDate: '2026-11-10' })
    await fill(makeEnv(m), makeNet())
    m.map.delete(originalKey(CONN, b.id)) // lost (an ingest-time store failure, say)
    const later = new Date(NOW.getTime() + RESCAN_MS + 1000)
    const net = makeNet()
    await fill(makeEnv(m), net, later)
    expect(net.gets).toEqual([b.gmail])
    expect(copyOf(m, a.id)?.kind).toBe('text')
    expect(copyOf(m, b.id)?.kind).toBe('text')
    expect(stateOf(m)).toMatchObject({ stage: S.BACKFILL_STATUSES.length, doneAt: later.toISOString() })
  })

  it('treats an unreadable cursor as no cursor (starts from the newest)', async () => {
    const m = memKv()
    const r = addRcpt()
    m.map.set(fillKey(CONN), '{not json')
    const net = makeNet()
    await fill(makeEnv(m), net)
    expect(net.gets).toEqual([r.gmail])
  })
})

describe('backfill markers and bounded outcomes', () => {
  it('a Gmail 404 writes a gone marker with the absolute expiry and the cursor moves on', async () => {
    const m = memKv()
    const gone = addRcpt({ emailDate: '2026-11-20' })
    const next = addRcpt({ emailDate: '2026-11-10' })
    const net = makeNet()
    net.plan.set(gone.gmail, 404)
    const out = await fill(makeEnv(m), net)
    expect(copyOf(m, gone.id)).toMatchObject({ v: 1, kind: 'gone' })
    expect(m.puts.find((p) => p.key === originalKey(CONN, gone.id))!.opts).toMatchObject({ expiration: expect.any(Number) })
    expect(copyOf(m, next.id)?.kind).toBe('text')
    expect(out).toMatchObject({ examined: 2, stored: 1, markers: 1 })
  })

  it('a 410 is gone too', async () => {
    const m = memKv()
    const r = addRcpt()
    const net = makeNet()
    net.plan.set(r.gmail, 410)
    await fill(makeEnv(m), net)
    expect(copyOf(m, r.id)?.kind).toBe('gone')
  })

  it('a message with nothing readable gets a none marker (never retried)', async () => {
    const m = memKv()
    const r = addRcpt()
    const net = makeNet()
    net.plan.set(r.gmail, { payload: { mimeType: 'multipart/mixed', parts: [] } })
    const out = await fill(makeEnv(m), net)
    expect(copyOf(m, r.id)).toMatchObject({ v: 1, kind: 'none' })
    expect(out.markers).toBe(1)
  })

  it('a message Gmail will not give (400) or answers with garbage gets a none marker', async () => {
    const m = memKv()
    const bad = addRcpt({ emailDate: '2026-11-20' })
    const garbage = addRcpt({ emailDate: '2026-11-10' })
    const net = makeNet()
    net.plan.set(bad.gmail, 400)
    net.plan.set(garbage.gmail, { payload: 'not an object' })
    await fill(makeEnv(m), net)
    expect(copyOf(m, bad.id)?.kind).toBe('none')
    expect(copyOf(m, garbage.id)?.kind).toBe('none')
  })

  it('a server error strikes the message; the third strike writes a none marker and moves on', async () => {
    const m = memKv()
    const flaky = addRcpt({ emailDate: '2026-11-20' })
    const fine = addRcpt({ emailDate: '2026-11-10' })
    const net = makeNet()
    net.plan.set(flaky.gmail, 500)
    expect(MAX_DEFERRALS).toBe(3)
    const r1 = await fill(makeEnv(m), net, NOW)
    expect(r1).toMatchObject({ examined: 0, code: 'server_error' })
    expect(copyOf(m, flaky.id)).toBeNull()
    expect(stateOf(m)?.defer).toEqual({ [flaky.id]: 1 })
    expect(stateOf(m)).toMatchObject({ stage: 0, emailDate: '9999-12-31' }) // the cursor did not pass it
    await fill(makeEnv(m), net, new Date(NOW.getTime() + 3_600_000))
    expect(stateOf(m)?.defer).toEqual({ [flaky.id]: 2 })
    expect(copyOf(m, flaky.id)).toBeNull()
    const r3 = await fill(makeEnv(m), net, new Date(NOW.getTime() + 7_200_000))
    expect(copyOf(m, flaky.id)).toMatchObject({ kind: 'none' })
    expect(copyOf(m, fine.id)?.kind).toBe('text')
    expect(r3.code).toBeNull()
    expect(stateOf(m)?.defer).toBeUndefined()
  })

  it('a message that recovers clears its strike', async () => {
    const m = memKv()
    const r = addRcpt()
    const net = makeNet()
    net.plan.set(r.gmail, 503)
    await fill(makeEnv(m), net)
    expect(stateOf(m)?.defer).toEqual({ [r.id]: 1 })
    net.plan.delete(r.gmail)
    await fill(makeEnv(m), net, new Date(NOW.getTime() + 3_600_000))
    expect(copyOf(m, r.id)?.kind).toBe('text')
    expect(stateOf(m)?.defer).toBeUndefined()
  })

  it('an image attachment that keeps failing with a server error is struck out too (a none marker on the third run)', async () => {
    const m = memKv()
    const r = addRcpt()
    const net = makeNet()
    net.plan.set(r.gmail, { payload: { mimeType: 'multipart/related', parts: [
      { mimeType: 'text/html', body: { data: b64url('<p>Total</p><img src="cid:logo@example.test">') } },
      { mimeType: 'image/png', headers: [{ name: 'Content-ID', value: '<logo@example.test>' }], body: { size: 16, attachmentId: 'ATT_logo' } },
    ] } })
    const base = net.fetch
    net.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => (String(url).includes('/attachments/') ? new Response('{}', { status: 500 }) : base(url, init))) as unknown as typeof fetch
    for (let i = 0; i < 3; i++) await fill(makeEnv(m), net, new Date(NOW.getTime() + i * 3_600_000))
    expect(copyOf(m, r.id)).toMatchObject({ kind: 'none' })
    expect(stateOf(m)?.stage).toBe(S.BACKFILL_STATUSES.length)
  })

  it('a rate limit or a network error ends the run with no marker and no server-error strike', async () => {
    const m = memKv()
    const r = addRcpt({ emailDate: '2026-11-20' })
    addRcpt({ emailDate: '2026-11-10' })
    const net = makeNet()
    net.plan.set(r.gmail, 429)
    const out = await fill(makeEnv(m), net)
    expect(out).toMatchObject({ examined: 0, markers: 0, code: 'rate_limited' })
    expect(net.gets).toHaveLength(1) // it did not go on to the next message
    expect(copyOf(m, r.id)).toBeNull()
    expect(m.puts.map((p) => p.key)).toEqual([fillKey(CONN)]) // only the cursor, which carries the stop count
    expect(stateOf(m)).toMatchObject({ stage: 0, emailDate: '9999-12-31', defer: { [`s:${r.id}`]: 1 } })
  })

  it.each([[429, 'rate_limited'], [401, 'needs_reconnect']])('a message that ends %i runs in a row is skipped past after MAX_STOPS, with no marker; the weekly rescan retries it', async (status, code) => {
    expect(MAX_STOPS).toBe(6)
    const m = memKv()
    const stuck = addRcpt({ emailDate: '2026-11-20' })
    const fine = addRcpt({ emailDate: '2026-11-10' })
    const net = makeNet()
    net.plan.set(stuck.gmail, status)
    for (let i = 0; i < MAX_STOPS - 1; i++) {
      const out = await fill(makeEnv(m), net, new Date(NOW.getTime() + i * 3_600_000))
      expect(out.code).toBe(code)
      expect(copyOf(m, fine.id)).toBeNull() // still held behind the stuck message
      expect(stateOf(m)?.defer).toEqual({ [`s:${stuck.id}`]: i + 1 })
    }
    const last = await fill(makeEnv(m), net, new Date(NOW.getTime() + (MAX_STOPS - 1) * 3_600_000))
    expect(last.code).toBeNull()
    expect(copyOf(m, fine.id)?.kind).toBe('text') // the backfill moved on
    expect(copyOf(m, stuck.id)).toBeNull() // no marker: the weekly rescan may still copy it
    expect(stateOf(m)?.stage).toBe(S.BACKFILL_STATUSES.length)
    expect(stateOf(m)?.defer).toBeUndefined()
    net.plan.delete(stuck.gmail)
    await fill(makeEnv(m), net, new Date(NOW.getTime() + RESCAN_MS + 7 * 3_600_000))
    expect(copyOf(m, stuck.id)?.kind).toBe('text')
  })

  it('stops with a code and no marker when the connection token cannot be used', async () => {
    const m = memKv()
    const r = addRcpt()
    const out = await fill(makeEnv(m, { RECEIPTS_TOKEN_KEY: sec(makeKey()) }), makeNet())
    expect(out.code).toBe('no_gmail')
    expect(copyOf(m, r.id)).toBeNull()
  })

  it('the backfill follows a run only when the Gmail side worked', () => {
    expect(backfillMayFollow(null)).toBe(true)
    expect(backfillMayFollow('daily_cap')).toBe(true)
    expect(backfillMayFollow('needs_reconnect')).toBe(false)
    expect(backfillMayFollow('rate_limited')).toBe(false)
  })
})

describe('backfill and a disconnect', () => {
  it('a disconnect while a run is going writes nothing after it: no copy, no marker, no cursor', async () => {
    const m = memKv()
    const rows = [addRcpt({ emailDate: '2026-11-30' }), addRcpt({ emailDate: '2026-11-20' }), addRcpt({ emailDate: '2026-11-10' })]
    const net = makeNet()
    net.onGet = (_id, n) => { if (n === 2) setStatus(CONN, 'revoked') } // the owner disconnects while the second message is being read
    const out = await fill(makeEnv(m), net)
    expect(copyOf(m, rows[0].id)?.kind).toBe('text') // written before the disconnect
    expect(copyOf(m, rows[1].id)).toBeNull()
    expect(copyOf(m, rows[2].id)).toBeNull()
    expect(m.map.has(fillKey(CONN))).toBe(false)
    expect(m.puts).toHaveLength(1)
    expect(out.code).toBe('not_active')
    expect(net.gets).toHaveLength(2)
  })

  it('a disconnect before the 404 marker is written writes no marker either', async () => {
    const m = memKv()
    const r = addRcpt()
    const net = makeNet()
    net.plan.set(r.gmail, 404)
    net.onGet = () => setStatus(CONN, 'revoked')
    await fill(makeEnv(m), net)
    expect(m.puts).toHaveLength(0)
  })

  it.each(['revoked', 'paused'])('a %s connection is not backfilled', async (st) => {
    const m = memKv()
    setStatus(CONN, st)
    addRcpt()
    const net = makeNet()
    const out = await fill(makeEnv(m), net)
    expect(net.gets).toEqual([])
    expect(m.puts).toEqual([])
    expect(out.code).toBe('no_gmail')
  })
})

describe('backfill guarantees', () => {
  it('is a no-op with the kill switch off, with no KV bound, or with a per-run of 0', async () => {
    for (const over of [{ RECEIPTS_ORIGINALS: '0' }, { RECEIPTS_ORIGINALS: undefined }, { RECEIPTS_ORIGINALS_PER_RUN: '0' }] as Partial<Env>[]) {
      const m = memKv()
      addRcpt()
      const net = makeNet()
      const before = db.statements.length
      const out = await fill(makeEnv(m, over), net)
      expect(out).toMatchObject({ examined: 0, stored: 0, markers: 0 })
      expect(net.urls).toEqual([])
      expect(m.ops).toBe(0)
      expect(db.statements).toHaveLength(before)
      db.exec('DELETE FROM receipts')
    }
    const net = makeNet()
    addRcpt()
    await backfillOriginals({ ...makeEnv(memKv()), RECEIPT_IMAGES_KV: undefined }, CONN, { fetch: net.fetch, now: () => NOW })
    expect(net.urls).toEqual([])
  })

  it('makes no D1 write and no Claude call', async () => {
    const m = memKv()
    addRcpt({ emailDate: '2026-11-20' })
    const gone = addRcpt({ emailDate: '2026-11-10' })
    const net = makeNet()
    net.plan.set(gone.gmail, 404)
    const stmtsBefore = db.statements.length
    const rowsBefore = JSON.stringify(db.all('SELECT * FROM receipts ORDER BY id'))
    await fill(makeEnv(m), net)
    const ran = db.statements.slice(stmtsBefore)
    expect(ran.length).toBeGreaterThan(0)
    for (const sql of ran) expect(sql.trim()).toMatch(/^SELECT\b/i)
    expect(JSON.stringify(db.all('SELECT * FROM receipts ORDER BY id'))).toBe(rowsBefore)
    expect(net.urls.some((u) => u.includes('anthropic'))).toBe(false)
    expect(net.urls.every((u) => u.startsWith('https://oauth2.googleapis.com/') || u.startsWith('https://gmail.googleapis.com/'))).toBe(true)
  })

  it('reads one bounded page per stage through idx_rcpt_review: seek on the index, no sort, no table scan', () => {
    const plan = db.explain(S.BACKFILL_CANDIDATES_SQL, [CONN, 'applied', '9999-12-31', '~', '2026-01-01', 20]).join('\n')
    // the whole keyset position (email_date and id) is in the index range, so the page starts at the cursor
    expect(plan.trim()).toBe('SEARCH receipts USING INDEX idx_rcpt_review (connection_id=? AND status=? AND email_date>? AND (email_date,id)<(?,?))')
    expect(plan).not.toMatch(/TEMP B-TREE/)
    expect(plan).not.toMatch(/SCAN receipts/)
  })

  it('asks D1 for at most what is left of the run\'s allowance', async () => {
    const m = memKv()
    for (let i = 0; i < 4; i++) addRcpt({ n: 300 + i })
    const spy = vi.spyOn(db.d1, 'prepare')
    await fill(makeEnv(m, { RECEIPTS_ORIGINALS_PER_RUN: '3' }), makeNet())
    spy.mockRestore()
    const sql = db.statements.filter((s) => s === S.BACKFILL_CANDIDATES_SQL)
    expect(sql.length).toBeGreaterThan(0)
    expect(sql.length).toBeLessThanOrEqual(2) // one page for the stage, then (3 rows asked, 3 returned) no more this run
  })
})

// ---------- the purge ----------
const seedCopies = (m: MemKv, n: number, id = CONN): void => { for (let i = 0; i < n; i++) m.map.set(originalKey(id, rid(i)), '{}') }

describe('purgeOriginals', () => {
  it('deletes every copy of the connection and its cursor, in pages, and nothing else', async () => {
    const m = memKv()
    seedCopies(m, 250)
    seedCopies(m, 3, CONN_B)
    m.map.set(fillKey(CONN), '{}')
    m.map.set(fillKey(CONN_B), '{}')
    m.map.set(historyKey(CONN), '{}')
    m.map.set(historyKey(CONN_B), '{}')
    m.map.set(`img/${rid(1)}.jpg`, 'photo')
    const out = await purgeOriginals(m.kv, CONN)
    expect(out).toEqual({ deleted: 250, complete: true })
    expect(m.map.has(historyKey(CONN))).toBe(false) // the history scan's cursor goes with the copies
    expect(m.map.has(historyKey(CONN_B))).toBe(true)
    expect([...m.map.keys()].filter((k) => k.startsWith(`mail/${CONN}/`))).toEqual([])
    expect(m.map.has(fillKey(CONN))).toBe(false)
    expect([...m.map.keys()].filter((k) => k.startsWith(`mail/${CONN_B}/`))).toHaveLength(3)
    expect(m.map.has(fillKey(CONN_B))).toBe(true)
    expect(m.map.has(`img/${rid(1)}.jpg`)).toBe(true)
    expect(m.ops).toBeLessThanOrEqual(PURGE_MAX_OPS)
  })

  it('pages with the list cursor, so a list that lags behind deletes still purges more than 100 copies in one call', async () => {
    const m = memKv()
    m.lagDeletes = true
    seedCopies(m, 250)
    m.map.set(fillKey(CONN), '{}')
    const out = await purgeOriginals(m.kv, CONN)
    expect(out).toEqual({ deleted: 250, complete: true })
    expect([...m.map.keys()]).toEqual([])
  })

  it('does not delete a cursor key that is not there', async () => {
    const m = memKv()
    seedCopies(m, 2)
    await purgeOriginals(m.kv, CONN)
    expect(m.deletes).not.toContain(fillKey(CONN))
  })

  it('is complete and cheap on a connection with nothing stored', async () => {
    const m = memKv()
    expect(await purgeOriginals(m.kv, CONN)).toEqual({ deleted: 0, complete: true })
  })

  it('stops at its operation budget, reports incomplete, keeps the cursor for the next pass, and a later call finishes', async () => {
    const m = memKv()
    seedCopies(m, 250)
    m.map.set(fillKey(CONN), '{}')
    const first = await purgeOriginals(m.kv, CONN, 60)
    expect(first.complete).toBe(false)
    expect(first.deleted).toBeGreaterThan(0)
    expect(first.deleted).toBeLessThan(250)
    expect(m.ops).toBeLessThanOrEqual(60)
    expect(m.map.has(fillKey(CONN))).toBe(true)
    let guard = 0
    let last = first
    while (!last.complete && guard++ < 10) last = await purgeOriginals(m.kv, CONN, 60)
    expect(last.complete).toBe(true)
    expect(m.map.size).toBe(0)
  })

  it('never throws when KV fails: it reports incomplete', async () => {
    const m = memKv()
    seedCopies(m, 5)
    m.failDelete = true
    expect(await purgeOriginals(m.kv, CONN)).toMatchObject({ complete: false })
  })

  it('does not match another connection whose id shares a prefix', async () => {
    const m = memKv()
    m.map.set(`mail/${CONN}x/${rid(1)}`, '{}')
    seedCopies(m, 2)
    await purgeOriginals(m.kv, CONN)
    expect([...m.map.keys()]).toEqual([`mail/${CONN}x/${rid(1)}`])
  })
})

describe('the purge on disconnect', () => {
  const post = (id: string) => new Request('https://receipts.internal/disconnect', { method: 'POST', body: JSON.stringify({ connectionId: id }) })
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 }))) })

  it('POST /disconnect deletes the connection\'s copies and cursor after the answer (waitUntil), and only that connection\'s', async () => {
    const m = memKv()
    seedCopies(m, 30)
    seedCopies(m, 2, CONN_B)
    m.map.set(fillKey(CONN), '{}')
    const pending: Promise<unknown>[] = []
    const res = await handleDisconnect(post(CONN), makeEnv(m), { waitUntil: (p) => { pending.push(p) } })
    expect(res.status).toBe(200)
    await Promise.all(pending)
    expect([...m.map.keys()].filter((k) => k.includes(CONN))).toEqual([])
    expect([...m.map.keys()].filter((k) => k.startsWith(`mail/${CONN_B}/`))).toHaveLength(2)
  })

  it('purges on every disconnect, whatever the revoke does (no key configured, no stored token, kill switch off)', async () => {
    for (const over of [{ RECEIPTS_TOKEN_KEY: undefined }, { RECEIPTS_ORIGINALS: '0' }] as Partial<Env>[]) {
      const m = memKv()
      seedCopies(m, 4)
      const res = await handleDisconnect(post(CONN), makeEnv(m, over)) // no ctx: awaited
      expect(res.status).toBe(200)
      expect(m.map.size).toBe(0)
    }
    const m = memKv()
    seedCopies(m, 4, CONN_B)
    await handleDisconnect(post(CONN_B), makeEnv(m)) // no such connection row
    expect(m.map.size).toBe(0)
  })

  it('a bad request purges nothing', async () => {
    const m = memKv()
    seedCopies(m, 4)
    const res = await handleDisconnect(post('../etc'), makeEnv(m))
    expect(res.status).toBe(400)
    expect(m.map.size).toBe(4)
  })

  it('a KV failure never changes the answer', async () => {
    const m = memKv()
    seedCopies(m, 4)
    m.failDelete = true
    const res = await handleDisconnect(post(CONN), makeEnv(m))
    expect(res.status).toBe(200)
  })
})

describe('the cron purge of revoked connections', () => {
  it('purges every revoked connection (not an active one), also with the kill switch off', async () => {
    const m = memKv()
    await addConn(CONN_B, 'revoked')
    seedCopies(m, 10, CONN_B)
    m.map.set(fillKey(CONN_B), '{}')
    seedCopies(m, 3, CONN) // active: stays
    await purgeRevoked(makeEnv(m, { RECEIPTS_ORIGINALS: '0' }))
    expect([...m.map.keys()].filter((k) => k.includes(CONN_B))).toEqual([])
    expect([...m.map.keys()].filter((k) => k.startsWith(`mail/${CONN}/`))).toHaveLength(3)
  })

  it('leftovers beyond one pass\'s budget are cleaned by the next hourly ticks, and a copy put just before the disconnect landed too', async () => {
    const m = memKv()
    await db.sqlite.exec(`DELETE FROM email_connections WHERE id = '${CONN}'`)
    await addConn(CONN, 'revoked')
    seedCopies(m, 1000)
    const env = makeEnv(m)
    let runs = 0
    while ([...m.map.keys()].some((k) => k.startsWith('mail/')) && runs < 6) {
      await handleScheduled(env, NOW)
      runs++
    }
    expect(runs).toBeGreaterThan(1) // 1000 keys do not fit one pass
    expect(runs).toBeLessThanOrEqual(4)
    // a run that read a message just before the disconnect landed leaves one more copy: the next cron removes it
    m.map.set(originalKey(CONN, rid(5000)), '{}')
    await handleScheduled(env, NOW)
    expect(m.map.size).toBe(0)
  })

  it('keeps going when one connection\'s purge fails', async () => {
    const m = memKv()
    await addConn(CONN_B, 'revoked')
    seedCopies(m, 2, CONN_B)
    m.failDelete = true
    await expect(purgeRevoked(makeEnv(m))).resolves.toBeUndefined()
  })
})

describe('the cron runs the backfill after each connection\'s run', () => {
  it('a mail-tick run on an active connection with nothing new in Gmail backfills its old receipts', async () => {
    const m = memKv()
    const r = addRcpt()
    const net = makeNet()
    // Gmail list for the normal run answers an empty page; the message get answers the text mail
    const base = net.fetch
    net.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => (String(url).includes('/messages?') ? new Response(JSON.stringify({})) : base(url, init))) as unknown as typeof fetch
    vi.stubGlobal('fetch', net.fetch)
    await handleScheduled(makeEnv(m, { RECEIPTS_MODEL: 'test-model', RECEIPTS_ANTHROPIC_KEY: sec('fake-anthropic-key') }), MAIL_TICK)
    expect(copyOf(m, r.id)?.kind).toBe('text')
  })
})

describe('GET /original for a receipt without a copy', () => {
  const get = (m: MemKv, id: string) => handleFetch(new Request(`https://receipts.internal/original?id=${id}`, { headers: { 'x-budget-email': OWNER } }), makeEnv(m), ctx)
  it('answers pending while the backfill will still copy it, and not_found for one it never will', async () => {
    const m = memKv()
    for (const status of ['applied', 'suggested', 'unmatched', 'no_total', 'dismissed', 'pending']) {
      const r = addRcpt({ status })
      const res = await get(m, r.id)
      expect([status, res.status, await res.json()]).toEqual([status, 404, { code: 'pending' }])
    }
    for (const status of ['skipped', 'error']) {
      const r = addRcpt({ status })
      const res = await get(m, r.id)
      expect([status, res.status, await res.json()]).toEqual([status, 404, { code: 'not_found' }])
    }
  })

  it('answers not_found, with no KV read, for a receipt on a revoked connection (copy or no copy); a paused one still answers pending', async () => {
    const m = memKv()
    const none = addRcpt({ status: 'applied' })
    const kept = addRcpt({ status: 'applied' })
    m.map.set(originalKey(CONN, kept.id), JSON.stringify({ v: 1, kind: 'html', body: '<p>kept</p>', at: NOW.toISOString() }))
    setStatus(CONN, 'paused')
    const res0 = await get(m, none.id)
    expect([res0.status, await res0.json()]).toEqual([404, { code: 'pending' }])
    setStatus(CONN, 'revoked')
    const spy = vi.spyOn(m.kv, 'get')
    for (const r of [none, kept]) {
      const res = await get(m, r.id)
      expect([res.status, await res.json()]).toEqual([404, { code: 'not_found' }])
    }
    expect(spy).not.toHaveBeenCalled() // refused from the row query alone, before KV
  })
})
