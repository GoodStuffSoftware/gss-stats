// The kept email original: the KV store (key, absolute expiration), the ingest step and GET /original.
// Everything is made up: example.test addresses, fake merchants, fake ids and image bytes, in-memory KV.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import type { GmailPart } from '../src/bodyText'
import { GmailError } from '../src/gmail'
import { handleFetch, ROUTES } from '../src/index'
import { HTML_MAX_BYTES } from '../src/originalHtml'
import { expirationOf, getOriginal, ingestOriginal, isExpired, ORIGINAL_ROW_SQL, originalKey, putOriginal, type StoredOriginal } from '../src/originalStore'
import type { Env } from '../src/run'
import * as S from '../src/store'

const NOW = new Date('2026-12-05T10:00:00.000Z')
const DAY = 86_400_000
const CONN = 'c0123456789abcdef'
const OWNER = 'user-a@example.test'
const GMAIL_ID = '18c3f2a9b7d4e600'
const RID = 'r00112233445566aa'

const b64url = (s: string | Uint8Array) => Buffer.from(typeof s === 'string' ? Buffer.from(s, 'utf8') : s).toString('base64url')
const sec = (v: string) => ({ get: async () => v })
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8])

const htmlMail = (h: string): GmailPart => ({ mimeType: 'text/html', body: { data: b64url(h) } })
const textMail = (t: string): GmailPart => ({ mimeType: 'text/plain', body: { data: b64url(t) } })
const logoMail = (): GmailPart => ({
  mimeType: 'multipart/related',
  parts: [
    htmlMail('<p>Total <b>$12.34</b></p><img src="cid:logo@example.test" alt="Fake Mart">'),
    { mimeType: 'image/png', headers: [{ name: 'Content-ID', value: '<logo@example.test>' }], body: { size: PNG.length, attachmentId: 'ATT_logo' } },
  ],
})

interface MemKv { kv: KVNamespace; map: Map<string, string>; puts: Array<{ key: string; opts: unknown }>; failGet: boolean; failPut: boolean }
function memKv(): MemKv {
  const m: MemKv = { map: new Map(), puts: [], failGet: false, failPut: false, kv: undefined as never }
  m.kv = {
    put: async (k: string, v: string, opts?: unknown) => {
      if (m.failPut) throw new Error('kv down')
      m.map.set(k, v)
      m.puts.push({ key: k, opts })
    },
    get: async (k: string) => {
      if (m.failGet) throw new Error('kv down')
      return m.map.get(k) ?? null
    },
  } as unknown as KVNamespace
  return m
}

function fakeGmail(impl: (m: string, a: string) => Promise<Uint8Array> = async () => PNG) {
  const getAttachment = vi.fn(impl)
  return { getAttachment }
}

const baseEnv = (mem: MemKv, over: Partial<Env> = {}): Env => ({ BUDGET_DB: undefined as never, RECEIPT_IMAGES_KV: mem.kv, RECEIPTS_ORIGINALS: '1', RECEIPTS_IMAGE_KEEP_DAYS: '183', ...over })
const created = (ms: number): string => new Date(ms).toISOString()
const ingest = (env: Env, gmail: ReturnType<typeof fakeGmail>, payload: GmailPart, createdAtIso = created(NOW.getTime())) =>
  ingestOriginal(env, gmail, { connectionId: CONN, receiptId: RID, gmailMsgId: GMAIL_ID, createdAtIso, payload }, NOW.getTime())
const stored = (mem: MemKv): StoredOriginal => JSON.parse(mem.map.get(originalKey(CONN, RID))!)

describe('expiration', () => {
  it('is created_at + 183 days, absolute, in epoch seconds', () => {
    const c = Date.parse('2026-12-01T12:00:00.000Z')
    expect(expirationOf(created(c), 183, NOW.getTime())).toBe(Math.floor(c / 1000) + 183 * 86_400)
  })
  it('is null (no put) with under a day left, and with an unreadable date', () => {
    const c = NOW.getTime() - 183 * DAY + 3_600_000 // one hour of retention left
    expect(expirationOf(created(c), 183, NOW.getTime())).toBeNull()
    expect(expirationOf(created(NOW.getTime() - 181 * DAY), 183, NOW.getTime())).not.toBeNull()
    expect(expirationOf('not a date', 183, NOW.getTime())).toBeNull()
  })
  it('isExpired flips at created_at + 183 days', () => {
    expect(isExpired(created(NOW.getTime() - 184 * DAY), 183, NOW.getTime())).toBe(true)
    expect(isExpired(created(NOW.getTime() - 182 * DAY), 183, NOW.getTime())).toBe(false)
  })
  it('putOriginal passes the absolute expiration, so a later store never extends it', async () => {
    const mem = memKv()
    const c = NOW.getTime() - 100 * DAY
    const v: StoredOriginal = { v: 1, kind: 'text', body: 'x', at: NOW.toISOString() }
    expect(await putOriginal(mem.kv, CONN, RID, created(c), 183, v, NOW.getTime())).toBe('stored')
    expect(mem.puts[0]).toEqual({ key: `mail/${CONN}/${RID}`, opts: { expiration: Math.floor(c / 1000) + 183 * 86_400 } })
  })
  it('getOriginal returns null for no key, junk, a wrong version, and a body-less html', async () => {
    const mem = memKv()
    expect(await getOriginal(mem.kv, CONN, RID)).toBeNull()
    for (const raw of ['not json', '{"v":2,"kind":"html","body":"x","at":"t"}', '{"v":1,"kind":"html","at":"t"}', '{"v":1,"kind":"weird","at":"t"}', 'null']) {
      mem.map.set(originalKey(CONN, RID), raw)
      expect(await getOriginal(mem.kv, CONN, RID)).toBeNull()
    }
  })
})

describe('ingestOriginal', () => {
  it('stores html, with an inline attachment image fetched read-only from Gmail', async () => {
    const mem = memKv(); const gmail = fakeGmail()
    expect(await ingest(baseEnv(mem), gmail, logoMail())).toBe('stored')
    expect(gmail.getAttachment).toHaveBeenCalledTimes(1)
    expect(gmail.getAttachment).toHaveBeenCalledWith(GMAIL_ID, 'ATT_logo')
    const v = stored(mem)
    expect(v).toMatchObject({ v: 1, kind: 'html', at: NOW.toISOString() })
    expect(v.body).toContain('<b>$12.34</b>')
    expect(v.body).toContain('data:image/png;base64,')
    expect(mem.puts[0].opts).toEqual({ expiration: Math.floor(NOW.getTime() / 1000) + 183 * 86_400 })
  })

  it('stores text for a plain-text mail, digits intact', async () => {
    const mem = memKv()
    expect(await ingest(baseEnv(mem), fakeGmail(), textMail('Fake Mart order 4111 total $12.34'))).toBe('stored')
    expect(stored(mem)).toMatchObject({ kind: 'text', body: 'Fake Mart order 4111 total $12.34' })
  })

  it('stores a too_large marker (no body) for an oversize html with no text part', async () => {
    const mem = memKv()
    expect(await ingest(baseEnv(mem), fakeGmail(), htmlMail('<p>' + 'x'.repeat(HTML_MAX_BYTES + 10) + '</p>'))).toBe('marker')
    expect(stored(mem)).toEqual({ v: 1, kind: 'too_large', at: NOW.toISOString() })
  })

  it('stores a body-less none marker (same expiration) when no original is readable, so it is never retried', async () => {
    const mem = memKv()
    expect(await ingest(baseEnv(mem), fakeGmail(), { mimeType: 'multipart/mixed', parts: [] })).toBe('nothing')
    expect(stored(mem)).toEqual({ v: 1, kind: 'none', at: NOW.toISOString() })
    expect(mem.puts[0].opts).toEqual({ expiration: Math.floor(NOW.getTime() / 1000) + 183 * 86_400 })
    const mem2 = memKv()
    expect(await ingest(baseEnv(mem2), fakeGmail(), textMail('   '))).toBe('nothing')
    expect(stored(mem2).kind).toBe('none')
  })

  it('the kill switch (anything but "1") and a missing KV store nothing and call nothing', async () => {
    for (const env of [baseEnv(memKv(), { RECEIPTS_ORIGINALS: '0' }), baseEnv(memKv(), { RECEIPTS_ORIGINALS: undefined }), baseEnv(memKv(), { RECEIPT_IMAGES_KV: undefined })]) {
      const gmail = fakeGmail()
      expect(await ingest(env, gmail, logoMail())).toBe('skipped')
      expect(gmail.getAttachment).not.toHaveBeenCalled()
    }
    const mem = memKv()
    await ingest(baseEnv(mem, { RECEIPTS_ORIGINALS: 'yes' }), fakeGmail(), textMail('hi there'))
    expect(mem.puts).toEqual([])
  })

  it('puts nothing with under a day of retention left, and never calls Gmail', async () => {
    const mem = memKv(); const gmail = fakeGmail()
    expect(await ingest(baseEnv(mem), gmail, logoMail(), created(NOW.getTime() - 183 * DAY + 3_600_000))).toBe('skipped')
    expect(mem.puts).toEqual([])
    expect(gmail.getAttachment).not.toHaveBeenCalled()
  })

  it('a Gmail 404 on an attachment fetch drops that image and still stores the html', async () => {
    const mem = memKv(); const gmail = fakeGmail(async () => { throw new GmailError('not_found') })
    expect(await ingest(baseEnv(mem), gmail, logoMail())).toBe('stored')
    expect(stored(mem).kind).toBe('html')
    expect(stored(mem).body).toContain('<b>$12.34</b>')
    expect(stored(mem).body).not.toContain('data:image')
  })

  it('a transient attachment failure (rate limit, 5xx, network, reconnect) stores nothing, so a later pass keeps the whole original', async () => {
    for (const code of ['rate_limited', 'server_error', 'network_error', 'needs_reconnect'] as const) {
      const mem = memKv(); const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
      expect(await ingest(baseEnv(mem), fakeGmail(async () => { throw new GmailError(code) }), logoMail())).toBe('deferred')
      expect(mem.puts).toEqual([])
      expect(spy.mock.calls.map((c) => String(c[0])).join('\n')).toContain(code)
      spy.mockRestore()
    }
  })

  it('a KV failure never throws: it is one logged code and nothing else', async () => {
    const mem = memKv(); mem.failPut = true
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await ingest(baseEnv(mem), fakeGmail(), textMail('hello there'))).toBe('skipped')
    expect(spy.mock.calls.map((c) => JSON.parse(String(c[0])))).toEqual([{ event: 'original_failed', code: 'store_failed' }])
    spy.mockRestore()
  })

  it('no address, Gmail id or merchant reaches a key or a log line', async () => {
    const mem = memKv(); const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await ingest(baseEnv(mem), fakeGmail(async () => { throw new GmailError('rate_limited') }), logoMail())
    await ingest(baseEnv(mem, {}), fakeGmail(), textMail(`Mail for ${OWNER} from Fake Mart`))
    const seen = [...mem.map.keys(), ...mem.puts.map((p) => p.key), ...spy.mock.calls.map((c) => String(c[0]))].join('\n')
    for (const secret of [OWNER, GMAIL_ID, 'Fake Mart', 'example.test']) expect(seen).not.toContain(secret)
    spy.mockRestore()
  })
})

// ---------- GET /original ----------
let db: FakeBudgetDb
const ctx = { waitUntil() {} } as unknown as ExecutionContext

async function addConn(): Promise<void> {
  db.sqlite.prepare(`INSERT INTO email_connections (id, owner_email, google_sub, status, token_ct, token_iv, key_id, scopes, consent_version, consented_at, created_at, updated_at)
    VALUES (?, ?, '1234567890', 'active', 'QUFBQUFBQUFBQUFBQUFBQQ==', 'QUFBQUFBQUFBQUFB', '0a1b2c3d', 'gmail.readonly', 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`).run(CONN, OWNER)
}
let n = 0
/** A made-up email receipt row dated (and created) at `at`; returns its id. */
async function addReceipt(at: Date): Promise<string> {
  n++
  const r = await S.insertReceipt(db.d1, { connectionId: CONN, gmailMsgId: (0x18c3f2a9b7d4e000n + BigInt(n)).toString(16), emailDate: at.toISOString().slice(0, 10), extracted: null, failureCode: 'extract_invalid' }, at)
  expect(r.inserted).toBe(true)
  return r.id
}
const get = (env: Env, id: string, email: string | null = OWNER, method = 'GET') =>
  handleFetch(new Request(`https://receipts.internal/original?id=${id}`, { method, headers: email ? { 'x-budget-email': email } : {} }), env, ctx)
const routeEnv = (mem: MemKv, over: Partial<Env> = {}): Env => ({ ...baseEnv(mem, over), BUDGET_DB: db.d1, RECEIPTS_ALLOWED_EMAILS: sec(OWNER) })
const answer = async (res: Response) => [res.status, await res.json()]
const put = (mem: MemKv, id: string, v: Partial<StoredOriginal>) => mem.map.set(originalKey(CONN, id), JSON.stringify({ v: 1, at: NOW.toISOString(), ...v }))

describe('GET /original', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    db = await createBudgetDb()
    await addConn()
  })
  afterEach(() => vi.useRealTimers())

  it('is a route in the table', () => {
    expect(Object.keys(ROUTES)).toContain('/original')
  })

  it('200 {kind, body} for html and for text', async () => {
    const mem = memKv()
    const a = await addReceipt(NOW); const b = await addReceipt(NOW)
    put(mem, a, { kind: 'html', body: '<p>Total <b>$9.99</b></p>' })
    put(mem, b, { kind: 'text', body: 'plain <b>text</b>' })
    expect(await answer(await get(routeEnv(mem), a))).toEqual([200, { kind: 'html', body: '<p>Total <b>$9.99</b></p>' }])
    expect(await answer(await get(routeEnv(mem), b))).toEqual([200, { kind: 'text', body: 'plain <b>text</b>' }])
  })

  it('404 pending when nothing is stored yet (and for an unreadable stored value)', async () => {
    const mem = memKv()
    const a = await addReceipt(NOW); const b = await addReceipt(NOW)
    mem.map.set(originalKey(CONN, b), 'garbage')
    expect(await answer(await get(routeEnv(mem), a))).toEqual([404, { code: 'pending' }])
    expect(await answer(await get(routeEnv(mem), b))).toEqual([404, { code: 'pending' }])
  })

  it('404 not_found for the none marker (nothing readable)', async () => {
    const mem = memKv()
    const a = await addReceipt(NOW)
    put(mem, a, { kind: 'none' })
    expect(await answer(await get(routeEnv(mem), a))).toEqual([404, { code: 'not_found' }])
  })

  it('404 gone and too_large for the markers', async () => {
    const mem = memKv()
    const a = await addReceipt(NOW); const b = await addReceipt(NOW)
    put(mem, a, { kind: 'gone' })
    put(mem, b, { kind: 'too_large' })
    expect(await answer(await get(routeEnv(mem), a))).toEqual([404, { code: 'gone' }])
    expect(await answer(await get(routeEnv(mem), b))).toEqual([404, { code: 'too_large' }])
  })

  it('404 expired from the email date (184 days old) even while the key is still there; 182 days old is served', async () => {
    const mem = memKv()
    const old = await addReceipt(new Date(NOW.getTime() - 184 * DAY)); const fresh = await addReceipt(new Date(NOW.getTime() - 182 * DAY))
    put(mem, old, { kind: 'html', body: '<p>old</p>' })
    put(mem, fresh, { kind: 'html', body: '<p>fresh</p>' })
    expect(await answer(await get(routeEnv(mem), old))).toEqual([404, { code: 'expired' }])
    expect((await get(routeEnv(mem), fresh)).status).toBe(200)
  })

  it('404 not_found for an unknown id, a malformed id, and a photo upload row', async () => {
    const mem = memKv()
    const up = S.newUploadId()
    await S.insertUploadReceipt(db.d1, { id: up, uploaderEmail: OWNER, imageSha256: '1'.padStart(64, '0'), imageBytes: 2048 }, NOW)
    put(mem, up, { kind: 'text', body: 'must not be served' })
    for (const id of ['r0000000000000000', 'nope', '', 'r00112233445566aa/../x', up]) {
      expect(await answer(await get(routeEnv(mem), id))).toEqual([404, { code: 'not_found' }])
    }
  })

  it('the kill switch: RECEIPTS_ORIGINALS other than "1" answers 404 not_found even with a stored copy', async () => {
    const mem = memKv()
    const a = await addReceipt(NOW)
    put(mem, a, { kind: 'html', body: '<p>kept</p>' })
    for (const v of ['0', '', undefined, 'true']) expect(await answer(await get(routeEnv(mem, { RECEIPTS_ORIGINALS: v }), a))).toEqual([404, { code: 'not_found' }])
    expect((await get(routeEnv(mem), a)).status).toBe(200)
  })

  it('with the switch off or no store bound the route answers not_found before any read, even for an old receipt or an unknown id', async () => {
    const mem = memKv()
    const old = await addReceipt(new Date(NOW.getTime() - 300 * DAY))
    for (const over of [{ RECEIPTS_ORIGINALS: '0' }, { RECEIPT_IMAGES_KV: undefined }]) {
      for (const id of [old, 'r0000000000000000']) expect(await answer(await get(routeEnv(mem, over), id))).toEqual([404, { code: 'not_found' }])
    }
  })

  it('is service-binding only: no identity header, an off-list address and the wrong method never reach the copy', async () => {
    const mem = memKv()
    const a = await addReceipt(NOW)
    put(mem, a, { kind: 'html', body: '<p>kept</p>' })
    expect((await get(routeEnv(mem), a, null)).status).toBe(403)
    expect((await get(routeEnv(mem), a, 'someone@example.test')).status).toBe(403)
    expect((await get(routeEnv(mem), a, OWNER, 'POST')).status).toBe(405)
    const noList = { ...routeEnv(mem), RECEIPTS_ALLOWED_EMAILS: undefined }
    expect((await get(noList, a)).status).toBe(503)
  })

  it('a KV read failure is a fixed 500 (Pages turns it into 502), never a stack or message', async () => {
    const mem = memKv(); mem.failGet = true
    const a = await addReceipt(NOW)
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await answer(await get(routeEnv(mem), a))).toEqual([500, { ok: false, code: 'server_error' }])
    spy.mockRestore()
  })

  it('reads the receipt by primary key only: one row read, one KV get, no write', async () => {
    const mem = memKv()
    const a = await addReceipt(NOW)
    put(mem, a, { kind: 'text', body: 'x' })
    const sqls: string[] = []
    const d1 = db.d1
    const spied = { ...d1, prepare: (sql: string) => { sqls.push(sql); return d1.prepare(sql) } } as unknown as D1Database
    await get({ ...routeEnv(mem), BUDGET_DB: spied }, a)
    expect(sqls.filter((s) => /^\s*SELECT/i.test(s)).length).toBe(sqls.length)
    expect(sqls.filter((s) => s === ORIGINAL_ROW_SQL).length).toBe(1)
    expect(db.explain(ORIGINAL_ROW_SQL, [a]).join(' | ')).toBe('SEARCH r USING INDEX sqlite_autoindex_receipts_1 (id=?) | CORRELATED SCALAR SUBQUERY 1 | SEARCH c USING INDEX sqlite_autoindex_email_connections_1 (id=?)')
  })
})
