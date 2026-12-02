/// <reference types="@cloudflare/workers-types" />
//
// Fills the Budget account of linked bank accounts that match one by last 4 (planAutomatch). Runs from the Banks status
// read, so it covers a fresh link, an accounts refresh and the accounts linked before it existed, without a re-link.
// Only a row that was never set up is touched: sync = 'unmapped' AND account_id IS NULL, and the UPDATE repeats both
// tests, so a mapping a person made (always sync 'on', kept when turned 'off') or turned off is never changed. The
// match stays sync 'unmapped': nothing imports until the owner turns Sync on, and the page tells a match from a pick by
// exactly that state. One read when nothing is waiting; no schema change.
import { planAutomatch } from '../../src/lib/budget/bankAutomatch'

export const CANDIDATES_SQL = `SELECT a.id, a.mask, a.type FROM bank_accounts a JOIN bank_items i ON i.id = a.item_id
  WHERE a.sync = 'unmapped' AND a.account_id IS NULL AND a.mask IS NOT NULL AND a.type IN ('depository','credit','loan') AND i.status IN ('active','needs_reconnect','pending_disconnect')`
export const BUDGET_ACCOUNTS_SQL = 'SELECT id, kind, last4 FROM accounts WHERE archived = 0 AND last4 IS NOT NULL'
// Live Items only: the rows of a removed or revoked Item keep their account_id but no longer hold the Budget account.
export const TAKEN_ACCOUNTS_SQL = `SELECT DISTINCT a.account_id FROM bank_accounts a JOIN bank_items i ON i.id = a.item_id
  WHERE a.account_id IS NOT NULL AND i.status IN ('active','needs_reconnect','pending_disconnect')`
export const FILL_SQL = "UPDATE bank_accounts SET account_id = ?1, updated_at = ?2 WHERE id = ?3 AND sync = 'unmapped' AND account_id IS NULL"

/** Returns how many accounts were matched. */
export async function autoMatchBankAccounts(db: D1Database, now: Date = new Date()): Promise<number> {
  const bank = (await db.prepare(CANDIDATES_SQL).all<{ id: string; mask: string; type: string }>()).results
  if (bank.length === 0) return 0
  const budget = (await db.prepare(BUDGET_ACCOUNTS_SQL).all<{ id: string; kind: string; last4: string }>()).results
  const taken = new Set((await db.prepare(TAKEN_ACCOUNTS_SQL).all<{ account_id: string }>()).results.map((r) => r.account_id))
  const plan = planAutomatch(bank, budget, taken)
  if (plan.size === 0) return 0
  const at = now.toISOString()
  await db.batch([...plan].map(([bankId, accountId]) => db.prepare(FILL_SQL).bind(accountId, at, bankId)))
  return plan.size
}
