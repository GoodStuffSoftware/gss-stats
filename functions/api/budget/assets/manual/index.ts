/// <reference types="@cloudflare/workers-types" />
//
// GET  /api/budget/assets/manual?archived=1&person=: the archived manual assets (the summary hides them), shaped like the
//      summary's manual rows (no value; the editor loads the history on open). `person` scopes like the summary: shared
//      assets plus that person's own. 200 `{assets: AssetRow[]}`. One read of manual_assets; archived=1 is required.
// POST /api/budget/assets/manual: an asset a person types in (a home, a car, or a holding no bank link covers)
// with its first dated value, both written in one batch. Body: `label` (1-40 chars), `assetType`, `propertyKind`
// (property only), `taxType` (money types only), optional `personId` (null = shared), `valueCents`, `asOf`, and optional `withdrawable`
// (true, false, null = automatic) and `rateBp` (basis points, -2000 to 3000, null = none); a property takes neither.
// 201 `{id}`. Every rule the table's CHECKs enforce is checked here first, so a bad body is a 400, never a 500.
// The validators are shared (functions/_lib/assetsValidate.ts).

import { budgetJson } from '../../../../_lib/budgetAccess'
import { ASSET_TYPES, MAX_MANUAL_BODY, PROPERTY_KINDS, TAX_TYPES, checkKinds, checkPerson, newManualId, parseAsOf, parseCents, parseEnum, parseLabel, parseRateBp, parseWithdrawable } from '../../../../_lib/assetsValidate'
import { mapManual } from '../../../../_lib/assetsDb'
import { assertPerson, badRequest, defineRoute, parsePerson, readJsonObject } from '../../../../_lib/budgetDb'

const ARCHIVED_SQL = `SELECT id, label, asset_type, property_kind, tax_type, person_id, withdrawable, rate_bp FROM manual_assets
WHERE archived = 1 AND (?1 = 'all' OR person_id IS NULL OR person_id = ?1) ORDER BY sort, created_at, id`

export const onRequest = defineRoute({
  GET: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const sp = new URL(ctx.request.url).searchParams
    if (sp.get('archived') !== '1') throw badRequest('archived: expected 1')
    const person = parsePerson(sp)
    await assertPerson(db, person)
    const { results } = await db.prepare(ARCHIVED_SQL).bind(person).all<Record<string, unknown>>()
    const assets = results.map((r) => mapManual(r, true))
    return budgetJson(200, { assets })
  },
  POST: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const body = await readJsonObject(ctx.request, MAX_MANUAL_BODY)
    const label = parseLabel(body.label)
    const assetType = parseEnum(body.assetType, ASSET_TYPES, 'assetType')
    const propertyKind = body.propertyKind == null ? null : parseEnum(body.propertyKind, PROPERTY_KINDS, 'propertyKind')
    const taxType = body.taxType == null ? null : parseEnum(body.taxType, TAX_TYPES, 'taxType')
    checkKinds(assetType, propertyKind, taxType)
    const withdrawable = body.withdrawable === undefined ? null : parseWithdrawable(body.withdrawable)
    const rateBp = body.rateBp === undefined ? null : parseRateBp(body.rateBp)
    if (assetType === 'property' && withdrawable !== null) throw badRequest('withdrawable: a property has none')
    if (assetType === 'property' && rateBp !== null) throw badRequest('rateBp: a property has none')
    const valueCents = parseCents(body.valueCents)
    const asOf = parseAsOf(body.asOf)
    const personId = body.personId === undefined ? null : await checkPerson(db, body.personId)
    const id = newManualId()
    const now = new Date().toISOString()
    const who = ctx.data.budgetEmail!
    await db.batch([
      db.prepare(
        `INSERT INTO manual_assets (id, label, asset_type, property_kind, tax_type, person_id, withdrawable, rate_bp, archived, sort, created_at, created_by, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
      ).bind(id, label, assetType, propertyKind, taxType, personId, withdrawable, rateBp, now, who, now, who),
      db.prepare('INSERT INTO manual_asset_values (asset_id, as_of, value_cents, entered_at, entered_by) VALUES (?, ?, ?, ?, ?)')
        .bind(id, asOf, valueCents, now, who),
    ])
    return budgetJson(201, { id })
  },
})
