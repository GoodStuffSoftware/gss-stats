import { describe, expect, it, vi } from 'vitest'
import {
  GmailError,
  afterBound,
  authPass,
  buildLookupQuery,
  inLookupWindow,
  lookupTerms,
  lookupWindow,
  LOOKUP_STOP_WORDS,
  buildReceiptQuery,
  createGmailClient,
  groupQueries,
  PLATFORM_SENDERS,
  type GmailClient,
} from '../src/gmail'

// Every value here is made up: example.com senders, fake merchants, fake amounts, fake tokens.
const FAKE_REFRESH = 'fake-refresh-token-0000'
const FAKE_ACCESS = 'fake-access-token-1111'
const FAKE_SECRET = 'fake-client-secret-2222'
const ID1 = 'aaaa1111bbbb2222'
const ID2 = 'cccc3333dddd4444'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return handler(String(url), init ?? {})
  }) as unknown as typeof fetch
  const client = createGmailClient({ clientId: 'fake-client-id', clientSecret: FAKE_SECRET, refreshToken: FAKE_REFRESH, fetch: fetchFn })
  return { client, calls }
}

const tokenOk = () => json({ access_token: FAKE_ACCESS, expires_in: 3600 })

describe('token refresh', () => {
  it('posts a refresh_token grant to the Google token endpoint and uses the bearer token', async () => {
    const { client, calls } = setup((url) => (url.includes('/token') ? tokenOk() : json({ messages: [{ id: ID1 }] })))
    await client.listMessageIds('q')
    expect(calls[0].url).toBe('https://oauth2.googleapis.com/token')
    expect(calls[0].init.method).toBe('POST')
    const form = new URLSearchParams(String(calls[0].init.body))
    expect(form.get('grant_type')).toBe('refresh_token')
    expect(form.get('refresh_token')).toBe(FAKE_REFRESH)
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe(`Bearer ${FAKE_ACCESS}`)
  })

  it('maps invalid_grant to needs_reconnect', async () => {
    const { client } = setup(() => json({ error: 'invalid_grant', error_description: 'Token has been revoked.' }, 400))
    await expect(client.refreshAccessToken()).rejects.toMatchObject({ code: 'needs_reconnect' })
  })

  it('maps invalid_client to client_error, 429 to rate_limited, 503 to server_error, a throw to network_error', async () => {
    await expect(setup(() => json({ error: 'invalid_client' }, 401)).client.refreshAccessToken()).rejects.toMatchObject({ code: 'client_error' })
    await expect(setup(() => json({}, 429)).client.refreshAccessToken()).rejects.toMatchObject({ code: 'rate_limited' })
    await expect(setup(() => json({}, 503)).client.refreshAccessToken()).rejects.toMatchObject({ code: 'server_error' })
    await expect(
      setup(() => {
        throw new Error('boom user@example.com')
      }).client.refreshAccessToken(),
    ).rejects.toMatchObject({ code: 'network_error' })
  })

  it('rejects a malformed token response', async () => {
    await expect(setup(() => json({ nope: 1 })).client.refreshAccessToken()).rejects.toMatchObject({ code: 'bad_response' })
  })
})

describe('listMessageIds', () => {
  it('pages up to maxPages, reports more, and skips ids that are not hex', async () => {
    let page = 0
    const { client, calls } = setup((url) => {
      if (url.includes('/token')) return tokenOk()
      page++
      return json({ messages: [{ id: page === 1 ? ID1 : ID2 }, { id: 'NOT-HEX!' }], nextPageToken: `tok${page}` })
    })
    const r = await client.listMessageIds('after:1 x', { pageSize: 50, maxPages: 2 })
    expect(r).toEqual({ ids: [ID1, ID2], more: true, skipped: 2 })
    const list = calls.filter((c) => c.url.includes('/messages'))
    expect(list).toHaveLength(2)
    const u = new URL(list[1].url)
    expect(u.searchParams.get('q')).toBe('after:1 x')
    expect(u.searchParams.get('maxResults')).toBe('50')
    expect(u.searchParams.get('pageToken')).toBe('tok1')
    expect(u.searchParams.get('includeSpamTrash')).toBe('false')
  })

  it('stops at the last page and handles an empty mailbox', async () => {
    const { client } = setup((url) => (url.includes('/token') ? tokenOk() : json({ resultSizeEstimate: 0 })))
    expect(await client.listMessageIds('q')).toEqual({ ids: [], more: false, skipped: 0 })
  })
})

describe('getMessage', () => {
  it('requests format=full and returns the payload and date', async () => {
    const payload = { mimeType: 'text/plain', body: { data: 'aGk' } }
    const { client, calls } = setup((url) =>
      url.includes('/token') ? tokenOk() : json({ id: ID1, internalDate: '1763900000000', payload }),
    )
    const m = await client.getMessage(ID1)
    expect(m).toEqual({ id: ID1, internalDateMs: 1763900000000, payload })
    expect(calls[1].url).toBe(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${ID1}?format=full`)
  })

  it('refuses a non-hex id before any request and a response for a different id', async () => {
    const { client, calls } = setup(() => tokenOk())
    await expect(client.getMessage('../drafts')).rejects.toMatchObject({ code: 'client_error' })
    expect(calls).toHaveLength(0)
    const other = setup((url) => (url.includes('/token') ? tokenOk() : json({ id: ID2, internalDate: '1', payload: {} })))
    await expect(other.client.getMessage(ID1)).rejects.toMatchObject({ code: 'bad_response' })
  })
})

describe('error mapping on Gmail calls', () => {
  it('401 retries once after a refresh and then succeeds', async () => {
    let gets = 0
    const { client, calls } = setup((url) => {
      if (url.includes('/token')) return tokenOk()
      return ++gets === 1 ? json({}, 401) : json({ messages: [{ id: ID1 }] })
    })
    expect((await client.listMessageIds('q')).ids).toEqual([ID1])
    expect(calls.filter((c) => c.url.includes('/token'))).toHaveLength(2)
  })

  it('a second 401 becomes needs_reconnect', async () => {
    const { client } = setup((url) => (url.includes('/token') ? tokenOk() : json({}, 401)))
    await expect(client.listMessageIds('q')).rejects.toMatchObject({ code: 'needs_reconnect' })
  })

  it('429, rate-limit 403 and 5xx stop the run with a retry-next-run code', async () => {
    const run = (status: number, body: unknown = {}) =>
      setup((url) => (url.includes('/token') ? tokenOk() : json(body, status))).client.getMessage(ID1)
    await expect(run(429)).rejects.toMatchObject({ code: 'rate_limited' })
    await expect(run(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } })).rejects.toMatchObject({ code: 'rate_limited' })
    await expect(run(500)).rejects.toMatchObject({ code: 'server_error' })
    await expect(run(503)).rejects.toMatchObject({ code: 'server_error' })
    await expect(run(403, { error: { errors: [{ reason: 'insufficientPermissions' }] } })).rejects.toMatchObject({ code: 'needs_reconnect' })
    await expect(run(404)).rejects.toMatchObject({ code: 'client_error' })
  })

  it('never puts tokens, addresses or response content into an error', async () => {
    const secrets = [FAKE_REFRESH, FAKE_ACCESS, FAKE_SECRET, 'user@example.com', 'Order total $12.34']
    const leaky = { error: { message: secrets.join(' | '), errors: [{ reason: 'x' }] }, error_description: secrets.join(' ') }
    const cases: Array<() => Promise<unknown>> = [
      () => setup(() => json(leaky, 400)).client.refreshAccessToken(),
      () => setup((u) => (u.includes('/token') ? tokenOk() : json(leaky, 403))).client.getMessage(ID1),
      () => setup((u) => (u.includes('/token') ? tokenOk() : json(leaky, 500))).client.getMessage(ID1),
      () =>
        setup(() => {
          throw new Error(secrets.join(' '))
        }).client.refreshAccessToken(),
    ]
    for (const c of cases) {
      const e = (await c().catch((x) => x)) as GmailError
      expect(e).toBeInstanceOf(GmailError)
      const text = `${e.message} ${e.name} ${String(e)} ${JSON.stringify(e)} ${e.stack ?? ''}`
      for (const s of secrets) expect(text).not.toContain(s)
      expect(e.message).toBe(e.code)
    }
  })
})

describe('getAttachment', () => {
  const att = (status = 200) => (url: string) => (url.includes('/token') ? tokenOk() : url.includes('/attachments/') ? json({ size: 4, data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64url') }, status) : json({}, 500))

  it('GETs messages/{id}/attachments/{attachmentId} and returns the decoded bytes', async () => {
    const { client, calls } = setup(att())
    const bytes = await client.getAttachment(ID1, 'ANGjdJ_att-1')
    expect([...bytes]).toEqual([0x89, 0x50, 0x4e, 0x47])
    const c = calls.find((x) => x.url.includes('/attachments/'))!
    expect(c.url).toBe(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${ID1}/attachments/ANGjdJ_att-1`)
    expect(c.init.method).toBe('GET')
  })

  it('a 404 or 410 is not_found (the message or part is gone); getMessage keeps client_error for a 404', async () => {
    for (const status of [404, 410]) {
      const { client } = setup(att(status))
      await expect(client.getAttachment(ID1, 'A1')).rejects.toMatchObject({ code: 'not_found' })
    }
    const { client } = setup((url) => (url.includes('/token') ? tokenOk() : json({}, 404)))
    await expect(client.getMessage(ID1)).rejects.toMatchObject({ code: 'client_error' })
  })

  it('maps 429 to rate_limited and 503 to server_error; an unusable answer is bad_response', async () => {
    await expect(setup(att(429)).client.getAttachment(ID1, 'A1')).rejects.toMatchObject({ code: 'rate_limited' })
    await expect(setup(att(503)).client.getAttachment(ID1, 'A1')).rejects.toMatchObject({ code: 'server_error' })
    const noData = setup((url) => (url.includes('/token') ? tokenOk() : json({ size: 0 })))
    await expect(noData.client.getAttachment(ID1, 'A1')).rejects.toMatchObject({ code: 'bad_response' })
  })

  it('refuses a malformed message or attachment id before any request', async () => {
    const { client, calls } = setup(att())
    for (const [m, a] of [['nothex!', 'A1'], [ID1, 'a/../b'], [ID1, ''], [ID1, 'x'.repeat(3000)]]) {
      await expect(client.getAttachment(m, a)).rejects.toMatchObject({ code: 'client_error' })
    }
    expect(calls).toEqual([])
  })
})

describe('read-only guarantee', () => {
  it('the client has no modify, send, label, trash, delete or insert method', () => {
    const { client } = setup(() => tokenOk())
    const names = Object.keys(client as GmailClient)
    expect(names.sort()).toEqual(['getAttachment', 'getMessage', 'getMessageMeta', 'listMessageIds', 'refreshAccessToken'])
    for (const n of names) expect(n).not.toMatch(/modify|send|label|trash|delete|insert|import|draft|batch|untrash/i)
  })

  it('every request is a GET to messages (list or get) or the token POST: no write endpoint is ever called', async () => {
    const { client, calls } = setup((url) => {
      if (url.includes('/token')) return tokenOk()
      return url.includes(`/messages/${ID1}`) ? json({ id: ID1, internalDate: '5', payload: {} }) : json({ messages: [{ id: ID1 }] })
    })
    await client.listMessageIds('q')
    await client.getMessage(ID1)
    await client.getAttachment(ID1, 'ANGjdJ_att-1').catch(() => {})
    expect(calls.some((c) => c.url.includes('/attachments/'))).toBe(true)
    for (const c of calls) {
      const isToken = c.url === 'https://oauth2.googleapis.com/token'
      expect(c.init.method).toBe(isToken ? 'POST' : 'GET')
      if (!isToken) {
        expect(c.url).toMatch(/^https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages(\/[0-9a-f]{8,32}(\/attachments\/[A-Za-z0-9_%-]+)?)?(\?|$)/)
        expect(c.url.split('?')[0]).not.toMatch(/modify|send|labels|trash|untrash|delete|import|insert|batch|drafts/i)
      }
    }
  })
})

describe('buildReceiptQuery', () => {
  const q = groupQueries([
    { kind: 'from', value: 'orders@shop.example.com' },
    { kind: 'from', value: '@pay.example.com' },
    { kind: 'subject', value: 'receipt' },
    { kind: 'subject', value: 'order confirmation' },
    { kind: 'exclude_from', value: 'news@shop.example.com' },
  ])

  const PLATFORM = PLATFORM_SENDERS.map((v) => `from:${v}`).join(' ')

  it('builds after, platform senders, table senders, subjects, exclusions and folder filters', () => {
    expect(buildReceiptQuery(q, 1763000000.9)).toBe(
      `after:1763000000 ({${PLATFORM} from:orders@shop.example.com from:@pay.example.com} OR subject:("receipt" OR "order confirmation")) ` +
        '-{from:news@shop.example.com} -in:spam -in:trash -in:drafts',
    )
  })

  it('always searches the platform senders (Amazon order/shipment/digital, PayPal), and only those transactional addresses', () => {
    expect(PLATFORM_SENDERS).toEqual([
      'auto-confirm@amazon.com', 'order-update@amazon.com', 'digital-no-reply@amazon.com', 'service@paypal.com',
    ])
    const s = buildReceiptQuery({ from: [], subject: [], excludeFrom: [] }, 100)
    expect(s).toBe(`after:100 {${PLATFORM}} -in:spam -in:trash -in:drafts`)
    expect(s).not.toMatch(/marketing|promo|newsletter/)
  })

  it('does not repeat a table sender that is already a platform sender, and bounds a slice with before', () => {
    const s = buildReceiptQuery({ from: ['auto-confirm@amazon.com'], subject: ['receipt'], excludeFrom: [] }, 100, 200)
    expect(s.match(/from:auto-confirm@amazon\.com/g)).toHaveLength(1)
    expect(s).toContain('before:200')
  })

  it('works with subjects only', () => {
    const s = buildReceiptQuery({ from: [], subject: ['receipt'], excludeFrom: [] }, 100)
    expect(s).toBe(`after:100 ({${PLATFORM}} OR subject:("receipt")) -in:spam -in:trash -in:drafts`)
  })

  it('drops values that could change the query structure', () => {
    const s = buildReceiptQuery(
      { from: ['a@example.com) OR (in:anywhere', 'ok@example.com', 'x y'], subject: ['bad" OR "x', 'fine', '{evil}', '(x)'], excludeFrom: ['z@example.com }'] },
      100,
    )
    expect(s).toBe(`after:100 ({${PLATFORM} from:ok@example.com} OR subject:("fine")) -in:spam -in:trash -in:drafts`)
  })

  it('rejects a missing or non-positive lower bound', () => {
    expect(() => buildReceiptQuery(q, 0)).toThrow(GmailError)
    expect(() => buildReceiptQuery(q, NaN)).toThrow(GmailError)
  })
})

describe('afterBound', () => {
  it('is the watermark minus two days, or now minus the backfill on the first run', () => {
    expect(afterBound(1_763_000_000_000, 0, 14)).toBe(1_763_000_000 - 2 * 86400)
    expect(afterBound(null, 1_763_000_000_000, 14)).toBe(1_763_000_000 - 14 * 86400)
  })
})

describe('getMessageMeta', () => {
  it('requests format=metadata with the three headers and parses them in order', async () => {
    const { client, calls } = setup((url) =>
      url.includes('/token')
        ? tokenOk()
        : json({
            id: ID1,
            internalDate: '1763900000000',
            payload: {
              headers: [
                { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass' },
                { name: 'From', value: 'Shop <a@shop.example.com>' },
                { name: 'authentication-results', value: 'other.example; dmarc=fail' },
                { name: 'Date', value: 'x' },
              ],
            },
          }),
    )
    const m = await client.getMessageMeta(ID1)
    expect(m).toEqual({
      id: ID1,
      internalDate: 1763900000000,
      from: 'Shop <a@shop.example.com>',
      authResults: ['mx.google.com; dmarc=pass', 'other.example; dmarc=fail'],
    })
    const u = new URL(calls[1].url)
    expect(u.pathname).toBe(`/gmail/v1/users/me/messages/${ID1}`)
    expect(u.searchParams.get('format')).toBe('metadata')
    expect(u.searchParams.getAll('metadataHeaders')).toEqual(['Date', 'From', 'Authentication-Results'])
  })

  it('handles no headers, a non-hex id and a mismatched id', async () => {
    const { client } = setup((url) => (url.includes('/token') ? tokenOk() : json({ id: ID1, internalDate: '5', payload: {} })))
    expect(await client.getMessageMeta(ID1)).toEqual({ id: ID1, internalDate: 5, from: null, authResults: [] })
    await expect(client.getMessageMeta('../x')).rejects.toMatchObject({ code: 'client_error' })
    await expect(client.getMessageMeta(ID2)).rejects.toMatchObject({ code: 'bad_response' })
  })
})

describe('authPass', () => {
  const from = 'Shop <orders@shop.example.com>'
  const mk = (...authResults: string[]) => ({ from, authResults })
  it('passes on dmarc=pass', () => {
    expect(authPass(mk('mx.google.com; dkim=fail header.d=x.test; dmarc=pass (p=NONE) header.from=shop.example.com'))).toBe(true)
  })
  it('passes on aligned dkim=pass, including a parent domain', () => {
    expect(authPass(mk('mx.google.com; dkim=pass header.i=@shop.example.com header.s=k1; spf=fail'))).toBe(true)
    expect(authPass(mk('mx.google.com; dkim=pass header.d=example.com header.s=k1'))).toBe(true)
  })
  it('fails on dkim=pass for another domain, or a lookalike suffix', () => {
    expect(authPass(mk('mx.google.com; dkim=pass header.d=evil.test'))).toBe(false)
    expect(authPass(mk('mx.google.com; dkim=pass header.d=ample.com'))).toBe(false)
    expect(authPass(mk('mx.google.com; dkim=fail header.d=example.com; spf=pass smtp.mailfrom=evil.test'))).toBe(false)
  })
  it('fails when the topmost header is not from mx.google.com', () => {
    expect(authPass(mk('mx.evil.test; dmarc=pass', 'mx.google.com; dmarc=pass'))).toBe(false)
  })
  it('ignores a pass in a lower header', () => {
    expect(authPass(mk('mx.google.com; dmarc=fail', 'mx.google.com; dmarc=pass'))).toBe(false)
  })
  it('fails with no header or no usable From for dkim', () => {
    expect(authPass(mk())).toBe(false)
    expect(authPass({ from: null, authResults: ['mx.google.com; dkim=pass header.d=example.com'] })).toBe(false)
  })
})

describe('lookupTerms', () => {
  it('drops stop words, short words and pure digits, dedupes, lowercases', () => {
    expect(lookupTerms('PAYPAL *Acme Widgets Inc 12345 POS DEBIT acme')).toEqual(['acme', 'widgets'])
    expect(lookupTerms('xy 99 the and')).toEqual([])
    expect(lookupTerms(null)).toEqual([])
    expect(LOOKUP_STOP_WORDS.has('venmo')).toBe(true)
  })
  it('keeps at most 3 terms', () => {
    expect(lookupTerms('alpha bravo charlie delta echo')).toEqual(['alpha', 'bravo', 'charlie'])
  })
  it('splits on non-ASCII letters and drops over-long words', () => {
    expect(lookupTerms('Café 日本語 Müller zzzz')).toEqual(['caf', 'ller', 'zzzz'])
    expect(lookupTerms('a'.repeat(31))).toEqual([])
  })
  it.each(['foo" OR from:evil', '-label:x', '{a b}', '(x)', 'in:anywhere', 'from:me label:inbox has:attachment', "a'b\\c\nd"])(
    'leaves only [a-z0-9] for %j',
    (input) => {
      const t = lookupTerms(input)
      expect(t.length).toBeLessThanOrEqual(3)
      for (const w of t) expect(w).toMatch(/^[a-z0-9]{3,30}$/)
      expect(t.join(' ')).not.toMatch(/[:"(){}-]/)
    },
  )
  it('never lets an operator keep its colon in a built query', () => {
    const q = buildLookupQuery({ amount: 5, merchant: 'foo" OR from:evil -label:x in:anywhere', postedDate: '2026-03-10' })!
    expect(q).toMatch(/^after:\d+ before:\d+ 5\.00 \([a-z0-9]+( OR [a-z0-9]+){0,2}\)$/)
    expect(q).not.toContain('from:')
    expect(q).not.toContain('label:')
  })
})

describe('lookupWindow and buildLookupQuery', () => {
  it('gives D-3..D+3 days and padded epochs', () => {
    const w = lookupWindow('2026-03-10')
    expect(w.minDay).toBe('2026-03-07')
    expect(w.maxDay).toBe('2026-03-13')
    expect(w.after).toBe(Date.UTC(2026, 2, 6) / 1000)
    expect(w.before).toBe(Date.UTC(2026, 2, 15) / 1000)
  })
  it('crosses month and year ends', () => {
    expect(lookupWindow('2026-01-02').minDay).toBe('2025-12-30')
    expect(lookupWindow('2026-12-30').maxDay).toBe('2027-01-02')
  })
  it('formats the amount to 2 places, absolute, and returns null for 0 or non-finite', () => {
    const w = lookupWindow('2026-03-10')
    expect(buildLookupQuery({ amount: 12.3, merchant: null, postedDate: '2026-03-10' })).toBe(`after:${w.after} before:${w.before} 12.30`)
    expect(buildLookupQuery({ amount: -45.5, merchant: '', postedDate: '2026-03-10' })).toBe(`after:${w.after} before:${w.before} 45.50`)
    expect(buildLookupQuery({ amount: 0, merchant: 'acme', postedDate: '2026-03-10' })).toBeNull()
    expect(buildLookupQuery({ amount: NaN, merchant: 'acme', postedDate: '2026-03-10' })).toBeNull()
  })
  it('SF3: from $1,000 the amount matches the comma form or the plain form', () => {
    const w = lookupWindow('2026-03-10')
    const q = (amount: number) => buildLookupQuery({ amount, merchant: null, postedDate: '2026-03-10' })
    const head = `after:${w.after} before:${w.before} `
    expect(q(999.99)).toBe(`${head}999.99`)
    expect(q(1000)).toBe(`${head}("1,000.00" OR "1000.00")`)
    expect(q(1234.56)).toBe(`${head}("1,234.56" OR "1234.56")`)
    expect(q(-1234.56)).toBe(`${head}("1,234.56" OR "1234.56")`)
    expect(q(12345.67)).toBe(`${head}("12,345.67" OR "12345.67")`)
    expect(q(1000000)).toBe(`${head}("1,000,000.00" OR "1000000.00")`)
    expect(q(12345.67)!.slice(head.length)).toMatch(/^\("[0-9,]+\.\d\d" OR "[0-9]+\.\d\d"\)$/)
  })
  it('adds merchant terms in parentheses', () => {
    const q = buildLookupQuery({ amount: 3, merchant: 'Acme Widgets', postedDate: '2026-03-10' })
    expect(q).toMatch(/ 3\.00 \(acme OR widgets\)$/)
  })
})

describe('inLookupWindow', () => {
  const D = '2026-03-10'
  const at = (iso: string) => Date.parse(iso)
  it('accepts D-3 to D+3 and rejects D-4 and D+4', () => {
    expect(inLookupWindow(at('2026-03-06T12:00:00Z'), D)).toBe(false)
    expect(inLookupWindow(at('2026-03-07T00:00:00Z'), D)).toBe(true)
    expect(inLookupWindow(at('2026-03-13T12:00:00Z'), D)).toBe(true)
    expect(inLookupWindow(at('2026-03-14T12:00:00Z'), D)).toBe(false)
  })
  it('uses UTC day edges', () => {
    expect(inLookupWindow(at('2026-03-13T23:59:59Z'), D)).toBe(true)
    expect(inLookupWindow(at('2026-03-14T00:00:00Z'), D)).toBe(false)
    expect(inLookupWindow(at('2026-03-06T23:59:59Z'), D)).toBe(false)
  })
})
