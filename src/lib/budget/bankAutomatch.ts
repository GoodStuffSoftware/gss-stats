// Matching a linked bank account to an existing Budget account by last 4 (Banks page). Pure: the caller reads the rows
// and writes the answer. A match needs ONE Budget account whose stored last 4 equals the bank account's mask and whose
// kind fits the bank account's type; Budget accounts already tied to a bank account are skipped; two bank accounts
// sharing a mask, or several Budget accounts fitting one, leave every row involved unmatched. Budget accounts carry no
// institution, so type is the only narrowing both sides know.
import type { AccountKind } from './types'

/** Budget account kinds a Plaid account type may feed (the same rule the server's PATCH applies, and the Banks page's picker). A Plaid `loan` also feeds a line of credit: a home-equity line is a Plaid loan. */
export const BANK_TYPE_FITS: Record<string, readonly AccountKind[]> = { depository: ['checking', 'savings'], credit: ['card', 'line_of_credit'], loan: ['loan', 'line_of_credit'] }

export interface MatchBankRow { id: string; mask: string | null; type: string }
export interface MatchBudgetAccount { id: string; kind: string; last4: string | null }

/** bank account id -> Budget account id, for every unambiguous match. */
export function planAutomatch(bank: readonly MatchBankRow[], budget: readonly MatchBudgetAccount[], taken: ReadonlySet<string>): Map<string, string> {
  const out = new Map<string, string>()
  const perMask = new Map<string, number>()
  for (const b of bank) if (b.mask) perMask.set(b.mask, (perMask.get(b.mask) ?? 0) + 1)
  for (const b of bank) {
    if (!b.mask || (perMask.get(b.mask) ?? 0) !== 1) continue
    const fit = BANK_TYPE_FITS[b.type] ?? []
    const hits = budget.filter((a) => a.last4 === b.mask && !taken.has(a.id) && fit.includes(a.kind as AccountKind))
    if (hits.length === 1) out.set(b.id, hits[0].id)
  }
  return out
}

/** "Bills ••1234" for a Budget account with a last 4; the name alone without one. */
export const accountOptionLabel = (a: { label: string; last4: string | null }): string => (a.last4 ? `${a.label} ••${a.last4}` : a.label)
