// GET /api/budget/email/receipts/<id>/original: 403 off the allowlist, the owner, the other person (applied + RECEIPTS_SHARE + IMAGE_SHARE),
// one 404 for bad/missing/not allowed, Worker 200/404 passthrough and 502 otherwise, the exact headers, the links' originalUrl,
// mayViewOriginal's query plan and mayViewImage unchanged. Made-up data (example.com, fake hex ids); the RECEIPTS binding is a mock.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, insertTxn, type FakeBudgetDb } from '../../../_lib/testing/budgetDb'
import type { BudgetEnv } from '../../../_lib/budgetAccess'
import { VIEW_ACCESS_SQL, mayViewImage, mayViewOriginal } from '../../../_lib/receiptsDb'
import { onRequest as original } from './receipts/[id]/original'
import { onRequest as links } from './links'

const A = 'user-a@example.com'
const B = 'user-b@example.com'
const STRANGER = 'stranger@example.com'
const NOW = '2026-12-05T10:00:00.000Z'
const CONN_A = 'c0123456789abcdef'
const CONN_B = 'cfedcba9876543210'
const rid = (n: number): string => `r${n.toString(16).padStart(16, '0')}`
const sha = (n: number): string => n.toString(16).padStart(64, '0')

let db: FakeBudgetDb
let worker: ReturnType<typeof vi.fn>
const okBody = { kind: 'html', body: '<p>Total $12.34</p>' }

beforeEach(async () => {
  db = await createBudgetDb()
  worker = vi.fn(async () => new Response(JSON.stringify(okBody), { status: 200 }))
  conn(CONN_A, A)
  conn(CONN_B, B)
})

function conn(id: string, owner: string): void {
  db.sqlite
    .prepare(
      `INSERT INTO email_connections (id, owner_email, google_sub, status, token_ct, token_iv, key_id, scopes, consent_version, consented_at, created_at, updated_at)
       VALUES (?, ?, ?, 'active', 'Q0lQSEVS', 'aXZpdml2aXZpaQ==', '0a1b2c3d', 'gmail.readonly', 1, ?, ?, ?)`,
    )
    .run(id, owner, `sub-${id}`, NOW, NOW, NOW)
}
function mail(n: number, connection: string, status = 'applied'): string {
  const id = rid(n)
  db.sqlite
    .prepare(
      `INSERT INTO receipts (id, connection_id, gmail_msg_id, email_date, status, kind, merchant, total_cents, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, '2026-11-10', ?, 'purchase', 'Invented Shop', 1234, ?, ?, 'test')`,
    )
    .run(id, connection, `ab${n.toString(16).padStart(8, '0')}`, status, NOW, NOW)
  return id
}
function upload(n: number, who: string, status = 'applied', image = true): string {
  const id = rid(n)
  db.sqlite
    .prepare(
      `INSERT INTO receipts (id, source, uploader_email, image_key, image_sha256, image_bytes, email_date, status, kind, merchant, total_cents, created_at, updated_at, updated_by)
       VALUES (?, 'upload', ?, ?, ?, 1000, '2026-11-20', ?, 'purchase', 'Invented Shop', 500, ?, ?, 'import:test')`,
    )
    .run(id, who, image ? `img/${id}.jpg` : null, sha(n), status, NOW, NOW)
  return id
}
function apply(receiptId: string, txn: string): void {
  db.sqlite
    .prepare(`INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at) VALUES (?, ?, ?, 'exact', 1234, 90, 'applied', ?, ?)`)
    .run(receiptId, txn, `g-${receiptId}`, NOW, NOW)
}

const env = (extra: Record<string, string> = {}, withBinding = true): BudgetEnv =>
  ({ BUDGET_DB: db.d1, ...(withBinding ? { RECEIPTS: { fetch: worker } } : {}), ...extra }) as unknown as BudgetEnv
function get(id: string, who: string | null, extra: Record<string, string> = {}, e?: BudgetEnv): Promise<Response> {
  const request = new Request(`https://stats.goodstuff.software/api/budget/email/receipts/${id}/original`)
  return original({ request, env: e ?? env(extra), params: { id }, data: who ? { budgetEmail: who } : {} } as never) as Promise<Response>
}

describe('GET /email/receipts/<id>/original', () => {
  it('403 off the allowlist (no identity), and the Worker is not asked', async () => {
    const id = mail(1, CONN_A)
    expect((await get(id, null)).status).toBe(403)
    expect(worker).not.toHaveBeenCalled()
  })

  it('the mailbox owner gets 200 {kind, body}, whatever the share vars say, and the Worker is called with the id and the identity', async () => {
    const id = mail(1, CONN_A, 'suggested')
    for (const extra of [{} as Record<string, string>, { RECEIPTS_SHARE: 'none', RECEIPTS_IMAGE_SHARE: 'owner' }]) {
      const res = await get(id, A, extra)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual(okBody)
    }
    const [url, init] = worker.mock.calls[0] as [string, RequestInit]
    expect(String(url)).toBe(`https://receipts.internal/original?id=${id}`)
    expect(new Headers(init.headers).get('X-Budget-Email')).toBe(A)
  })

  it('the other person gets 200 only when applied, RECEIPTS_SHARE is not none and RECEIPTS_IMAGE_SHARE is both (the default)', async () => {
    const applied = mail(1, CONN_A, 'applied')
    expect((await get(applied, B, { RECEIPTS_SHARE: 'fields' })).status).toBe(200)
    expect((await get(applied, B, { RECEIPTS_SHARE: 'fields_and_link', RECEIPTS_IMAGE_SHARE: 'both' })).status).toBe(200)
    expect((await get(applied, B, { RECEIPTS_SHARE: 'fields', RECEIPTS_IMAGE_SHARE: 'owner' })).status).toBe(404)
    expect((await get(applied, B, { RECEIPTS_SHARE: 'none' })).status).toBe(404)
    expect((await get(applied, B)).status).toBe(404)
    for (const [n, status] of ['suggested', 'unmatched', 'dismissed'].entries()) {
      const other = mail(n + 10, CONN_A, status)
      expect((await get(other, B, { RECEIPTS_SHARE: 'fields' })).status, status).toBe(404)
    }
  })

  it('a bad id, a missing receipt and a receipt the caller may not see are the same 404 {code: not_found}; the Worker is not asked', async () => {
    const hidden = mail(1, CONN_A, 'suggested')
    const bodies = new Set<string>()
    for (const [id, who] of [['nope', A], [rid(1).toUpperCase(), A], ['r123', A], [rid(99), A], [hidden, B], [hidden, STRANGER]] as const) {
      const res = await get(id, who, { RECEIPTS_SHARE: 'fields' })
      expect(res.status, `${id} ${who}`).toBe(404)
      bodies.add(JSON.stringify(await res.json()) + [...res.headers.entries()].sort().join())
    }
    expect(bodies.size).toBe(1)
    expect([...bodies][0]).toContain('{"code":"not_found"}')
    expect(worker).not.toHaveBeenCalled()
  })

  it('a photo receipt is not an email original (404), whoever asks', async () => {
    const id = upload(1, A)
    expect((await get(id, A)).status).toBe(404)
    expect(worker).not.toHaveBeenCalled()
  })

  it('sets exactly the five headers at the route, on a 200, a passed-on 404, a 502 and a bad-id 404', async () => {
    const id = mail(1, CONN_A)
    const want = {
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'; sandbox",
      'content-type': 'application/json',
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    }
    const ok = await get(id, A)
    expect(Object.fromEntries([...ok.headers.entries()].sort())).toEqual(want)
    worker.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'pending' }), { status: 404 }))
    const nf = await get(id, A)
    expect(nf.status).toBe(404)
    expect(Object.fromEntries([...nf.headers.entries()].sort())).toEqual(want)
    worker.mockResolvedValueOnce(new Response('boom', { status: 500 }))
    expect(Object.fromEntries([...(await get(id, A)).headers.entries()].sort())).toEqual(want)
    const bad = await get('nope', A)
    expect(Object.fromEntries([...bad.headers.entries()].sort())).toEqual(want)
  })

  it('passes the Worker 404 codes through, and an unknown code is a plain not_found', async () => {
    const id = mail(1, CONN_A)
    for (const code of ['pending', 'expired', 'gone', 'too_large', 'not_found']) {
      worker.mockResolvedValueOnce(new Response(JSON.stringify({ code, extra: 'x' }), { status: 404 }))
      const res = await get(id, A)
      expect(res.status, code).toBe(404)
      expect(await res.json()).toEqual({ code })
    }
    worker.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'weird' }), { status: 404 }))
    const odd = await get(id, A)
    expect(odd.status).toBe(404)
    expect(await odd.json()).toEqual({ code: 'not_found' })
    for (const raw of ['not json at all', '']) {
      worker.mockResolvedValueOnce(new Response(raw, { status: 404 }))
      expect((await get(id, A)).status, raw).toBe(502)
    }
  })

  it('passes a text original through, and rebuilds the answer from kind and body only', async () => {
    const id = mail(1, CONN_A)
    worker.mockResolvedValueOnce(new Response(JSON.stringify({ kind: 'text', body: 'Total 12.34', secret: 'x' }), { status: 200 }))
    expect(await (await get(id, A)).json()).toEqual({ kind: 'text', body: 'Total 12.34' })
  })

  it('a Worker 500, a bad 200 shape, a binding failure, a missing binding and an oversize answer are 502 {code: unavailable}', async () => {
    const id = mail(1, CONN_A)
    const cases: Array<() => void> = [
      () => worker.mockResolvedValueOnce(new Response('boom', { status: 500 })),
      () => worker.mockResolvedValueOnce(new Response(JSON.stringify({ kind: 'pdf', body: 'x' }), { status: 200 })),
      () => worker.mockResolvedValueOnce(new Response(JSON.stringify({ kind: 'html' }), { status: 200 })),
      () => worker.mockResolvedValueOnce(new Response('<html>', { status: 200 })),
      () => worker.mockResolvedValueOnce(new Response(JSON.stringify({ kind: 'html', body: 'x'.repeat(3_100_000) }), { status: 200 })),
      () => worker.mockRejectedValueOnce(new Error('binding down')),
    ]
    for (const [n, arm] of cases.entries()) {
      arm()
      const res = await get(id, A)
      expect(res.status, `case ${n}`).toBe(502)
      expect(await res.json()).toEqual({ code: 'unavailable' })
    }
    const res = await get(id, A, {}, env({}, false))
    expect(res.status).toBe(502)
  })

  it('only GET (405 otherwise)', async () => {
    const id = mail(1, CONN_A)
    const request = new Request(`https://stats.goodstuff.software/api/budget/email/receipts/${id}/original`, { method: 'POST' })
    expect(((await original({ request, env: env(), params: { id }, data: { budgetEmail: A } } as never)) as Response).status).toBe(405)
  })
})

describe('mayViewOriginal and mayViewImage', () => {
  const orig = (id: string, who: string, share: boolean, both: boolean) => mayViewOriginal(db.d1, id, who, share, both)
  const img = (id: string, who: string, share: boolean, both: boolean) => mayViewImage(db.d1, id, who, share, both)

  it('mayViewOriginal: the owner always; the other person only applied + share + both; a stranger-listed person follows the same rule', async () => {
    const applied = mail(1, CONN_A, 'applied')
    const open = mail(2, CONN_A, 'suggested')
    expect(await orig(applied, A, false, false)).toBe(true)
    expect(await orig(open, A, false, false)).toBe(true)
    expect(await orig(applied, B, true, true)).toBe(true)
    expect(await orig(applied, B, false, true)).toBe(false)
    expect(await orig(applied, B, true, false)).toBe(false)
    expect(await orig(open, B, true, true)).toBe(false)
    expect(await orig(rid(99), A, true, true)).toBe(false)
  })

  it('mayViewOriginal ignores upload rows, and mayViewImage ignores email rows (the source is part of the key)', async () => {
    const m = mail(1, CONN_A)
    const u = upload(2, A)
    expect(await orig(u, A, true, true)).toBe(false)
    expect(await img(m, A, true, true)).toBe(false)
  })

  it('mayViewImage keeps its behaviour: the uploader always, the other person applied + share + both, no image_key is false, missing is false', async () => {
    const applied = upload(1, A, 'applied')
    const open = upload(2, A, 'suggested')
    const noKey = upload(3, A, 'applied', false)
    expect(await img(applied, A, false, false)).toBe(true)
    expect(await img(open, A, false, false)).toBe(true)
    expect(await img(applied, B, true, true)).toBe(true)
    expect(await img(applied, B, false, true)).toBe(false)
    expect(await img(applied, B, true, false)).toBe(false)
    expect(await img(open, B, true, true)).toBe(false)
    expect(await img(noKey, A, true, true)).toBe(false)
    expect(await img(noKey, B, true, true)).toBe(false)
    expect(await img(rid(99), A, true, true)).toBe(false)
  })

  it('the access check is one read, and its query plan is primary-key lookups only (no scan)', async () => {
    const plan = db.explain(VIEW_ACCESS_SQL, [rid(1), 'email']).join('\n')
    expect(plan, plan).not.toMatch(/\bSCAN\b/)
    expect(plan, plan).toContain("SEARCH r USING INDEX sqlite_autoindex_receipts_1 (id=?)")
    expect(plan, plan).toContain("SEARCH c USING INDEX sqlite_autoindex_email_connections_1 (id=?)")
    const mail1 = mail(1, CONN_A)
    const before = db.statements.length
    await orig(mail1, A, true, true)
    expect(db.statements.slice(before)).toEqual([VIEW_ACCESS_SQL])
  })
})

describe('links: originalUrl', () => {
  const post = async (who: string, txns: string[], extra: Record<string, string> = {}) => {
    const request = new Request('https://stats.goodstuff.software/api/budget/email/links', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ txnIds: txns }),
    })
    const res = (await links({ request, env: env(extra), data: { budgetEmail: who }, params: {} } as never)) as Response
    return { text: await res.clone().text(), links: ((await res.json()) as { links: Record<string, Record<string, unknown>> }).links }
  }

  it('an email receipt gets originalUrl for its owner, and for the other person only when share is not none and image share is both', async () => {
    const ta = insertTxn(db)
    const id = mail(1, CONN_A)
    apply(id, ta)
    const url = `/api/budget/email/receipts/${id}/original`
    expect((await post(A, [ta], { RECEIPTS_SHARE: 'none' })).links[ta].originalUrl).toBe(url)
    expect((await post(A, [ta], { RECEIPTS_SHARE: 'fields', RECEIPTS_IMAGE_SHARE: 'owner' })).links[ta].originalUrl).toBe(url)
    expect((await post(B, [ta], { RECEIPTS_SHARE: 'fields' })).links[ta].originalUrl).toBe(url)
    expect((await post(B, [ta], { RECEIPTS_SHARE: 'fields', RECEIPTS_IMAGE_SHARE: 'both' })).links[ta].originalUrl).toBe(url)
    expect('originalUrl' in (await post(B, [ta], { RECEIPTS_SHARE: 'fields', RECEIPTS_IMAGE_SHARE: 'owner' })).links[ta]).toBe(false)
    expect((await post(B, [ta], { RECEIPTS_SHARE: 'none' })).links[ta]).toBeUndefined()
  })

  it('the URL is the opaque receipt id only: no email address, gmail id or connection id', async () => {
    const ta = insertTxn(db)
    const id = mail(1, CONN_A)
    apply(id, ta)
    const gmailId = `ab${(1).toString(16).padStart(8, '0')}`
    const own = await post(A, [ta], { RECEIPTS_SHARE: 'fields_and_link' })
    expect(own.links[ta].gmailMsgId).toBe(gmailId)
    const url = String(own.links[ta].originalUrl)
    expect(url).toMatch(/^\/api\/budget\/email\/receipts\/r[0-9a-f]{16}\/original$/)
    for (const secret of ['@', 'example.com', gmailId, CONN_A, CONN_B]) expect(url).not.toContain(secret)
    const other = await post(B, [ta], { RECEIPTS_SHARE: 'fields' })
    expect(other.links[ta].originalUrl).toBe(url)
    for (const secret of ['example.com', gmailId, CONN_A]) expect(other.text).not.toContain(secret)
  })

  it('an upload gets imageUrl and never originalUrl', async () => {
    const ta = insertTxn(db)
    const id = upload(1, A)
    apply(id, ta)
    const link = (await post(A, [ta], { RECEIPTS_SHARE: 'fields' })).links[ta]
    expect(link.imageUrl).toBe(`/api/budget/uploads/${id}/image`)
    expect('originalUrl' in link).toBe(false)
  })
})
