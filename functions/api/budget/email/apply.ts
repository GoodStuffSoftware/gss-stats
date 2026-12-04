/// <reference types="@cloudflare/workers-types" />
//
// POST /api/budget/email/apply {items: [{matchId, expectedUpdatedAt, categoryId?}], reject?: [matchId], undo?: [matchId]}, at most 50
// of each. Two batches: apply, then undo; not atomic across them. Only the caller's own receipts (anything else is `not_found`, the same answer as a
// missing id). Sets the CATEGORY only, never the note. A stale `expectedUpdatedAt` is skipped, never forced. A manual or
// person-edited row keeps its category: the receipt is linked and `categoryKept` says why. One applied receipt per bank row
// (decision (l)): the other receipts of a split_receipts group stay suggestions; split_charges parts apply together or not at all.
// `undo` takes back automatic settles (the Worker's own applies) of the caller's receipts: the row is restored while it is still the
// settle's work, otherwise only unlinked; the answer adds `undone: [{matchId, txnId, restored}]` (skip reasons add not_auto, already_undone).
// Answers `{applied: [{matchId, txnId, categorySet, categoryKept, updatedAt}], rejected: [matchId],
// skipped: [{matchId, reason, currentUpdatedAt?}]}`; reason is not_found, not_suggested, stale, txn_linked, incomplete_group,
// group_blocked or conflict.

import { budgetJson } from '../../../_lib/budgetAccess'
import { BudgetHttpError, badRequest, categoryChecker, defineRoute, readJsonObject } from '../../../_lib/budgetDb'
import { MAX_APPLY, applyReceipts, undoAutoApplies, type ApplyItem } from '../../../_lib/receiptsDb'

const matchId = (v: unknown, where: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw badRequest(`${where}: expected a match id`)
  return v
}

export const onRequest = defineRoute({
  POST: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const body = await readJsonObject(ctx.request, 16_384)
    const raw = body.items ?? []
    const rej = body.reject ?? []
    const und = body.undo ?? []
    if (!Array.isArray(raw) || !Array.isArray(rej) || !Array.isArray(und)) throw badRequest('items, reject and undo: expected lists')
    if (raw.length > MAX_APPLY || rej.length > MAX_APPLY || und.length > MAX_APPLY) throw badRequest(`items, reject and undo: at most ${MAX_APPLY} entries each`)
    if (raw.length + rej.length + und.length === 0) throw badRequest('items: expected 1 to 50 entries')
    const seen = new Set<number>()
    const items: ApplyItem[] = raw.map((it) => {
      if (typeof it !== 'object' || it === null || Array.isArray(it)) throw badRequest('items: each entry must be {matchId, expectedUpdatedAt}')
      const { matchId: m, expectedUpdatedAt, categoryId } = it as Record<string, unknown>
      const id = matchId(m, 'items.matchId')
      if (typeof expectedUpdatedAt !== 'string' || expectedUpdatedAt === '' || expectedUpdatedAt.length > 40) throw badRequest('items: expectedUpdatedAt is required')
      if (categoryId !== undefined && categoryId !== null && typeof categoryId !== 'string') throw badRequest('items: categoryId must be a category id or null')
      if (seen.has(id)) throw badRequest('items: duplicate matchId')
      seen.add(id)
      return { matchId: id, expectedUpdatedAt, ...(categoryId !== undefined ? { categoryId } : {}) }
    })
    const reject = rej.map((m) => {
      const id = matchId(m, 'reject')
      if (seen.has(id)) throw badRequest('reject: duplicate matchId')
      seen.add(id)
      return id
    })
    const undo = und.map((m) => {
      const id = matchId(m, 'undo')
      if (seen.has(id)) throw badRequest('undo: duplicate matchId')
      seen.add(id)
      return id
    })
    try {
      const res = await applyReceipts(db, ctx.data.budgetEmail!, items, reject, (ids) => categoryChecker(db, ids, 'categoryId', true))
      const u = await undoAutoApplies(db, ctx.data.budgetEmail!, undo)
      return budgetJson(200, { ...res, skipped: [...res.skipped, ...u.skipped], undone: u.undone })
    } catch (err) {
      if (err instanceof BudgetHttpError) throw err
      // The one-applied-receipt-per-row unique index lost a race: the batch wrote nothing. A retry reads fresh state.
      if (/UNIQUE constraint failed/i.test(String((err as Error)?.message))) throw new BudgetHttpError(409, 'conflict', 'A receipt was applied to one of these rows meanwhile. Reload and try again.')
      throw err
    }
  },
})
