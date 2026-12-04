// POST /api/budget/email/apply {undo: [matchId]}: undoing an automatic settle (review B1, S3). Made-up data only.
import { beforeEach, describe, expect, it } from 'vitest'
import { createBudgetDb, callRoute, insertTxn, json, type FakeBudgetDb } from '../../../_lib/testing/budgetDb'
import { onRequest as apply } from './apply'
import { onRequest as list } from './receipts/index'

const A = 'user-a@example.com'
const B = 'user-b@example.com'
const NOW = '2026-12-05T10:00:00.000Z'
const SETTLED = '2026-12-05T11:00:00.000Z'
const CONN_A = 'c0123456789abcdef'
const CONN_B = 'cfedcba9876543210'

let db: FakeBudgetDb
let seq = 0

function conn(id: string, owner: string): void {
  db.sqlite.prepare(
    `INSERT INTO email_connections (id, owner_email, google_sub, status, token_ct, token_iv, key_id, scopes, consent_version, consented_at, created_at, updated_at)
     VALUES (?, ?, ?, 'active', 'Q0lQSEVS', 'aXZpdml2aXZpaQ==', '0a1b2c3d', 'gmail.readonly', 1, ?, ?, ?)`,
  ).run(id, owner, `sub-${id}`, NOW, NOW, NOW)
}

interface Settled { txn: string; receipt: string; match: number }
/** A Needs-review row the Worker settled: the bank row, the applied receipt and match, the stash, and an open lookup row. */
function settled(over: { connection?: string; by?: string; prevCat?: string | null; prevSource?: string; newCat?: string; decidedBy?: string; stash?: boolean } = {}): Settled {
  seq += 1
  const txn = insertTxn(db, { category_id: over.newCat ?? 'shopping', category_source: 'auto', needs_review: 0, updated_at: SETTLED, amount_cents: -1234, merchant_key: `shop-${seq}` })
  db.sqlite.prepare(`UPDATE transactions SET updated_by = ?, confidence = 95, review_reason = NULL WHERE id = ?`).run(over.by ?? 'script:receipts', txn)
  const receipt = `r${seq.toString(16).padStart(16, '0')}`
  db.sqlite.prepare(
    `INSERT INTO receipts (id, connection_id, gmail_msg_id, email_date, status, kind, merchant, total_cents, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, '2026-12-01', 'applied', 'purchase', 'Invented Shop', 1234, ?, ?, 'script:receipts')`,
  ).run(receipt, over.connection ?? CONN_A, `ab${seq.toString(16).padStart(8, '0')}`, NOW, NOW)
  const match = Number((db.sqlite as any).prepare(
    `INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, proposed_category_id, txn_updated_at, created_at, decided_at, decided_by)
     VALUES (?, ?, 'g', 'exact', 1234, 95, 'applied', 'shopping', ?, ?, ?, ?)`,
  ).run(receipt, txn, NOW, NOW, SETTLED, over.decidedBy ?? 'script:receipts').lastInsertRowid)
  if (over.stash !== false) {
    db.sqlite.prepare(
      `INSERT INTO receipt_review_applies (match_id, txn_id, receipt_id, prev_category_id, prev_category_source, prev_rule_id, prev_confidence, prev_review_reason,
         new_category_id, category_basis, applied_stamp, applied_at) VALUES (?, ?, ?, ?, ?, NULL, 40, 'low_confidence', ?, 'seller_history', ?, ?)`,
    ).run(match, txn, receipt, over.prevCat === undefined ? 'other' : over.prevCat, over.prevSource ?? 'auto', over.newCat ?? 'shopping', SETTLED, SETTLED)
  }
  db.sqlite.prepare(
    `INSERT INTO txn_email_lookups (txn_id, connection_id, state, next_at, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?, ?)`,
  ).run(txn, over.connection ?? CONN_A, NOW, NOW, NOW)
  return { txn, receipt, match }
}

const txn = (id: string) => db.get<Record<string, unknown>>('SELECT * FROM transactions WHERE id = ?', id)!
const mstat = (id: number) => db.get<{ status: string }>('SELECT status FROM receipt_matches WHERE id = ?', id)!.status
const rstat = (id: string) => db.get<{ status: string }>('SELECT status FROM receipts WHERE id = ?', id)!.status
const stash = (id: number) => db.get<{ undone_at: string | null; undone_by: string | null }>('SELECT undone_at, undone_by FROM receipt_review_applies WHERE match_id = ?', id)!
const lookup = (id: string) => db.get<{ state: string }>('SELECT state FROM txn_email_lookups WHERE txn_id = ?', id)!.state
const edits = (id: string) => db.all<Record<string, unknown>>('SELECT * FROM category_edits WHERE txn_id = ? ORDER BY id', id)

const post = (body: unknown, email = A) => callRoute(apply, db, '/api/budget/email/apply', { method: 'POST', body, email })

beforeEach(async () => {
  db = await createBudgetDb()
  conn(CONN_A, A)
  conn(CONN_B, B)
})

describe('undo an automatic settle', () => {
  it('restores the row, resets the receipt, closes the lookup and marks the stash undone', async () => {
    const s = settled()
    const res = await post({ undo: [s.match] })
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.undone).toEqual([{ matchId: s.match, txnId: s.txn, restored: true }])
    expect(body.skipped).toEqual([])
    const t = txn(s.txn)
    expect(t).toMatchObject({ category_id: 'other', category_source: 'auto', needs_review: 1, review_reason: 'low_confidence', confidence: 40, rule_id: null, updated_by: A })
    expect(String(t.updated_at) > SETTLED).toBe(true)
    expect(mstat(s.match)).toBe('rejected')
    expect(rstat(s.receipt)).toBe('unmatched') // S3
    expect(lookup(s.txn)).toBe('closed')
    expect(stash(s.match)).toMatchObject({ undone_by: A })
    expect(stash(s.match).undone_at).not.toBeNull()
    expect(edits(s.txn)).toEqual([expect.objectContaining({ old_category_id: 'shopping', new_category_id: 'other', edited_by: A, rule_id: null })])
  })

  it('B1: a bank-update bump of updated_at does not block the restore', async () => {
    const s = settled()
    db.sqlite.prepare(`UPDATE transactions SET updated_at = '2026-12-06T00:00:00.000Z' WHERE id = ?`).run(s.txn)
    const body = await json(await post({ undo: [s.match] }))
    expect(body.undone[0].restored).toBe(true)
    expect(txn(s.txn).needs_review).toBe(1)
  })

  it('B1: a person edit since only unlinks: the row keeps its category and no audit row is written', async () => {
    const s = settled()
    db.sqlite.prepare(`UPDATE transactions SET category_id = 'groceries', category_source = 'manual', updated_by = ?, updated_at = '2026-12-06T00:00:00.000Z' WHERE id = ?`).run(A, s.txn)
    const body = await json(await post({ undo: [s.match] }))
    expect(body.undone).toEqual([{ matchId: s.match, txnId: s.txn, restored: false }])
    expect(txn(s.txn)).toMatchObject({ category_id: 'groceries', category_source: 'manual', needs_review: 0, updated_by: A })
    expect(edits(s.txn)).toEqual([])
    expect(mstat(s.match)).toBe('rejected')
    expect(rstat(s.receipt)).toBe('unmatched')
    expect(lookup(s.txn)).toBe('closed')
  })

  it('B1: a person audit row later than the settle blocks the restore even when updated_by looks automatic', async () => {
    const s = settled()
    db.sqlite.prepare(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, old_kind, new_kind, rule_id, edited_at, edited_by) VALUES (?, 'shopping', 'shopping', 'spend', 'spend', NULL, '2026-12-05T12:00:00.000Z', ?)`).run(s.txn, B)
    const body = await json(await post({ undo: [s.match] }))
    expect(body.undone[0].restored).toBe(false)
    expect(txn(s.txn).category_id).toBe('shopping')
  })

  it('a row whose category changed to something else (not the settled one) is only unlinked', async () => {
    const s = settled()
    db.sqlite.prepare(`UPDATE transactions SET category_id = 'groceries' WHERE id = ?`).run(s.txn)
    expect((await json(await post({ undo: [s.match] }))).undone[0].restored).toBe(false)
    expect(txn(s.txn).category_id).toBe('groceries')
  })

  it('a previous category that is gone restores to none; a gone rule restores to no rule', async () => {
    const s = settled({ prevCat: 'removed-cat' })
    db.sqlite.prepare(`UPDATE receipt_review_applies SET prev_rule_id = 'rgone00000000000' WHERE match_id = ?`).run(s.match)
    const body = await json(await post({ undo: [s.match] }))
    expect(body.undone[0].restored).toBe(true)
    expect(txn(s.txn)).toMatchObject({ category_id: null, category_source: 'none', rule_id: null, needs_review: 1 })
  })

  it('refuses a person-applied match, a match without a stash, another person receipt, a double undo and a missing id', async () => {
    const byPerson = settled({ decidedBy: A })
    const noStash = settled({ stash: false })
    const theirs = settled({ connection: CONN_B })
    const once = settled()
    expect((await json(await post({ undo: [once.match] }))).undone).toHaveLength(1)
    const body = await json(await post({ undo: [byPerson.match, noStash.match, theirs.match, once.match, 99999] }))
    expect(body.undone).toEqual([])
    const reasons = Object.fromEntries(body.skipped.map((x: { matchId: number; reason: string }) => [x.matchId, x.reason]))
    expect(reasons).toEqual({ [byPerson.match]: 'not_auto', [noStash.match]: 'not_auto', [theirs.match]: 'not_found', [once.match]: 'already_undone', 99999: 'not_found' })
    expect(mstat(byPerson.match)).toBe('applied')
    expect(mstat(theirs.match)).toBe('applied')
    expect(txn(theirs.txn).category_id).toBe('shopping')
    expect(lookup(theirs.txn)).toBe('pending')
  })

  it('refuses more than 50 ids, a duplicate id and a non-list', async () => {
    expect((await post({ undo: Array.from({ length: 51 }, (_, i) => i + 1) })).status).toBe(400)
    expect((await post({ undo: [5, 5] })).status).toBe(400)
    expect((await post({ undo: 'x' })).status).toBe(400)
    expect((await post({})).status).toBe(400)
  })

  it('undoes several at once and leaves the others alone', async () => {
    const a = settled()
    const b = settled()
    const c = settled()
    const body = await json(await post({ undo: [a.match, b.match] }))
    expect(body.undone.map((u: { matchId: number }) => u.matchId)).toEqual([a.match, b.match])
    expect(mstat(c.match)).toBe('applied')
    expect(txn(c.txn).needs_review).toBe(0)
  })

  it('the receipt stays applied while another match of it is still applied (a split)', async () => {
    const s = settled()
    const other = insertTxn(db, { category_id: 'shopping', category_source: 'manual' })
    db.sqlite.prepare(
      `INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at, decided_by)
       VALUES (?, ?, 'g2', 'exact', 100, 95, 'applied', ?, ?, ?)`,
    ).run(s.receipt, other, NOW, NOW, A)
    await post({ undo: [s.match] })
    expect(rstat(s.receipt)).toBe('applied')
  })

  it('an undone row is not settled again: its stash is marked and its match is rejected, never suggested', async () => {
    const s = settled()
    await post({ undo: [s.match] })
    expect(db.get<{ n: number }>(`SELECT count(*) AS n FROM receipt_review_applies WHERE txn_id = ? AND undone_at IS NOT NULL`, s.txn)!.n).toBe(1)
    expect(db.get<{ n: number }>(`SELECT count(*) AS n FROM receipt_matches WHERE txn_id = ? AND status IN ('suggested','applied')`, s.txn)!.n).toBe(0)
  })
})

describe('the review list marks automatic applies', () => {
  it('auto is true for an undoable settle and false after the undo or for a person apply', async () => {
    const auto = settled()
    const person = settled({ decidedBy: A })
    const get = async () => (await json(await callRoute(list, db, '/api/budget/email/receipts', { query: { status: 'applied' }, email: A }))).receipts
    const rows = await get()
    const flag = (rcpt: string) => rows.find((r: { id: string }) => r.id === rcpt).matches[0].auto
    expect(flag(auto.receipt)).toBe(true)
    expect(flag(person.receipt)).toBe(false)
    await post({ undo: [auto.match] })
    expect((await get()).find((r: { id: string }) => r.id === auto.receipt)).toBeUndefined()
  })
})
