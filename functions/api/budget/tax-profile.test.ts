// GET/PUT/DELETE /api/budget/tax-profile on the node:sqlite D1 fake (made-up people and figures only).
import { beforeEach, describe, expect, it } from 'vitest'
import { callRoute, createBudgetDb, json, type FakeBudgetDb } from '../../_lib/testing/budgetDb'
import { onRequest } from './tax-profile'

let db: FakeBudgetDb
beforeEach(async () => {
  db = await createBudgetDb({ seed: false })
  db.exec("INSERT INTO people (id, label, sort) VALUES ('alex', 'Alex', 1), ('sam', 'Sam', 2), ('kim', 'Kim', 3)")
})

const YEAR = new Date().getUTCFullYear()
const BASE = { personId: 'alex', w2Year: YEAR - 1, filingStatus: 'single', wagesCents: 6_000_000, stateWagesCents: 6_000_000, stateTaxCents: 240_000, spouseId: null, birthYear: 1970 }
const put = (body: unknown, over: { rawBody?: string } = {}) => callRoute(onRequest, db, '/api/budget/tax-profile', { method: 'PUT', body, ...over })
const get = (person?: string) => callRoute(onRequest, db, '/api/budget/tax-profile', { query: { person } })
const del = (person?: string) => callRoute(onRequest, db, '/api/budget/tax-profile', { method: 'DELETE', query: { person } })
const rows = () => db.all<Record<string, unknown>>('SELECT * FROM tax_profiles ORDER BY person_id')

describe('access', () => {
  it('403 with no identity (the account is not on the Budget list), 405 for other methods, private no-store on every answer', async () => {
    const denied = await callRoute(onRequest, db, '/api/budget/tax-profile', { email: null })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('Cache-Control')).toBe('private, no-store')
    for (const method of ['POST', 'PATCH']) {
      const res = await callRoute(onRequest, db, '/api/budget/tax-profile', { method })
      expect(res.status, method).toBe(405)
      expect(res.headers.get('Allow')).toBe('GET, PUT, DELETE, HEAD')
      expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    }
  })
  it('a missing database is a 503, not a crash', async () => {
    const res = await callRoute(onRequest, db, '/api/budget/tax-profile', { env: { BUDGET_DB: undefined } })
    expect(res.status).toBe(503)
  })
})

describe('PUT then GET', () => {
  it('round-trips a profile, stamped, private no-store', async () => {
    const res = await put(BASE)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await json(res)).toEqual({ ok: true })
    const got = await get('all')
    expect(got.status).toBe(200)
    expect(got.headers.get('Cache-Control')).toBe('private, no-store')
    const { profiles } = await json<{ profiles: Array<Record<string, unknown>> }>(got)
    expect(profiles).toEqual([{ ...BASE, updatedAt: expect.any(String) }])
    expect(rows()[0]).toMatchObject({ updated_by: 'user-a@example.com', state_tax_cents: 240_000 })
  })
  it('a second PUT replaces the row (one per person); Box 16 and 17 can be left out; person defaults to all', async () => {
    await put(BASE)
    await put({ ...BASE, filingStatus: 'hoh', wagesCents: 5_000_000, stateWagesCents: null, stateTaxCents: null, birthYear: null })
    expect(rows()).toHaveLength(1)
    const { profiles } = await json<{ profiles: Array<Record<string, unknown>> }>(await get())
    expect(profiles[0]).toMatchObject({ filingStatus: 'hoh', wagesCents: 5_000_000, stateWagesCents: null, stateTaxCents: null, birthYear: null })
  })
  it('accepts the range edges and omitted optional keys', async () => {
    expect((await put({ personId: 'alex', w2Year: 2020, filingStatus: 'mfs', wagesCents: 0 })).status).toBe(200)
    expect((await put({ personId: 'sam', w2Year: YEAR, filingStatus: 'single', wagesCents: 10_000_000_000, stateWagesCents: 1, stateTaxCents: 0, birthYear: 1900 })).status).toBe(200)
    expect((await put({ personId: 'kim', w2Year: YEAR, filingStatus: 'single', wagesCents: 1, birthYear: YEAR })).status).toBe(200)
  })
  it('GET ?person=alex returns alex plus the spouse row it names, nobody else', async () => {
    await put({ ...BASE, filingStatus: 'mfj', spouseId: 'sam' })
    await put({ ...BASE, personId: 'sam', filingStatus: 'mfj', spouseId: 'alex', wagesCents: 4_000_000 })
    await put({ ...BASE, personId: 'kim' })
    const ids = async (p: string) => (await json<{ profiles: Array<{ personId: string }> }>(await get(p))).profiles.map((x) => x.personId)
    expect(await ids('alex')).toEqual(['alex', 'sam'])
    expect(await ids('kim')).toEqual(['kim'])
    expect(await ids('all')).toEqual(['alex', 'kim', 'sam'])
  })
  it('GET refuses a bad or unknown person with 400', async () => {
    expect((await get('Alex!')).status).toBe(400)
    expect((await get('nobody')).status).toBe(400)
  })
})

describe('PUT validation: every bad field is a 400 and stores nothing', () => {
  const cases: Array<[string, unknown, string]> = [
    ['unknown key', { ...BASE, ssn: '000' }, 'unknown field ssn'],
    ['w2Year 2019', { ...BASE, w2Year: 2019 }, 'w2Year'],
    ['w2Year next year', { ...BASE, w2Year: YEAR + 1 }, 'w2Year'],
    ['w2Year text', { ...BASE, w2Year: '2025' }, 'w2Year'],
    ['status', { ...BASE, filingStatus: 'widow' }, 'filingStatus'],
    ['wages -1', { ...BASE, wagesCents: -1 }, 'wagesCents'],
    ['wages over cap', { ...BASE, wagesCents: 10_000_000_001 }, 'wagesCents'],
    ['wages 1.5', { ...BASE, wagesCents: 1.5 }, 'wagesCents'],
    ['wages missing', { ...BASE, wagesCents: undefined }, 'wagesCents'],
    ['Box 16 without 17', { ...BASE, stateTaxCents: null }, 'Box 16 and Box 17'],
    ['Box 17 without 16', { ...BASE, stateWagesCents: null }, 'Box 16 and Box 17'],
    ['Box 17 over Box 16', { ...BASE, stateTaxCents: 6_000_001 }, 'stateTaxCents'],
    ['Box 16 zero', { ...BASE, stateWagesCents: 0, stateTaxCents: 0 }, 'stateWagesCents'],
    ['Box 17 negative', { ...BASE, stateTaxCents: -1 }, 'stateTaxCents'],
    ['spouse on single', { ...BASE, spouseId: 'sam' }, 'spouseId'],
    ['spouse is self', { ...BASE, filingStatus: 'mfj', spouseId: 'alex' }, 'spouseId'],
    ['unknown spouse', { ...BASE, filingStatus: 'mfj', spouseId: 'nobody' }, 'spouseId'],
    ['unknown person', { ...BASE, personId: 'nobody' }, 'personId'],
    ['person null', { ...BASE, personId: null }, 'personId'],
    ['person missing', { ...BASE, personId: undefined }, 'personId'],
    ['person number', { ...BASE, personId: 5 }, 'personId'],
    ['birth year 1899', { ...BASE, birthYear: 1899 }, 'birthYear'],
    ['birth year next year', { ...BASE, birthYear: YEAR + 1 }, 'birthYear'],
    ['birth year 1970.5', { ...BASE, birthYear: 1970.5 }, 'birthYear'],
  ]
  it.each(cases)('%s', async (_name, body, field) => {
    const res = await put(body)
    expect(res.status).toBe(400)
    expect(JSON.stringify(await json(res))).toContain(field)
    expect(rows()).toEqual([])
  })
  it('not JSON, an array and a non-object are 400; 413 at 513 bytes, none stored', async () => {
    expect((await put(undefined, { rawBody: '{nope' })).status).toBe(400)
    expect((await put([])).status).toBe(400)
    expect((await put('x')).status).toBe(400)
    const pad = 513 - JSON.stringify({ ...BASE, pad: '' }).length
    const big = { ...BASE, pad: 'x'.repeat(pad) }
    expect(JSON.stringify(big).length).toBe(513)
    expect((await put(big)).status).toBe(413)
    expect(rows()).toEqual([])
  })
})

describe('the spouse rule', () => {
  it('409 when the named spouse already has a profile for a different return (mfs, or naming someone else)', async () => {
    await put({ ...BASE, personId: 'sam', filingStatus: 'mfs', stateWagesCents: null, stateTaxCents: null })
    const res = await put({ ...BASE, filingStatus: 'mfj', spouseId: 'sam' })
    expect(res.status).toBe(409)
    expect(await json(res)).toMatchObject({ error: 'conflict', message: "That person's profile says a different return." })
    await put({ ...BASE, personId: 'sam', filingStatus: 'mfj', spouseId: 'kim' })
    expect((await put({ ...BASE, filingStatus: 'mfj', spouseId: 'sam' })).status).toBe(409)
    expect(rows().map((r) => r.person_id)).toEqual(['sam'])
  })
  it('accepts a spouse with no row, a spouse row naming back, and a spouse row naming no one', async () => {
    expect((await put({ ...BASE, filingStatus: 'mfj', spouseId: 'sam' })).status).toBe(200)
    expect((await put({ ...BASE, personId: 'sam', filingStatus: 'mfj', spouseId: 'alex' })).status).toBe(200)
    expect((await put({ ...BASE, personId: 'kim', filingStatus: 'mfj', spouseId: null })).status).toBe(200)
    expect((await put({ ...BASE, filingStatus: 'mfj', spouseId: 'kim' })).status).toBe(200)
  })
})

describe('DELETE', () => {
  it('removes the row, then 404; a missing or "all" person is a 400', async () => {
    await put(BASE)
    expect((await del('alex')).status).toBe(200)
    expect(rows()).toEqual([])
    expect((await del('alex')).status).toBe(404)
    expect((await del()).status).toBe(400)
    expect((await del('all')).status).toBe(400)
  })
})
