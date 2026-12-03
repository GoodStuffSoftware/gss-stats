// What kind of debt an account is (Assets: the Debts table, the interest chart) and which pairs of debts look like one real
// account counted twice. Pure: the callers read the rows. migrations/gss-budget/0011_debt_type.sql holds a person's choice.
import type { AccountKind } from './types'

/** In display order. */
export const DEBT_TYPES = ['mortgage', 'home_equity', 'auto', 'student', 'card', 'line_of_credit', 'personal', 'loan', 'other'] as const
export type DebtType = (typeof DEBT_TYPES)[number]

export const DEBT_TYPE_LABEL: Record<DebtType, string> = {
  mortgage: 'Mortgage', home_equity: 'Home equity', auto: 'Auto loan', student: 'Student loan', card: 'Card',
  line_of_credit: 'Line of credit', personal: 'Personal or family', loan: 'Loan', other: 'Other debt',
}

export const isDebtType = (v: unknown): v is DebtType => typeof v === 'string' && (DEBT_TYPES as readonly string[]).includes(v)

export type DebtTypeFrom = 'person' | 'bank' | 'account' | 'name' | 'unknown'

export interface DebtTypeInput {
  /** accounts.debt_type: a person's choice, or null. */
  chosen: string | null
  kind: AccountKind
  label: string
  /** The linked bank account's Plaid type and subtype, when a feed is on. */
  bankType: string | null
  bankSubtype: string | null
  /** The Plaid liabilities kind (credit, mortgage, student), when the bank sent one. */
  liabKind: string | null
}

// Plaid's subtype wording (lower-case), mapped by rule 3 of debtTypeOf.
const SUBTYPE: Record<string, DebtType> = {
  mortgage: 'mortgage',
  'home equity': 'home_equity', 'home equity loan': 'home_equity',
  auto: 'auto',
  student: 'student',
  'line of credit': 'line_of_credit', 'commercial line of credit': 'line_of_credit',
  'credit card': 'card', paypal: 'card',
  consumer: 'personal',
  loan: 'loan',
}

// Name keywords for a payments-only debt (kind external_debt), word-bounded, case-insensitive. First match wins.
const NAME_RULES: Array<[RegExp, DebtType]> = [
  [/\bmortgage\b|\bhome loan\b/i, 'mortgage'],
  [/\bheloc\b|\bhome equity\b/i, 'home_equity'],
  [/\bauto\b|\bcar\b|\bvehicle\b/i, 'auto'],
  [/\bstudent\b/i, 'student'],
  [/\bfamily\b|\bpersonal\b/i, 'personal'],
]

/** The debt's type and where it came from. First match wins: a person's choice, the bank's liabilities kind, the bank's subtype, the account's kind, the name. */
export function debtTypeOf(i: DebtTypeInput): { type: DebtType; from: DebtTypeFrom } {
  if (isDebtType(i.chosen)) return { type: i.chosen, from: 'person' }
  if (i.liabKind === 'mortgage') return { type: 'mortgage', from: 'bank' }
  if (i.liabKind === 'student') return { type: 'student', from: 'bank' }
  const sub = i.bankSubtype?.trim().toLowerCase() ?? ''
  if (sub) {
    const hit = SUBTYPE[sub]
    if (hit) return { type: hit, from: 'bank' }
    if (i.bankType === 'credit') return { type: sub.includes('line') ? 'line_of_credit' : 'card', from: 'bank' }
  }
  if (i.kind === 'card' || i.kind === 'line_of_credit' || i.kind === 'loan') return { type: i.kind, from: 'account' }
  if (i.kind === 'external_debt') {
    for (const [re, type] of NAME_RULES) if (re.test(i.label)) return { type, from: 'name' }
  }
  return { type: 'other', from: 'unknown' }
}

/** Groups of types that may name one real account (a bank feed says `loan`, the statements say `line_of_credit`). */
export const DEBT_TYPE_FAMILIES: ReadonlyArray<ReadonlySet<DebtType>> = [
  new Set<DebtType>(['home_equity', 'line_of_credit', 'loan']),
  new Set<DebtType>(['card', 'line_of_credit']),
  new Set<DebtType>(['auto', 'loan']),
  new Set<DebtType>(['mortgage', 'loan']),
  new Set<DebtType>(['student', 'loan']),
  new Set<DebtType>(['personal', 'loan']),
]
export const sameDebtFamily = (a: DebtType, b: DebtType): boolean => DEBT_TYPE_FAMILIES.some((f) => f.has(a) && f.has(b))

export interface DuplicateCandidate {
  accountId: string
  last4: string | null
  debtType: DebtType
  cosigned?: boolean
  /** A bank feed is on for this account (bank_accounts.sync = 'on'). */
  bankFed: boolean
  /** The account has at least one statement. */
  hasStatements: boolean
}
export interface DuplicatePair { keepId: string; copyId: string }

/**
 * Pairs of active debts that look like ONE real account counted twice. A pair needs ALL of: the same non-null last 4 and no
 * third debt sharing it; neither cosigned; exactly one side bank-fed with zero statements (the copy) and the other with no bank
 * feed (the keep, the statement side); both types in one family. Nothing is hidden by this: the owner merges them.
 */
export function findDebtDuplicates(debts: readonly DuplicateCandidate[]): DuplicatePair[] {
  const byLast4 = new Map<string, DuplicateCandidate[]>()
  for (const d of debts) {
    if (!d.last4) continue
    const g = byLast4.get(d.last4)
    if (g) g.push(d); else byLast4.set(d.last4, [d])
  }
  const out: DuplicatePair[] = []
  for (const g of byLast4.values()) {
    if (g.length !== 2) continue // one alone is no pair; three or more is ambiguous
    const [a, b] = g
    if (a.cosigned || b.cosigned) continue
    const copy = a.bankFed && !a.hasStatements ? a : b.bankFed && !b.hasStatements ? b : null
    if (!copy) continue
    const keep = copy === a ? b : a
    if (keep.bankFed) continue
    if (!sameDebtFamily(a.debtType, b.debtType)) continue
    out.push({ keepId: keep.accountId, copyId: copy.accountId })
  }
  return out
}
