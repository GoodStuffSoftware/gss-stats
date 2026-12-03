/// <reference types="@cloudflare/workers-types" />
//
// POST /api/budget/debts/:copyId/merge: count one real account once. Body (at most 1 KB) { keepId }. The copy is a bank-fed debt with no
// statements; keepId is the statement side of the same real account (src/lib/budget/debtType.ts findDebtDuplicates is the rule, re-checked here
// from the live rows, so a stale page cannot merge two different accounts). Owner of the copy's bank Item only.
// Check order: 404 (either id is not an active debt), 400 not_duplicate, then 403 not_owner. D1 only, ONE batch:
//   a. the copy's bank feed is switched off (frees the unique "one feed per Budget account" index);
//   b. the feed is mapped to keepId (MAP_SQL, the Banks route's own update: sync_from = the day after keepId's newest row);
//   c. the bank's own balances on the copy ('sync:plaid') are copied to keepId, so the newest bank balance shows at once;
//   d. the copy is archived (every read, total and chart ignores archived accounts);
//   e. the Item's cursor is reset and a sync requested, as the Banks route does when it turns a feed on.
// Transactions already on the copy stay on the copy (archived; a loan or line of credit is never in spending). Nothing is deleted.
// REVERSAL: set accounts.archived = 0 on the copy, then PATCH /api/budget/banks/accounts/:id with accountId = the copy (the feed must be turned off first).

import { budgetJson } from '../../../../_lib/budgetAccess'
import { findDebtDuplicates } from '../../../../../src/lib/budget/debtType'
import { BudgetHttpError, MAX_BODY, badRequest, debtsStatements, defineRoute, isAccountId, mapDebts, notFound, readJsonObject } from '../../../../_lib/budgetDb'
import { MAP_SQL } from '../../banks/accounts/[id]'

export const OWNER_SQL = `SELECT a.id AS bank_account_id, i.id AS item_id, i.owner_email FROM bank_accounts a JOIN bank_items i ON i.id = a.item_id
  WHERE a.account_id = ? AND a.sync = 'on'`

export const onRequest = defineRoute({
  POST: async (ctx) => {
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

    const bank = await db.prepare(OWNER_SQL).bind(copyId).first<{ bank_account_id: string; item_id: string; owner_email: string }>()
    if (!bank || bank.owner_email !== email) throw new BudgetHttpError(403, 'not_owner', 'Only the person who linked this bank can do that.')

    const now = new Date().toISOString()
    await db.batch([
      db.prepare("UPDATE bank_accounts SET sync = 'off', updated_at = ?2 WHERE account_id = ?1 AND sync = 'on'").bind(copyId, now),
      db.prepare(MAP_SQL).bind(keepId, now, bank.bank_account_id),
      db.prepare(
        `INSERT INTO debt_balances (account_id, as_of, balance_cents, apr_bp, entered_at, entered_by)
         SELECT ?1, as_of, balance_cents, apr_bp, entered_at, entered_by FROM debt_balances WHERE account_id = ?2 AND entered_by = 'sync:plaid'
         ON CONFLICT DO NOTHING`,
      ).bind(keepId, copyId),
      db.prepare('UPDATE accounts SET archived = 1 WHERE id = ?').bind(copyId),
      db.prepare("UPDATE bank_items SET sync_cursor = NULL, sync_cursor_base = NULL, sync_requested_at = ?1, updated_at = ?1 WHERE id = ?2 AND status IN ('active','needs_reconnect','pending_disconnect')").bind(now, bank.item_id),
    ])
    return budgetJson(200, { ok: true, keepId, copyId })
  },
})
