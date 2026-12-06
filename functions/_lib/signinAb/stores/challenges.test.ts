import { describe, expect, it } from 'vitest'
import { CHALLENGE_TTL_MS } from '@platform/signin-server'
import type { ChallengeRecord } from '@platform/signin-server'
import { sqliteD1 } from '../testing/sqliteD1'
import { createD1ChallengeStore } from './challenges'

const T0 = 1_000_000
const challenge = Buffer.alloc(32, 7).toString('base64url')

function rig() {
  const d1 = sqliteD1()
  const clock = { t: T0, now: () => clock.t }
  return { d1, clock, store: createD1ChallengeStore({ db: d1, clock }) }
}
const rec = (id: string, over: Partial<ChallengeRecord> = {}): ChallengeRecord => ({
  id,
  challenge,
  purpose: 'sign-in',
  rpId: 'stats.example.test',
  origin: 'https://stats.example.test',
  expiresAt: T0 + CHALLENGE_TTL_MS,
  ...over,
})

describe('D1 challenge store', () => {
  it('round-trips a record, optional fields included', async () => {
    const { store } = rig()
    const r = rec('a', { userId: 'u1', sessionIdHash: 'h1', purpose: 'step-up:x' })
    await store.put(r)
    expect(await store.take('a')).toEqual({ ok: true, record: r })
  })

  it('10 parallel takes give exactly one ok', async () => {
    const { store } = rig()
    await store.put(rec('a'))
    const results = await Promise.all(Array.from({ length: 10 }, () => store.take('a')))
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.filter((r) => !r.ok && r.reason === 'used')).toHaveLength(9)
  })

  it('reports a spent id as used and an unknown id as missing', async () => {
    const { store } = rig()
    await store.put(rec('a'))
    await store.take('a')
    expect(await store.take('a')).toEqual({ ok: false, reason: 'used' })
    expect(await store.take('nope')).toEqual({ ok: false, reason: 'missing' })
  })

  it('reports an expired challenge as expired, and it is spent', async () => {
    const { store, clock } = rig()
    await store.put(rec('a'))
    clock.t = T0 + CHALLENGE_TTL_MS + 1
    expect(await store.take('a')).toEqual({ ok: false, reason: 'expired' })
    clock.t = T0
    expect(await store.take('a')).toEqual({ ok: false, reason: 'used' })
  })

  it('expiry boundary: ok one ms before, expired at the instant', async () => {
    const { store, clock } = rig()
    await store.put(rec('a'))
    await store.put(rec('b'))
    clock.t = T0 + CHALLENGE_TTL_MS - 1
    expect((await store.take('a')).ok).toBe(true)
    clock.t = T0 + CHALLENGE_TTL_MS
    expect(await store.take('b')).toEqual({ ok: false, reason: 'expired' })
  })

  it('a duplicate put throws and keeps the first record', async () => {
    const { store } = rig()
    await store.put(rec('a', { userId: 'first' }))
    await expect(store.put(rec('a', { userId: 'second' }))).rejects.toThrow()
    const taken = await store.take('a')
    expect(taken.ok && taken.record.userId).toBe('first')
  })

  it('refuses a challenge that is not 32 bytes', async () => {
    const { store } = rig()
    await expect(store.put(rec('a', { challenge: Buffer.alloc(16).toString('base64url') }))).rejects.toThrow(/32 bytes/)
  })

  it('refuses an expiry beyond the TTL, or not in the future', async () => {
    const { store } = rig()
    await expect(store.put(rec('a', { expiresAt: T0 + CHALLENGE_TTL_MS + 1 }))).rejects.toThrow(/lifetime/)
    await expect(store.put(rec('b', { expiresAt: T0 }))).rejects.toThrow(/lifetime/)
    await expect(store.put(rec('c', { expiresAt: T0 + CHALLENGE_TTL_MS }))).resolves.toBeUndefined()
  })

  it('take is one UPDATE ... RETURNING statement when the row is live', async () => {
    const { store, d1 } = rig()
    await store.put(rec('a'))
    d1.statements.length = 0
    await store.take('a')
    expect(d1.statements).toHaveLength(1)
    expect(d1.statements[0]).toMatch(/^UPDATE challenges SET used = 1 WHERE id = \? AND used = 0 RETURNING/)
  })
})
