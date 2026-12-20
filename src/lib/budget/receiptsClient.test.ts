// @vitest-environment happy-dom
// The receipts browser client: request shapes and the plain-English message for every fixed code.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyReceipts,
  disconnectReceipts,
  dismissReceipt,
  fetchOriginal,
  fetchReceiptData,
  fetchReceiptLinks,
  fetchReceipts,
  skipText,
  originalUrlOf,
  fetchReceiptsStatus,
  receiptsMessage,
  receiptsRunMessage,
  ReceiptsApiError,
  startReceiptsConnect,
  syncReceiptsNow,
} from './receiptsClient'

const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

function reply(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
}
function lastCall() {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]
  return { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined }
}

describe('receiptsClient requests', () => {
  it('status is a GET', async () => {
    reply({ configured: true, connection: null, lastRuns: [], nextRunAt: null })
    expect((await fetchReceiptsStatus()).configured).toBe(true)
    expect(lastCall()).toMatchObject({ url: '/api/budget/email/status', method: 'GET' })
  })
  it('connect posts the consent version', async () => {
    reply({ url: 'https://accounts.example.com/o' })
    expect((await startReceiptsConnect()).url).toBe('https://accounts.example.com/o')
    expect(lastCall()).toMatchObject({ url: '/api/budget/email/connect', method: 'POST', body: { consent: 3 } })
  })
  it('sync posts with no body', async () => {
    reply({ ok: true }, 202)
    await syncReceiptsNow()
    expect(lastCall()).toMatchObject({ url: '/api/budget/email/sync', method: 'POST' })
  })
  it('disconnect keeps by default and purges on request', async () => {
    reply({ ok: true, revoked: true, purged: false })
    await disconnectReceipts()
    expect(lastCall().body).toEqual({ purge: false })
    reply({ ok: true, revoked: true, purged: true })
    await disconnectReceipts(true)
    expect(lastCall().body).toEqual({ purge: true })
  })
  it('lists with a status and a cursor', async () => {
    reply({ receipts: [], nextCursor: null })
    await fetchReceipts({ status: 'suggested', cursor: 'abc' })
    expect(lastCall().url).toBe('/api/budget/email/receipts?status=suggested&cursor=abc')
    reply({ receipts: [], nextCursor: null })
    await fetchReceipts()
    expect(lastCall().url).toBe('/api/budget/email/receipts')
  })
  it('dismiss patches the opaque id', async () => {
    reply({ id: 'r1', status: 'dismissed' })
    await dismissReceipt('r1')
    expect(lastCall()).toMatchObject({ url: '/api/budget/email/receipts/r1', method: 'PATCH', body: { dismissed: true } })
  })
  it('apply posts items and rejects', async () => {
    reply({ applied: [], rejected: [2], skipped: [] })
    await applyReceipts([{ matchId: 1, expectedUpdatedAt: '2026-01-01T00:00:00Z', categoryId: 'c1' }], [2])
    expect(lastCall().body).toEqual({ items: [{ matchId: 1, expectedUpdatedAt: '2026-01-01T00:00:00Z', categoryId: 'c1' }], reject: [2] })
  })
  it('a reject-only apply sends an empty items list and numeric ids', async () => {
    reply({ applied: [], rejected: [3], skipped: [] })
    await applyReceipts([], [3])
    expect(lastCall().body).toEqual({ items: [], reject: [3] })
  })
  it('links post the ids and return the map', async () => {
    reply({ links: { t1: { merchant: 'Acme Hardware', items: [] } } })
    const links = await fetchReceiptLinks(['t1'])
    expect(links.t1.merchant).toBe('Acme Hardware')
    expect(lastCall()).toMatchObject({ url: '/api/budget/email/links', body: { txnIds: ['t1'] } })
  })
  it('receipt data is one request that returns the applied links and the suggestions', async () => {
    reply({ links: { t1: { merchant: 'Acme Hardware', items: [] } }, suggestions: { t2: [{ matchId: 4, rule: 'exact', score: 90, proposedCategoryId: null, proposedCategory: null, link: { merchant: 'Corner Shop', items: [] } }] } })
    const data = await fetchReceiptData(['t1', 't2'])
    expect(data.links.t1.merchant).toBe('Acme Hardware')
    expect(data.suggestions.t2[0].matchId).toBe(4)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(lastCall()).toMatchObject({ url: '/api/budget/email/links', body: { txnIds: ['t1', 't2'] } })
  })
  it('receipt data from an older answer with no suggestions gives an empty map', async () => {
    reply({ links: {} })
    expect(await fetchReceiptData(['t1'])).toEqual({ links: {}, suggestions: {} })
  })
  it('skip reasons have plain words, and an unknown one is still a sentence', () => {
    expect(skipText('stale')).toMatch(/refresh/i)
    expect(skipText('txn_linked')).toMatch(/already has a receipt/)
    expect(skipText('something_new')).toBe('Not applied.')
  })
})

describe('receiptsClient errors', () => {
  it('throws ReceiptsApiError with the status, code and plain message', async () => {
    reply({ error: 'rate_limited', retryAfterSec: 120 }, 429)
    const e = (await syncReceiptsNow().catch((x) => x)) as ReceiptsApiError
    expect(e).toBeInstanceOf(ReceiptsApiError)
    expect([e.status, e.code, e.retryAfterSec]).toEqual([429, 'rate_limited', 120])
    expect(e.message).toBe(receiptsMessage('rate_limited'))
  })
  it('falls back to a generic line for a body with no code', async () => {
    fetchMock.mockResolvedValueOnce(new Response('oops', { status: 500 }))
    const e = (await fetchReceiptsStatus().catch((x) => x)) as ReceiptsApiError
    expect(e.code).toBeNull()
    expect(e.message).toBe('Something went wrong. Please try again.')
  })

  const CODES = [
    'connected', 'denied', 'google_error', 'state_invalid', 'state_used', 'not_configured', 'invalid_grant', 'scope_missing',
    'no_refresh_token', 'token_invalid', 'not_allowed', 'exchange_failed', 'receipts_not_configured', 'consent_required',
    'receipts_unavailable', 'receipts_failed', 'worker_failed', 'rate_limited', 'not_connected', 'reconnect_needed', 'paused',
    'needs_reconnect', 'api_rejected', 'api_limited', 'bad_state', 'conflict', 'bad_request',
    'api_unavailable', 'daily_cap', 'secrets_missing', 'decrypt_failed', 'key_invalid', 'not_active', 'match_failed', 'run_failed',
    'run_invalid', 'too_large', 'method_not_allowed', 'server_error', 'unauthorized', 'network_error', 'client_error', 'bad_response',
    'auth_failed', 'extract_invalid', 'stop_run', 'run_busy',
  ]
  it.each(CODES)('has its own message for %s', (code) => {
    const m = receiptsMessage(code)
    expect(m).not.toBe(receiptsMessage('no_such_code'))
    expect(m.length).toBeGreaterThan(8)
    expect(m).not.toContain('_')
  })
  it('uses the exact paused wording', () => {
    expect(receiptsMessage('api_rejected')).toBe('Receipts paused: the API rejected the request')
    expect(receiptsMessage('api_limited')).toBe('Receipts paused: API limit reached, retrying at the next check')
  })
  it('run wording differs for not_allowed and rate_limited', () => {
    expect(receiptsRunMessage('not_allowed')).not.toBe(receiptsMessage('not_allowed'))
    expect(receiptsRunMessage('rate_limited')).not.toBe(receiptsMessage('rate_limited'))
    expect(receiptsRunMessage('daily_cap')).toBe(receiptsMessage('daily_cap'))
  })
  it('an unknown or prototype-named code gets the generic line', () => {
    expect(receiptsMessage('constructor')).toBe(receiptsMessage(null))
  })
})

describe('fetchOriginal', () => {
  const URL_OK = '/api/budget/email/receipts/r0123456789abcdef/original'
  it('only accepts the same-origin original path with an opaque id', () => {
    expect(originalUrlOf(URL_OK)).toBe(URL_OK)
    for (const bad of ['https://evil.example.test/api/budget/email/receipts/r0123456789abcdef/original', '//evil.example.test/x', '/api/budget/email/receipts/r0123456789abcdef/original?x=1', '/api/budget/email/receipts/../original', '/api/budget/uploads/r1/image', null, 5, '']) {
      expect(originalUrlOf(bad)).toBe('')
    }
  })
  it('200 gives kind and body, with a plain no-store GET', async () => {
    reply({ kind: 'html', body: '<p>Hi</p>' })
    expect(await fetchOriginal(URL_OK)).toEqual({ kind: 'html', body: '<p>Hi</p>' })
    expect(lastCall()).toMatchObject({ url: URL_OK, method: 'GET' })
    reply({ kind: 'text', body: 'Hi' })
    expect(await fetchOriginal(URL_OK)).toEqual({ kind: 'text', body: 'Hi' })
  })
  it('404 gives the code; an unknown code becomes unknown', async () => {
    for (const code of ['pending', 'expired', 'gone', 'too_large']) {
      reply({ code }, 404)
      expect(await fetchOriginal(URL_OK)).toEqual({ code })
    }
    reply({ code: 'weird' }, 404)
    expect(await fetchOriginal(URL_OK)).toEqual({ code: 'unknown' })
    fetchMock.mockResolvedValueOnce(new Response('not json', { status: 404 }))
    expect(await fetchOriginal(URL_OK)).toEqual({ code: 'unknown' })
  })
  it('502, a malformed 200 and a network failure throw (retryable)', async () => {
    reply({ code: 'unavailable' }, 502)
    await expect(fetchOriginal(URL_OK)).rejects.toMatchObject({ name: 'ReceiptsApiError', status: 502 })
    reply({ kind: 'pdf', body: 'x' })
    await expect(fetchOriginal(URL_OK)).rejects.toBeInstanceOf(ReceiptsApiError)
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 })) // the session probe
    await expect(fetchOriginal(URL_OK)).rejects.toBeInstanceOf(TypeError)
  })
  it('passes the abort signal to fetch, and an aborted request does not probe the session', async () => {
    const ac = new AbortController()
    fetchMock.mockImplementationOnce((_u: string, init: RequestInit) => {
      ac.abort()
      return Promise.reject(Object.assign(new TypeError('Failed to fetch'), { signal: init.signal }))
    })
    await expect(fetchOriginal(URL_OK, ac.signal)).rejects.toBeInstanceOf(TypeError)
    expect(fetchMock).toHaveBeenCalledTimes(1) // no session probe after an abort
    expect(fetchMock.mock.calls[0][1].signal).toBe(ac.signal)
  })
  it('never fetches a path that is not the original route', async () => {
    await expect(fetchOriginal('https://evil.example.test/x')).rejects.toBeInstanceOf(ReceiptsApiError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
