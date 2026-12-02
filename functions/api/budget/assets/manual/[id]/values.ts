/// <reference types="@cloudflare/workers-types" />
//
// GET    /api/budget/assets/manual/:id/values: the history, newest first, at most 200. `{values: [{asOf, valueCents, enteredAt, enteredBy}]}`.
// PUT    /api/budget/assets/manual/:id/values: `{asOf, valueCents}`; the same day again replaces that day. 200 `{ok: true}`.
// DELETE /api/budget/assets/manual/:id/values?asOf=: removes one entry; 409 `last_value` when it is the only one (archive instead).
// 404 for an unknown or malformed id, or an entry that is not there.

import { budgetJson } from '../../../../../_lib/budgetAccess'
import { BudgetHttpError, badRequest, defineRoute, isIsoDate, notFound, readJsonObject } from '../../../../../_lib/budgetDb'
import { MAX_MANUAL_BODY, isManualId, parseAsOf, parseCents } from '../../../../../_lib/assetsValidate'

const MAX_VALUES = 200

async function assertAsset(db: D1Database, id: string): Promise<void> {
  if (!isManualId(id)) throw notFound()
  if (!(await db.prepare('SELECT 1 AS ok FROM manual_assets WHERE id = ?').bind(id).first())) throw notFound()
}

export const onRequest = defineRoute({
  GET: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const id = String(ctx.params.id ?? '')
    await assertAsset(db, id)
    const { results } = await db.prepare(
      'SELECT as_of, value_cents, entered_at, entered_by FROM manual_asset_values WHERE asset_id = ? ORDER BY as_of DESC LIMIT ?',
    ).bind(id, MAX_VALUES).all<{ as_of: string; value_cents: number; entered_at: string; entered_by: string }>()
    return budgetJson(200, {
      values: results.map((r) => ({ asOf: r.as_of, valueCents: Number(r.value_cents), enteredAt: r.entered_at, enteredBy: r.entered_by })),
    })
  },
  PUT: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const id = String(ctx.params.id ?? '')
    const body = await readJsonObject(ctx.request, MAX_MANUAL_BODY)
    const asOf = parseAsOf(body.asOf)
    const valueCents = parseCents(body.valueCents)
    await assertAsset(db, id)
    await db.prepare(
      `INSERT INTO manual_asset_values (asset_id, as_of, value_cents, entered_at, entered_by) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(asset_id, as_of) DO UPDATE SET value_cents = excluded.value_cents, entered_at = excluded.entered_at, entered_by = excluded.entered_by`,
    ).bind(id, asOf, valueCents, new Date().toISOString(), ctx.data.budgetEmail!).run()
    return budgetJson(200, { ok: true })
  },
  DELETE: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const id = String(ctx.params.id ?? '')
    const asOf = new URL(ctx.request.url).searchParams.get('asOf')
    if (!isIsoDate(asOf)) throw badRequest('asOf: not a valid date (YYYY-MM-DD)')
    await assertAsset(db, id)
    // One statement, so two deletes racing cannot both pass the "not the last one" check.
    const r = await db.prepare(
      `DELETE FROM manual_asset_values WHERE asset_id = ?1 AND as_of = ?2
         AND (SELECT COUNT(*) FROM manual_asset_values WHERE asset_id = ?1) > 1`,
    ).bind(id, asOf).run()
    if (r.meta.changes) return budgetJson(200, { ok: true })
    const row = await db.prepare('SELECT 1 AS ok FROM manual_asset_values WHERE asset_id = ? AND as_of = ?').bind(id, asOf).first()
    if (!row) throw notFound()
    throw new BudgetHttpError(409, 'last_value', 'the only value: archive the asset instead')
  },
})
