/// <reference types="@cloudflare/workers-types" />
//
// POST /api/budget/debts/:copyId/merge: count one real account once. Body (at most 1 KB) { keepId }. The copy is a bank-fed debt with no
// statements; keepId is the statement side of the same real account (src/lib/budget/debtType.ts findDebtDuplicates is the rule, re-checked here
// from the live rows, so a stale page cannot merge two different accounts). Owner of the copy's bank Item only. 503 where the BANKS binding is
// missing (the dev preview shares the production D1 and must never rewrite bank mappings).
// Check order: 404 (either id is not an active debt), 400 not_duplicate, 403 not_owner, 409 item_not_active, 400 kind_mismatch (the bank
// account's type must fit keepId's kind, as the Banks route requires). D1 only, ONE batch; every statement after the first is guarded by
// "the feed now maps to keepId, set by this batch", so a feed that changed between the reads and the batch leaves everything as it was (409 changed):
//   a. the feed is mapped to keepId (the Banks route's own update, guarded to the copy's own `on` feed): sync_from = the day after keepId's
//      newest row, read BEFORE the rows below move, so every row that moves is on or after sync_from and the sync keeps owning it;
//   b. the copy's transactions dated after keepId's newest row move to keepId (the payments and purchases of the gap; their bank_txns
//      mappings point at the same rows, so the resync modifies them in place on keepId and a pending row posts in place there). Only the
//      account changes: a person's category, kind, note or edit stays. Rows on or before that date stay on the copy (the statements cover them);
//   c. payments linked to the copy as the debt (debt_account_id) are linked to keepId;
//   d. the copy's balances (the bank's and any typed) are copied to keepId, so the newest balance shows at once (keepId's own day wins);
//   e. the copy is archived (every read, total and chart ignores archived accounts);
//   f. the Item's cursor is reset and a sync requested, as the Banks route does when it turns a feed on.
// Nothing is deleted. A retry after success is 404 (the copy is archived).
// REVERSAL: set accounts.archived = 0 on the copy; turn the feed off, then PATCH /api/budget/banks/accounts/:id with accountId = the copy;
// move the rows back: UPDATE transactions SET account_id = <copy> WHERE id IN (SELECT txn_id FROM bank_txns WHERE bank_account_id = <the bank
// account> AND role = 'inserted') AND account_id = <keep> (rows the bank inserted on keep after the merge move too: reassign by date if that matters),
// and re-point any debt_account_id links by hand (they are not recorded).

import { budgetJson } from '../../../../_lib/budgetAccess'
import { BANK_TYPE_FITS } from '../../../../../src/lib/budget/bankAutomatch'
import { findDebtDuplicates } from '../../../../../src/lib/budget/debtType'
import type { AccountKind } from '../../../../../src/lib/budget/types'
import { BudgetHttpError, MAX_BODY, badRequest, debtsStatements, defineRoute, isAccountId, mapDebts, notFound, readJsonObject } from '../../../../_lib/budgetDb'
import { LIVE_ITEM_STATUSES, itemNotActive, requireBanks } from '../../../../_lib/banks'

export const OWNER_SQL = `SELECT a.id AS bank_account_id, a.type, i.id AS item_id, i.owner_email, i.status FROM bank_accounts a JOIN bank_items i ON i.id = a.item_id
  WHERE a.account_id = ? AND a.sync = 'on'`

// ?1 keep, ?2 now, ?3 bank account, ?4 copy. The Banks route's MAP_SQL plus "still the copy's own `on` feed" (a concurrent remap changes 0 rows).
export const MERGE_MAP_SQL = `UPDATE bank_accounts SET account_id = ?1, sync = 'on', updated_at = ?2,
           sync_from = (SELECT date(MAX(posted_date), '+1 day') FROM transactions WHERE account_id = ?1) WHERE id = ?3 AND account_id = ?4 AND sync = 'on'`
// The guard of every later statement: this batch's own mapping is in place (?1 keep, ?2 now, ?3 bank account).
const MAPPED = `EXISTS (SELECT 1 FROM bank_accounts WHERE id = ?3 AND account_id = ?1 AND sync = 'on' AND updated_at = ?2)`
// ?1 keep, ?2 now, ?3 bank account, ?4 copy. The scalar subquery is uncorrelated: evaluated once, before any row moves. A keep with no rows takes them all.
export const MOVE_GAP_SQL = `UPDATE transactions SET account_id = ?1, updated_at = ?2
  WHERE account_id = ?4 AND posted_date > COALESCE((SELECT MAX(posted_date) FROM transactions WHERE account_id = ?1), '0000-00-00') AND ${MAPPED}`
export const MOVE_DEBT_LINK_SQL = `UPDATE transactions SET debt_account_id = ?1 WHERE debt_account_id = ?4 AND ${MAPPED}`
export const COPY_BALANCES_SQL = `INSERT INTO debt_balances (account_id, as_of, balance_cents, apr_bp, entered_at, entered_by)
  SELECT ?1, as_of, balance_cents, apr_bp, entered_at, entered_by FROM debt_balances WHERE account_id = ?4 AND ${MAPPED}
  ON CONFLICT DO NOTHING`
export const ARCHIVE_SQL = `UPDATE accounts SET archived = 1 WHERE id = ?4 AND ${MAPPED}`

export const onRequest = defineRoute({
  POST: async (ctx) => {
    requireBanks(ctx.env)
    const db = ctx.env.BUDGET_DB!
    const copyId = String(ctx.params.id ?? '')
    const email = ctx.data.budgetEmail!.trim().toLowerCase()
    const body = await readJsonObject(ctx.request, MAX_BODY.merge)
    if (!isAccountId(body.keepId)) throw badRequest('keepId: not an account id')
    const keepId = body.keepId
    if (!isAccountId(copyId)) throw notFound()
    if (keepId === copyId) throw badRequest('keepId: must be a different account')

    const debts = mapDebts(await db.batch(debtsStatements(db, 'all', true)))
    const copy = debts.find((d) => d.accountId === copyId)
    const keep = debts.find((d) => d.accountId === keepId)
    if (!copy || !keep) throw notFound()
    const isPair = findDebtDuplicates(debts).some((p) => p.copyId === copyId && p.keepId === keepId)
    if (!isPair) throw new BudgetHttpError(400, 'not_duplicate', 'Those two debts do not look like the same account.')

    const bank = await db.prepare(OWNER_SQL).bind(copyId).first<{ bank_account_id: string; type: string; item_id: string; owner_email: string; status: string }>()
    if (!bank || bank.owner_email !== email) throw new BudgetHttpError(403, 'not_owner', 'Only the person who linked this bank can do that.')
    if (!(LIVE_ITEM_STATUSES as readonly string[]).includes(bank.status)) throw itemNotActive()
    if (!(BANK_TYPE_FITS[bank.type] ?? []).includes(keep.kind as AccountKind)) throw new BudgetHttpError(400, 'kind_mismatch', 'That account type does not fit this bank account.')

    const now = new Date().toISOString()
    const guarded = [keepId, now, bank.bank_account_id, copyId] as const
    let res: D1Result[]
    try {
      res = await db.batch([
        db.prepare(MERGE_MAP_SQL).bind(keepId, now, bank.bank_account_id, copyId),
        db.prepare(MOVE_GAP_SQL).bind(...guarded),
        db.prepare(MOVE_DEBT_LINK_SQL).bind(...guarded),
        db.prepare(COPY_BALANCES_SQL).bind(...guarded),
        db.prepare(ARCHIVE_SQL).bind(...guarded),
        db.prepare(`UPDATE bank_items SET sync_cursor = NULL, sync_cursor_base = NULL, sync_requested_at = ?1, updated_at = ?1 WHERE id = ?2 AND status IN ('active','needs_reconnect','pending_disconnect')
          AND EXISTS (SELECT 1 FROM bank_accounts WHERE id = ?3 AND account_id = ?4 AND sync = 'on' AND updated_at = ?1)`).bind(now, bank.item_id, bank.bank_account_id, keepId),
      ])
    } catch (err) {
      if (/UNIQUE constraint failed: bank_accounts\.account_id/i.test(String((err as Error)?.message))) throw new BudgetHttpError(409, 'account_taken', 'Another bank account already feeds that account.')
      throw err
    }
    // The feed was no longer the copy's own (turned off or remapped since the reads): every guarded statement above did nothing.
    if (res[0].meta.changes !== 1) throw new BudgetHttpError(409, 'changed', 'That account changed. Reload and try again.')
    return budgetJson(200, { ok: true, keepId, copyId })
  },
})
