/// <reference types="@cloudflare/workers-types" />
//
// GET    /api/budget/tax-profile?person=all|<id>: `{profiles: TaxProfile[]}`. 'all' = every row; an id = that person's row plus the
//        spouse's row it names. One read of tax_profiles, ORDER BY person_id.
// PUT    /api/budget/tax-profile: upsert one person's profile, typed in from last year's W-2 boxes (never the W-2 itself). Body keys,
//        exactly: personId, w2Year, filingStatus, wagesCents (Box 1), stateWagesCents (Box 16), stateTaxCents (Box 17), spouseId, birthYear.
//        Any other key is a 400. Box 16 and Box 17 are both given or both null. 409 when the named spouse's own profile says a different
//        return. 200 `{ok: true}`.
// DELETE /api/budget/tax-profile?person=<id>: removes that person's row. 404 if none. 200 `{ok: true}`.
// Private data: every answer is private, no-store (budgetJson). Migration: migrations/gss-budget/0012_tax_profiles.sql.

import { budgetJson } from '../../_lib/budgetAccess'
import { checkPerson, parseCents, parseEnum } from '../../_lib/assetsValidate'
import { assertPerson, badRequest, BudgetHttpError, defineRoute, notFound, parsePerson, readJsonObject } from '../../_lib/budgetDb'

const MAX_BODY = 512
const KEYS = ['personId', 'w2Year', 'filingStatus', 'wagesCents', 'stateWagesCents', 'stateTaxCents', 'spouseId', 'birthYear'] as const
const STATUSES = ['single', 'mfj', 'mfs', 'hoh'] as const
const COLUMNS = 'person_id, w2_year, filing_status, wages_cents, state_wages_cents, state_tax_cents, spouse_id, birth_year, updated_at'
const SQL = `SELECT ${COLUMNS} FROM tax_profiles
WHERE ?1 = 'all' OR person_id = ?1 OR person_id = (SELECT spouse_id FROM tax_profiles WHERE person_id = ?1) ORDER BY person_id`

const intIn = (v: unknown, lo: number, hi: number, field: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < lo || v > hi) throw badRequest(`${field}: expected a whole number from ${lo} to ${hi}`)
  return v
}
const orNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

export const onRequest = defineRoute({
  GET: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const person = parsePerson(new URL(ctx.request.url).searchParams)
    await assertPerson(db, person)
    const { results } = await db.prepare(SQL).bind(person).all<Record<string, unknown>>()
    const profiles = results.map((r) => ({
      personId: String(r.person_id), w2Year: Number(r.w2_year), filingStatus: String(r.filing_status), wagesCents: Number(r.wages_cents),
      stateWagesCents: orNull(r.state_wages_cents), stateTaxCents: orNull(r.state_tax_cents),
      spouseId: r.spouse_id === null ? null : String(r.spouse_id), birthYear: orNull(r.birth_year), updatedAt: String(r.updated_at),
    }))
    return budgetJson(200, { profiles })
  },
  PUT: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const body = await readJsonObject(ctx.request, MAX_BODY)
    for (const k of Object.keys(body)) if (!(KEYS as readonly string[]).includes(k)) throw badRequest(`body: unknown field ${k}`)
    const personId = await checkPerson(db, body.personId ?? null)
    if (personId === null) throw badRequest('personId: required')
    const year = new Date().getUTCFullYear()
    const w2Year = intIn(body.w2Year, 2020, year, 'w2Year')
    const filingStatus = parseEnum(body.filingStatus, STATUSES, 'filingStatus')
    const wagesCents = parseCents(body.wagesCents, 'wagesCents')
    const hasWages = body.stateWagesCents !== null && body.stateWagesCents !== undefined
    const hasTax = body.stateTaxCents !== null && body.stateTaxCents !== undefined
    if (hasWages !== hasTax) throw badRequest('stateWagesCents: Box 16 and Box 17 are both given or both left out')
    let stateWagesCents: number | null = null
    let stateTaxCents: number | null = null
    if (hasWages && hasTax) {
      stateWagesCents = parseCents(body.stateWagesCents, 'stateWagesCents')
      stateTaxCents = parseCents(body.stateTaxCents, 'stateTaxCents')
      if (stateWagesCents < 1) throw badRequest('stateWagesCents: expected at least 1 cent')
      if (stateTaxCents > stateWagesCents) throw badRequest('stateTaxCents: is more than the state wages')
    }
    let spouseId: string | null = null
    if (body.spouseId !== undefined && body.spouseId !== null) {
      if (typeof body.spouseId !== 'string' || !/^[a-z0-9]{1,24}$/.test(body.spouseId)) throw badRequest('spouseId: not a valid person id')
      if (!(await db.prepare('SELECT 1 AS ok FROM people WHERE id = ?').bind(body.spouseId).first())) throw badRequest('spouseId: unknown person')
      spouseId = body.spouseId
    }
    if (spouseId !== null) {
      if (filingStatus !== 'mfj') throw badRequest('spouseId: only on a married filing jointly profile')
      if (spouseId === personId) throw badRequest('spouseId: cannot be the person themselves')
      const other = await db.prepare('SELECT filing_status, spouse_id FROM tax_profiles WHERE person_id = ?').bind(spouseId).first<{ filing_status: string; spouse_id: string | null }>()
      if (other && (other.filing_status !== 'mfj' || (other.spouse_id !== null && other.spouse_id !== personId))) {
        throw new BudgetHttpError(409, 'conflict', "That person's profile says a different return.")
      }
    }
    const birthYear = body.birthYear === null || body.birthYear === undefined ? null : intIn(body.birthYear, 1900, year, 'birthYear')
    await db.prepare(
      `INSERT INTO tax_profiles (${COLUMNS.replace(', updated_at', '')}, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT(person_id) DO UPDATE SET w2_year = excluded.w2_year, filing_status = excluded.filing_status, wages_cents = excluded.wages_cents,
         state_wages_cents = excluded.state_wages_cents, state_tax_cents = excluded.state_tax_cents, spouse_id = excluded.spouse_id,
         birth_year = excluded.birth_year, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    ).bind(personId, w2Year, filingStatus, wagesCents, stateWagesCents, stateTaxCents, spouseId, birthYear, new Date().toISOString(), ctx.data.budgetEmail!).run()
    return budgetJson(200, { ok: true })
  },
  DELETE: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const person = parsePerson(new URL(ctx.request.url).searchParams)
    if (person === 'all') throw badRequest('person: expected a person id')
    const r = await db.prepare('DELETE FROM tax_profiles WHERE person_id = ?').bind(person).run()
    if (!r.meta.changes) throw notFound()
    return budgetJson(200, { ok: true })
  },
})
