/// <reference types="@cloudflare/workers-types" />
//
// GET /api/budget/debts/:id: one debt's detail: balance history (statements plus typed balances, oldest
// first, at most 24 of each), per-period rate and interest, and the newest 60 payments (positive amounts:
// what was paid toward the debt). 404 for an id that is not a debt account.
//
// PATCH /api/budget/debts/:id: a person's choice of the debt's type. Body (at most 1 KB) `{ debtType: <DEBT_TYPES value> | null }`;
// null returns to the derived type (src/lib/budget/debtType.ts debtTypeOf). 400 for an unknown value or any other key, 404 for an id that is not an
// active debt. Writes accounts.debt_type/_by/_at (migration 0011); a statement re-import or a bank re-sync never names them.

import { budgetJson } from '../../../../_lib/budgetAccess'
import { isDebtType } from '../../../../../src/lib/budget/debtType'
import { MAX_BODY, badRequest, defineRoute, isAccountId, loadDebtDetail, notFound, readJsonObject } from '../../../../_lib/budgetDb'

export const onRequest = defineRoute({
  GET: async (ctx) => {
    const id = String(ctx.params.id ?? '')
    if (!isAccountId(id)) throw notFound()
    const detail = await loadDebtDetail(ctx.env.BUDGET_DB!, id)
    if (!detail) throw notFound()
    return budgetJson(200, detail)
  },
  PATCH: async (ctx) => {
    const id = String(ctx.params.id ?? '')
    const body = await readJsonObject(ctx.request, MAX_BODY.debtType)
    if (Object.keys(body).some((k) => k !== 'debtType') || !('debtType' in body) || (body.debtType !== null && !isDebtType(body.debtType))) throw badRequest('debtType: expected only a debt type or null')
    if (!isAccountId(id)) throw notFound()
    const r = await ctx.env.BUDGET_DB!.prepare(
      'UPDATE accounts SET debt_type = ?1, debt_type_by = ?2, debt_type_at = ?3 WHERE id = ?4 AND is_debt = 1 AND archived = 0',
    ).bind(body.debtType, ctx.data.budgetEmail!.trim().toLowerCase(), new Date().toISOString(), id).run()
    if (!r.meta.changes) throw notFound()
    return budgetJson(200, { ok: true, debtType: body.debtType })
  },
})
