/// <reference types="@cloudflare/workers-types" />
//
// PATCH  /api/budget/assets/manual/:id: `label?`, `propertyKind?`, `taxType?`, `personId?` (null = shared), `archived?`,
//        `withdrawable?` (true, false, null = automatic), `rateBp?` (basis points, -2000 to 3000, null = none); a property takes neither.
//        The asset type itself never changes. Stamps updated_at / updated_by. 200 `{ok: true}`.
// DELETE /api/budget/assets/manual/:id: hard delete, its values go with it (for mistakes; the UI offers Archive first).
// 404 for an unknown or malformed id.

import { budgetJson } from '../../../../_lib/budgetAccess'
import { MAX_MANUAL_BODY, PROPERTY_KINDS, TAX_TYPES, checkKinds, checkPerson, isManualId, parseEnum, parseLabel, parseRateBp, parseWithdrawable } from '../../../../_lib/assetsValidate'
import { badRequest, defineRoute, notFound, readJsonObject } from '../../../../_lib/budgetDb'

interface AssetRow { asset_type: string; property_kind: string | null; tax_type: string | null }

export const onRequest = defineRoute({
  PATCH: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const id = String(ctx.params.id ?? '')
    const body = await readJsonObject(ctx.request, MAX_MANUAL_BODY)
    if (!isManualId(id)) throw notFound()
    const cur = await db.prepare('SELECT asset_type, property_kind, tax_type FROM manual_assets WHERE id = ?').bind(id).first<AssetRow>()
    if (!cur) throw notFound()
    const sets: string[] = []
    const vals: unknown[] = []
    let propertyKind = cur.property_kind
    let taxType = cur.tax_type
    if (body.label !== undefined) { sets.push('label = ?'); vals.push(parseLabel(body.label)) }
    if (body.propertyKind !== undefined) {
      propertyKind = body.propertyKind === null ? null : parseEnum(body.propertyKind, PROPERTY_KINDS, 'propertyKind')
      sets.push('property_kind = ?'); vals.push(propertyKind)
    }
    if (body.taxType !== undefined) {
      taxType = body.taxType === null ? null : parseEnum(body.taxType, TAX_TYPES, 'taxType')
      sets.push('tax_type = ?'); vals.push(taxType)
    }
    checkKinds(cur.asset_type, propertyKind, taxType)
    if (body.withdrawable !== undefined) {
      if (cur.asset_type === 'property' && body.withdrawable !== null) throw badRequest('withdrawable: a property has none')
      sets.push('withdrawable = ?'); vals.push(parseWithdrawable(body.withdrawable))
    }
    if (body.rateBp !== undefined) {
      if (cur.asset_type === 'property' && body.rateBp !== null) throw badRequest('rateBp: a property has none')
      sets.push('rate_bp = ?'); vals.push(parseRateBp(body.rateBp))
    }
    if (body.personId !== undefined) { sets.push('person_id = ?'); vals.push(await checkPerson(db, body.personId)) }
    if (body.archived !== undefined) {
      if (typeof body.archived !== 'boolean') throw badRequest('archived: expected true or false')
      sets.push('archived = ?'); vals.push(body.archived ? 1 : 0)
    }
    if (sets.length === 0) throw badRequest('body: nothing to change')
    sets.push('updated_at = ?', 'updated_by = ?')
    vals.push(new Date().toISOString(), ctx.data.budgetEmail!)
    await db.prepare(`UPDATE manual_assets SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run()
    return budgetJson(200, { ok: true })
  },
  DELETE: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const id = String(ctx.params.id ?? '')
    if (!isManualId(id)) throw notFound()
    const r = await db.prepare('DELETE FROM manual_assets WHERE id = ?').bind(id).run()
    if (!r.meta.changes) throw notFound()
    return budgetJson(200, { ok: true })
  },
})
