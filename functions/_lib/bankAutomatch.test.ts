// autoMatchBankAccounts against the in-memory D1 stand-in: fills only never-set-up rows, never a person's choice.
import { beforeEach, describe, expect, it } from 'vitest'
import { createBudgetDb, type FakeBudgetDb } from './testing/budgetDb'
import { seedBankAccount, seedBankItem } from './testing/banksFake'
import { autoMatchBankAccounts } from './bankAutomatch'

let db: FakeBudgetDb
beforeEach(async () => {
  db = await createBudgetDb({ seed: false })
  db.exec(`INSERT INTO accounts (id, label, kind, last4, sort) VALUES ('chk-x', 'Bills', 'checking', '1111', 1), ('chk-y', 'Spare', 'checking', '2222', 2), ('card-x', 'Card', 'card', '3333', 3)`)
  seedBankItem(db)
})
const rowOf = (id: string) => db.sqlite.prepare('SELECT account_id, sync FROM bank_accounts WHERE id = ?').get(id) as { account_id: string | null; sync: string }

describe('autoMatchBankAccounts', () => {
  it('fills a never-set-up row with the one matching Budget account and leaves it unmapped for sync', async () => {
    seedBankAccount(db, { id: 'b000000000000c001', mask: '1111' })
    seedBankAccount(db, { id: 'b000000000000c002', mask: '9999' })
    expect(await autoMatchBankAccounts(db.d1)).toBe(1)
    expect(rowOf('b000000000000c001')).toEqual({ account_id: 'chk-x', sync: 'unmapped' })
    expect(rowOf('b000000000000c002')).toEqual({ account_id: null, sync: 'unmapped' })
  })
  it('leaves a type mismatch and two accounts sharing a mask unmatched', async () => {
    seedBankAccount(db, { id: 'b000000000000c001', mask: '3333', type: 'depository' })
    seedBankAccount(db, { id: 'b000000000000c002', mask: '1111' })
    seedBankAccount(db, { id: 'b000000000000c003', mask: '1111' })
    expect(await autoMatchBankAccounts(db.d1)).toBe(0)
  })
  it('skips a Budget account another bank account already holds', async () => {
    seedBankAccount(db, { id: 'b000000000000c001', mask: '2222', sync: 'on', accountId: 'chk-y' })
    seedBankAccount(db, { id: 'b000000000000c002', mask: '2222' })
    expect(await autoMatchBankAccounts(db.d1)).toBe(0)
    expect(rowOf('b000000000000c002').account_id).toBeNull()
  })
  it('never touches a manual mapping, turned on or off', async () => {
    seedBankAccount(db, { id: 'b000000000000c001', mask: '1111', sync: 'on', accountId: 'chk-y' })
    seedBankAccount(db, { id: 'b000000000000c002', mask: '2222', sync: 'off', accountId: 'chk-x' })
    expect(await autoMatchBankAccounts(db.d1)).toBe(0)
    expect(rowOf('b000000000000c001').account_id).toBe('chk-y')
    expect(rowOf('b000000000000c002').account_id).toBe('chk-x')
  })
  it('does not re-fill a row cleared to none (turned off with no Budget account)', async () => {
    seedBankAccount(db, { id: 'b000000000000c001', mask: '1111', sync: 'off', accountId: null })
    expect(await autoMatchBankAccounts(db.d1)).toBe(0)
    expect(rowOf('b000000000000c001')).toEqual({ account_id: null, sync: 'off' })
  })
  it('is idempotent and one read when nothing waits', async () => {
    seedBankAccount(db, { id: 'b000000000000c001', mask: '1111' })
    await autoMatchBankAccounts(db.d1)
    db.statements.length = 0
    expect(await autoMatchBankAccounts(db.d1)).toBe(0)
    expect(db.statements.length).toBe(1)
  })
  it('a Budget account held only by a revoked Item is free to match', async () => {
    seedBankItem(db, { id: 'i000000000000a002', status: 'revoked', plaidItemId: 'plaid-item-made-up' })
    seedBankAccount(db, { id: 'b000000000000c001', itemId: 'i000000000000a002', mask: '1111', sync: 'off', accountId: 'chk-x' })
    seedBankAccount(db, { id: 'b000000000000c002', mask: '1111' })
    expect(await autoMatchBankAccounts(db.d1)).toBe(1)
    expect(rowOf('b000000000000c002').account_id).toBe('chk-x')
  })
  it('an account type that never maps (investment) is not a candidate: one read, no writes', async () => {
    seedBankAccount(db, { id: 'b000000000000c001', mask: '1111', type: 'investment', subtype: null })
    db.statements.length = 0
    expect(await autoMatchBankAccounts(db.d1)).toBe(0)
    expect(db.statements.length).toBe(1)
  })
})
