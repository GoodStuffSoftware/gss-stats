/// <reference types="@cloudflare/workers-types" />
//
// POST /api/budget/assets/manual: an asset a person types in (a home, a car, or a holding no bank link covers)
// with its first dated value, both written in one batch. Body: `label` (1-40 chars), `assetType`, `propertyKind`
// (property only), `taxType` (money types only), optional `personId` (null = shared), `valueCents`, `asOf`.
// 201 `{id}`. Every rule the table's CHECKs enforce is checked here first, so a bad body is a 400, never a 500.
// The validators below are shared with the [id] and values routes.

import { budgetJson } from '../../../../_lib/budgetAccess'
import { badRequest, defineRoute, isIsoDate, readJsonObject } from '../../../../_lib/budgetDb'

export const MAX_MANUAL_BODY = 1024
export const MAX_VALUE_CENTS = 10_000_000_000
export const ASSET_TYPES = ['cash', 'savings', 'investment', 'retirement', 'property'] as const
export const PROPERTY_KINDS = ['home', 'vehicle', 'other'] as const
export const TAX_TYPES = ['taxable', 'retirement'] as const
const MANUAL_ID_RE = /^m[0-9a-f]{16}$/

export const isManualId = (v: unknown): v is string => typeof v === 'string' && MANUAL_ID_RE.test(v)

export function newManualId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return 'm' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function parseLabel(v: unknown): string {
  if (typeof v !== 'string' || v.length < 1 || v.length > 40 || v.includes('\0')) throw badRequest('label: expected 1 to 40 characters')
  return v
}

export function parseCents(v: unknown, field = 'valueCents'): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > MAX_VALUE_CENTS) {
    throw badRequest(`${field}: expected a whole number of cents from 0 to ${MAX_VALUE_CENTS}`)
  }
  return v
}

/** An ISO date no later than tomorrow (UTC), so a late-evening entry in a western time zone still works. */
export function parseAsOf(v: unknown, field = 'asOf'): string {
  if (!isIsoDate(v)) throw badRequest(`${field}: not a valid date (YYYY-MM-DD)`)
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  if (v > tomorrow) throw badRequest(`${field}: is later than tomorrow`)
  return v
}

export function parseEnum<T extends string>(v: unknown, allowed: readonly T[], field: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw badRequest(`${field}: expected one of ${allowed.join(', ')}`)
  return v as T
}

/** The person, or null for shared. It must exist in `people`. */
export async function checkPerson(db: D1Database, v: unknown): Promise<string | null> {
  if (v === null) return null
  if (typeof v !== 'string' || !/^[a-z0-9]{1,24}$/.test(v)) throw badRequest('personId: not a valid person id')
  if (!(await db.prepare('SELECT 1 AS ok FROM people WHERE id = ?').bind(v).first())) throw badRequest('personId: unknown person')
  return v
}

/** The property and tax rules, mirroring the table's CHECKs. */
export function checkKinds(assetType: string, propertyKind: string | null, taxType: string | null): void {
  if (assetType === 'property') {
    if (propertyKind === null) throw badRequest('propertyKind: required for a property')
    if (taxType !== null) throw badRequest('taxType: a property has no tax type')
  } else {
    if (propertyKind !== null) throw badRequest('propertyKind: only a property has one')
    if (taxType === null) throw badRequest('taxType: required for a money type')
  }
}

export const onRequest = defineRoute({
  POST: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const body = await readJsonObject(ctx.request, MAX_MANUAL_BODY)
    const label = parseLabel(body.label)
    const assetType = parseEnum(body.assetType, ASSET_TYPES, 'assetType')
    const propertyKind = body.propertyKind == null ? null : parseEnum(body.propertyKind, PROPERTY_KINDS, 'propertyKind')
    const taxType = body.taxType == null ? null : parseEnum(body.taxType, TAX_TYPES, 'taxType')
    checkKinds(assetType, propertyKind, taxType)
    const valueCents = parseCents(body.valueCents)
    const asOf = parseAsOf(body.asOf)
    const personId = body.personId === undefined ? null : await checkPerson(db, body.personId)
    const id = newManualId()
    const now = new Date().toISOString()
    const who = ctx.data.budgetEmail!
    await db.batch([
      db.prepare(
        `INSERT INTO manual_assets (id, label, asset_type, property_kind, tax_type, person_id, archived, sort, created_at, created_by, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
      ).bind(id, label, assetType, propertyKind, taxType, personId, now, who, now, who),
      db.prepare('INSERT INTO manual_asset_values (asset_id, as_of, value_cents, entered_at, entered_by) VALUES (?, ?, ?, ?, ?)')
        .bind(id, asOf, valueCents, now, who),
    ])
    return budgetJson(201, { id })
  },
})
