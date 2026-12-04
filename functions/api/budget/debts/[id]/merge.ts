/// <reference types="@cloudflare/workers-types" />
//
// POST /api/budget/debts/:copyId/merge: count one real account once. Body (at most 1 KB) { keepId }. The copy is a bank-fed debt with no
// statements; keepId is the statement side of the same real account (src/lib/budget/debtType.ts findDebtDuplicates is the rule, re-checked here
// from the live rows, so a stale page cannot merge two different accounts). Owner of the copy's bank Item only. 503 where the BANKS binding is
// missing (the dev preview shares the production D1 and must never rewrite bank mappings).
// Check order: 503 (no BANKS binding), 400 (body or keepId), 404 (malformed copy id, or either id is not an active debt), 400 not_duplicate, 403 not_owner, 409 item_not_active, 400 kind_mismatch (the bank
// account's type must fit keepId's kind, as the Banks route requires). D1 only, ONE batch; every statement after the first is guarded by
// "the feed now maps to keepId, set by this batch", so a feed that changed between the reads and the batch leaves everything as it was (409 changed):
//   a. the feed is mapped to keepId (the Banks route's own update, guarded to the copy's own `on` feed): sync_from = the day after keepId's
//      newest row, read BEFORE the rows below move, so every posted row that moves is on or after sync_from and the sync keeps owning it;
//   b. the copy's transactions dated after keepId's newest row, and every pending one, move to keepId (the payments and purchases of the gap;
//      their bank_txns mappings point at the same rows, so the resync modifies them in place on keepId and a pending row posts in place there).
//      Only the account changes: a person's category, kind, note or edit stays. Posted rows on or before that date stay on the copy (the
//      statements cover them);
//   b2. a moved row (posted, or pending whatever its date) within 3 days of a same-amount statement row of keepId (a keep row this batch did not
//       move and the bank did not insert) is flagged possible_duplicate (the Worker's boundary rule; a pending row keeps the flag when it posts
//       in place). Only the flag is set: a person's category, kind, note and updated_by stay;
//   c. payments linked to the copy as the debt (debt_account_id) are linked to keepId;
//   d. the copy's balances (the bank's and any typed) are copied to keepId, so the newest balance shows at once (keepId's own day wins);
//   e. the copy is archived (every read, total and chart ignores archived accounts);
//   f. the Item's cursor is reset and a sync requested, as the Banks route does when it turns a feed on.
// Rules scoped to the copy (rules.account_id) stop applying: new bank rows land on keepId, where only global rules match. Nothing is deleted. A retry after success is 404 (the copy is archived).
// REVERSAL: set accounts.archived = 0 on the copy; turn the feed off, then PATCH /api/budget/banks/accounts/:id with accountId = the copy;
// move the rows back: UPDATE transactions SET account_id = <copy> WHERE id IN (SELECT txn_id FROM bank_txns WHERE bank_account_id = <the bank
// account> AND role = 'inserted') AND account_id = <keep> (rows the bank inserted on keep after the merge move too: reassign by date if that matters),
// and re-point any debt_account_id links by hand (they are not recorded). possible_duplicate flags set by b2 stay; a person clears them in Review.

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
// ?1 keep, ?2 now, ?3 bank account, ?4 copy. The copy's rows dated on or after this batch's own sync_from (the day after the keep's newest row,
// set by the mapping just above, so it cannot shift while the rows move), plus every pending row whatever its date (a pending row posts in
// place on the copy's row; left behind, it would vanish from every total). A keep with no rows has no sync_from and takes them all.
export const MOVE_GAP_SQL = `UPDATE transactions SET account_id = ?1, updated_at = ?2
  WHERE account_id = ?4 AND (pending = 1 OR posted_date >= COALESCE((SELECT sync_from FROM bank_accounts WHERE id = ?3), '0000-00-00')) AND ${MAPPED}`
// The Worker never inserts a bank row within 3 days of a same-amount statement row (it matches it, or flags it possible_duplicate when it is
// ambiguous), but this move bypasses that: a moved row near a same-amount statement row of the keep is flagged for a person instead of guessed
// at. A statement row is a keep row this batch did not move (updated_at <> now) and the bank did not insert (no bank_txns mapping), as the
// Worker's candidates query counts them. Moved rows are exactly `account_id = keep AND updated_at = now`. Only needs_review and review_reason
// are set (possible_duplicate wins over another reason, as apply.ts does for its own inserts); category, kind, note and updated_by stay, so a
// person's edit is kept and the row still counts as untouched if the bank later removes it. ?1 keep, ?2 now, ?3 bank account.
// Posted rows: the Worker's window, sync_from .. sync_from + 2 days (a row 3 days out cannot have a statement row within 3 days, since those
// are all before sync_from), against statement rows up to 3 days before it.
export const FLAG_BOUNDARY_SQL = `UPDATE transactions SET needs_review = 1, review_reason = 'possible_duplicate'
  WHERE account_id = ?1 AND updated_at = ?2 AND pending = 0
    AND posted_date >= (SELECT sync_from FROM bank_accounts WHERE id = ?3)
    AND posted_date <= date((SELECT sync_from FROM bank_accounts WHERE id = ?3), '+2 day')
    AND EXISTS (SELECT 1 FROM transactions k WHERE k.account_id = ?1 AND k.updated_at <> ?2
                  AND k.posted_date < (SELECT sync_from FROM bank_accounts WHERE id = ?3)
                  AND k.posted_date >= date(transactions.posted_date, '-3 day') AND k.amount_cents = transactions.amount_cents
                  AND NOT EXISTS (SELECT 1 FROM bank_txns b WHERE b.txn_id = k.id))
    AND ${MAPPED}`
// Pending rows: any date (they move whatever their date, and the date the bank posts them on can differ from the pending one), against
// statement rows within 3 days either side. The flag stays when the row posts in place (UPDATE_BANK_FIELDS_REF does not touch it). With no
// sync_from (a keep with no rows) there is no statement row, and nothing is flagged. Same parameters as above.
export const FLAG_PENDING_SQL = `UPDATE transactions SET needs_review = 1, review_reason = 'possible_duplicate'
  WHERE account_id = ?1 AND updated_at = ?2 AND pending = 1
    AND EXISTS (SELECT 1 FROM transactions k WHERE k.account_id = ?1 AND k.updated_at <> ?2
                  AND k.posted_date < (SELECT sync_from FROM bank_accounts WHERE id = ?3)
                  AND k.posted_date BETWEEN date(transactions.posted_date, '-3 day') AND date(transactions.posted_date, '+3 day')
                  AND k.amount_cents = transactions.amount_cents
                  AND NOT EXISTS (SELECT 1 FROM bank_txns b WHERE b.txn_id = k.id))
    AND ${MAPPED}`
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
        db.prepare(FLAG_BOUNDARY_SQL).bind(keepId, now, bank.bank_account_id),
        db.prepare(FLAG_PENDING_SQL).bind(keepId, now, bank.bank_account_id),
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
