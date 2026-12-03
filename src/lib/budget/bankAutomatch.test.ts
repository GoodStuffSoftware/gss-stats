// planAutomatch and the dropdown label: made-up accounts only.
import { describe, expect, it } from 'vitest'
import { accountOptionLabel, planAutomatch } from './bankAutomatch'

const acct = (id: string, kind: string, last4: string | null) => ({ id, kind, last4 })
const bank = (id: string, mask: string | null, type = 'depository') => ({ id, mask, type })
const none = new Set<string>()

describe('planAutomatch', () => {
  it('matches one bank account to the one Budget account with that last 4', () => {
    expect([...planAutomatch([bank('b1', '1111')], [acct('a1', 'checking', '1111'), acct('a2', 'checking', '2222')], none)]).toEqual([['b1', 'a1']])
  })
  it('leaves an account with no match, or no mask, alone', () => {
    expect(planAutomatch([bank('b1', '3333'), bank('b2', null)], [acct('a1', 'checking', '1111'), acct('a2', 'checking', null)], none).size).toBe(0)
  })
  it('leaves a bank account unmatched when several Budget accounts fit it', () => {
    expect(planAutomatch([bank('b1', '1111')], [acct('a1', 'checking', '1111'), acct('a2', 'savings', '1111')], none).size).toBe(0)
  })
  it('leaves both bank accounts unmatched when they share a mask', () => {
    expect(planAutomatch([bank('b1', '1111'), bank('b2', '1111')], [acct('a1', 'checking', '1111')], none).size).toBe(0)
  })
  it('skips a Budget account already tied to a bank account', () => {
    expect(planAutomatch([bank('b1', '1111')], [acct('a1', 'checking', '1111')], new Set(['a1'])).size).toBe(0)
    expect([...planAutomatch([bank('b1', '1111')], [acct('a1', 'checking', '1111'), acct('a2', 'checking', '1111')], new Set(['a1']))]).toEqual([['b1', 'a2']])
  })
  it('a bank loan matches the one line of credit with its last 4, and stays unmatched when a loan and a line share it', () => {
    expect([...planAutomatch([bank('b1', '0009', 'loan')], [acct('a1', 'line_of_credit', '0009'), acct('a2', 'checking', '0009')], none)]).toEqual([['b1', 'a1']])
    expect(planAutomatch([bank('b1', '0009', 'loan')], [acct('a1', 'line_of_credit', '0009'), acct('a2', 'loan', '0009')], none).size).toBe(0)
  })
  it('does not match across account types', () => {
    expect(planAutomatch([bank('b1', '1111', 'credit')], [acct('a1', 'checking', '1111')], none).size).toBe(0)
    expect([...planAutomatch([bank('b1', '1111', 'credit')], [acct('a1', 'checking', '1111'), acct('a2', 'card', '1111')], none)]).toEqual([['b1', 'a2']])
    expect(planAutomatch([bank('b1', '1111', 'investment')], [acct('a1', 'checking', '1111')], none).size).toBe(0)
  })
})

describe('accountOptionLabel', () => {
  it('adds the last 4 in the existing mask style, and shows the name alone without one', () => {
    expect(accountOptionLabel({ label: 'Bills', last4: '1234' })).toBe('Bills ••1234')
    expect(accountOptionLabel({ label: 'Bills', last4: null })).toBe('Bills')
  })
})
