// @vitest-environment happy-dom
// Assets write calls: methods, URLs (only ids and dates), bodies and errors. All values are made up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../session', async (orig) => ({ ...(await orig<typeof import('../../session')>()), checkSessionExpired: vi.fn(async () => {}) }))
import {
  BudgetApiError, createManualAsset, fetchArchivedAssets, deleteManualAsset, deleteManualAssetValue, fetchManualAssetValues, patchLinkedAsset, patchManualAsset,
  putManualAssetValue, txnQueryString,
} from './clientEdit'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn(async () => json({ ok: true }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('assets writes', () => {
  it('createManualAsset POSTs the body and returns the id', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'm0123456789abcdef' }, 201))
    const body = { label: 'Cabin', assetType: 'property' as const, propertyKind: 'home' as const, personId: null, valueCents: 25000000, asOf: '2026-11-30' }
    expect(await createManualAsset(body)).toEqual({ id: 'm0123456789abcdef' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/budget/assets/manual')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual(body)
  })
  it('fetchArchivedAssets GETs the archived list for a person', async () => {
    await fetchArchivedAssets('p1')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/budget/assets/manual?archived=1&person=p1')
  })

  it('patch and delete of a manual asset use its id only', async () => {
    await patchManualAsset('m0123456789abcdef', { archived: true })
    await deleteManualAsset('m0123456789abcdef')
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].method])).toEqual([
      ['/api/budget/assets/manual/m0123456789abcdef', 'PATCH'],
      ['/api/budget/assets/manual/m0123456789abcdef', 'DELETE'],
    ])
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ archived: true })
  })
  it('values: GET, PUT {asOf, valueCents} and DELETE ?asOf=', async () => {
    await fetchManualAssetValues('m0123456789abcdef')
    await putManualAssetValue('m0123456789abcdef', { asOf: '2026-11-30', valueCents: 100 })
    await deleteManualAssetValue('m0123456789abcdef', '2026-11-30')
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].method ?? 'GET'])).toEqual([
      ['/api/budget/assets/manual/m0123456789abcdef/values', 'GET'],
      ['/api/budget/assets/manual/m0123456789abcdef/values', 'PUT'],
      ['/api/budget/assets/manual/m0123456789abcdef/values?asOf=2026-11-30', 'DELETE'],
    ])
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ asOf: '2026-11-30', valueCents: 100 })
  })
  it('patchLinkedAsset PATCHes the bank account id with the fields (null resets)', async () => {
    await patchLinkedAsset('a/b', { assetType: 'savings', taxType: null, counted: false })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/budget/assets/linked/a%2Fb')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ assetType: 'savings', taxType: null, counted: false })
  })
  it('an error answer throws BudgetApiError with status and message', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'last_value', message: 'archive instead' }, 409))
    const e = await deleteManualAssetValue('m0123456789abcdef', '2026-11-30').catch((x) => x)
    expect(e).toBeInstanceOf(BudgetApiError)
    expect(e).toMatchObject({ status: 409, message: 'budget 409: archive instead' })
  })
})

describe('the Business list query', () => {
  it('sends purpose and sub, and neither for the household list', () => {
    const base = { from: '2026-11-01', to: '2026-11-30', person: 'all', scope: 'spending' as const }
    const q = new URLSearchParams(txnQueryString({ ...base, purpose: 'business', category: 'sc-office', sub: 'sc-office' }))
    expect([q.get('purpose'), q.get('sub')]).toEqual(['business', 'sc-office'])
    const home = new URLSearchParams(txnQueryString(base))
    expect([home.has('purpose'), home.has('sub')]).toEqual([false, false])
  })
})
