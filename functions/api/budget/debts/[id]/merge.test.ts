// POST /api/budget/debts/:copyId/merge on the node:sqlite D1 fake. Made-up data: a line of credit loaded from statements
// ('heloc-a') and the same real account arriving from a bank feed ('bk-copy', no statements), both with the made-up last 4 0009.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetsResponse } from '../../../../../src/lib/budget/types'
import { callRoute, createBudgetDb, insertTxn, json, type FakeBudgetDb } from '../../../../_lib/testing/budgetDb'
import { SECRETS, seedBankAccount, seedBankItem } from '../../../../_lib/testing/banksFake'
import { onRequest as assetsRoute } from '../../assets/index'
import { onRequest } from './merge'

const OWNER = 'owner@example.com'
const ITEM = 'i000000000000a001'
const BANK = 'b000000000000c001'
let db: FakeBudgetDb

beforeEach(async () => {
  db = await createBudgetDb()
  db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, is_debt, in_spending, sort) VALUES
    ('heloc-a', 'Sample credit line', 'line_of_credit', 'pa', '0009', 1, 0, 20),
    ('bk-copy', 'Sample credit line (bank)', 'loan', 'pa', '0009', 1, 0, 21)`)
  db.exec(`INSERT INTO statements (account_id, period_end, period_start, closing_balance_cents, apr_bp) VALUES ('heloc-a', '2026-11-15', '2026-10-16', 410000, 825)`)
  seedBankItem(db, { id: ITEM, owner: OWNER })
  seedBankAccount(db, { id: BANK, itemId: ITEM, name: 'Sample credit line', mask: '0009', type: 'loan', subtype: 'home equity', sync: 'on', accountId: 'bk-copy', balanceCents: 405000 })
  db.exec(`INSERT INTO debt_balances VALUES ('bk-copy', '2026-12-01', 405000, NULL, '2026-12-01T00:00:00.000Z', 'sync:plaid')`)
  insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-20' })
  insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-25' })
})
afterEach(() => { vi.restoreAllMocks() })

const merge = (copyId: string, body: unknown, email: string | null = OWNER) =>
  callRoute(onRequest, db, `/api/budget/debts/${copyId}/merge`, { method: 'POST', params: { id: copyId }, body, email })
const assets = async () => json<AssetsResponse>(await callRoute(assetsRoute as never, db, '/api/budget/assets', { email: OWNER }))
const archived = (id: string) => db.get<{ archived: number }>('SELECT archived FROM accounts WHERE id = ?', id)!.archived
const feed = () => db.get<{ account_id: string; sync: string; sync_from: string | null }>('SELECT account_id, sync, sync_from FROM bank_accounts WHERE id = ?', BANK)!
const item = () => db.get<{ sync_cursor: string | null; sync_requested_at: string | null }>('SELECT sync_cursor, sync_requested_at FROM bank_items WHERE id = ?', ITEM)!
const untouched = (): void => {
  expect(archived('bk-copy')).toBe(0)
  expect(feed()).toMatchObject({ account_id: 'bk-copy', sync: 'on' })
  expect(db.all('SELECT 1 FROM debt_balances WHERE account_id = ?', 'heloc-a')).toEqual([])
  expect(item()).toEqual({ sync_cursor: SECRETS.cursor, sync_requested_at: null })
}

describe('POST /api/budget/debts/:id/merge', () => {
  it('the assets read lists the pair before the merge (both count)', async () => {
    const r = await assets()
    expect(r.possibleDuplicates).toEqual([{ keepId: 'heloc-a', copyId: 'bk-copy' }])
    expect(r.debts.filter((d) => ['heloc-a', 'bk-copy'].includes(d.accountId)).length).toBe(2)
  })

  it('maps the feed to the statement debt, copies the bank balance, archives the copy, resets the cursor; the debt then counts once', async () => {
    const before = await assets()
    const res = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ ok: true, keepId: 'heloc-a', copyId: 'bk-copy' })

    expect(archived('bk-copy')).toBe(1)
    expect(archived('heloc-a')).toBe(0)
    expect(feed()).toEqual({ account_id: 'heloc-a', sync: 'on', sync_from: '2026-11-21' }) // the day after the keep's newest row
    expect(db.all('SELECT as_of, balance_cents, entered_by FROM debt_balances WHERE account_id = ?', 'heloc-a'))
      .toEqual([{ as_of: '2026-12-01', balance_cents: 405000, entered_by: 'sync:plaid' }])
    expect(db.all('SELECT as_of FROM debt_balances WHERE account_id = ?', 'bk-copy')).toEqual([{ as_of: '2026-12-01' }]) // copied, not moved
    expect(db.get('SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?', 'bk-copy')).toEqual({ n: 1 }) // rows stay on the copy
    const i = item()
    expect(i.sync_cursor).toBeNull()
    expect(i.sync_requested_at).toMatch(/^\d{4}-\d\d-\d\dT/)

    const after = await assets()
    expect(after.possibleDuplicates).toEqual([])
    expect(after.debts.filter((d) => ['heloc-a', 'bk-copy'].includes(d.accountId)).map((d) => d.accountId)).toEqual(['heloc-a'])
    expect(after.debts.find((d) => d.accountId === 'heloc-a')).toMatchObject({ balanceCents: 405000, asOf: '2026-12-01', source: 'bank', aprBp: 825 })
    expect(after.debtsCents).toBe(before.debtsCents - 410000) // before: statement 410000 + copy 405000; after: the keep shows the newer bank 405000 once
  })

  it('403 not_owner for anyone but the person who linked the bank; nothing changes', async () => {
    const res = await merge('bk-copy', { keepId: 'heloc-a' }, 'user-a@example.com')
    expect(res.status).toBe(403)
    expect((await json<{ error: string }>(res)).error).toBe('not_owner')
    untouched()
  })

  it('400 not_duplicate when the pair fails the rule (other last 4, already merged, or the sides reversed); nothing changes', async () => {
    for (const [copy, keep] of [['bk-copy', 'loc-a'], ['heloc-a', 'bk-copy'], ['card-a', 'loc-a']] as const) {
      const res = await merge(copy, { keepId: keep })
      expect(res.status, `${copy}->${keep}`).toBe(400)
      expect((await json<{ error: string }>(res)).error).toBe('not_duplicate')
    }
    untouched()
  })

  it('400 not_duplicate for a non-owner too: the order is 404, then 400 not_duplicate, then 403 not_owner', async () => {
    const res = await merge('bk-copy', { keepId: 'loc-a' }, 'user-a@example.com')
    expect(res.status).toBe(400)
    expect((await json<{ error: string }>(res)).error).toBe('not_duplicate')
  })

  it('400 when two debts share the last 4 with a third (ambiguous) or the copy has a statement', async () => {
    db.exec(`INSERT INTO statements (account_id, period_end, period_start, closing_balance_cents) VALUES ('bk-copy', '2026-11-15', '2026-10-16', 1000)`)
    const res = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(res.status).toBe(400)
    expect((await json<{ error: string }>(res)).error).toBe('not_duplicate')
    db.exec('DELETE FROM statements WHERE account_id = \'bk-copy\'')
    db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, is_debt, in_spending, sort) VALUES ('third', 'Third', 'line_of_credit', 'pa', '0009', 1, 0, 22)`)
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(400)
    untouched()
  })

  it('404 for a keep that is archived or unknown, or a copy that is not an active debt or has a malformed id', async () => {
    db.exec("UPDATE accounts SET archived = 1 WHERE id = 'heloc-a'")
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(404)
    expect((await merge('bk-copy', { keepId: 'nope' })).status).toBe(404)
    db.exec("UPDATE accounts SET archived = 0 WHERE id = 'heloc-a'")
    expect((await merge('chk-a', { keepId: 'heloc-a' })).status).toBe(404)
    expect((await merge("x'; --", { keepId: 'heloc-a' })).status).toBe(404)
    untouched()
  })

  it('400 for a missing, malformed or same-account keepId; 405 for other methods; 403 without identity', async () => {
    for (const body of [{}, { keepId: 5 }, { keepId: "x'; --" }, { keepId: 'bk-copy' }]) {
      expect((await merge('bk-copy', body)).status, JSON.stringify(body)).toBe(400)
    }
    const get = await callRoute(onRequest, db, '/api/budget/debts/bk-copy/merge', { params: { id: 'bk-copy' } })
    expect(get.status).toBe(405)
    expect(get.headers.get('Allow')).toBe('POST')
    expect((await merge('bk-copy', { keepId: 'heloc-a' }, null)).status).toBe(403)
    untouched()
  })

  it('one batch: when the archive step fails, the feed, the balances and the cursor are all unchanged', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // failNextBatch() would hit the read batch first, so abort inside the write batch: the archive UPDATE raises.
    db.exec(`CREATE TRIGGER abort_archive BEFORE UPDATE OF archived ON accounts WHEN NEW.archived = 1 BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`)
    const res = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(res.status).toBe(500)
    untouched()
    expect(feed().sync_from).toBeNull() // the mapping update rolled back too
    db.exec('DROP TRIGGER abort_archive')
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200) // and the merge can be retried
  })
})
