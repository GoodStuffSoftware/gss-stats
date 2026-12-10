/// <reference types="@cloudflare/workers-types" />
//
// Validators shared by the Assets write routes (manual create, [id], values, linked). Every rule the tables' CHECKs
// enforce is checked here first, so a bad body is a 400, never a 500.

import { badRequest, isIsoDate } from './budgetDb'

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

export const RATE_BP_MIN = -2000
export const RATE_BP_MAX = 3000
/** A saved yearly rate in basis points (whatIf.ts RETURN_MIN..RETURN_MAX as %), or null to clear it. */
export function parseRateBp(v: unknown): number | null {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < RATE_BP_MIN || v > RATE_BP_MAX) throw badRequest(`rateBp: expected a whole number from ${RATE_BP_MIN} to ${RATE_BP_MAX}, or null`)
  return v
}
/** true = can withdraw, false = can't, null = automatic. */
export function parseWithdrawable(v: unknown): 0 | 1 | null {
  if (v === null) return null
  if (typeof v !== 'boolean') throw badRequest('withdrawable: expected true, false or null')
  return v ? 1 : 0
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
