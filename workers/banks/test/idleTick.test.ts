// An idle tick (no flag, nothing past the daily slot, details and categories already loaded) reads only our own database.
// Plaid is a stub that records every call; every value is made up.
import { describe, expect, it } from 'vitest'
import { createBudgetDb } from '../../../functions/_lib/testing/budgetDb'
import { handleScheduled, type Env } from '../src/index'

const secret = (v: string) => ({ get: async () => v })
const KEY = btoa('0123456789abcdef0123456789abcdef')
const env = (db: D1Database): Env => ({ BUDGET_DB: db, BANKS_TOKEN_KEY: secret(KEY), PLAID_ENV: 'sandbox' })

describe('an idle tick', () => {
  it('makes no Plaid call when every Item was synced after the latest 10:50 UTC slot and nothing is flagged', async () => {
    const now = new Date('2026-11-27T12:30:00Z') // minute 30: no hourly pass either
    const fdb = await createBudgetDb({ seed: false })
    ;(fdb.sqlite.prepare(
      `INSERT INTO bank_items (id, owner_email, environment, plaid_item_id, status, token_ct, token_iv, key_id, sync_cursor, initial_done, historical_done,
         consent_version, consented_at, last_sync_at, last_ok_at, liabilities_at, pfc_backfilled_at, created_at, updated_at)
       VALUES ('i0000000000000001', 'owner@example.com', 'sandbox', 'item-1', 'active', 'QUJD', 'AAAAAAAAAAAAAAAA', 'abcdef01', 'cur-0', 1, 1,
         1, '2026-11-01T00:00:00Z', '2026-11-27T11:00:00.000Z', '2026-11-27T11:00:00.000Z', '2026-11-27T11:00:00.000Z', '2026-11-20T00:00:00Z',
         '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    ) as any).run()
    const urls: string[] = []
    const fetchStub = ((url: string | URL | Request) => {
      urls.push(String(url))
      throw new Error('idle tick must not call Plaid')
    }) as typeof fetch
    await handleScheduled(env(fdb.d1), { fetch: fetchStub, now: () => now })
    expect(urls).toEqual([])
  })
})
