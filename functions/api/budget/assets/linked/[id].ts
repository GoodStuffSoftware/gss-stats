/// <reference types="@cloudflare/workers-types" />
//
// PATCH /api/budget/assets/linked/:bankAccountId: how one linked bank account counts in Assets. Body: `assetType?`
// (cash, savings, investment, retirement), `taxType?`, `personId?`, `counted?`. A field sent as null goes back to its
// default (column NULL, counted = 1); a field left out stays as it is. Upserts bank_account_assets and stamps
// updated_at / updated_by. Only the bank link's owner may do this (403 `not_owner`, as on the Banks page).
// 400 for a credit, loan or other account (they are not assets) and for a personId on an account that has a Budget
// account (its person is the Budget account's). 404 for an unknown or malformed id. 200 `{ok: true}`.
// Never writes `accounts`: a linked asset does not feed spending.

import { assetDefaults } from '../../../../../src/lib/budget/assets'
import type { AccountKind } from '../../../../../src/lib/budget/types'
import { ASSET_TYPES, MAX_MANUAL_BODY, TAX_TYPES, checkPerson, parseEnum } from '../../../../_lib/assetsValidate'
import { budgetJson } from '../../../../_lib/budgetAccess'
import { BANK_ACCOUNT_ID_RE } from '../../../../_lib/banks'
import { BudgetHttpError, badRequest, defineRoute, notFound, readJsonObject } from '../../../../_lib/budgetDb'

const LINKED_ASSET_TYPES = ASSET_TYPES.filter((t) => t !== 'property')

export const TARGET_SQL = `SELECT b.type, b.subtype, b.account_id, a.kind AS budget_kind, i.owner_email,
       x.asset_type, x.tax_type, x.person_id, x.counted
FROM bank_accounts b JOIN bank_items i ON i.id = b.item_id
LEFT JOIN accounts a ON a.id = b.account_id LEFT JOIN bank_account_assets x ON x.bank_account_id = b.id WHERE b.id = ?`

interface Target {
  type: string; subtype: string | null; account_id: string | null; budget_kind: string | null; owner_email: string
  asset_type: string | null; tax_type: string | null; person_id: string | null; counted: number | null
}

export const onRequest = defineRoute({
  PATCH: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const id = String(ctx.params.id ?? '')
    const email = ctx.data.budgetEmail!.trim().toLowerCase()
    const body = await readJsonObject(ctx.request, MAX_MANUAL_BODY)
    if (!BANK_ACCOUNT_ID_RE.test(id)) throw notFound()
    const t = await db.prepare(TARGET_SQL).bind(id).first<Target>()
    if (!t) throw notFound()
    if (t.owner_email !== email) throw new BudgetHttpError(403, 'not_owner', 'Only the person who linked this bank can do that.')
    if (!assetDefaults(t.type, t.subtype, t.budget_kind as AccountKind | null)) throw badRequest('This account is not an asset (credit, loan and other accounts are not).')

    let assetType = t.asset_type
    let taxType = t.tax_type
    let personId = t.person_id
    let counted = t.counted ?? 1
    if (body.assetType !== undefined) assetType = body.assetType === null ? null : parseEnum(body.assetType, LINKED_ASSET_TYPES, 'assetType')
    if (body.taxType !== undefined) taxType = body.taxType === null ? null : parseEnum(body.taxType, TAX_TYPES, 'taxType')
    if (body.personId !== undefined) {
      if (body.personId !== null && t.account_id != null) throw badRequest("personId: this account has a Budget account; its person is that account's")
      personId = await checkPerson(db, body.personId)
    }
    if (body.counted !== undefined) {
      if (body.counted === null) counted = 1
      else if (typeof body.counted !== 'boolean') throw badRequest('counted: expected true, false or null')
      else counted = body.counted ? 1 : 0
    }
    if (body.assetType === undefined && body.taxType === undefined && body.personId === undefined && body.counted === undefined) throw badRequest('body: nothing to change')

    await db.prepare(
      `INSERT INTO bank_account_assets (bank_account_id, asset_type, tax_type, person_id, counted, updated_at, updated_by)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (bank_account_id) DO UPDATE SET asset_type = excluded.asset_type, tax_type = excluded.tax_type,
         person_id = excluded.person_id, counted = excluded.counted, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    ).bind(id, assetType, taxType, personId, counted, new Date().toISOString(), ctx.data.budgetEmail!).run()
    return budgetJson(200, { ok: true })
  },
})
