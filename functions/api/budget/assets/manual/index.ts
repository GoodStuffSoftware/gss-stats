/// <reference types="@cloudflare/workers-types" />
//
// POST /api/budget/assets/manual: an asset a person types in (a home, a car, or a holding no bank link covers)
// with its first dated value, both written in one batch. Body: `label` (1-40 chars), `assetType`, `propertyKind`
// (property only), `taxType` (money types only), optional `personId` (null = shared), `valueCents`, `asOf`.
// 201 `{id}`. Every rule the table's CHECKs enforce is checked here first, so a bad body is a 400, never a 500.
// The validators are shared (functions/_lib/assetsValidate.ts).

import { budgetJson } from '../../../../_lib/budgetAccess'
import { ASSET_TYPES, MAX_MANUAL_BODY, PROPERTY_KINDS, TAX_TYPES, checkKinds, checkPerson, newManualId, parseAsOf, parseCents, parseEnum, parseLabel } from '../../../../_lib/assetsValidate'
import { defineRoute, readJsonObject } from '../../../../_lib/budgetDb'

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
