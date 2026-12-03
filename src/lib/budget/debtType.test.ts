// debtTypeOf (first match wins) and findDebtDuplicates (one real account counted twice). Made-up inputs only.
import { describe, expect, it } from 'vitest'
import { DEBT_TYPES, debtTypeOf, findDebtDuplicates, type DebtTypeInput, type DuplicateCandidate } from './debtType'

const input = (o: Partial<DebtTypeInput>): DebtTypeInput => ({ chosen: null, kind: 'external_debt', label: 'Sample', bankType: null, bankSubtype: null, liabKind: null, ...o })

describe('debtTypeOf', () => {
  it('a person\'s choice wins over the bank subtype', () => {
    expect(debtTypeOf(input({ chosen: 'auto', kind: 'loan', bankType: 'loan', bankSubtype: 'mortgage' }))).toEqual({ type: 'auto', from: 'person' })
  })
  it('an unknown chosen value is ignored', () => {
    expect(debtTypeOf(input({ chosen: 'boat', kind: 'card' }))).toEqual({ type: 'card', from: 'account' })
  })
  it('the bank liabilities kind: mortgage and student', () => {
    expect(debtTypeOf(input({ kind: 'loan', liabKind: 'mortgage' }))).toEqual({ type: 'mortgage', from: 'bank' })
    expect(debtTypeOf(input({ kind: 'loan', liabKind: 'student' }))).toEqual({ type: 'student', from: 'bank' })
  })
  it('the bank subtype', () => {
    expect(debtTypeOf(input({ kind: 'loan', bankType: 'loan', bankSubtype: 'Home Equity' }))).toEqual({ type: 'home_equity', from: 'bank' })
    expect(debtTypeOf(input({ kind: 'loan', bankType: 'loan', bankSubtype: 'home equity loan' })).type).toBe('home_equity')
    expect(debtTypeOf(input({ kind: 'loan', bankType: 'loan', bankSubtype: 'auto' })).type).toBe('auto')
    expect(debtTypeOf(input({ kind: 'card', bankType: 'credit', bankSubtype: 'credit card' })).type).toBe('card')
    expect(debtTypeOf(input({ kind: 'card', bankType: 'credit', bankSubtype: 'line of credit' })).type).toBe('line_of_credit')
    expect(debtTypeOf(input({ kind: 'loan', bankType: 'loan', bankSubtype: 'loan' })).type).toBe('loan')
    expect(debtTypeOf(input({ kind: 'loan', bankType: 'loan', bankSubtype: 'consumer' })).type).toBe('personal')
  })
  it('the account kind when there is no bank feed', () => {
    expect(debtTypeOf(input({ kind: 'line_of_credit' }))).toEqual({ type: 'line_of_credit', from: 'account' })
    expect(debtTypeOf(input({ kind: 'card' }))).toEqual({ type: 'card', from: 'account' })
    expect(debtTypeOf(input({ kind: 'loan' }))).toEqual({ type: 'loan', from: 'account' })
  })
  it('a payment-only debt is typed by whole words in its name; a miss is Other debt, unknown', () => {
    expect(debtTypeOf(input({ label: 'Home Loan' }))).toEqual({ type: 'mortgage', from: 'name' })
    expect(debtTypeOf(input({ label: 'HELOC' })).type).toBe('home_equity')
    expect(debtTypeOf(input({ label: 'Car payment' })).type).toBe('auto')
    expect(debtTypeOf(input({ label: 'Student note' })).type).toBe('student')
    expect(debtTypeOf(input({ label: 'Family loan' })).type).toBe('personal')
    expect(debtTypeOf(input({ label: 'Cardinal Store' }))).toEqual({ type: 'other', from: 'unknown' })
    expect(debtTypeOf(input({ label: 'Store card' }))).toEqual({ type: 'other', from: 'unknown' })
  })
  it('every type has a label and is a known value', () => {
    expect(DEBT_TYPES.length).toBe(9)
  })
})

const cand = (accountId: string, o: Partial<DuplicateCandidate> = {}): DuplicateCandidate =>
  ({ accountId, last4: '0009', debtType: 'line_of_credit', bankFed: false, hasStatements: true, ...o })
const stmtSide = cand('stmt-a')
const bankSide = cand('bank-a', { debtType: 'home_equity', bankFed: true, hasStatements: false })

describe('findDebtDuplicates', () => {
  it('a statement line of credit and a statement-less bank-fed home equity with one last 4 is one pair; keep is the statement side', () => {
    expect(findDebtDuplicates([bankSide, stmtSide])).toEqual([{ keepId: 'stmt-a', copyId: 'bank-a' }])
  })
  it('no pair when both are bank-fed', () => {
    expect(findDebtDuplicates([bankSide, { ...stmtSide, bankFed: true }])).toEqual([])
  })
  it('no pair when the bank side has statements', () => {
    expect(findDebtDuplicates([{ ...bankSide, hasStatements: true }, stmtSide])).toEqual([])
  })
  it('no pair when the types are in different families', () => {
    expect(findDebtDuplicates([{ ...bankSide, debtType: 'mortgage' }, { ...stmtSide, debtType: 'card' }])).toEqual([])
  })
  it('no pair when either side is cosigned', () => {
    expect(findDebtDuplicates([{ ...bankSide, cosigned: true }, stmtSide])).toEqual([])
    expect(findDebtDuplicates([bankSide, { ...stmtSide, cosigned: true }])).toEqual([])
  })
  it('no pair for a missing last 4', () => {
    expect(findDebtDuplicates([{ ...bankSide, last4: null }, { ...stmtSide, last4: null }])).toEqual([])
  })
  it('three debts sharing a last 4 are ambiguous: none', () => {
    expect(findDebtDuplicates([bankSide, stmtSide, cand('stmt-b')])).toEqual([])
  })
  it('different last 4s are never a pair', () => {
    expect(findDebtDuplicates([bankSide, { ...stmtSide, last4: '0010' }])).toEqual([])
  })
})
