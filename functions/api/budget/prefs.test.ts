// GET and PUT /api/budget/prefs: the access layers, a round trip, the hashed key, schema rejection and the size cap.
// Emails are made up (example.com); KV is an in-memory stand-in.
import { describe, expect, it } from 'vitest'
import { authGate, createSessionCookie, readAuthConfig, type ViewerStore } from '../../_lib/auth'
import type { BudgetData, BudgetEnv } from '../../_lib/budgetAccess'
import { defaultSavedView, savedViewBytes, type SavedView } from '../../../src/lib/budget/savedView'
import { defaultTxnViewPrefs } from '../../../src/lib/budget/txnView'
import { onRequest as middleware } from './_middleware'
import { businessPrefsKey, onRequest as prefs, prefsKey, PREFS_MAX_BYTES, viewKey } from './prefs'

const ORIGIN = 'https://stats.goodstuff.software'
const LISTED = 'listed@example.com'
const OTHER = 'other@example.com'
const UNLISTED = 'unlisted@example.com'

function kv() {
  const m = new Map<string, string>()
  const store = { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v) }
  return { m, store: store as unknown as KVNamespace & ViewerStore }
}

function env(store: unknown): BudgetEnv {
  return {
    GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    SESSION_SECRET: 'c'.repeat(48),
    ALLOWED_EMAILS: `${LISTED},${OTHER},${UNLISTED}`,
    BUDGET_ALLOWED_EMAILS: `${LISTED},${OTHER}`,
    STATS_CONFIG: store as never,
    BUDGET_DB: {} as D1Database,
  }
}

async function call(e: BudgetEnv, who: string | null, method: string, body?: string, query = ''): Promise<Response> {
  const headers = new Headers()
  if (who) {
    const r = readAuthConfig(e)
    if (!r.ok) throw new Error(r.problems.join('; '))
    headers.set('Cookie', (await createSessionCookie(new URL(ORIGIN), r.config, { email: who, sub: `s-${who}` }, Date.now())).split(';')[0])
  }
  if (method !== 'GET') headers.set('Origin', ORIGIN)
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const request = new Request(`${ORIGIN}/api/budget/prefs${query}`, { method, headers, body })
  const data: BudgetData = {}
  const ctx = { request, env: e, data, next: async () => prefs({ request, env: e, data, params: {} } as never) }
  return authGate(request, e, () => Promise.resolve(middleware(ctx as never)) as Promise<Response>)
}

const good = { txnView: { ...defaultTxnViewPrefs(), search: 'milk', categories: ['fun'], sortKey: 'amount', sortDir: 'asc' } }

describe('/api/budget/prefs sameAmount', () => {
  it('accepts the map at its limits and round trips it', async () => {
    const { store } = kv()
    const e = env(store)
    const sameAmount: Record<string, boolean> = Object.fromEntries(Array.from({ length: 29 }, (_, i) => [`m${i}`, i % 2 === 0]))
    sameAmount['k'.repeat(80)] = true
    const put = await call(e, LISTED, 'PUT', JSON.stringify({ txnView: { ...good.txnView, sameAmount } }))
    expect(put.status).toBe(200)
    const got = (await (await call(e, LISTED, 'GET')).json()) as { txnView: { sameAmount: Record<string, boolean> } }
    expect(got.txnView.sameAmount).toEqual(sameAmount)
  })
})

describe('/api/budget/prefs access', () => {
  it('GET and PUT are 403 for a login off the budget list, 401 when signed out; nothing is written', async () => {
    const { store, m } = kv()
    const e = env(store)
    for (const method of ['GET', 'PUT']) {
      const body = method === 'PUT' ? JSON.stringify(good) : undefined
      expect((await call(e, UNLISTED, method, body)).status, method).toBe(403)
      expect((await call(e, null, method, body)).status, method).toBe(401)
    }
    expect(m.size).toBe(0)
  })
  it('the handler alone answers 403 with no identity (anonymous)', async () => {
    const { store } = kv()
    for (const method of ['GET', 'PUT']) {
      const req = new Request(`${ORIGIN}/api/budget/prefs`, { method, body: method === 'PUT' ? JSON.stringify(good) : undefined })
      expect((await prefs({ request: req, env: env(store), data: {}, params: {} } as never)).status).toBe(403)
    }
  })
})

describe('/api/budget/prefs storage', () => {
  it('round trips per login under a hashed key (no address in the key), and logins do not mix', async () => {
    const { store, m } = kv()
    const e = env(store)
    expect(await (await call(e, LISTED, 'GET')).json()).toEqual({})
    const put = await call(e, LISTED, 'PUT', JSON.stringify(good))
    expect(put.status).toBe(200)
    expect(put.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await (await call(e, LISTED, 'GET')).json()).toEqual(good)
    expect(await (await call(e, OTHER, 'GET')).json()).toEqual({})
    const keys = [...m.keys()]
    expect(keys).toEqual([await prefsKey(LISTED)])
    expect(keys[0]).toMatch(/^budget:prefs:[0-9a-f]{64}$/)
    expect(keys[0]).not.toContain('example')
    expect(await prefsKey(' LISTED@example.com ')).toBe(keys[0])
  })
  it('rejects unknown fields, bad values and bad JSON with 400, and writes nothing', async () => {
    const { store, m } = kv()
    const e = env(store)
    const bad = [
      '{"txnView":' + JSON.stringify({ ...good.txnView, extra: 1 }) + '}',
      '{"txnView":' + JSON.stringify({ ...good.txnView, sortKey: 'nope' }) + '}',
      '{"txnView":' + JSON.stringify({ ...good.txnView, merchants: [1] }) + '}',
      JSON.stringify({ ...good, other: 1 }),
      '{"txnView":' + JSON.stringify({ ...good.txnView, sameAmount: { acme: 'yes' } }) + '}',
      '{"txnView":' + JSON.stringify({ ...good.txnView, sameAmount: { '': true } }) + '}',
      '{"txnView":' + JSON.stringify({ ...good.txnView, sameAmount: { ['k'.repeat(81)]: true } }) + '}',
      '{"txnView":' + JSON.stringify({ ...good.txnView, sameAmount: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`m${i}`, true])) }) + '}',
      '{"txnView":' + JSON.stringify({ ...good.txnView, sameAmount: ['acme'] }) + '}',
      '{"txnView":null}',
      '[]',
      'not json',
    ]
    for (const b of bad) expect((await call(e, LISTED, 'PUT', b)).status, b).toBe(400)
    expect(m.size).toBe(0)
  })
  it('caps the body at 4 KB: 413 above; the schema limits alone cannot produce a stored blob over it', async () => {
    const { store, m } = kv()
    const e = env(store)
    const big = JSON.stringify({ txnView: { ...good.txnView, merchants: Array.from({ length: 100 }, (_, i) => `m${i}`.padEnd(120, 'x')) } })
    expect(big.length).toBeGreaterThan(PREFS_MAX_BYTES)
    expect((await call(e, LISTED, 'PUT', big)).status).toBe(413)
    expect(m.size).toBe(0)
    expect((await call(e, LISTED, 'PUT', JSON.stringify(good))).status).toBe(200)
  })
  it('per-field caps filled in every list are refused (413) and never stored; trimmed to fit they are kept', async () => {
    const { store, m } = kv()
    const e = env(store)
    // 4 lists x 20 items x 50 chars is within every per-field cap but ~4.4 KB serialised
    const list = (t: string) => Array.from({ length: 20 }, (_, i) => `${t}${i}`.padEnd(50, 'x'))
    const over = { ...good.txnView, merchants: list('m'), categories: list('c'), accounts: list('a'), people: list('p') }
    const body = JSON.stringify({ txnView: over })
    expect(body.length).toBeGreaterThan(PREFS_MAX_BYTES)
    expect((await call(e, LISTED, 'PUT', body)).status).toBe(413)
    // the same lists trimmed to fit are accepted
    const fits = { ...over, people: [], accounts: list('a').slice(0, 10) }
    expect(JSON.stringify({ txnView: fits }).length).toBeLessThan(PREFS_MAX_BYTES)
    expect((await call(e, LISTED, 'PUT', JSON.stringify({ txnView: fits }))).status).toBe(200)
    expect(m.size).toBe(1)
  })
  it('405 for other methods; 503 when the KV binding is missing; never touches the layout key', async () => {
    const { store, m } = kv()
    const res = await call(env(store), LISTED, 'POST', '{}')
    expect(res.status).toBe(405)
    expect(res.headers.get('Allow')).toBe('GET, HEAD, PUT')
    const noKv = await prefs({ request: new Request(`${ORIGIN}/api/budget/prefs`), env: { ...env(undefined) }, data: { budgetEmail: LISTED }, params: {} } as never)
    expect(noKv.status).toBe(503)
    await call(env(store), LISTED, 'PUT', JSON.stringify(good))
    expect([...m.keys()].every((k) => k.startsWith('budget:prefs:'))).toBe(true)
  })
})

// The saved view block (lib/budget/savedView.ts): its own hashed key beside the toolbar block.
const view: SavedView = {
  tab: 'both',
  page: 'overview',
  path: [
    { level: 'category', key: 'groceries', label: 'Groceries' },
    { level: 'merchant', key: 'acme-market', label: 'Acme Market' },
  ],
  groupBy: 'merchant',
  review: true,
  debt: 'acct-1',
  range: { preset: 'custom', from: '2026-01-01', to: '2026-02-15' },
  person: 'pat',
}

describe('/api/budget/prefs view block', () => {
  it('round trips under its own hashed key beside the toolbar block, and logins do not mix', async () => {
    const { store, m } = kv()
    const e = env(store)
    expect((await call(e, LISTED, 'PUT', JSON.stringify({ view }))).status).toBe(200)
    expect((await call(e, LISTED, 'PUT', JSON.stringify(good))).status).toBe(200)
    expect(await (await call(e, LISTED, 'GET')).json()).toEqual({ ...good, view })
    expect(await (await call(e, OTHER, 'GET')).json()).toEqual({})
    const keys = [...m.keys()].sort()
    expect(keys).toEqual([await prefsKey(LISTED), await viewKey(LISTED)].sort())
    expect(await viewKey(LISTED)).toMatch(/^budget:prefs-view:[0-9a-f]{64}$/)
    expect(await viewKey(LISTED)).not.toContain('example')
    expect(await viewKey(' LISTED@example.com ')).toBe(await viewKey(LISTED))
  })
  it('a view-only PUT leaves the toolbar block alone, and the reverse; a PUT with both writes both', async () => {
    const { store, m } = kv()
    const e = env(store)
    await call(e, LISTED, 'PUT', JSON.stringify(good))
    const before = m.get(await prefsKey(LISTED))
    await call(e, LISTED, 'PUT', JSON.stringify({ view }))
    expect(m.get(await prefsKey(LISTED))).toBe(before)
    const viewBefore = m.get(await viewKey(LISTED))
    const next = { ...good.txnView, search: 'bread' }
    await call(e, LISTED, 'PUT', JSON.stringify({ txnView: next }))
    expect(m.get(await viewKey(LISTED))).toBe(viewBefore)
    const both = await call(e, OTHER, 'PUT', JSON.stringify({ txnView: next, view: { ...view, tab: 'debts' } }))
    expect(both.status).toBe(200)
    expect(await (await call(e, OTHER, 'GET')).json()).toEqual({ txnView: next, view: { ...view, tab: 'debts' } })
  })
  it('a new block (Both tab, no hidden) is kept; an old 0.82.0 body with hidden is folded into its tab and stored without it', async () => {
    const { store, m } = kv()
    const e = env(store)
    expect((await call(e, LISTED, 'PUT', JSON.stringify({ view }))).status).toBe(200)
    expect(JSON.parse(m.get(await viewKey(LISTED)) as string)).toEqual({ view })
    expect(await (await call(e, LISTED, 'GET')).json()).toEqual({ view })
    const old = { ...view, tab: 'spending', hidden: 'spending' }
    expect((await call(e, OTHER, 'PUT', JSON.stringify({ view: old }))).status).toBe(200)
    const stored = JSON.parse(m.get(await viewKey(OTHER)) as string) as { view: Record<string, unknown> }
    expect(stored.view.tab).toBe('debts')
    expect(stored.view).not.toHaveProperty('hidden')
    expect((await call(e, OTHER, 'PUT', JSON.stringify({ view: { ...view, hidden: null, tab: 'debts' } }))).status).toBe(200)
    expect((JSON.parse(m.get(await viewKey(OTHER)) as string) as { view: SavedView }).view.tab).toBe('debts')
  })
  it('GET flags a stored 0.82.0 block that hid nothing (viewLegacy) and no other', async () => {
    const { store, m } = kv()
    const e = env(store)
    await m.set(await viewKey(LISTED), JSON.stringify({ view: { ...view, tab: 'debts', hidden: null } }))
    await m.set(await viewKey(OTHER), JSON.stringify({ view: { ...view, tab: 'spending', hidden: 'debts' } }))
    const open = (await (await call(e, LISTED, 'GET')).json()) as Record<string, unknown>
    expect(open.viewLegacy).toBe(true)
    expect((open.view as SavedView).tab).toBe('debts')
    expect(open.view).not.toHaveProperty('hidden')
    const folded = (await (await call(e, OTHER, 'GET')).json()) as Record<string, unknown>
    expect(folded).not.toHaveProperty('viewLegacy')
    expect((folded.view as SavedView).tab).toBe('spending')
    await call(e, LISTED, 'PUT', JSON.stringify({ view }))
    expect(await (await call(e, LISTED, 'GET')).json()).toEqual({ view })
  })
  it('rejects bad views with 400 and writes nothing, even when the toolbar block beside it is fine', async () => {
    const { store, m } = kv()
    const e = env(store)
    const step = view.path[0]
    const { page: _page, ...noPage } = view
    const bad: unknown[] = [
      { ...view, extra: 1 },
      { ...view, hidden: 'both' },
      { ...view, tab: 'x' },
      { ...view, page: 'x' },
      { ...view, groupBy: 'x' },
      { ...view, review: 'yes' },
      { ...view, debt: '../etc' },
      { ...view, debt: 5 },
      { ...view, person: 'Bad Person' },
      { ...view, person: 7 },
      { ...view, range: { preset: 'forever' } },
      { ...view, range: { preset: 'custom' } },
      { ...view, range: { preset: 'custom', from: '2026-01-01', to: 'tomorrow' } },
      { ...view, range: { preset: 'ytd', from: '2026-01-01', to: '2026-02-01' } },
      { ...view, range: { preset: 'ytd', extra: 1 } },
      { ...view, path: [{ level: 'merchant', key: 'm', label: 'M' }] },
      { ...view, path: [step, view.path[1], { level: 'merchant', key: 'z', label: 'Z' }] },
      { ...view, path: [{ ...step, key: 'k'.repeat(121) }] },
      { ...view, path: [{ ...step, label: 'l'.repeat(61) }] },
      { ...view, path: [{ ...step, extra: 1 }] },
      { ...view, path: [{ ...step, key: '' }] },
      { ...view, path: 'groceries' },
      noPage,
      null,
      [],
      'text',
    ]
    for (const v of bad) {
      expect((await call(e, LISTED, 'PUT', JSON.stringify({ view: v }))).status, JSON.stringify(v)).toBe(400)
      expect((await call(e, LISTED, 'PUT', JSON.stringify({ txnView: good.txnView, view: v }))).status, JSON.stringify(v)).toBe(400)
    }
    expect((await call(e, LISTED, 'PUT', '{}')).status).toBe(400)
    expect(m.size).toBe(0)
  })
  it('the worst-case view stays far under the cap and is accepted; an oversize body is 413', async () => {
    const { store, m } = kv()
    const e = env(store)
    const worst: SavedView = {
      ...view,
      person: 'p'.repeat(24),
      debt: 'd'.repeat(64),
      path: [
        { level: 'category', key: '"'.repeat(120), label: '"'.repeat(60) },
        { level: 'merchant', key: '\\'.repeat(120), label: '\\'.repeat(60) },
      ],
    }
    expect(savedViewBytes(worst)).toBeLessThan(PREFS_MAX_BYTES / 2)
    expect((await call(e, LISTED, 'PUT', JSON.stringify({ view: worst }))).status).toBe(200)
    const huge = JSON.stringify({ view: { ...view, path: [{ ...view.path[0], key: 'k'.repeat(5000) }] } })
    expect(huge.length).toBeGreaterThan(PREFS_MAX_BYTES)
    expect((await call(e, LISTED, 'PUT', huge)).status).toBe(413)
    expect(m.size).toBe(1)
  })
  it('GET reads a stored view leniently, drops one it cannot parse, and 403 or 401 write nothing', async () => {
    const { store, m } = kv()
    const e = env(store)
    m.set(await viewKey(LISTED), JSON.stringify({ view: { ...view, tab: 'x', extra: 1 } }))
    const got = (await (await call(e, LISTED, 'GET')).json()) as { view?: SavedView }
    expect(got.view?.tab).toBe('spending')
    m.set(await viewKey(LISTED), 'not json')
    expect(await (await call(e, LISTED, 'GET')).json()).toEqual({})
    m.clear()
    for (const body of [JSON.stringify({ view }), JSON.stringify({ txnView: good.txnView, view })]) {
      expect((await call(e, UNLISTED, 'PUT', body)).status).toBe(403)
      expect((await call(e, null, 'PUT', body)).status).toBe(401)
    }
    expect(m.size).toBe(0)
  })
})

describe('/api/budget/prefs Business page block', () => {
  const biz = { txnView: { ...defaultTxnViewPrefs(), categories: ['sc-office'] } }
  const SCOPE = '?scope=business'

  it('is kept apart from the household block, in both directions', async () => {
    const { store, m } = kv()
    const e = env(store)
    expect((await call(e, LISTED, 'PUT', JSON.stringify(good))).status).toBe(200)
    expect(await (await call(e, LISTED, 'GET', undefined, SCOPE)).json()).toEqual({})
    expect((await call(e, LISTED, 'PUT', JSON.stringify(biz), SCOPE)).status).toBe(200)
    expect(await (await call(e, LISTED, 'GET', undefined, SCOPE)).json()).toEqual(biz)
    expect(await (await call(e, LISTED, 'GET')).json()).toEqual(good)
    expect([...m.keys()].sort()).toEqual([await businessPrefsKey(LISTED), await prefsKey(LISTED)].sort())
    expect(await businessPrefsKey(LISTED)).toMatch(/^budget:prefs-business:[0-9a-f]{64}$/)
    expect(await (await call(e, OTHER, 'GET', undefined, SCOPE)).json()).toEqual({})
  })

  it('refuses a view block and any other scope, writing nothing; off the list is 403', async () => {
    const { store, m } = kv()
    const e = env(store)
    const view = { view: { ...defaultSavedView() } }
    expect((await call(e, LISTED, 'PUT', JSON.stringify(view), SCOPE)).status).toBe(400)
    expect((await call(e, LISTED, 'PUT', JSON.stringify(biz), '?scope=household')).status).toBe(400)
    expect((await call(e, LISTED, 'GET', undefined, '?scope=')).status).toBe(400)
    expect((await call(e, UNLISTED, 'PUT', JSON.stringify(biz), SCOPE)).status).toBe(403)
    expect(m.size).toBe(0)
  })
})

describe('/api/budget/prefs columns', () => {
  const cols = { order: ['postedDate', 'merchant', 'receipts', 'note', 'account', 'category', 'amountCents', 'included'], hidden: ['account'] }
  const saved = (m: Map<string, string>) => JSON.parse([...m.values()][0]) as { txnView: { columns: { order: string[]; hidden: string[] } } }

  it('round trips a column order and the hidden ones', async () => {
    const { store } = kv()
    const e = env(store)
    expect((await call(e, LISTED, 'PUT', JSON.stringify({ txnView: { ...good.txnView, columns: cols } }))).status).toBe(200)
    const got = (await (await call(e, LISTED, 'GET')).json()) as { txnView: { columns: unknown } }
    expect(got.txnView.columns).toEqual(cols)
  })
  it('a block saved before columns existed is accepted and stores the default columns', async () => {
    const { store, m } = kv()
    const e = env(store)
    const { columns: _drop, ...old } = good.txnView
    expect((await call(e, LISTED, 'PUT', JSON.stringify({ txnView: old }))).status).toBe(200)
    expect(saved(m).txnView.columns).toEqual(defaultTxnViewPrefs().columns)
  })
  it('ids this version does not know are dropped and a missing column is put back', async () => {
    const { store, m } = kv()
    const e = env(store)
    const odd = { order: ['postedDate', 'bogus', 'amountCents'], hidden: ['bogus', 'included'] }
    expect((await call(e, LISTED, 'PUT', JSON.stringify({ txnView: { ...good.txnView, columns: odd } }))).status).toBe(200)
    const { order, hidden } = saved(m).txnView.columns
    expect(order).not.toContain('bogus')
    expect([...order].sort()).toEqual([...defaultTxnViewPrefs().columns.order].sort())
    expect(hidden).toEqual(['included'])
  })
  it('a wrong shape is a 400 and nothing is written', async () => {
    const { store, m } = kv()
    const e = env(store)
    for (const columns of ['order', ['postedDate'], { order: 'postedDate', hidden: [] }, { order: ['postedDate'], hidden: [], extra: 1 }, { order: [1], hidden: [] }, { order: [], hidden: ['x y'] }]) {
      expect((await call(e, LISTED, 'PUT', JSON.stringify({ txnView: { ...good.txnView, columns } }))).status, JSON.stringify(columns)).toBe(400)
    }
    expect(m.size).toBe(0)
  })
  it('a login off the budget list gets 403 and nothing is written', async () => {
    const { store, m } = kv()
    const e = env(store)
    expect((await call(e, UNLISTED, 'PUT', JSON.stringify({ txnView: { ...good.txnView, columns: cols } }))).status).toBe(403)
    expect((await call(e, UNLISTED, 'GET')).status).toBe(403)
    expect(m.size).toBe(0)
  })
})
