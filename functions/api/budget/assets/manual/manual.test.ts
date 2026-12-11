// POST/PATCH/DELETE /api/budget/assets/manual and the values routes on the node:sqlite D1 fake (made-up data).
import { beforeEach, describe, expect, it } from 'vitest'
import { callRoute, createBudgetDb, json, type FakeBudgetDb } from '../../../../_lib/testing/budgetDb'
import { onRequest as create } from './index'
import { onRequest as one } from './[id]'
import { onRequest as values } from './[id]/values'

let db: FakeBudgetDb
beforeEach(async () => {
  db = await createBudgetDb({ seed: false })
  db.exec("INSERT INTO people (id, label, sort) VALUES ('alex', 'Alex', 1), ('sam', 'Sam', 2)")
})

const TODAY = new Date().toISOString().slice(0, 10)
const shift = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
const HOUSE = { label: 'Sample House', assetType: 'property', propertyKind: 'home', valueCents: 30_000_000, asOf: '2026-11-01' }
const CASH = { label: 'Sample Fund', assetType: 'savings', taxType: 'taxable', valueCents: 500_000, asOf: '2026-11-01' }

const post = (body: unknown, over: { rawBody?: string } = {}) => callRoute(create, db, '/api/budget/assets/manual', { method: 'POST', body, ...over })
const patch = (id: string, body: unknown) => callRoute(one, db, `/api/budget/assets/manual/${id}`, { method: 'PATCH', params: { id }, body })
const del = (id: string) => callRoute(one, db, `/api/budget/assets/manual/${id}`, { method: 'DELETE', params: { id } })
const list = (id: string) => callRoute(values, db, `/api/budget/assets/manual/${id}/values`, { params: { id } })
const put = (id: string, body: unknown) => callRoute(values, db, `/api/budget/assets/manual/${id}/values`, { method: 'PUT', params: { id }, body })
const delValue = (id: string, asOf?: string) => callRoute(values, db, `/api/budget/assets/manual/${id}/values`, { method: 'DELETE', params: { id }, query: { asOf } })
const make = async (body: unknown = HOUSE) => (await json<{ id: string }>(await post(body))).id
const row = (id: string) => db.get<Record<string, unknown>>('SELECT * FROM manual_assets WHERE id = ?', id)
const vals = (id: string) => db.all<Record<string, unknown>>('SELECT * FROM manual_asset_values WHERE asset_id = ? ORDER BY as_of', id)

describe('POST /assets/manual', () => {
  it('creates the asset and its first value in one batch: 201 {id}, stamped', async () => {
    const res = await post({ ...HOUSE, personId: 'alex' })
    expect(res.status).toBe(201)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    const { id } = await json<{ id: string }>(res)
    expect(id).toMatch(/^m[0-9a-f]{16}$/)
    expect(row(id)).toMatchObject({ label: 'Sample House', asset_type: 'property', property_kind: 'home', tax_type: null, person_id: 'alex', archived: 0, created_by: 'user-a@example.com', updated_by: 'user-a@example.com' })
    expect(vals(id)).toEqual([expect.objectContaining({ as_of: '2026-11-01', value_cents: 30_000_000, entered_by: 'user-a@example.com' })])
  })

  it('a money type with a tax type, shared by default; ids differ', async () => {
    const a = await make(CASH)
    const b = await make(CASH)
    expect(a).not.toBe(b)
    expect(row(a)).toMatchObject({ asset_type: 'savings', tax_type: 'taxable', property_kind: null, person_id: null })
  })

  it('accepts zero, the cap, and tomorrow', async () => {
    expect((await post({ ...HOUSE, valueCents: 0 })).status).toBe(201)
    expect((await post({ ...HOUSE, valueCents: 10_000_000_000 })).status).toBe(201)
    expect((await post({ ...HOUSE, asOf: shift(1) })).status).toBe(201)
  })

  it('every validation is a 400 (never a 500) and stores nothing', async () => {
    const cases: Array<[unknown, string]> = [
      [{ ...HOUSE, label: '' }, 'label'],
      [{ ...HOUSE, label: 'x'.repeat(41) }, 'label'],
      [{ ...HOUSE, label: 'bad\0label' }, 'label'],
      [{ ...HOUSE, label: 7 }, 'label'],
      [{ ...HOUSE, assetType: 'boat' }, 'assetType'],
      [{ ...HOUSE, propertyKind: undefined }, 'propertyKind'],
      [{ ...HOUSE, propertyKind: 'castle' }, 'propertyKind'],
      [{ ...HOUSE, taxType: 'taxable' }, 'taxType'],
      [{ ...CASH, taxType: undefined }, 'taxType'],
      [{ ...CASH, taxType: 'exempt' }, 'taxType'],
      [{ ...CASH, propertyKind: 'home' }, 'propertyKind'],
      [{ ...HOUSE, valueCents: -1 }, 'valueCents'],
      [{ ...HOUSE, valueCents: 10_000_000_001 }, 'valueCents'],
      [{ ...HOUSE, valueCents: 12.5 }, 'valueCents'],
      [{ ...HOUSE, valueCents: '100' }, 'valueCents'],
      [{ ...HOUSE, valueCents: undefined }, 'valueCents'],
      [{ ...HOUSE, asOf: '2026-02-30' }, 'asOf'],
      [{ ...HOUSE, asOf: 'yesterday' }, 'asOf'],
      [{ ...HOUSE, asOf: shift(2) }, 'asOf'],
      [{ ...HOUSE, asOf: undefined }, 'asOf'],
      [{ ...HOUSE, personId: 'nobody' }, 'personId'],
      [{ ...HOUSE, personId: 5 }, 'personId'],
    ]
    for (const [body, field] of cases) {
      const res = await post(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      const b = await json<{ error: string; message: string }>(res)
      expect(b.error).toBe('bad_request')
      expect(b.message.startsWith(field), b.message).toBe(true)
    }
    expect((await post({})).status).toBe(400)
    expect((await post(undefined, { rawBody: 'not json' })).status).toBe(400)
    expect((await post(undefined, { rawBody: '[]' })).status).toBe(400)
    expect(db.get('SELECT COUNT(*) AS n FROM manual_assets')).toEqual({ n: 0 })
    expect(db.get('SELECT COUNT(*) AS n FROM manual_asset_values')).toEqual({ n: 0 })
  })

  it('413 for an oversized body; 403 without identity; 405 for PUT', async () => {
    const res = await post({ ...HOUSE, label: 'x'.repeat(2000) })
    expect(res.status).toBe(413)
    expect((await callRoute(create, db, '/api/budget/assets/manual', { method: 'POST', body: HOUSE, email: null })).status).toBe(403)
    const g = await callRoute(create, db, '/api/budget/assets/manual', { method: 'PUT', body: HOUSE })
    expect(g.status).toBe(405)
    expect(g.headers.get('Allow')).toBe('GET, POST, HEAD')
  })
})

describe('withdrawable and rateBp on manual assets', () => {
  it('POST stores both on a money asset; left out they are NULL', async () => {
    const id = await make({ ...CASH, withdrawable: false, rateBp: 425 })
    expect(row(id)).toMatchObject({ withdrawable: 0, rate_bp: 425 })
    const plain = await make(CASH)
    expect(row(plain)).toMatchObject({ withdrawable: null, rate_bp: null })
    const yes = await make({ ...CASH, withdrawable: true, rateBp: -250 })
    expect(row(yes)).toMatchObject({ withdrawable: 1, rate_bp: -250 })
  })

  it('POST on a property: a non-null value is a 400 and stores nothing; null is fine', async () => {
    expect((await post({ ...HOUSE, withdrawable: false })).status).toBe(400)
    expect((await post({ ...HOUSE, rateBp: 300 })).status).toBe(400)
    expect(db.all('SELECT id FROM manual_assets')).toHaveLength(0)
    expect((await post({ ...HOUSE, withdrawable: null, rateBp: null })).status).toBe(201)
  })

  it('POST and PATCH reject bad values with a 400', async () => {
    for (const b of [{ rateBp: 3001 }, { rateBp: -2001 }, { rateBp: 1.5 }, { rateBp: 'x' }, { withdrawable: 'true' }, { withdrawable: 1 }]) {
      expect((await post({ ...CASH, ...b })).status, JSON.stringify(b)).toBe(400)
    }
    expect(db.all('SELECT id FROM manual_assets')).toHaveLength(0)
    const id = await make(CASH)
    for (const b of [{ rateBp: 3001 }, { rateBp: 1.5 }, { rateBp: '5' }, { withdrawable: 'no' }, { withdrawable: 0 }]) {
      expect((await patch(id, b)).status, JSON.stringify(b)).toBe(400)
    }
    expect(row(id)).toMatchObject({ withdrawable: null, rate_bp: null })
  })

  it('PATCH sets, changes and clears each, keeping the other fields', async () => {
    const id = await make(CASH)
    expect((await patch(id, { withdrawable: false })).status).toBe(200)
    expect((await patch(id, { rateBp: 500 })).status).toBe(200)
    expect(row(id)).toMatchObject({ withdrawable: 0, rate_bp: 500, label: 'Sample Fund', tax_type: 'taxable' })
    expect((await patch(id, { label: 'Renamed Fund' })).status).toBe(200)
    expect(row(id)).toMatchObject({ withdrawable: 0, rate_bp: 500, label: 'Renamed Fund' })
    expect((await patch(id, { withdrawable: null, rateBp: null })).status).toBe(200)
    expect(row(id)).toMatchObject({ withdrawable: null, rate_bp: null })
  })

  it('PATCH on a property: non-null is a 400; null is fine', async () => {
    const id = await make(HOUSE)
    expect((await patch(id, { withdrawable: true })).status).toBe(400)
    expect((await patch(id, { rateBp: 100 })).status).toBe(400)
    expect(row(id)).toMatchObject({ withdrawable: null, rate_bp: null })
    expect((await patch(id, { withdrawable: null, rateBp: null })).status).toBe(200)
  })

  it('a caller the Budget allowlist did not stamp gets 403 on POST and PATCH with the new fields; nothing is written', async () => {
    const id = await make(CASH)
    const noId = { email: null }
    expect((await callRoute(create, db, '/api/budget/assets/manual', { method: 'POST', body: { ...CASH, rateBp: 400 }, ...noId })).status).toBe(403)
    expect((await callRoute(one, db, `/api/budget/assets/manual/${id}`, { method: 'PATCH', params: { id }, body: { rateBp: 400, withdrawable: false }, ...noId })).status).toBe(403)
    expect(row(id)).toMatchObject({ withdrawable: null, rate_bp: null })
    expect(db.all('SELECT id FROM manual_assets')).toHaveLength(1)
  })

  it('the archived list carries the saved rate and the can\'t-withdraw choice', async () => {
    const id = await make({ ...CASH, label: 'Maple Giving Fund', rateBp: 350 })
    await patch(id, { archived: true })
    const res = await callRoute(create, db, '/api/budget/assets/manual', { query: { archived: 1 } })
    const { assets } = await json<{ assets: Array<Record<string, unknown>> }>(res)
    expect(assets).toHaveLength(1)
    expect(assets[0]).toMatchObject({ rateBp: 350, apyBp: null, canWithdraw: false, withdrawSet: null, withdrawAutoWhy: 'giving' })
    await patch(id, { withdrawable: true })
    const again = await json<{ assets: Array<Record<string, unknown>> }>(await callRoute(create, db, '/api/budget/assets/manual', { query: { archived: 1 } }))
    expect(again.assets[0]).toMatchObject({ canWithdraw: true, withdrawSet: true })
  })
})

describe('PATCH and DELETE /assets/manual/:id', () => {
  it('patches fields and stamps updated_at/by; created stamps stay', async () => {
    const id = await make(HOUSE)
    db.exec(`UPDATE manual_assets SET updated_at = '2000-01-01T00:00:00.000Z', updated_by = 'old@example.com' WHERE id = '${id}'`)
    const res = await patch(id, { label: 'Family Car', propertyKind: 'vehicle', personId: 'sam' })
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ ok: true })
    const r = row(id)!
    expect(r).toMatchObject({ label: 'Family Car', property_kind: 'vehicle', person_id: 'sam', updated_by: 'user-a@example.com', created_by: 'user-a@example.com' })
    expect(String(r.updated_at) > '2000-01-02').toBe(true)
    expect((await patch(id, { personId: null })).status).toBe(200)
    expect(row(id)!.person_id).toBeNull()
  })

  it('archives and unarchives', async () => {
    const id = await make(HOUSE)
    expect((await patch(id, { archived: true })).status).toBe(200)
    expect(row(id)!.archived).toBe(1)
    expect((await patch(id, { archived: false })).status).toBe(200)
    expect(row(id)!.archived).toBe(0)
  })

  it('400 for bad fields and for combinations the CHECKs forbid; nothing changes', async () => {
    const house = await make(HOUSE)
    const cash = await make(CASH)
    const bad: Array<[string, unknown]> = [
      [house, {}],
      [house, { label: '' }],
      [house, { label: 'a\0b' }],
      [house, { propertyKind: null }],
      [house, { propertyKind: 'castle' }],
      [house, { taxType: 'taxable' }],
      [house, { archived: 'yes' }],
      [house, { personId: 'nobody' }],
      [cash, { taxType: null }],
      [cash, { propertyKind: 'home' }],
      [cash, { taxType: 'exempt' }],
    ]
    for (const [id, body] of bad) {
      const res = await patch(id, body)
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    expect(row(house)).toMatchObject({ label: 'Sample House', property_kind: 'home', archived: 0, person_id: null })
    expect(row(cash)).toMatchObject({ tax_type: 'taxable', property_kind: null })
    expect((await patch(cash, { taxType: 'retirement' })).status).toBe(200)
    expect(row(cash)!.tax_type).toBe('retirement')
  })

  it('404 for an unknown or malformed id', async () => {
    expect((await patch('m0000000000000000', { label: 'x' })).status).toBe(404)
    expect((await patch('nope', { label: 'x' })).status).toBe(404)
    expect((await del('m0000000000000000')).status).toBe(404)
    expect((await del('M0000000000000000')).status).toBe(404)
  })

  it('413 for an oversized patch', async () => {
    const id = await make(HOUSE)
    expect((await patch(id, { label: 'x'.repeat(2000) })).status).toBe(413)
  })

  it('hard delete removes the asset and cascades its values', async () => {
    const id = await make(HOUSE)
    await put(id, { asOf: '2026-11-15', valueCents: 31_000_000 })
    const other = await make(CASH)
    const res = await del(id)
    expect(res.status).toBe(200)
    expect(row(id)).toBeUndefined()
    expect(vals(id)).toEqual([])
    expect(vals(other)).toHaveLength(1)
    expect((await del(id)).status).toBe(404)
  })
})

describe('/assets/manual/:id/values', () => {
  it('lists newest first', async () => {
    const id = await make(HOUSE)
    await put(id, { asOf: '2026-12-01', valueCents: 31_000_000 })
    await put(id, { asOf: '2026-11-15', valueCents: 30_500_000 })
    const res = await list(id)
    expect(res.status).toBe(200)
    const { values: v } = await json<{ values: Array<Record<string, unknown>> }>(res)
    expect(v.map((x) => x.asOf)).toEqual(['2026-12-01', '2026-11-15', '2026-11-01'])
    expect(v[0]).toEqual({ asOf: '2026-12-01', valueCents: 31_000_000, enteredAt: expect.any(String) })
  })

  it('lists at most 200', async () => {
    const id = await make(HOUSE)
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 249)
             INSERT INTO manual_asset_values SELECT '${id}', date('2025-01-01', '+' || i || ' days'), 100, 'x', 'x@example.com' FROM n`)
    const { values: v } = await json<{ values: unknown[] }>(await list(id))
    expect(v).toHaveLength(200)
  })

  it('PUT upserts: the same day replaces and restamps; a new day adds', async () => {
    const id = await make(HOUSE)
    db.exec(`UPDATE manual_asset_values SET entered_by = 'old@example.com', entered_at = '2000-01-01T00:00:00.000Z' WHERE asset_id = '${id}'`)
    expect((await put(id, { asOf: '2026-11-01', valueCents: 29_000_000 })).status).toBe(200)
    expect(vals(id)).toEqual([expect.objectContaining({ value_cents: 29_000_000, entered_by: 'user-a@example.com' })])
    expect(String(vals(id)[0]!.entered_at) > '2000-01-02').toBe(true)
    await put(id, { asOf: TODAY, valueCents: 0 })
    expect(vals(id)).toHaveLength(2)
  })

  it('PUT 400 for bad date or money, 413 oversize', async () => {
    const id = await make(HOUSE)
    for (const body of [{ valueCents: 1 }, { asOf: 'x', valueCents: 1 }, { asOf: shift(2), valueCents: 1 }, { asOf: TODAY }, { asOf: TODAY, valueCents: -5 }, { asOf: TODAY, valueCents: 1.5 }, { asOf: TODAY, valueCents: 10_000_000_001 }]) {
      expect((await put(id, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await put(id, { asOf: TODAY, valueCents: 1, pad: 'x'.repeat(2000) })).status).toBe(413)
    expect(vals(id)).toHaveLength(1)
  })

  it('DELETE ?asOf= removes one value; 409 for the last; 404 for a missing day; 400 for a bad date', async () => {
    const id = await make(HOUSE)
    await put(id, { asOf: '2026-11-15', valueCents: 31_000_000 })
    expect((await delValue(id, '2026-11-15')).status).toBe(200)
    expect(vals(id).map((v) => v.as_of)).toEqual(['2026-11-01'])
    const last = await delValue(id, '2026-11-01')
    expect(last.status).toBe(409)
    expect((await json<{ error: string }>(last)).error).toBe('last_value')
    expect(vals(id)).toHaveLength(1)
    expect((await delValue(id, '2026-10-01')).status).toBe(404)
    expect((await delValue(id, 'bad')).status).toBe(400)
    expect((await delValue(id)).status).toBe(400)
  })

  it('404 for an unknown or malformed asset on every method', async () => {
    const bad = 'm0000000000000000'
    expect((await list(bad)).status).toBe(404)
    expect((await put(bad, { asOf: TODAY, valueCents: 1 })).status).toBe(404)
    expect((await delValue(bad, TODAY)).status).toBe(404)
    expect((await list('zzz')).status).toBe(404)
  })

  it('an archived asset still takes values', async () => {
    const id = await make(HOUSE)
    await patch(id, { archived: true })
    expect((await put(id, { asOf: TODAY, valueCents: 1 })).status).toBe(200)
  })
})

describe('GET /assets/manual?archived=1', () => {
  const get = (query: Record<string, string> = { archived: '1' }) => callRoute(create, db, '/api/budget/assets/manual', { query })

  it('lists only archived assets, shaped like summary rows, no-store', async () => {
    const a = await make(HOUSE)
    const b = await make(CASH)
    await patch(a, { archived: true })
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    const { assets } = await json<{ assets: Array<Record<string, unknown>> }>(res)
    expect(assets).toHaveLength(1)
    expect(assets[0]).toMatchObject({ ref: { kind: 'manual', id: a }, label: 'Sample House', assetType: 'property', propertyKind: 'home', taxType: null, personId: null, balanceCents: null, canEdit: true })
    expect(assets.some((x) => (x.ref as { id: string }).id === b)).toBe(false)
  })

  it('scopes by person: shared plus that person; all shows everyone', async () => {
    const mine = await make({ ...HOUSE, personId: 'alex' })
    const theirs = await make({ ...CASH, personId: 'sam' })
    const shared = await make({ ...CASH, label: 'Shared' })
    for (const id of [mine, theirs, shared]) await patch(id, { archived: true })
    const ids = async (q: Record<string, string>) => (await json<{ assets: Array<{ ref: { id: string } }> }>(await get(q))).assets.map((x) => x.ref.id).sort()
    expect(await ids({ archived: '1', person: 'alex' })).toEqual([mine, shared].sort())
    expect(await ids({ archived: '1', person: 'all' })).toEqual([mine, theirs, shared].sort())
  })

  it('400 without archived=1, for a bad or unknown person; unarchiving removes it', async () => {
    expect((await get({})).status).toBe(400)
    expect((await get({ archived: '1', person: 'BAD!' })).status).toBe(400)
    expect((await get({ archived: '1', person: 'nobody' })).status).toBe(400)
    const id = await make()
    await patch(id, { archived: true })
    await patch(id, { archived: false })
    expect((await json<{ assets: unknown[] }>(await get())).assets).toEqual([])
  })
})
