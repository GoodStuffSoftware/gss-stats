// The lookup pass against the real budget schema (node:sqlite) with a fake Gmail and a fake ingest. Made-up data only.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBudgetDb, insertTxn, type FakeBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { GmailError } from '../src/gmail'
import { LOOKUP_MIN_CONSENT, lookupBudgetMs, markFound, parseLookupConfig, runLookupPass, discoverDue, DISCOVER_SQL, type LookupConfig, type LookupContext } from '../src/lookup'

const NOW = new Date('2026-12-05T10:00:00.000Z')
const CONN = 'c0123456789abcdef'
const PASS = 'mx.google.com; dmarc=pass header.from=shop.example.com'
const CFG: LookupConfig = { enabled: true, dailyUsd: 5, dailyCap: 120, freshReserve: 30, rowsPerRun: 20, msgsPerRun: 50, usdPerMtokIn: 0.1, usdPerMtokOut: 0.5 }
let db: FakeBudgetDb
let seq = 0
let hexSeq = 0
let now = NOW.getTime()
const hex = (): string => (0x18c3f2a9b7d40000n + BigInt(++hexSeq)).toString(16).padStart(16, '0')
const at = (day: string): number => Date.parse(`${day}T12:00:00.000Z`)

interface Msg { id: string; day: string; auth?: boolean }
/** What the fake ingest does for one id (default: stored). `api`: the model API refused (billed = a timeout after the claim); `lost`: billed, nothing stored. */
type Script = { kind: 'stored'; amountHit?: boolean } | { kind: 'api'; code: 'api_limited' | 'api_unavailable' | 'api_rejected'; billed: boolean } | { kind: 'lost' } | { kind: 'throw'; error: Error } | { kind: 'seen' }
interface Fake {
  scripts: Record<string, Script>
  lists: string[]
  metas: string[]
  ingested: string[]
  byQuery: Msg[][]
  ctx: LookupContext
}

/** An in-memory KV: just get/put on text values. */
function memKv(): { kv: KVNamespace; map: Map<string, string> } {
  const map = new Map<string, string>()
  const kv = { async get(k: string) { return map.get(k) ?? null }, async put(k: string, v: string) { map.set(k, v) } } as unknown as KVNamespace
  return { kv, map }
}

/** A fake mailbox: every list call returns `msgs`; ingest stores a receipts row (so the dedupe sees it) and reports tokens. */
function fake(msgs: Msg[], over: Partial<LookupContext> = {}, tokens = { inTokens: 1000, outTokens: 200 }): Fake {
  const f = { scripts: {} as Record<string, Script>, lists: [] as string[], metas: [] as string[], ingested: [] as string[], byQuery: [] as Msg[][] } as Fake
  const byId = new Map(msgs.map((m) => [m.id, m]))
  f.ctx = {
    db: db.d1,
    connection: { id: CONN, consentVersion: 3 },
    gmail: {
      async listMessageIds(q) { f.lists.push(q); return { ids: msgs.map((m) => m.id), more: false, invalid: 0 } as never },
      async getMessageMeta(id) {
        f.metas.push(id)
        const m = byId.get(id)!
        return { id, internalDate: at(m.day), from: 'Shop <orders@shop.example.com>', authResults: m.auth === false ? ['mx.google.com; dmarc=fail'] : [PASS] }
      },
    },
    async ingest(id) {
      f.ingested.push(id)
      const sc = f.scripts[id] ?? { kind: 'stored' }
      if (sc.kind === 'throw') throw sc.error
      if (sc.kind === 'seen') return { modelCalled: false, inTokens: 0, outTokens: 0, stored: false, amountHit: false, seenBefore: true, code: null }
      if (sc.kind === 'api') return { modelCalled: sc.billed, ...(sc.billed ? tokens : { inTokens: 0, outTokens: 0 }), stored: false, amountHit: false, seenBefore: false, code: sc.code }
      if (sc.kind === 'lost') return { modelCalled: true, ...tokens, stored: false, amountHit: false, seenBefore: false, code: null }
      addReceipt(id)
      return { modelCalled: true, ...tokens, stored: true, amountHit: sc.amountHit === true, seenBefore: false, code: null }
    },
    kv: memKv().kv,
    now: () => new Date(now),
    deadlineMs: Number.MAX_SAFE_INTEGER,
    cfg: CFG,
    ...over,
  }
  return f
}

function addReceipt(gmailId: string, total = 1234): string {
  const id = 'r' + (0x18c3f2a9b7d40000n + BigInt(++seq)).toString(16).padStart(16, '0')
  db.sqlite.prepare(`INSERT INTO receipts (id, connection_id, gmail_msg_id, kind, merchant, sender_domain, total_cents, created_at, updated_at, updated_by, source, status, email_date)
    VALUES (?, ?, ?, 'purchase', 'Test Shop', 'shop.example.com', ?, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 'script:receipts', 'email', 'unmatched', '2026-12-02')`).run(id, CONN, gmailId, total)
  return id
}
const mkTxn = (o: Parameters<typeof insertTxn>[1] = {}): string =>
  insertTxn(db, { amount_cents: -1234, posted_date: '2026-12-04', needs_review: 1, review_reason: 'low_confidence', category_id: 'other', category_source: 'auto', ...o })
const lookupRow = (txn: string) => db.get<Record<string, unknown>>('SELECT * FROM txn_email_lookups WHERE txn_id = ? AND connection_id = ?', txn, CONN)
const spend = (tier: string) => db.get<Record<string, number>>('SELECT * FROM receipt_lookup_spend WHERE tier = ?', tier)
const receiptCount = (): number => (db.get<{ n: number }>('SELECT count(*) AS n FROM receipts') as { n: number }).n

beforeEach(async () => {
  db = await createBudgetDb()
  seq = 0
  hexSeq = 0
  now = NOW.getTime()
  db.sqlite.prepare('UPDATE transactions SET needs_review = 0').run() // the synthetic seed has review rows of its own
  db.sqlite.prepare(`INSERT INTO email_connections (id, owner_email, google_sub, status, token_ct, token_iv, key_id, scopes, consent_version, consented_at, created_at, updated_at)
    VALUES (?, 'user-a@example.com', '1234567890', 'active', 'Y2lwaGVydGV4dA==', 'aXZpdml2aXZpaQ==', '0a1b2c3d', 'gmail.readonly', 3, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`).run(CONN)
})

describe('config', () => {
  const base = { RECEIPTS_LOOKUP: '1', LOOKUP_DAILY_USD: '5', LOOKUP_USD_PER_MTOK_IN: '0.10', LOOKUP_USD_PER_MTOK_OUT: '0.50' }
  it('parses defaults and the price vars', () => {
    const r = parseLookupConfig(base)
    expect(r.ok && r.cfg).toMatchObject({ enabled: true, dailyCap: 120, freshReserve: 30, usdPerMtokIn: 0.1, usdPerMtokOut: 0.5, dailyUsd: 5 })
  })
  it.each([['missing', undefined], ['zero', '0'], ['negative', '-1'], ['text', 'abc']])('a %s input price is lookup_price_unset', (_n, v) => {
    expect(parseLookupConfig({ ...base, LOOKUP_USD_PER_MTOK_IN: v })).toEqual({ ok: false, code: 'lookup_price_unset' })
    expect(parseLookupConfig({ ...base, LOOKUP_USD_PER_MTOK_OUT: v })).toEqual({ ok: false, code: 'lookup_price_unset' })
    expect(parseLookupConfig({ ...base, LOOKUP_DAILY_USD: v })).toEqual({ ok: false, code: 'lookup_price_unset' })
  })
  it('is off, without a price check, unless RECEIPTS_LOOKUP is 1', () => {
    const r = parseLookupConfig({ RECEIPTS_LOOKUP: '0' })
    expect(r.ok && r.cfg.enabled).toBe(false)
  })
  it('own wall budget (N4) and the consent floor', () => {
    expect(lookupBudgetMs(500_000)).toBe(180_000)
    expect(lookupBudgetMs(200_000)).toBe(140_000)
    expect(LOOKUP_MIN_CONSENT).toBe(3)
  })
  it('a bad price given straight to the pass makes zero Gmail calls', async () => {
    mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }], { cfg: { ...CFG, usdPerMtokIn: NaN } })
    const r = await runLookupPass(f.ctx)
    expect(r.code).toBe('lookup_price_unset')
    expect(f.lists).toHaveLength(0)
    expect(lookupRow(db.get<{ id: string }>('SELECT id FROM transactions WHERE needs_review = 1')!.id)).toBeUndefined()
  })
  it('consent below 3 does nothing', async () => {
    mkTxn()
    const f = fake([], { connection: { id: CONN, consentVersion: 2 } })
    expect((await runLookupPass(f.ctx)).code).toBe('consent')
    expect(f.lists).toHaveLength(0)
  })
})

describe('discover', () => {
  it('excludes manual, applied, open-match, undone-apply and tries >= 3; not-due pending; fresh before backlog', async () => {
    const ok = mkTxn({ posted_date: '2026-11-20' })
    const fresh = mkTxn({ posted_date: '2026-12-04' })
    const manual = mkTxn({ kind_source: 'manual' })
    const applied = mkTxn()
    const open = mkTxn()
    const undone = mkTxn()
    const tries3 = mkTxn()
    const notDue = mkTxn()
    const due = mkTxn({ posted_date: '2026-11-25' })
    const mkMatch = (txn: string, status: string): number => {
      const rid = addReceipt(hex())
      return Number((db.sqlite as any).prepare(`INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at)
        VALUES (?, ?, 'g', 'exact', 1234, 95, ?, '2026-12-05T10:00:00.000Z', '2026-12-05T10:00:00.000Z')`).run(rid, txn, status).lastInsertRowid)
    }
    mkMatch(applied, 'applied')
    mkMatch(open, 'suggested')
    const mid = mkMatch(undone, 'rejected')
    const rid = db.get<{ receipt_id: string }>('SELECT receipt_id FROM receipt_matches WHERE id = ?', mid)!.receipt_id
    db.sqlite.prepare(`INSERT INTO receipt_review_applies (match_id, txn_id, receipt_id, prev_category_id, prev_category_source, new_category_id, category_basis, applied_stamp, applied_at, undone_at, undone_by)
      VALUES (?, ?, ?, 'other', 'auto', 'dining', 'kept', 's', '2026-12-04T00:00:00.000Z', '2026-12-05T00:00:00.000Z', 'user-a@example.com')`).run(mid, undone, rid)
    const ins = (txn: string, tries: number, next: string) =>
      db.sqlite.prepare(`INSERT INTO txn_email_lookups (txn_id, connection_id, state, tries, next_at, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?, 'x', 'x')`).run(txn, CONN, tries, next)
    ins(tries3, 3, '2026-12-01T00:00:00.000Z')
    ins(notDue, 1, '2026-12-06T00:00:00.000Z')
    ins(due, 1, '2026-12-05T09:00:00.000Z')
    const rows = await discoverDue(fake([]).ctx, 50)
    expect(rows.map((r) => r.id)).toEqual([fresh, due, ok])
    expect(rows.map((r) => r.tier)).toEqual(['fresh', 'backlog', 'backlog'])
    expect(rows.map((r) => r.id)).not.toContain(manual)
  })
})

describe('per row flow', () => {
  it('writes the claim before any Gmail call (a throw gives the try back with a strike, no second charge)', async () => {
    const txn = mkTxn()
    const f = fake([])
    f.ctx.gmail.listMessageIds = async () => { expect(lookupRow(txn)?.tries).toBe(1); throw new Error('boom') }
    await runLookupPass(f.ctx)
    // N-B3: a non-Gmail throw (a D1 or internal failure) is transient: the try comes back with a strike. The claim itself was written first.
    expect(lookupRow(txn)).toMatchObject({ tries: 0, strikes: 1, state: 'pending' })
    expect(spend('fresh')).toMatchObject({ rows_searched: 1, model_calls: 0 })
  })

  it('never passes an already-ingested id to ingest, across two passes', async () => {
    const txn = mkTxn()
    const id = hex()
    const f = fake([{ id, day: '2026-12-04' }])
    await runLookupPass(f.ctx)
    expect(f.ingested).toEqual([id])
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', ingested: 1, model_calls: 1 }) // never found without a match (BK1)
    // The same id for a second row (a second pass) is known: no meta fetch, no ingest.
    const txn2 = mkTxn({ posted_date: '2026-12-03' })
    await runLookupPass(f.ctx)
    expect(f.ingested).toEqual([id])
    expect(f.metas).toEqual([id])
    expect(lookupRow(txn2)).toMatchObject({ ingested: 0 })
  })

  it('keeps D+-3 and drops D-4 and D+4 before ingest', async () => {
    mkTxn({ posted_date: '2026-12-04' })
    const keep = [hex(), hex()]
    const f = fake([
      { id: hex(), day: '2026-11-30' }, { id: keep[0], day: '2026-12-01' }, { id: keep[1], day: '2026-12-07' }, { id: hex(), day: '2026-12-08' },
    ])
    await runLookupPass(f.ctx)
    expect(f.ingested).toEqual(keep)
  })

  it('an authPass failure means no ingest and no receipts row', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04', auth: false }])
    await runLookupPass(f.ctx)
    expect(f.ingested).toHaveLength(0)
    expect(receiptCount()).toBe(0)
    expect(lookupRow(txn)).toMatchObject({ last_code: 'unauthenticated', ingested: 0 })
  })

  it('records spend and usd_micros from the made-up prices', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }, { id: hex(), day: '2026-12-03' }], {}, { inTokens: 2000, outTokens: 400 })
    await runLookupPass(f.ctx)
    // 2000 x 0.10 + 400 x 0.50 = 400 micro-dollars per call
    expect(spend('fresh')).toMatchObject({ rows_searched: 1, model_calls: 2, in_tokens: 4000, out_tokens: 800, usd_micros: 800 })
    expect(lookupRow(txn)).toMatchObject({ model_calls: 2, in_tokens: 4000, out_tokens: 800, listed: 2, ingested: 2 })
  })

  it('a row with no mail ends none on the third try; tries follow the schedule', async () => {
    const txn = mkTxn()
    const f = fake([])
    await runLookupPass(f.ctx)
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 1, next_at: '2026-12-06T00:00:00.000Z' })
    now += 2 * 86_400_000
    await runLookupPass(f.ctx)
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 2 })
    now += 3 * 86_400_000
    await runLookupPass(f.ctx)
    expect(lookupRow(txn)).toMatchObject({ state: 'none', tries: 3 })
    await runLookupPass(f.ctx)
    expect(f.lists).toHaveLength(3)
  })

  it('retries are due by UTC day: a read a few seconds earlier than the claim does not slip a day', async () => {
    const first = mkTxn()
    const second = mkTxn()
    db.sqlite.prepare(`INSERT INTO txn_email_lookups (txn_id, connection_id, state, tries, next_at, created_at, updated_at) VALUES (?, ?, 'pending', 1, '2026-12-05T00:00:00.000Z', 'x', 'x')`).run(second, CONN)
    const f = fake([])
    now = Date.parse('2026-12-05T11:24:15.000Z')
    await runLookupPass(f.ctx)
    expect(lookupRow(first)).toMatchObject({ tries: 1 })
    expect(lookupRow(second)).toMatchObject({ tries: 2 })
    const dueAt = async (iso: string): Promise<string[]> => {
      now = Date.parse(iso)
      return (await discoverDue(f.ctx, 10)).map((r) => r.id)
    }
    expect(await dueAt('2026-12-05T23:59:59.999Z')).toEqual([])
    expect(await dueAt('2026-12-06T11:23:55.000Z')).toEqual([first])
    expect(await dueAt('2026-12-06T23:59:59.999Z')).toEqual([first])
    expect((await dueAt('2026-12-07T11:23:55.000Z')).sort()).toEqual([first, second].sort())
  })

  it('a transient error gives the try back and adds a strike', async () => {
    const txn = mkTxn()
    const f = fake([])
    f.ctx.gmail.listMessageIds = async () => { throw new GmailError('rate_limited') }
    const r = await runLookupPass(f.ctx)
    expect(lookupRow(txn)).toMatchObject({ tries: 0, strikes: 1, last_code: 'rate_limited' })
    expect(r.stopped).toBe('gmail_error')
  })
})

describe('caps and deadline', () => {
  it('the daily call cap stops ingest and marks capped fresh rows', async () => {
    const txn = mkTxn()
    db.sqlite.prepare(`INSERT INTO receipt_lookup_spend (day, connection_id, tier, rows_searched, model_calls, in_tokens, out_tokens, usd_micros, updated_at) VALUES ('2026-12-05', ?, 'fresh', 0, 120, 0, 0, 0, 'x')`).run(CONN)
    const f = fake([{ id: hex(), day: '2026-12-04' }])
    const r = await runLookupPass(f.ctx)
    expect(f.ingested).toHaveLength(0)
    expect(f.lists).toHaveLength(0)
    expect(lookupRow(txn)).toMatchObject({ last_code: 'capped', tries: 0 })
    expect(lookupRow(txn)!.first_done_at).not.toBeNull()
    expect(r.freshServed).toBe(true)
  })

  it('the USD cap stops ingest mid row', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }, { id: hex(), day: '2026-12-03' }, { id: hex(), day: '2026-12-02' }], { cfg: { ...CFG, dailyUsd: 0.0006 } }, { inTokens: 3000, outTokens: 600 })
    // each call = 600 micro-dollars: one call reaches the 600 micro cap
    await runLookupPass(f.ctx)
    expect(f.ingested).toHaveLength(1)
    expect(lookupRow(txn)).toMatchObject({ last_code: 'capped', ingested: 1 })
  })

  it('the fresh reserve blocks backlog while fresh rows still run', async () => {
    const fresh = mkTxn({ posted_date: '2026-12-04' })
    const back = mkTxn({ posted_date: '2026-11-10' })
    db.sqlite.prepare(`INSERT INTO receipt_lookup_spend (day, connection_id, tier, rows_searched, model_calls, in_tokens, out_tokens, usd_micros, updated_at) VALUES ('2026-12-05', ?, 'backlog', 0, 90, 0, 0, 0, 'x')`).run(CONN)
    const f = fake([{ id: hex(), day: '2026-12-04' }])
    const r = await runLookupPass(f.ctx)
    expect(lookupRow(fresh)).toMatchObject({ state: 'pending' })
    expect(lookupRow(back)).toBeUndefined()
    expect(r.stopped).toBe('cap')
    expect(spend('fresh')).toBeTruthy()
  })

  it('the backlog USD share stops the backlog while fresh still runs', async () => {
    const fresh = mkTxn({ posted_date: '2026-12-04' })
    const back = mkTxn({ posted_date: '2026-11-10' })
    // reserve 30 of 120 calls = 25% of USD 5: backlog stops at 3.75 USD
    db.sqlite.prepare(`INSERT INTO receipt_lookup_spend (day, connection_id, tier, rows_searched, model_calls, in_tokens, out_tokens, usd_micros, updated_at) VALUES ('2026-12-05', ?, 'backlog', 0, 1, 0, 0, 3750000, 'x')`).run(CONN)
    const f = fake([{ id: hex(), day: '2026-12-04' }])
    const r = await runLookupPass(f.ctx)
    expect(lookupRow(fresh)).toMatchObject({ tries: 1 })
    expect(lookupRow(back)).toBeUndefined()
    expect(r.stopped).toBe('cap')
  })

  it('the deadline stops the loop before the first row', async () => {
    const txn = mkTxn()
    const f = fake([], { deadlineMs: NOW.getTime() })
    const r = await runLookupPass(f.ctx)
    expect(r.stopped).toBe('deadline')
    expect(lookupRow(txn)).toBeUndefined()
    expect(f.lists).toHaveLength(0)
  })

  it('writes the heartbeat when the due fresh rows are served', async () => {
    mkTxn()
    await runLookupPass(fake([]).ctx)
    expect(db.get<{ beat_at: string }>('SELECT beat_at FROM receipt_lookup_beat WHERE id = 1')?.beat_at).toBe(NOW.toISOString())
  })
})

const addMatch = (txn: string, status: string, score: number): number => {
  const rid = addReceipt(hex(), 1234)
  return Number((db.sqlite.prepare(`INSERT INTO receipt_matches (receipt_id, txn_id, group_key, rule, share_cents, score, status, txn_updated_at, created_at)
    VALUES (?, ?, 'g', 'exact', 1234, ?, ?, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z')`).run(rid, txn, score, status) as { lastInsertRowid: number | bigint }).lastInsertRowid)
}
const DAY = 86_400_000

describe('one try: states (BK1)', () => {
  it('a stored non-receipt or unmatched receipt is a real try: pending, then ambiguous after three; never found', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }])
    f.ctx.ingest = async (id) => { addReceipt(id, 999); return { modelCalled: true, inTokens: 10, outTokens: 5, stored: true, amountHit: false, seenBefore: false, code: null } }
    await runLookupPass(f.ctx)
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 1, ingested: 1, last_code: null })
    now += 2 * DAY
    await runLookupPass(f.ctx) // the id is known now: a list, no look
    now += 3 * DAY
    await runLookupPass(f.ctx)
    expect(lookupRow(txn)).toMatchObject({ state: 'ambiguous', tries: 3 })
    expect(await markFound(db.d1, CONN, [txn], new Date(now))).toBe(0)
    expect(lookupRow(txn)).toMatchObject({ state: 'ambiguous' })
  })

  it('markFound: an applied or a Strong (>= 90) suggested match sets found; a weaker suggestion does not', async () => {
    const [a, b, c] = [mkTxn(), mkTxn({ posted_date: '2026-12-03' }), mkTxn({ posted_date: '2026-12-02' })]
    await runLookupPass(fake([]).ctx)
    addMatch(a, 'applied', 100)
    addMatch(b, 'suggested', 90)
    addMatch(c, 'suggested', 89)
    expect(await markFound(db.d1, CONN, [a, b, c], new Date(now))).toBe(2)
    expect(lookupRow(a)).toMatchObject({ state: 'found' })
    expect(lookupRow(b)).toMatchObject({ state: 'found' })
    expect(lookupRow(c)).toMatchObject({ state: 'pending' })
    expect(await markFound(db.d1, CONN, [], new Date(now))).toBe(0)
  })

  it('a found row comes back for its remaining tries once its match is rejected, and is hidden while the match is open', async () => {
    const txn = mkTxn()
    const f = fake([])
    await runLookupPass(f.ctx)
    const mid = addMatch(txn, 'suggested', 95)
    await markFound(db.d1, CONN, [txn], new Date(now))
    expect(lookupRow(txn)).toMatchObject({ state: 'found', tries: 1 })
    now += 2 * DAY
    expect(await discoverDue(f.ctx, 10)).toHaveLength(0) // an open match hides it
    db.sqlite.prepare("UPDATE receipt_matches SET status = 'rejected' WHERE id = ?").run(mid)
    expect((await discoverDue(f.ctx, 10)).map((r) => r.id)).toEqual([txn])
  })

  it('SF-B1: no early stop on an amount hit: the seller receipt after a PayPal-style mail is still read', async () => {
    const txn = mkTxn()
    const [paypal, seller] = [hex(), hex()]
    const f = fake([{ id: paypal, day: '2026-12-04' }, { id: seller, day: '2026-12-03' }])
    f.scripts[paypal] = { kind: 'stored', amountHit: true }
    await runLookupPass(f.ctx)
    expect(f.ingested).toEqual([paypal, seller])
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 1, ingested: 2 })
  })

  it('SF-B1: another row\'s stored receipt with the same amount neither stops nor shortens this row\'s search', async () => {
    const txn = mkTxn()
    const [known, other] = [hex(), hex()]
    const rid = addReceipt(known, 1234)
    db.sqlite.prepare("UPDATE receipts SET status = 'suggested' WHERE id = ?").run(rid)
    const f = fake([{ id: known, day: '2026-12-04' }, { id: other, day: '2026-12-04' }])
    await runLookupPass(f.ctx)
    expect(f.metas).toEqual([other])
    expect(f.ingested).toEqual([other])
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 1, ingested: 1 })
    expect(lookupRow(txn)!.last_code).not.toBe('known_amount')
  })

  it('a seen-before answer is not a look and a billed lost insert still is', async () => {
    const txn = mkTxn()
    const [s1, s2] = [hex(), hex()]
    const f = fake([{ id: s1, day: '2026-12-04' }, { id: s2, day: '2026-12-03' }])
    f.scripts[s1] = { kind: 'seen' }
    f.scripts[s2] = { kind: 'lost' }
    const r = await runLookupPass(f.ctx)
    expect(r.ingested).toBe(1)
    expect(lookupRow(txn)).toMatchObject({ tries: 1, ingested: 1, model_calls: 1 })
    expect(spend('fresh')).toMatchObject({ model_calls: 1 })
  })

  it('a billed API timeout counts spend but not a look and gives the try back with no strike', async () => {
    const txn = mkTxn()
    const id = hex()
    const f = fake([{ id, day: '2026-12-04' }])
    f.scripts[id] = { kind: 'api', code: 'api_unavailable', billed: true }
    await runLookupPass(f.ctx)
    // SF-B2: nothing else was ingested in the pass, so this is account-wide: the try comes back and there is no strike.
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 0, strikes: 0, ingested: 0, model_calls: 1, last_code: 'api_unavailable', next_at: new Date(now + 50 * 60_000).toISOString() })
    expect(lookupRow(txn)!.first_done_at).not.toBeNull()
  })

  it('three API failures in one pass stop it with api_error and the remaining rows are not claimed', async () => {
    const txns = [mkTxn({ posted_date: '2026-12-04' }), mkTxn({ posted_date: '2026-12-03' }), mkTxn({ posted_date: '2026-12-02' }), mkTxn({ posted_date: '2026-12-01' })]
    const id = hex()
    const f = fake([{ id, day: '2026-12-02' }])
    f.scripts[id] = { kind: 'api', code: 'api_limited', billed: false }
    const r = await runLookupPass(f.ctx)
    expect(r.stopped).toBe('api_error')
    expect(r.rowsSearched).toBe(3)
    expect(f.ingested).toHaveLength(3)
    expect(lookupRow(txns[3])).toBeUndefined()
    for (const t of txns.slice(0, 3)) expect(lookupRow(t)).toMatchObject({ state: 'pending', tries: 0, strikes: 0 })
  })

  it('not_active or auth_failed from ingest ends the pass with run_end and gives the try back', async () => {
    const txns = [mkTxn(), mkTxn({ posted_date: '2026-12-03' })]
    const f = fake([{ id: hex(), day: '2026-12-02' }])
    f.ctx.ingest = async () => ({ modelCalled: false, inTokens: 0, outTokens: 0, stored: false, amountHit: false, seenBefore: false, code: 'auth_failed' })
    const r = await runLookupPass(f.ctx)
    expect(r.stopped).toBe('run_end')
    expect(lookupRow(txns[0])).toMatchObject({ tries: 0, strikes: 0 })
    expect(lookupRow(txns[1])).toBeUndefined()
  })

  it('needs_reconnect ends the pass and gives the try back with no strike', async () => {
    const txn = mkTxn()
    const f = fake([])
    f.ctx.gmail.listMessageIds = async () => { throw new GmailError('needs_reconnect') }
    const r = await runLookupPass(f.ctx)
    expect(r.code).toBe('needs_reconnect')
    expect(r.stopped).toBe('needs_reconnect')
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 0, strikes: 0, last_code: 'needs_reconnect' })
  })

  it('SF4: a message that cannot be read does not end the row; the next one is ingested and the try is real', async () => {
    const txn = mkTxn()
    const [bad, good, boom] = [hex(), hex(), hex()]
    const f = fake([{ id: bad, day: '2026-12-04' }, { id: boom, day: '2026-12-04' }, { id: good, day: '2026-12-04' }])
    const meta = f.ctx.gmail.getMessageMeta
    f.ctx.gmail.getMessageMeta = async (id) => { if (id === bad) throw new GmailError('not_found'); return meta(id) }
    f.scripts[boom] = { kind: 'throw', error: new Error('d1 down') }
    await runLookupPass(f.ctx)
    expect(f.ingested).toEqual([boom, good])
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 1, ingested: 1, last_code: 'not_found' })
  })

  it('SF4: a transient failure on one message gives the try back and stops the pass', async () => {
    const txn = mkTxn()
    const [a, b] = [hex(), hex()]
    const f = fake([{ id: a, day: '2026-12-04' }, { id: b, day: '2026-12-04' }])
    f.ctx.gmail.getMessageMeta = async () => { throw new GmailError('server_error') }
    const r = await runLookupPass(f.ctx)
    expect(r.stopped).toBe('gmail_error')
    expect(lookupRow(txn)).toMatchObject({ tries: 0, strikes: 1, last_code: 'server_error' })
  })

  it('SF-B2: an outage over several ticks leaves every row at tries 0, strikes 0 and pending', async () => {
    const txns = [mkTxn({ posted_date: '2026-12-04' }), mkTxn({ posted_date: '2026-12-03' }), mkTxn({ posted_date: '2026-12-02' })]
    const id = hex()
    const f = fake([{ id, day: '2026-12-02' }])
    f.scripts[id] = { kind: 'api', code: 'api_rejected', billed: false }
    for (let tick = 0; tick < 3; tick++) {
      const r = await runLookupPass(f.ctx)
      expect(r.stopped).toBe('api_error')
      now += 2 * 3_600_000
    }
    for (const t of txns) expect(lookupRow(t)).toMatchObject({ state: 'pending', tries: 0, strikes: 0 })
    // the API is back: the rows are searchable again
    delete f.scripts[id]
    f.ingested.length = 0
    await runLookupPass(f.ctx)
    expect(f.ingested.length).toBeGreaterThan(0)
  })

  it('SF-B2: an isolated API refusal (the API worked for another row) still adds a strike', async () => {
    const a = mkTxn({ posted_date: '2026-12-04' })
    const b = mkTxn({ posted_date: '2026-12-03' })
    const [bad, good] = [hex(), hex()]
    const f = fake([{ id: bad, day: '2026-12-04' }])
    f.scripts[bad] = { kind: 'api', code: 'api_rejected', billed: false }
    f.ctx.gmail.listMessageIds = async (q) => { f.lists.push(q); return { ids: f.lists.length === 1 ? [bad] : [good], more: false, invalid: 0 } as never }
    const meta = f.ctx.gmail.getMessageMeta
    f.ctx.gmail.getMessageMeta = async (id) => (id === good ? { id, internalDate: at('2026-12-03'), from: 'Shop <orders@shop.example.com>', authResults: [PASS] } : meta(id))
    const r = await runLookupPass(f.ctx)
    expect(r.stopped).toBe('done')
    expect(lookupRow(a)).toMatchObject({ tries: 0, strikes: 1, last_code: 'api_rejected' })
    expect(lookupRow(b)).toMatchObject({ tries: 1, strikes: 0 })
  })

  it('N-B3: a non-Gmail failure inside the row gives the try back with a strike', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }])
    f.ctx.gmail.getMessageMeta = async () => { throw new Error('d1 down') } // caught per message: a real look is not owed
    const g = fake([{ id: hex(), day: '2026-12-04' }])
    g.ctx.gmail.listMessageIds = async () => { throw new TypeError('d1 down') }
    await runLookupPass(g.ctx)
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 0, strikes: 1, last_code: 'ingest_error' })
    void f
  })

  it('N-B3: a deleted message (Gmail not_found) still counts as a look', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }])
    f.ctx.gmail.getMessageMeta = async () => { throw new GmailError('not_found') }
    await runLookupPass(f.ctx)
    expect(lookupRow(txn)).toMatchObject({ tries: 1, strikes: 0, last_code: 'not_found' })
  })

  it('N-B2: a given-back row is due again on the next hourly tick', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }])
    f.ctx.gmail.getMessageMeta = async () => { throw new GmailError('server_error') }
    await runLookupPass(f.ctx)
    f.lists.length = 0
    now += 3_600_000
    await runLookupPass(f.ctx)
    expect(f.lists).toHaveLength(1)
    expect(lookupRow(txn)).toMatchObject({ strikes: 2 })
  })

  it('SF2: a row capped mid-row on its third try keeps tries 2 and pending, fifty minutes on', async () => {
    const txn = mkTxn()
    await runLookupPass(fake([]).ctx)
    now += 2 * DAY
    await runLookupPass(fake([]).ctx)
    expect(lookupRow(txn)).toMatchObject({ tries: 2 })
    now += 3 * DAY
    const f = fake([{ id: hex(), day: '2026-12-04' }])
    const meta = f.ctx.gmail.getMessageMeta
    f.ctx.gmail.getMessageMeta = async (id) => {
      db.sqlite.prepare(`INSERT INTO receipt_lookup_spend (day, connection_id, tier, rows_searched, model_calls, in_tokens, out_tokens, usd_micros, updated_at) VALUES (?, ?, 'backlog', 0, 120, 0, 0, 0, 'x') ON CONFLICT(day, connection_id, tier) DO UPDATE SET model_calls = 120`).run(new Date(now).toISOString().slice(0, 10), CONN)
      return meta(id)
    }
    await runLookupPass(f.ctx)
    expect(f.ingested).toHaveLength(0)
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 2, strikes: 0, last_code: 'capped', next_at: new Date(now + 50 * 60_000).toISOString() })
  })

  it('SF2: a row interrupted by the deadline before any ingest gets its try back', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }, { id: hex(), day: '2026-12-03' }], { deadlineMs: NOW.getTime() + 1000 })
    const list = f.ctx.gmail.listMessageIds
    f.ctx.gmail.listMessageIds = async (q, o) => { const r = await list(q, o); now += 5000; return r }
    await runLookupPass(f.ctx)
    expect(f.ingested).toHaveLength(0)
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 0, last_code: 'interrupted' })
  })

  it('a row interrupted after a real look keeps its try', async () => {
    const txn = mkTxn()
    const f = fake([{ id: hex(), day: '2026-12-04' }, { id: hex(), day: '2026-12-03' }, { id: hex(), day: '2026-12-02' }, { id: hex(), day: '2026-12-01' }])
    await runLookupPass(f.ctx)
    expect(f.ingested).toHaveLength(3)
    expect(lookupRow(txn)).toMatchObject({ state: 'pending', tries: 1, ingested: 3 })
  })
})

describe('SF1: the backlog tier once a day', () => {
  /** Count the DISCOVER queries a pass makes: 1 = fresh only, 2 = fresh and backlog. */
  function countDiscover(f: Fake): () => number {
    let n = 0
    const real = f.ctx.db
    f.ctx.db = new Proxy(real, { get: (t, p) => (p === 'prepare' ? (sql: string) => { if (sql === DISCOVER_SQL) n += 1; return t.prepare(sql) } : (t as never)[p]) })
    return () => { const v = n; n = 0; return v }
  }
  const LOOK = `look/${CONN}`

  it('two passes on the same UTC day run the backlog once, and write the marker', async () => {
    mkTxn({ posted_date: '2026-11-20' })
    const f = fake([])
    const count = countDiscover(f)
    await runLookupPass(f.ctx)
    expect(count()).toBe(2)
    expect(JSON.parse((await f.ctx.kv!.get(LOOK, 'text'))!)).toEqual({ v: 1, day: '2026-12-05', more: false })
    now += 3_600_000
    await runLookupPass(f.ctx)
    expect(count()).toBe(1)
  })

  it('the fresh tier still runs on every tick', async () => {
    const fresh = mkTxn({ posted_date: '2026-12-04' })
    const f = fake([])
    await runLookupPass(f.ctx)
    await f.ctx.kv!.put(LOOK, JSON.stringify({ v: 1, day: '2026-12-05', more: false }))
    db.sqlite.prepare("UPDATE txn_email_lookups SET next_at = '2000-01-01T00:00:00.000Z' WHERE txn_id = ?").run(fresh)
    f.lists.length = 0
    await runLookupPass(f.ctx)
    expect(f.lists).toHaveLength(1)
  })

  it('a full backlog limit sets more: true, and the backlog runs again the same day', async () => {
    const a = mkTxn({ posted_date: '2026-11-20' })
    const b = mkTxn({ posted_date: '2026-11-19' })
    const f = fake([], { cfg: { ...CFG, rowsPerRun: 1 } })
    const count = countDiscover(f)
    await runLookupPass(f.ctx)
    expect(JSON.parse((await f.ctx.kv!.get(LOOK, 'text'))!).more).toBe(true)
    count()
    await runLookupPass(f.ctx)
    expect(count()).toBe(2)
    expect(lookupRow(a)).toBeDefined()
    expect(lookupRow(b)).toBeDefined()
  })

  it('the next day runs the backlog again', async () => {
    mkTxn({ posted_date: '2026-11-20' })
    const f = fake([])
    const count = countDiscover(f)
    await runLookupPass(f.ctx)
    count()
    now += 24 * 3_600_000
    await runLookupPass(f.ctx)
    expect(count()).toBe(2)
    expect(JSON.parse((await f.ctx.kv!.get(LOOK, 'text'))!).day).toBe('2026-12-06')
  })

  it('a pass stopped by the cap writes more: false (waits for tomorrow)', async () => {
    mkTxn({ posted_date: '2026-11-20' })
    const f = fake([], { cfg: { ...CFG, rowsPerRun: 1, dailyCap: 30, freshReserve: 30 } })
    const r = await runLookupPass(f.ctx)
    expect(r.stopped).toBe('cap')
    expect(JSON.parse((await f.ctx.kv!.get(LOOK, 'text'))!).more).toBe(false)
  })

  it('kv: null never runs the backlog', async () => {
    const old = mkTxn({ posted_date: '2026-11-20' })
    const f = fake([], { kv: null })
    const count = countDiscover(f)
    await runLookupPass(f.ctx)
    expect(count()).toBe(1)
    expect(lookupRow(old)).toBeUndefined()
  })

  it('an unreadable marker counts as absent', async () => {
    mkTxn({ posted_date: '2026-11-20' })
    const f = fake([])
    await f.ctx.kv!.put(LOOK, 'not json')
    const count = countDiscover(f)
    await runLookupPass(f.ctx)
    expect(count()).toBe(2)
  })

  it('N-B1: no time left means no backlog scan and no marker', async () => {
    mkTxn({ posted_date: '2026-11-20' })
    const f = fake([], { deadlineMs: NOW.getTime() })
    const count = countDiscover(f)
    const r = await runLookupPass(f.ctx)
    expect(r.stopped).toBe('done')
    expect(count()).toBe(1)
    expect(await f.ctx.kv!.get(LOOK, 'text')).toBeNull()
  })

  it('N-B1: a stop with no backlog row claimed writes more: false', async () => {
    mkTxn({ posted_date: '2026-11-20' })
    const f = fake([], { cfg: { ...CFG, msgsPerRun: 0 } })
    const r = await runLookupPass(f.ctx)
    expect(r.stopped).toBe('msgs')
    expect(JSON.parse((await f.ctx.kv!.get(LOOK, 'text'))!).more).toBe(false)
  })

  it('N-B4: a KV read failure logs one line with a code and skips the backlog', async () => {
    const old = mkTxn({ posted_date: '2026-11-20' })
    const f = fake([])
    f.ctx.kv = { async get() { throw new Error('kv down') }, async put() {} } as unknown as KVNamespace
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await runLookupPass(f.ctx)
    const lines = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('lookup_kv_read'))
    spy.mockRestore()
    expect(lines).toHaveLength(1)
    expect(lookupRow(old)).toBeUndefined()
  })
})
