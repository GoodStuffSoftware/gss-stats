// POST /api/budget/debts/:copyId/merge on the node:sqlite D1 fake. Made-up data: a line of credit loaded from statements
// ('heloc-a') and the same real account arriving from a bank feed ('bk-copy', no statements), both with the made-up last 4 0009.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetsResponse } from '../../../../../src/lib/budget/types'
import { callRoute, createBudgetDb, insertTxn, json, type FakeBudgetDb } from '../../../../_lib/testing/budgetDb'
import { SECRETS, createFakeBanks, seedBankAccount, seedBankItem, seedBankTxn, type FakeBanks } from '../../../../_lib/testing/banksFake'
import { UPDATE_BANK_FIELDS_REF, decide, loadState, type Normalized } from '../../../../../workers/banks/src/apply'
import type { BankTxn } from '../../../../../workers/banks/src/sync'
import { onRequest as assetsRoute } from '../../assets/index'
import { FLAG_BOUNDARY_SQL, onRequest } from './merge'

const OWNER = 'owner@example.com'
const ITEM = 'i000000000000a001'
const BANK = 'b000000000000c001'
let db: FakeBudgetDb
let banks: FakeBanks
let gapId: string

beforeEach(async () => {
  db = await createBudgetDb()
  banks = createFakeBanks()
  db.exec(`INSERT INTO accounts (id, label, kind, person_id, last4, is_debt, in_spending, sort) VALUES
    ('heloc-a', 'Sample credit line', 'line_of_credit', 'pa', '0009', 1, 0, 20),
    ('bk-copy', 'Sample credit line (bank)', 'loan', 'pa', '0009', 1, 0, 21)`)
  db.exec(`INSERT INTO statements (account_id, period_end, period_start, closing_balance_cents, apr_bp) VALUES ('heloc-a', '2026-11-15', '2026-10-16', 410000, 825)`)
  seedBankItem(db, { id: ITEM, owner: OWNER })
  seedBankAccount(db, { id: BANK, itemId: ITEM, name: 'Sample credit line', mask: '0009', type: 'loan', subtype: 'home equity', sync: 'on', accountId: 'bk-copy', balanceCents: 405000 })
  db.exec(`INSERT INTO debt_balances VALUES ('bk-copy', '2026-12-01', 405000, NULL, '2026-12-01T00:00:00.000Z', 'sync:plaid')`)
  insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-20' })
  gapId = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-25' })
})
afterEach(() => { vi.restoreAllMocks() })

const merge = (copyId: string, body: unknown, email: string | null = OWNER, env: Record<string, unknown> = { BANKS: banks.binding }) =>
  callRoute(onRequest, db, `/api/budget/debts/${copyId}/merge`, { method: 'POST', params: { id: copyId }, body, email, env })
const assets = async () => json<AssetsResponse>(await callRoute(assetsRoute as never, db, '/api/budget/assets', { email: OWNER }))
const archived = (id: string) => db.get<{ archived: number }>('SELECT archived FROM accounts WHERE id = ?', id)!.archived
const feed = () => db.get<{ account_id: string; sync: string; sync_from: string | null }>('SELECT account_id, sync, sync_from FROM bank_accounts WHERE id = ?', BANK)!
const item = () => db.get<{ sync_cursor: string | null; sync_requested_at: string | null }>('SELECT sync_cursor, sync_requested_at FROM bank_items WHERE id = ?', ITEM)!
const untouched = (): void => {
  expect(archived('bk-copy')).toBe(0)
  expect(feed()).toMatchObject({ account_id: 'bk-copy', sync: 'on' })
  expect(db.all('SELECT 1 FROM debt_balances WHERE account_id = ?', 'heloc-a')).toEqual([])
  expect(item()).toEqual({ sync_cursor: SECRETS.cursor, sync_requested_at: null })
  expect(db.get('SELECT account_id FROM transactions WHERE id = ?', gapId)).toEqual({ account_id: 'bk-copy' })
}

describe('POST /api/budget/debts/:id/merge', () => {
  it('the assets read lists the pair before the merge (both count)', async () => {
    const r = await assets()
    expect(r.possibleDuplicates).toEqual([{ keepId: 'heloc-a', copyId: 'bk-copy', canMerge: true }])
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
    expect(db.get('SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?', 'bk-copy')).toEqual({ n: 0 }) // the gap row moved to the keep
    expect(db.get('SELECT account_id FROM transactions WHERE id = ?', gapId)).toEqual({ account_id: 'heloc-a' })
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

  // ---- the gap rows (review S1) -------------------------------------------------------------------------------------------

  const accountOf = (id: string) => db.get<{ account_id: string }>('SELECT account_id FROM transactions WHERE id = ?', id)!.account_id

  it('moves the copy rows dated after the keep\'s newest row (and their debt links); older and same-day rows stay on the copy', async () => {
    const old = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-10-30' })
    const sameDay = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-20' }) // the keep's newest day: the statement covers it
    const gap2 = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-30' })
    const gap3 = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-12-01' })
    const linked = insertTxn(db, { account_id: 'chk-a', posted_date: '2026-11-27' })
    db.exec(`UPDATE transactions SET debt_account_id = 'bk-copy' WHERE id = '${linked}'`)
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect([gapId, gap2, gap3].map(accountOf)).toEqual(['heloc-a', 'heloc-a', 'heloc-a'])
    expect([old, sameDay].map(accountOf)).toEqual(['bk-copy', 'bk-copy'])
    expect(db.get<{ debt_account_id: string }>('SELECT debt_account_id FROM transactions WHERE id = ?', linked)!.debt_account_id).toBe('heloc-a')
    expect(accountOf(linked)).toBe('chk-a') // only the link moves
    expect(feed().sync_from).toBe('2026-11-21') // read before the rows moved: every moved row is on or after it
  })

  it('a keep with no rows takes every copy row', async () => {
    db.exec("DELETE FROM transactions WHERE account_id = 'heloc-a'")
    const old = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-09-02' })
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect([gapId, old].map(accountOf)).toEqual(['heloc-a', 'heloc-a'])
    expect(feed().sync_from).toBeNull()
  })

  it('a moved row keeps a person\'s edit: category, note, who edited', async () => {
    db.exec(`UPDATE transactions SET category_id = 'groceries', category_source = 'manual', kind = 'spend', kind_source = 'manual', note = 'split', included = 0,
      updated_by = 'user-b@example.com' WHERE id = '${gapId}'`)
    const edit = (): unknown => db.get('SELECT category_id, category_source, kind, kind_source, note, included, updated_by FROM transactions WHERE id = ?', gapId)
    const before = edit()
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect(accountOf(gapId)).toBe('heloc-a')
    expect(edit()).toEqual(before)
  })

  const plaidTxn = (id: string, over: Partial<BankTxn> = {}): BankTxn => ({
    plaidTxnId: id, plaidAccountId: `${SECRETS.plaidAccount}-${BANK}`, amountCents: -500, postedDate: '2026-11-25', txnDate: null, pending: 0,
    pendingTransactionId: null, bankRef: 'ref-1', description: 'TEST SHOP', merchantName: null, ...over,
  })
  const planFor = async (added: BankTxn[], modified: BankTxn[] = []) => {
    const norm: Normalized = { added, modified, removed: [], skipped: 0 }
    const now = new Date('2026-12-02T12:00:00Z')
    return decide(norm, await loadState(db.d1, ITEM, norm, now))
  }

  it('after the merge the resync finds a moved row mapped (inserts nothing) and a later Plaid change updates that row, now on the keep', async () => {
    seedBankTxn(db, { plaidTxnId: 'plaid-gap-1', txnId: gapId, bankAccountId: BANK })
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    const resync = await planFor([plaidTxn('plaid-gap-1')])
    expect(resync.inserts).toEqual([])
    expect(resync.updates).toEqual([])
    const changed = await planFor([], [plaidTxn('plaid-gap-1', { amountCents: -650 })])
    expect(changed.inserts).toEqual([])
    expect(changed.updates).toMatchObject([{ txnId: gapId, amountCents: -650 }])
    expect(accountOf(gapId)).toBe('heloc-a')
  })

  it('a pending row on the copy that posts after the merge posts in place: the row is on the keep, no second row is inserted', async () => {
    const pend = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-28' })
    db.exec(`UPDATE transactions SET pending = 1 WHERE id = '${pend}'`)
    seedBankTxn(db, { plaidTxnId: 'plaid-pend', txnId: pend, bankAccountId: BANK })
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    const plan = await planFor([plaidTxn('plaid-post', { pendingTransactionId: 'plaid-pend', postedDate: '2026-11-29' })])
    expect(plan.inserts).toEqual([])
    expect(plan.inPlace).toMatchObject([{ oldPlaidId: 'plaid-pend', newPlaidId: 'plaid-post', txnId: pend }])
    expect(accountOf(pend)).toBe('heloc-a')
  })

  // ---- the boundary flag and the pending rows (review F1, item 2) ----------------------------------------------------------

  const review = (id: string) => db.get<{ needs_review: number; review_reason: string | null }>('SELECT needs_review, review_reason FROM transactions WHERE id = ?', id)!
  const totalRows = () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions')!.n
  const CLEAN = { needs_review: 0, review_reason: null }
  const FLAGGED = { needs_review: 1, review_reason: 'possible_duplicate' }

  it('flags a moved posted or pending row within 3 days of a same-amount statement row of the keep as possible_duplicate; far and other-amount rows are not flagged', async () => {
    const stmt = insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-20', amount_cents: -5000 }) // the keep's newest day
    const near = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-22', amount_cents: -5000 })
    const edge = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-23', amount_cents: -5000 }) // exactly 3 days after the statement row
    const far = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-25', amount_cents: -5000 }) // 5 days: the Worker would insert it
    const otherAmount = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-22', amount_cents: -5001 })
    const pend = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-22', amount_cents: -5000 })
    db.exec(`UPDATE transactions SET pending = 1 WHERE id = '${pend}'`)
    const total = totalRows()
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect([near, edge, far, otherAmount, pend, gapId].map(accountOf)).toEqual(Array(6).fill('heloc-a')) // all moved: nothing is lost or left behind
    expect(review(near)).toEqual(FLAGGED)
    expect(review(edge)).toEqual(FLAGGED)
    expect(review(pend)).toEqual(FLAGGED) // 2 days from the statement row
    for (const id of [far, otherAmount, gapId, stmt]) expect(review(id)).toEqual(CLEAN)
    expect(totalRows()).toBe(total) // moved, never copied: no row is counted twice
  })

  it('no flag for a copy row more than 3 days from every same-amount statement row of the keep', async () => {
    insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-18', amount_cents: -5000 }) // the keep's newest row stays 11-20 (the beforeEach one)
    const a = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-22', amount_cents: -5000 }) // 4 days after the 11-18 row
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect(accountOf(a)).toBe('heloc-a')
    expect(review(a)).toEqual(CLEAN)
  })

  it('a bank row that moved (a pending one dated before the cut-off) is not a statement row: it does not cause a flag', async () => {
    const pend = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-19', amount_cents: -5000 })
    db.exec(`UPDATE transactions SET pending = 1 WHERE id = '${pend}'`)
    seedBankTxn(db, { plaidTxnId: 'plaid-pend-flag', txnId: pend, bankAccountId: BANK })
    const posted = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-21', amount_cents: -5000 })
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect([pend, posted].map(accountOf)).toEqual(['heloc-a', 'heloc-a'])
    expect(review(posted)).toEqual(CLEAN) // the only same-amount neighbour is a bank row, not a statement row
    expect(review(pend)).toEqual(CLEAN) // no statement row of -50.00 near it
  })

  it('the flag is part of the one batch: when it fails, the rows, the feed and the balances are all unchanged', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-20', amount_cents: -5000 })
    const near = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-22', amount_cents: -5000 })
    db.exec(`CREATE TRIGGER abort_flag BEFORE UPDATE OF review_reason ON transactions BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`)
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(500)
    untouched() // the gap row, the mapping, the balances, the archive and the cursor rolled back
    expect(feed().sync_from).toBeNull()
    expect(accountOf(near)).toBe('bk-copy')
    expect(review(near)).toEqual(CLEAN)
    db.exec('DROP TRIGGER abort_flag')
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect(review(near)).toEqual({ needs_review: 1, review_reason: 'possible_duplicate' })
  })

  it('the pending flag is part of the one batch: when it fails, nothing moves; the retry flags it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-20', amount_cents: -5000 })
    const pend = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-22', amount_cents: -5000 })
    db.exec(`UPDATE transactions SET pending = 1 WHERE id = '${pend}'`)
    seedBankTxn(db, { plaidTxnId: 'plaid-pend-batch', txnId: pend, bankAccountId: BANK })
    // no posted look-alike, so only the pending statement writes review_reason
    db.exec(`CREATE TRIGGER abort_flag BEFORE UPDATE OF review_reason ON transactions BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`)
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(500)
    untouched()
    expect(accountOf(pend)).toBe('bk-copy')
    expect(review(pend)).toEqual(CLEAN)
    db.exec('DROP TRIGGER abort_flag')
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect(accountOf(pend)).toBe('heloc-a')
    expect(review(pend)).toEqual(FLAGGED)
  })

  it('a pending copy row dated on or before the keep\'s newest row moves too (it would vanish otherwise) and posts in place on the keep', async () => {
    // before the keep's newest row (11-20), and another amount than the keep's row (so it is not flagged)
    const pend = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-18', amount_cents: -700 })
    db.exec(`UPDATE transactions SET pending = 1 WHERE id = '${pend}'`)
    const posted = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-18' }) // a posted row of the same date stays: the statement covers it
    seedBankTxn(db, { plaidTxnId: 'plaid-pend-old', txnId: pend, bankAccountId: BANK })
    const total = totalRows()
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect(accountOf(pend)).toBe('heloc-a')
    expect(accountOf(posted)).toBe('bk-copy')
    expect(review(pend)).toEqual(CLEAN)
    expect(totalRows()).toBe(total)
    const plan = await planFor([plaidTxn('plaid-post-old', { pendingTransactionId: 'plaid-pend-old', postedDate: '2026-11-23' })])
    expect(plan.inserts).toEqual([]) // no second row
    expect(plan.inPlace).toMatchObject([{ oldPlaidId: 'plaid-pend-old', newPlaidId: 'plaid-post-old', txnId: pend }])
    expect(accountOf(pend)).toBe('heloc-a')
  })

  it('a moved pending row within 3 days of a same-amount statement row is flagged, a person\'s edit stays, and the flag stays when it posts in place', async () => {
    const stmt = insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-20', amount_cents: -5000 })
    const pendingRow = (date: string, cents: number, plaid: string) => {
      const id = insertTxn(db, { account_id: 'bk-copy', posted_date: date, amount_cents: cents })
      db.exec(`UPDATE transactions SET pending = 1 WHERE id = '${id}'`)
      seedBankTxn(db, { plaidTxnId: plaid, txnId: id, bankAccountId: BANK })
      return id
    }
    const before = pendingRow('2026-11-18', -5000, 'plaid-p-before') // 2 days before the statement row
    const after = pendingRow('2026-11-23', -5000, 'plaid-p-after') // exactly 3 days after it
    const far = pendingRow('2026-11-16', -5000, 'plaid-p-far') // 4 days before: no flag
    const other = pendingRow('2026-11-19', -5001, 'plaid-p-other') // another amount: no flag
    const late = pendingRow('2026-11-24', -5000, 'plaid-p-late') // 4 days after the statement row: no flag (pins the -3 day bound)
    db.exec(`UPDATE transactions SET category_id = 'groceries', category_source = 'manual', kind_source = 'manual', note = 'split' WHERE id = '${before}'`)
    const edit = (): unknown => db.get('SELECT category_id, category_source, kind, kind_source, note, included, updated_by FROM transactions WHERE id = ?', before)
    const editBefore = edit()
    const total = totalRows()
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect([before, after, far, other, late].map(accountOf)).toEqual(Array(5).fill('heloc-a'))
    expect(review(before)).toEqual(FLAGGED)
    expect(review(after)).toEqual(FLAGGED)
    for (const id of [far, other, late, stmt, gapId]) expect(review(id)).toEqual(CLEAN)
    expect(edit()).toEqual(editBefore) // only the flag was set
    expect(totalRows()).toBe(total)
    // It posts on or after sync_from (2026-11-21): the Worker skips an earlier posted date before the in-place step (apply.ts:287).
    const plan = await planFor([plaidTxn('plaid-post-before', { pendingTransactionId: 'plaid-p-before', postedDate: '2026-11-21', amountCents: -5000 })])
    expect(plan.inserts).toEqual([])
    expect(plan.inPlace).toMatchObject([{ txnId: before }])
    const p = plan.inPlace[0]
    await db.d1.prepare(UPDATE_BANK_FIELDS_REF).bind(p.txnId, p.postedDate, p.txnDate, p.amountCents, p.description, p.pending, p.updatedAt, p.bankRef).run()
    expect(db.get('SELECT pending, posted_date FROM transactions WHERE id = ?', before)).toEqual({ pending: 0, posted_date: '2026-11-21' })
    expect(review(before)).toEqual(FLAGGED)
    expect(edit()).toEqual(editBefore)
  })

  it('the boundary flag looks only at moved rows on or after sync_from (the Worker\'s window)', async () => {
    const NOW = '2026-12-04T12:00:00.000Z'
    db.exec(`UPDATE bank_accounts SET account_id = 'heloc-a', updated_at = '${NOW}', sync_from = '2026-11-21' WHERE id = '${BANK}'`)
    const stmt = insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-19', amount_cents: -5000 })
    const early = insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-18', amount_cents: -5000, updated_at: NOW }) // stamped as moved, before sync_from
    const inWindow = insertTxn(db, { account_id: 'heloc-a', posted_date: '2026-11-21', amount_cents: -5000, updated_at: NOW })
    await db.d1.prepare(FLAG_BOUNDARY_SQL).bind('heloc-a', NOW, BANK).run()
    expect(review(early)).toEqual(CLEAN) // the old SQL flagged it (no lower bound)
    expect(review(inWindow)).toEqual(FLAGGED)
    expect(review(stmt)).toEqual(CLEAN)
  })

  it('a moved pending row with no bank mapping is not a statement row: it causes no flag and gets none', async () => {
    const pend = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-19', amount_cents: -5000 })
    db.exec(`UPDATE transactions SET pending = 1 WHERE id = '${pend}'`) // no seedBankTxn
    const posted = insertTxn(db, { account_id: 'bk-copy', posted_date: '2026-11-21', amount_cents: -5000 })
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect([pend, posted].map(accountOf)).toEqual(['heloc-a', 'heloc-a'])
    expect(review(posted)).toEqual(CLEAN) // the old SQL flagged it against the moved pending row
    expect(review(pend)).toEqual(CLEAN) // the keep has no -50.00 statement row
  })

  // ---- balances (review S2) -----------------------------------------------------------------------------------------------

  it('copies every balance of the copy, a person\'s typed one too; a balance the keep already has for that day wins', async () => {
    db.exec(`INSERT INTO debt_balances VALUES ('bk-copy', '2026-11-30', 400000, NULL, '2026-11-30T00:00:00.000Z', 'user-b@example.com')`)
    db.exec(`INSERT INTO debt_balances VALUES ('heloc-a', '2026-12-01', 1000, NULL, '2026-12-01T01:00:00.000Z', 'user-a@example.com')`)
    expect((await merge('bk-copy', { keepId: 'heloc-a' })).status).toBe(200)
    expect(db.all('SELECT as_of, balance_cents, entered_by FROM debt_balances WHERE account_id = ? ORDER BY as_of', 'heloc-a')).toEqual([
      { as_of: '2026-11-30', balance_cents: 400000, entered_by: 'user-b@example.com' },
      { as_of: '2026-12-01', balance_cents: 1000, entered_by: 'user-a@example.com' },
    ])
  })

  // ---- guards (review S3, S4) ---------------------------------------------------------------------------------------------

  it('503 where the BANKS binding is missing (the dev preview): nothing changes', async () => {
    const res = await merge('bk-copy', { keepId: 'heloc-a' }, OWNER, {})
    expect(res.status).toBe(503)
    expect((await json<{ error: string }>(res)).error).toBe('banks_not_configured')
    untouched()
  })

  it('400 kind_mismatch when the bank account type does not fit the keep: a card feed onto a loan, a loan feed onto a card', async () => {
    // a card feed (credit) onto a loan-kind keep that a person typed as a line of credit
    db.exec("UPDATE bank_accounts SET type = 'credit', subtype = 'credit card' WHERE id = '" + BANK + "'")
    db.exec("UPDATE accounts SET kind = 'loan', debt_type = 'line_of_credit' WHERE id = 'heloc-a'")
    const a = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(a.status).toBe(400)
    expect((await json<{ error: string }>(a)).error).toBe('kind_mismatch')
    untouched()
    // a loan feed onto a card-kind keep
    db.exec("UPDATE bank_accounts SET type = 'loan', subtype = 'home equity' WHERE id = '" + BANK + "'")
    db.exec("UPDATE accounts SET kind = 'card', in_spending = 1 WHERE id = 'heloc-a'")
    const b = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(b.status).toBe(400)
    expect((await json<{ error: string }>(b)).error).toBe('kind_mismatch')
    untouched()
  })

  it('409 item_not_active for a feed left on under a revoked Item: nothing changes', async () => {
    db.exec(`UPDATE bank_items SET status = 'revoked', token_ct = NULL, token_iv = NULL, key_id = NULL, sync_cursor = NULL WHERE id = '${ITEM}'`)
    const res = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(res.status).toBe(409)
    expect((await json<{ error: string }>(res)).error).toBe('item_not_active')
    expect(archived('bk-copy')).toBe(0)
    expect(feed()).toMatchObject({ account_id: 'bk-copy', sync: 'on' })
    expect(accountOf(gapId)).toBe('bk-copy')
  })

  it('the order of 403 and 409: a revoked Item with a non-owner is 403 not_owner; item_not_active comes before kind_mismatch', async () => {
    db.exec(`UPDATE bank_items SET status = 'revoked', token_ct = NULL, token_iv = NULL, key_id = NULL, sync_cursor = NULL WHERE id = '${ITEM}'`)
    const notOwner = await merge('bk-copy', { keepId: 'heloc-a' }, 'someone-else@example.com')
    expect(notOwner.status).toBe(403)
    expect((await json<{ error: string }>(notOwner)).error).toBe('not_owner')
    // a revoked Item AND a card feed onto a loan-kind keep: the Item is reported first
    db.exec("UPDATE bank_accounts SET type = 'credit', subtype = 'credit card' WHERE id = '" + BANK + "'")
    db.exec("UPDATE accounts SET kind = 'loan', debt_type = 'line_of_credit' WHERE id = 'heloc-a'")
    const both = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(both.status).toBe(409)
    expect((await json<{ error: string }>(both)).error).toBe('item_not_active')
    expect(archived('bk-copy')).toBe(0)
    expect(accountOf(gapId)).toBe('bk-copy')
  })

  /** Runs `between` after the route's reads and before its write batch (the read-to-write window). */
  const raceBeforeWrite = (between: () => void): void => {
    const orig = db.batch.bind(db)
    let n = 0
    vi.spyOn(db, 'batch').mockImplementation(async (stmts) => { if (++n === 2) between(); return orig(stmts) })
  }

  it('409 changed when the feed was turned off between the reads and the write: every write of the batch is skipped', async () => {
    db.exec(`INSERT INTO debt_balances VALUES ('bk-copy', '2026-11-30', 400000, NULL, '2026-11-30T00:00:00.000Z', 'user-b@example.com')`)
    raceBeforeWrite(() => db.exec(`UPDATE bank_accounts SET sync = 'off' WHERE id = '${BANK}'`))
    const res = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(res.status).toBe(409)
    expect((await json<{ error: string }>(res)).error).toBe('changed')
    expect(archived('bk-copy')).toBe(0)
    expect(feed()).toMatchObject({ account_id: 'bk-copy', sync: 'off' })
    expect(accountOf(gapId)).toBe('bk-copy')
    expect(db.all('SELECT 1 FROM debt_balances WHERE account_id = ?', 'heloc-a')).toEqual([])
    expect(item()).toEqual({ sync_cursor: SECRETS.cursor, sync_requested_at: null })
  })

  it('409 changed when the feed was remapped to another account in that window, and that account keeps its feed', async () => {
    db.exec("INSERT INTO accounts (id, label, kind, person_id, last4, is_debt, in_spending, sort) VALUES ('other-x', 'Other', 'loan', 'pa', '0077', 1, 0, 30)")
    raceBeforeWrite(() => db.exec(`UPDATE bank_accounts SET account_id = 'other-x' WHERE id = '${BANK}'`))
    const res = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(res.status).toBe(409)
    expect((await json<{ error: string }>(res)).error).toBe('changed')
    expect(feed()).toMatchObject({ account_id: 'other-x', sync: 'on' })
    expect(archived('bk-copy')).toBe(0)
    expect(accountOf(gapId)).toBe('bk-copy')
  })

  it('409 account_taken (not 500) when another bank account got an `on` feed on the keep in that window', async () => {
    raceBeforeWrite(() => seedBankAccount(db, { id: 'b000000000000c002', itemId: ITEM, sync: 'on', accountId: 'heloc-a', type: 'loan', subtype: 'home equity' }))
    const res = await merge('bk-copy', { keepId: 'heloc-a' })
    expect(res.status).toBe(409)
    expect((await json<{ error: string }>(res)).error).toBe('account_taken')
    expect(archived('bk-copy')).toBe(0)
    expect(accountOf(gapId)).toBe('bk-copy')
  })
})
