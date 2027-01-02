// Settling Needs-review rows against the real budget schema in SQLite (node:sqlite, D1's dialect). Made-up rows only.
import { beforeEach, describe, expect, it } from 'vitest'
import { createBudgetDb, insertTxn, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { RECAT_GUARD } from '../../banks/src/recategorize'
import { handleScheduled } from '../src/index'
import * as S from '../src/store'
import * as Z from '../src/settle'
import * as Main from './fixtures/settleMain'
import { matchReceipts } from '../../../src/lib/budget/receiptMatch'

const NOW = new Date('2026-12-05T10:00:00.000Z')
const CONN = 'c0123456789abcdef'
const RULE_ID = 'rbbbbbbbbbbbbbbbb'
const RULE_MSG = 'Check what was bought'
let db: FakeBudgetDb
let seq = 0

interface Mk {
  txn?: Parameters<typeof insertTxn>[1] & { pending?: number; updated_by?: string }
  receipt?: { merchant?: string; sender_domain?: string | null; source?: string; payment_via?: string | null; status?: string }
  match?: { rule?: string; score?: number; share_cents?: number; status?: string }
  items?: Array<[string, number, string | null]>
  noMatch?: boolean
}
interface Made { txn: string; rcpt: string; match: number | null }

/** A review row ('low_confidence', category other) with one Strong suggested match to an email receipt for Test Shop; every part can be overridden. */
function make(o: Mk = {}): Made {
  const n = ++seq
  const txn = insertTxn(db, { amount_cents: -1234, posted_date: '2026-12-02', needs_review: 1, review_reason: 'low_confidence', category_id: 'other', category_source: 'auto', ...o.txn })
  db.sqlite.prepare(`UPDATE transactions SET updated_by = ?, pending = ? WHERE id = ?`).run(o.txn?.updated_by ?? 'script:load', o.txn?.pending ?? 0, txn)
  const rcpt = 'r' + (0x18c3f2a9b7d40000n + BigInt(n)).toString(16).padStart(16, '0')
  const r = o.receipt ?? {}
  const up = r.source === 'upload'
  const cols = `kind, merchant, sender_domain, payment_via, total_cents, created_at, updated_at, updated_by, source, status, email_date`
  const vals = [ 'purchase', r.merchant ?? 'Test Shop', r.sender_domain === undefined ? 'shop.example.com' : r.sender_domain, r.payment_via ?? 'card', 1234,
    '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 'script:receipts', r.source ?? 'email', r.status ?? 'suggested', '2026-12-01' ]
  if (up) db.sqlite.prepare(`INSERT INTO receipts (id, uploader_email, image_sha256, ${cols}) VALUES (?, 'user-a@example.com', ?, ${vals.map(() => '?').join(',')})`).run(rcpt, 'a'.repeat(64), ...vals)
  else db.sqlite.prepare(`INSERT INTO receipts (id, connection_id, gmail_msg_id, ${cols}) VALUES (?, ?, ?, ${vals.map(() => '?').join(',')})`)
    .run(rcpt, CONN, (0x18c3f2a9b7d50000n + BigInt(n)).toString(16).padStart(16, '0'), ...vals)
  let m: number | null = null
  if (!o.noMatch) {
    const m1 = o.match ?? {}
    m = Number((db.sqlite as any).prepare(`INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at)
      VALUES (?, ?, 'g', ?, ?, ?, ?, '2026-12-05T10:00:00.000Z', '2026-12-05T10:00:00.000Z')`).run(rcpt, txn, m1.rule ?? 'exact', m1.share_cents ?? 1234, m1.score ?? 95, m1.status ?? 'suggested').lastInsertRowid)
  }
  let i = 1
  for (const [d, a, hint] of o.items ?? [['Widget', 1234, 'dining']]) db.sqlite.prepare(`INSERT INTO receipt_items (receipt_id, seq, description, amount_cents, quantity, category_hint) VALUES (?, ?, ?, ?, 1, ?)`).run(rcpt, i++, d, a, hint)
  return { txn, rcpt, match: m }
}

const txnRow = (id: string) => db.get<Record<string, unknown>>('SELECT * FROM transactions WHERE id = ?', id)!
const matchStatus = (id: number | null) => db.get<{ status: string }>('SELECT status FROM receipt_matches WHERE id = ?', id)!.status
const rcptStatus = (id: string) => db.get<{ status: string }>('SELECT status FROM receipts WHERE id = ?', id)!.status
const count = (t: string, w = '1=1') => (db.get<{ n: number }>(`SELECT count(*) AS n FROM ${t} WHERE ${w}`) as { n: number }).n
const env = (over: Partial<Z.SettleEnv> = {}): Z.SettleEnv => ({ BUDGET_DB: db.d1, ...over })
const run = (o: Z.SettleOptions = {}, e = env()) => Z.resolveReviewMatches(e, NOW, o)

const baseline = () => {
  db.sqlite.prepare(`INSERT INTO merchant_rules (id, merchant_key, display_name, confidence, review, review_reason, source, created_at, created_by) VALUES (?, 'bigbox-orders', 'Bigbox', 50, 1, ?, 'edit', '2026-11-01T00:00:00.000Z', 'seed')`).run(RULE_ID, RULE_MSG)
  db.sqlite.prepare(`INSERT INTO email_connections (id, owner_email, google_sub, status, token_ct, token_iv, key_id, scopes, consent_version, consented_at, created_at, updated_at)
    VALUES (?, 'user-a@example.com', '1234567890', 'active', 'Y2lwaGVydGV4dA==', 'aXZpdml2aXZpaQ==', '0a1b2c3d', 'gmail.readonly', 3, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`).run(CONN)
}

beforeEach(async () => {
  db = await createBudgetDb()
  seq = 0
  baseline()
})

describe('a Strong review row settles', () => {
  it('writes the row, the match, the receipt, the audit row and the undo stash', async () => {
    const a = make()
    const before = txnRow(a.txn)
    const r = await run()
    expect(r).toMatchObject({ considered: 1, settled: 1, capped: false })
    const t = txnRow(a.txn)
    expect(t).toMatchObject({ category_id: 'dining', category_source: 'auto', rule_id: null, confidence: 95, needs_review: 0, review_reason: null, updated_by: 'script:receipts' })
    expect(Date.parse(String(t.updated_at))).toBeGreaterThan(Date.parse(String(before.updated_at)))
    expect(db.get('SELECT status, decided_by FROM receipt_matches WHERE id = ?', a.match)).toEqual({ status: 'applied', decided_by: 'script:receipts' })
    expect(db.get('SELECT status, updated_by FROM receipts WHERE id = ?', a.rcpt)).toEqual({ status: 'applied', updated_by: 'script:receipts' })
    expect(db.all('SELECT old_category_id, new_category_id, edited_by FROM category_edits WHERE txn_id = ?', a.txn)).toEqual([{ old_category_id: 'other', new_category_id: 'dining', edited_by: 'script:receipts' }])
    expect(db.get('SELECT * FROM receipt_review_applies WHERE match_id = ?', a.match)).toMatchObject({
      txn_id: a.txn, receipt_id: a.rcpt, prev_category_id: 'other', prev_category_source: 'auto', prev_rule_id: null, prev_confidence: 50, prev_review_reason: 'low_confidence',
      new_category_id: 'dining', category_basis: 'receipt_hint', applied_stamp: t.updated_at, undone_at: null, undone_by: null,
    })
  })
  it('a second call finds nothing (the row left review) and a pending lookup becomes found', async () => {
    const a = make()
    db.sqlite.prepare(`INSERT INTO txn_email_lookups (txn_id, connection_id, state, next_at, created_at, updated_at) VALUES (?, ?, 'pending', '2026-12-05T11:00:00.000Z', '2026-12-05T09:00:00.000Z', '2026-12-05T09:00:00.000Z')`).run(a.txn, CONN)
    expect((await run()).settled).toBe(1)
    expect(db.get<{ state: string }>('SELECT state FROM txn_email_lookups WHERE txn_id = ?', a.txn)!.state).toBe('found')
    expect(await run()).toMatchObject({ considered: 0, settled: 0 })
  })
  it('keeps the category when the evidence agrees with it (basis kept)', async () => {
    const a = make({ txn: { category_id: 'dining' }, items: [['Widget', 1234, 'dining']] })
    expect((await run()).settled).toBe(1)
    expect(db.get<{ category_basis: string }>('SELECT category_basis FROM receipt_review_applies WHERE match_id = ?', a.match)!.category_basis).toBe('kept')
    expect(txnRow(a.txn).category_id).toBe('dining')
  })
  it('settles by the seller rule and the seller history, ahead of the items', async () => {
    const a = make({ receipt: { merchant: 'Pinecone Books' } })
    db.sqlite.prepare(`INSERT INTO merchant_rules (id, merchant_key, set_category_id, confidence, review, source, created_at, created_by) VALUES ('rpppppppppppppppp', 'pinecone-books', 'pets', 90, 0, 'edit', '2026-11-01T00:00:00.000Z', 'seed')`).run()
    expect((await run()).settled).toBe(1)
    expect(txnRow(a.txn).category_id).toBe('pets')
    expect(db.get<{ category_basis: string }>('SELECT category_basis FROM receipt_review_applies WHERE match_id = ?', a.match)!.category_basis).toBe('seller_rule')
    const b = make({ receipt: { merchant: 'Birch Cafe' } })
    for (let i = 0; i < 3; i++) insertTxn(db, { merchant_key: 'birch-cafe', merchant_name: 'Birch Cafe', category_id: 'groceries', category_source: 'manual', posted_date: `2026-10-0${i + 1}` })
    expect((await run()).settled).toBe(1)
    expect(txnRow(b.txn).category_id).toBe('groceries')
  })
})

describe('what is never settled', () => {
  const cases: Array<[string, Mk, (id: Made) => void]> = [
    ['a score of 89', { match: { score: 89 } }, () => {}],
    ['a near match', { match: { rule: 'near' } }, () => {}],
    ['a partial share', { match: { share_cents: 1000 } }, () => {}],
    ['possible_duplicate', { txn: { review_reason: 'possible_duplicate' } }, () => {}],
    ['transfer_to_unknown_account', { txn: { review_reason: 'transfer_to_unknown_account' } }, () => {}],
    ['a rule that has not opted in', { txn: { review_reason: RULE_MSG, rule_id: RULE_ID } }, () => {}],
    ['a manual category', { txn: { category_source: 'manual' } }, () => {}],
    ['a manual kind', { txn: { kind_source: 'manual' } }, () => {}],
    ['a row a person last updated', { txn: { updated_by: 'user-a@example.com' } }, () => {}],
    ['a row whose latest edit is a person\'s', {}, (m) => { db.sqlite.prepare(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, old_kind, new_kind, edited_at, edited_by) VALUES (?, 'other', 'dining', 'spend', 'spend', '2026-12-04T00:00:00.000Z', 'user-a@example.com')`).run(m.txn) }],
    ['a refund row', { txn: { kind: 'refund' } }, () => {}],
    ['a pending row (S4)', { txn: { pending: 1 } }, () => {}],
    ['a photo upload (B4)', { receipt: { source: 'upload' } }, () => {}],
    ['a different seller behind PayPal (B3)', { txn: { merchant_key: 'paypal-sellerx', merchant_name: 'Paypal' }, receipt: { merchant: 'Zebra Goods', payment_via: 'paypal', sender_domain: 'zebra.example.com' } }, () => {}],
    ['"paypal" alone as the agreement (B3)', { txn: { merchant_key: 'paypal-sellerx', merchant_name: 'Paypal' }, receipt: { merchant: 'PayPal', payment_via: 'paypal', sender_domain: 'paypal.com' } }, () => {}],
    ['no category found', { items: [['Widget', 1234, null]] }, () => {}],
    ['a mixed basket', { items: [['A', 600, 'dining'], ['B', 634, 'groceries']] }, () => {}],
    ['a row that was settled and undone before', {}, (m) => {
      const other = make({ match: { status: 'rejected' } })
      db.sqlite.prepare(`INSERT INTO receipt_review_applies (match_id, txn_id, receipt_id, prev_category_source, new_category_id, category_basis, applied_stamp, applied_at, undone_at, undone_by)
        VALUES (?, ?, ?, 'auto', 'dining', 'receipt_hint', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z', '2026-12-04T01:00:00.000Z', 'user-a@example.com')`).run(other.match, m.txn, other.rcpt)
    }],
  ]
  for (const [name, mk, extra] of cases) {
    it(`leaves ${name} alone`, async () => {
      const a = make(mk)
      extra(a)
      const before = JSON.stringify(txnRow(a.txn))
      const r = await run()
      expect(r.settled).toBe(0)
      expect(JSON.stringify(txnRow(a.txn))).toBe(before)
      expect(matchStatus(a.match)).toBe('suggested')
      expect(count('receipt_review_applies', `txn_id = '${a.txn}' AND undone_at IS NULL`)).toBe(0)
    })
  }
  it('leaves a row with two suggestions, and a receipt with two suggestions', async () => {
    const a = make()
    const other = make({ noMatch: true })
    db.sqlite.prepare(`INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at) VALUES (?, ?, 'g2', 'exact', 1234, 95, 'suggested', 'x', 'x')`).run(other.rcpt, a.txn)
    const b = make()
    const t2 = make({ noMatch: true })
    db.sqlite.prepare(`INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at) VALUES (?, ?, 'g3', 'exact', 1234, 95, 'suggested', 'x', 'x')`).run(b.rcpt, t2.txn)
    expect(await run()).toMatchObject({ settled: 0 })
    expect(txnRow(a.txn).needs_review).toBe(1)
    expect(txnRow(b.txn).needs_review).toBe(1)
  })
  it('N4: a single receipt paired with a row only by date is not settled', async () => {
    // Same-amount rows at D and D+4: the matcher pairs the receipt to the nearer one by date, and caps that score below 90.
    const rc = { id: 'r1', kind: 'purchase' as const, merchant: 'Test Shop', paymentVia: 'card', cardLast4: null, orderRef: null, emailDate: '2026-12-01', receiptDate: '2026-12-01', relatedDate: null, totalCents: 1234, charges: [], items: [] }
    const bank = (id: string, postedDate: string) => ({ id, accountId: 'a1', accountLast4: '1111', postedDate, amountCents: -1234, kind: 'spend' as const, merchantKey: 'test-shop', merchantName: 'TEST SHOP', categoryId: null, updatedAt: '2026-12-02T00:00:00.000Z', personEdited: false })
    const proposal = matchReceipts([rc], [bank('x1', '2026-12-02'), bank('x2', '2026-12-06')])[0].proposals[0]
    expect(proposal.score).toBeLessThan(90)
    const a = make({ match: { rule: proposal.rule, score: proposal.score, share_cents: proposal.parts[0].shareCents } })
    insertTxn(db, { amount_cents: -1234, posted_date: '2026-12-06' })
    const before = JSON.stringify(txnRow(a.txn))
    expect((await run()).settled).toBe(0)
    expect(JSON.stringify(txnRow(a.txn))).toBe(before)
    expect(matchStatus(a.match)).toBe('suggested')
  })
  it('B2: an opted-in rule row carrying a possible_duplicate reason is skipped, one carrying the rule message settles', async () => {
    const dup = make({ txn: { review_reason: 'possible_duplicate', rule_id: RULE_ID, merchant_key: 'bigbox-orders' } })
    const ok = make({ txn: { review_reason: RULE_MSG, rule_id: RULE_ID, merchant_key: 'bigbox-orders' } })
    expect((await run()).settled).toBe(0) // not opted in yet
    db.sqlite.prepare(`INSERT INTO receipt_settle_rules (rule_id, added_at, added_by) VALUES (?, '2026-12-05T00:00:00.000Z', 'seed')`).run(RULE_ID)
    expect((await run()).settled).toBe(1)
    expect(txnRow(ok.txn)).toMatchObject({ needs_review: 0, category_source: 'auto', rule_id: null })
    expect(txnRow(dup.txn)).toMatchObject({ needs_review: 1, review_reason: 'possible_duplicate' })
  })
  it('B3: a PayPal row settles when the receipt names the same seller', async () => {
    const a = make({ txn: { merchant_key: 'paypal-pinecone', merchant_name: 'Paypal' }, receipt: { merchant: 'Pinecone Books', payment_via: 'paypal', sender_domain: 'pinecone.example.com' } })
    expect((await run()).settled).toBe(1)
    expect(txnRow(a.txn).needs_review).toBe(0)
  })
  it('the compare-and-set: a row that changed since the read is not written', async () => {
    const a = make()
    const stale = '2026-12-05T09:59:59.000Z'
    const res = await db.d1.prepare(Z.SETTLE_TXN_SQL).bind(a.txn, 'dining', 95, '2026-12-05T10:00:00.001Z', stale, a.match, a.rcpt).run()
    expect(res.meta.changes).toBe(0)
    expect(txnRow(a.txn).needs_review).toBe(1)
  })
  it('a settle that hits a constraint rolls the whole row back and the next row still settles', async () => {
    const a = make()
    const b = make()
    // Another receipt is already applied to row a (as a person did meanwhile): the unique applied index aborts a's batch.
    const o = make({ noMatch: true })
    db.sqlite.prepare(`INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at, decided_by) VALUES (?, ?, 'g9', 'exact', 1234, 95, 'applied', 'x', 'x', 'p')`).run(o.rcpt, a.txn)
    expect((await run()).settled).toBe(1)
    expect(txnRow(a.txn).needs_review).toBe(1)
    expect(matchStatus(a.match)).toBe('suggested')
    expect(txnRow(b.txn).needs_review).toBe(0)
  })
})

describe('tiers, caps and the flag', () => {
  it('the tick tier covers 14 days; the daily tier a year; txnIds restrict', async () => {
    const recent = make({ txn: { posted_date: '2026-12-01' } })
    const old = make({ txn: { posted_date: '2026-09-01' } })
    expect((await run({ tier: 'tick' })).settled).toBe(1)
    expect(txnRow(recent.txn).needs_review).toBe(0)
    expect(txnRow(old.txn).needs_review).toBe(1)
    expect((await run({ tier: 'daily' })).settled).toBe(1)
    expect(txnRow(old.txn).needs_review).toBe(0)
    const c = make({ txn: { posted_date: '2026-09-02' } })
    const d = make({ txn: { posted_date: '2026-09-03' } })
    expect((await run({ txnIds: [c.txn] })).settled).toBe(1)
    expect(txnRow(c.txn).needs_review).toBe(0)
    expect(txnRow(d.txn).needs_review).toBe(1)
    expect(await run({ txnIds: [] })).toMatchObject({ considered: 0 })
  })
  it('at most maxSettles per call, then capped; the deadline also stops it', async () => {
    make(); make(); make()
    const r = await run({ maxSettles: 2 })
    expect(r).toMatchObject({ settled: 2, capped: true })
    expect(await run({ deadlineMs: Date.now() - 1 })).toMatchObject({ settled: 0, capped: true })
    expect(await run()).toMatchObject({ settled: 1, capped: false })
  })
  it('RECEIPTS_AUTO_MIN_SCORE can raise the score needed, never lower it below 90', async () => {
    const a = make({ match: { score: 92 } })
    expect((await run({}, env({ RECEIPTS_AUTO_MIN_SCORE: '95' }))).settled).toBe(0)
    const b = make({ match: { score: 89 } })
    expect((await run({}, env({ RECEIPTS_AUTO_MIN_SCORE: '50' }))).settled).toBe(1)
    expect(txnRow(a.txn).needs_review).toBe(0)
    expect(txnRow(b.txn).needs_review).toBe(1)
  })
  it('the flag: only "1" turns it on; handleScheduled settles with it and not without', async () => {
    expect(Z.reviewAutoApplyEnabled('1')).toBe(true)
    for (const v of ['0', '', undefined, 'true']) expect(Z.reviewAutoApplyEnabled(v)).toBe(false)
    const a = make({ txn: { posted_date: '2026-12-04' } })
    const base = { BUDGET_DB: db.d1, RECEIPTS_ALLOWED_EMAILS: { get: async () => 'user-a@example.com' } } as never
    await handleScheduled({ ...(base as object), RECEIPTS_REVIEW_AUTO_APPLY: '0' } as never, NOW)
    expect(txnRow(a.txn).needs_review).toBe(1)
    await handleScheduled({ ...(base as object), RECEIPTS_REVIEW_AUTO_APPLY: '1' } as never, NOW)
    expect(txnRow(a.txn).needs_review).toBe(0)
  })
  it('the daily tier runs on the first tick of a UTC day (KV), and a capped one is not marked done', async () => {
    const map = new Map<string, string>()
    const kv = { get: async (k: string) => map.get(k) ?? null, put: async (k: string, v: string) => { map.set(k, v) } } as unknown as KVNamespace
    expect(await Z.settleTier(kv, NOW)).toEqual({ tier: 'daily', day: '2026-12-05' })
    await Z.markSettleDay(kv, '2026-12-05')
    expect(await Z.settleTier(kv, NOW)).toEqual({ tier: 'tick', day: '2026-12-05' })
    expect((await Z.settleTier(kv, new Date('2026-12-06T00:30:00.000Z'))).tier).toBe('daily')
    expect((await Z.settleTier(undefined, new Date('2026-12-06T04:10:00.000Z'))).tier).toBe('daily')
    expect((await Z.settleTier(undefined, new Date('2026-12-06T05:10:00.000Z'))).tier).toBe('tick')
  })
})

describe('what else sees a settled row', () => {
  it("recategorize's guard skips it, so the pass cannot reopen or re-file it", async () => {
    const a = make()
    const read = (): number => db.all(`SELECT t.id FROM transactions t WHERE t.id = ? AND ${RECAT_GUARD('t.', 't.id')}`, a.txn).length
    expect(read()).toBe(0) // a suggestion alone already freezes the row
    await run()
    expect(read()).toBe(0)
  })
  it('the global auto-apply path never touches a review row (AUTO_LINK_SQL needs needs_review = 0)', async () => {
    const review = make()
    const done = make({ txn: { needs_review: 0, review_reason: null } })
    const link = async (a: Made): Promise<number> => (await db.d1.prepare(S.AUTO_LINK_SQL).bind('2026-12-05T10:00:00.000Z', a.rcpt, a.txn, '2026-12-05T10:00:00.000Z').run()).meta.changes
    expect(await link(review)).toBe(0)
    expect(matchStatus(review.match)).toBe('suggested')
    expect(await link(done)).toBe(1)
  })
  it('never writes a note, kind, amount or date', async () => {
    expect(Z.SETTLE_TXN_SQL).not.toMatch(/\bnote\b|\bkind\s*=|amount_cents\s*=|posted_date\s*=/)
  })
})

describe('business accounts', () => {
  it('a business row settles on a Schedule C line or not at all, and never takes a household category (ADR 0015)', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, purpose) VALUES ('biz', 'Business Checking', 'checking', 'business')`)
    const review = make({ txn: { account_id: 'biz', category_id: null, category_source: 'none' } })
    expect((await run()).settled).toBe(1)
    expect(txnRow(review.txn).category_id).toBe('sc-meals')

    const done = make({ txn: { account_id: 'biz', needs_review: 0, review_reason: null, category_id: null, category_source: 'none' } })
    const at = '2026-12-05T10:00:00.000Z'
    const stamp = '2026-12-05T10:00:01.000Z'
    await db.d1.prepare(S.AUTO_LINK_SQL).bind(at, done.rcpt, done.txn, at).run()
    await db.d1.prepare(S.AUTO_CATEGORY_SQL).bind('dining', stamp, done.txn, at, done.rcpt, at).run()
    await db.d1.prepare(S.AUTO_AUDIT_SQL).bind('dining', stamp, done.txn).run()
    expect(txnRow(done.txn).category_id).toBeNull()
    expect(count('category_edits', `txn_id = '${done.txn}'`)).toBe(0)
    expect(matchStatus(done.match)).toBe('applied')
  })

  it('a business category already on a row is kept: another line leaves it in review', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, purpose) VALUES ('biz', 'Business Checking', 'checking', 'business')`)
    db.exec(`INSERT INTO categories (id, label, sort) VALUES ('bu-client', 'Client lunches', 200)`)
    const filed = (category_id: string) => make({ txn: { account_id: 'biz', category_id, category_source: 'rule', review_reason: 'amount_out_of_band' } })
    const other = filed('sc-advertising')
    const child = filed('bu-client')
    const same = filed('sc-meals')
    expect((await run()).settled).toBe(1)
    expect([other, child, same].map((m) => [txnRow(m.txn).category_id, txnRow(m.txn).needs_review, matchStatus(m.match)]))
      .toEqual([['sc-advertising', 1, 'suggested'], ['bu-client', 1, 'suggested'], ['sc-meals', 0, 'applied']])
  })

  it('a business row its receipt cannot file takes no candidate slot', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, purpose) VALUES ('biz', 'Business Checking', 'checking', 'business')`)
    const row = (items: Array<[string, number, string | null]>, txn: Partial<Record<string, unknown>> = {}, posted_date = '2026-12-03') =>
      make({ items, txn: { account_id: 'biz', category_id: null, category_source: 'none', posted_date, ...txn } })
    row([['A', 1234, 'groceries']])
    row([['A', 1234, null]])
    row([['A', 600, 'dining'], ['B', 634, 'shopping']])
    row([['A', 1234, 'dining']], { category_id: 'sc-advertising', category_source: 'rule', review_reason: 'amount_out_of_band' })
    const atShare = row([['A', 800, 'dining'], ['B', 200, 'groceries']], {}, '2026-12-01')
    const kept = row([['A', 1234, 'dining']], { category_id: 'sc-meals', category_source: 'rule', review_reason: 'amount_out_of_band' }, '2026-12-01')
    // A limit of two: the four newer rows would fill it if they took slots.
    const found = await db.d1.prepare(Z.RESOLVE_CANDIDATES_SQL).bind('2026-01-01', null, 90, 200, 2).all<{ txn_id: string }>()
    expect(found.results.map((r) => r.txn_id).sort()).toEqual([atShare.txn, kept.txn].sort())
    expect(await run()).toMatchObject({ considered: 2, settled: 2, capped: false })
  })

  it('a business overflow is reported as capped, so the next tick files the rest', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, purpose) VALUES ('biz', 'Business Checking', 'checking', 'business')`)
    for (let i = 0; i < Z.MAX_BUSINESS_SETTLES + 10; i++) make({ items: [['A', 1234, 'dining']], txn: { account_id: 'biz', category_id: null, category_source: 'none' } })
    expect(await run()).toMatchObject({ settled: Z.MAX_BUSINESS_SETTLES, capped: true })
    expect(await run()).toMatchObject({ settled: 10, capped: false })
  })

  it('a personal row never takes a business category, and the candidate read marks a business row', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, purpose) VALUES ('biz', 'Business Checking', 'checking', 'business')`)
    db.exec(`INSERT INTO categories (id, label, sort) VALUES ('bu-supplies', 'Supplies', 200)`)
    const home = make({ txn: { needs_review: 0, review_reason: null, category_id: null, category_source: 'none' } })
    const at = '2026-12-05T10:00:00.000Z'
    await db.d1.prepare(S.AUTO_LINK_SQL).bind(at, home.rcpt, home.txn, at).run()
    await db.d1.prepare(S.AUTO_CATEGORY_SQL).bind('bu-supplies', '2026-12-05T10:00:01.000Z', home.txn, at, home.rcpt, at).run()
    expect(txnRow(home.txn).category_id).toBeNull()
    const biz = make({ txn: { account_id: 'biz', category_id: null, category_source: 'none' } })
    const found = await db.d1.prepare(Z.RESOLVE_CANDIDATES_SQL).bind('2026-01-01', null, 90, 200, 50).all<{ txn_id: string; business: number }>()
    expect(found.results.find((r) => r.txn_id === biz.txn)?.business).toBe(1)
  })

  const READS = /idx_txn_review|FROM receipts |FROM receipt_items|FROM categories|FROM merchant_rules WHERE active/
  const reads = () => db.statements.filter((q) => q.trimStart().startsWith('SELECT') && READS.test(q))

  it('one candidate read covers both purposes, and business rows alone read no rules or history', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, purpose) VALUES ('biz', 'Business Checking', 'checking', 'business')`)
    make({ txn: { account_id: 'biz', category_id: null, category_source: 'none' } })
    db.statements.length = 0
    expect((await run()).settled).toBe(1)
    expect(reads()).toEqual([Z.RESOLVE_CANDIDATES_SQL, S.ITEMS_SQL, 'SELECT id FROM categories WHERE archived = 0'])
    make()
    make({ txn: { account_id: 'biz', category_id: null, category_source: 'none' } })
    db.statements.length = 0
    expect((await run()).settled).toBe(2)
    expect(db.statements.filter((q) => q.includes('idx_txn_review'))).toEqual([Z.RESOLVE_CANDIDATES_SQL])
    db.statements.length = 0
    await run()
    expect(db.statements).toEqual([Z.RESOLVE_CANDIDATES_SQL])
  })
})

// Business rows now share the one candidate read. Household rows must be written exactly as main wrote them (./fixtures/settleMain.ts).
describe('household parity with the settle on main', () => {
  const biz = (o: Mk = {}) => make({ ...o, txn: { account_id: 'biz', category_id: null, category_source: 'none', ...o.txn } })
  const optIn = () => db.sqlite.prepare(`INSERT INTO receipt_settle_rules (rule_id, added_at, added_by) VALUES (?, '2026-12-05T00:00:00.000Z', 'seed')`).run(RULE_ID)
  const personEdit = (txn: string) => db.sqlite.prepare(`INSERT INTO category_edits (txn_id, old_category_id, new_category_id, old_kind, new_kind, edited_at, edited_by) VALUES (?, 'other', 'dining', 'spend', 'spend', '2026-12-04T00:00:00.000Z', 'user-a@example.com')`).run(txn)

  /** Everything the settle may write for a household row, ids left out so two builds compare. */
  const written = (rows: Made[]) => rows.map((m) => {
    const { id: _id, ...row } = txnRow(m.txn)
    return {
      row, match: matchStatus(m.match), receipt: rcptStatus(m.rcpt),
      edits: db.all('SELECT old_category_id, new_category_id, old_kind, new_kind, rule_id, edited_at, edited_by FROM category_edits WHERE txn_id = ? ORDER BY id', m.txn),
      stash: db.all(`SELECT prev_category_id, prev_category_source, prev_rule_id, prev_confidence, prev_review_reason, new_category_id, category_basis, applied_stamp, applied_at
        FROM receipt_review_applies WHERE txn_id = ?`, m.txn),
      lookup: db.all('SELECT state FROM txn_email_lookups WHERE txn_id = ?', m.txn),
    }
  })

  /** Build the same database twice; run main's settle on one and this one on the other, call by call. */
  async function both(seed: () => { home: Made[]; work: Made[] }, calls: Z.SettleOptions[]) {
    const once = async (settle: typeof Z.resolveReviewMatches) => {
      db = await createBudgetDb()
      seq = 0
      baseline()
      db.exec(`INSERT INTO accounts (id, label, kind, purpose) VALUES ('biz', 'Business Checking', 'checking', 'business')`)
      const { home, work } = seed()
      const steps: Array<{ home: ReturnType<typeof written>; workSettled: number }> = []
      for (const o of calls) {
        await settle(env(), NOW, o)
        steps.push({ home: written(home), workSettled: work.filter((w) => txnRow(w.txn).needs_review === 0).length })
      }
      return { steps, work, ids: home.map((h) => h.txn) }
    }
    const main = await once(Main.resolveReviewMatches)
    const now = await once(Z.resolveReviewMatches)
    return { main: main.steps, now: now.steps }
  }
  const settledHome = (step: { home: Array<{ match: string }> }) => step.home.filter((h) => h.match === 'applied').length

  const mixed = () => {
    optIn()
    const home: Made[] = [
      make(), // the receipt's hint
      make({ txn: { category_id: 'dining' } }), // kept
      make({ receipt: { merchant: 'Pinecone Books' } }), // seller rule
      make({ receipt: { merchant: 'Birch Cafe' } }), // seller history
      make({ txn: { review_reason: RULE_MSG, rule_id: RULE_ID, merchant_key: 'bigbox-orders' } }), // opted-in rule
      make({ txn: { category_source: 'manual', category_id: 'groceries', merchant_key: 'other-shop', merchant_name: 'Other Shop' } }),
      make({ txn: { kind_source: 'manual' } }),
      make({ txn: { updated_by: 'user-a@example.com' } }),
      make(), // latest edit is a person's, below
      make({ items: [['A', 600, 'dining'], ['B', 634, 'groceries']] }),
      make({ txn: { review_reason: 'possible_duplicate' } }),
      make({ match: { score: 89 } }),
    ]
    personEdit(home[8].txn)
    db.sqlite.prepare(`INSERT INTO merchant_rules (id, merchant_key, set_category_id, confidence, review, source, created_at, created_by) VALUES ('rpppppppppppppppp', 'pinecone-books', 'pets', 90, 0, 'edit', '2026-11-01T00:00:00.000Z', 'seed')`).run()
    for (let i = 0; i < 3; i++) insertTxn(db, { merchant_key: 'birch-cafe', merchant_name: 'Birch Cafe', category_id: 'groceries', category_source: 'manual', posted_date: `2026-10-0${i + 1}` })
    db.sqlite.prepare(`INSERT INTO txn_email_lookups (txn_id, connection_id, state, next_at, created_at, updated_at) VALUES (?, ?, 'pending', '2026-12-05T11:00:00.000Z', '2026-12-05T09:00:00.000Z', '2026-12-05T09:00:00.000Z')`).run(home[0].txn, CONN)
    const work = [
      biz(),
      biz({ items: [['Widget', 1234, 'shopping']], receipt: { merchant: 'Birch Cafe' } }),
      biz({ items: [['Widget', 1234, 'groceries']] }),
      biz({ txn: { category_source: 'manual', category_id: 'sc-office' } }),
    ]
    return { home, work }
  }

  it('writes the same household rows, and leaves every manual or person edit alone', async () => {
    const { main, now } = await both(mixed, [{}, {}])
    expect(now.map((s) => s.home)).toEqual(main.map((s) => s.home))
    expect(now[0].home.map((h) => h.row.category_id)).toEqual(['dining', 'dining', 'pets', 'groceries', 'dining', 'groceries', 'other', 'other', 'other', 'other', 'other', 'other'])
    expect(settledHome(now[0])).toBe(5)
    expect(now[0].workSettled).toBe(2)
    expect(main[0].workSettled).toBe(0)
  })

  it('does the same through the txnIds path', async () => {
    let all: string[] = []
    const opts: Z.SettleOptions = { get txnIds() { return all } }
    const seed = () => {
      const m = mixed()
      all = [...m.home, ...m.work].map((x) => x.txn)
      return m
    }
    const { main, now } = await both(seed, [opts])
    expect(now[0].home).toEqual(main[0].home)
    expect(settledHome(now[0])).toBe(5)
    expect(now[0].workSettled).toBe(2)
  })

  /** `h` household rows on one day (the cap then rests on the tie order) and `w` newer business rows. */
  const crowd = (h: number, w: number) => () => ({
    home: Array.from({ length: h }, () => make({ txn: { posted_date: '2026-12-01' } })),
    work: Array.from({ length: w }, () => biz({ txn: { posted_date: '2026-12-03' } })),
  })

  it('newer business rows take no place in the household candidate cap, and have a share of their own', async () => {
    const { main, now } = await both(crowd(Z.MAX_CANDIDATES + 10, Z.MAX_BUSINESS_CANDIDATES + 10), [{ maxSettles: 1000 }])
    expect(now[0].home).toEqual(main[0].home)
    expect(settledHome(now[0])).toBe(Z.MAX_CANDIDATES)
    expect(now[0].workSettled).toBe(Z.MAX_BUSINESS_CANDIDATES)
  })

  it('newer business rows take none of the household settles a call allows', async () => {
    const { main, now } = await both(crowd(Z.MAX_SETTLES + 10, 20), [{}, {}])
    expect(now.map((s) => s.home)).toEqual(main.map((s) => s.home))
    expect(now.map(settledHome)).toEqual([Z.MAX_SETTLES, Z.MAX_SETTLES + 10])
    expect(now.map((s) => s.workSettled)).toEqual([20, 20])
  })

  it('business rows have a settle limit of their own, used up household limit or not', async () => {
    const { main, now } = await both(crowd(Z.MAX_SETTLES + 10, Z.MAX_BUSINESS_SETTLES + 10), [{}, {}])
    expect(now.map((s) => s.home)).toEqual(main.map((s) => s.home))
    expect(now.map((s) => s.workSettled)).toEqual([Z.MAX_BUSINESS_SETTLES, Z.MAX_BUSINESS_SETTLES + 10])
  })
})
