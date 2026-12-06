import { describe, expect, it } from 'vitest'
import { LOCKOUT_MAX_FAILURES, LOCKOUT_MS, createAddressLimiter, createLockout } from '@platform/signin-server'
import { sqliteD1 } from '../testing/sqliteD1'
import { createD1RateLimitStore } from './rateLimits'

const T0 = 5_000_000
function rig() {
  const d1 = sqliteD1()
  const clock = { t: T0, now: () => clock.t }
  return { d1, clock, store: createD1RateLimitStore({ db: d1, clock }) }
}

describe('D1 rate limit store', () => {
  it('10 parallel increments give a count of 10 and one shared reset', async () => {
    const { store } = rig()
    const results = await Promise.all(Array.from({ length: 10 }, () => store.increment('k', 60_000)))
    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(new Set(results.map((r) => r.resetAt))).toEqual(new Set([T0 + 60_000]))
    expect(await store.get('k')).toEqual({ count: 10, resetAt: T0 + 60_000 })
  })

  it('sweep deletes windows that ended over a day ago and keeps newer ones', async () => {
    const { store, clock } = rig()
    const day = 24 * 60 * 60 * 1000
    await store.increment('old', 1000) // ends at T0 + 1000
    await store.increment('live', 3 * day)
    clock.t = T0 + day + 2000 // 'old' ended more than a day ago
    await store.increment('recent', 1000) // ends in the future
    expect(await store.sweep(clock.t)).toBe(1)
    expect(await store.get('live')).not.toBeNull()
    expect(await store.get('recent')).not.toBeNull()
  })

  it('resets the window at the boundary, not before', async () => {
    const { store, clock } = rig()
    await store.increment('k', 1000)
    await store.increment('k', 1000)
    clock.t = T0 + 999
    expect(await store.increment('k', 1000)).toEqual({ count: 3, resetAt: T0 + 1000 })
    clock.t = T0 + 1000
    expect(await store.get('k')).toBeNull()
    expect(await store.increment('k', 1000)).toEqual({ count: 1, resetAt: T0 + 2000 })
  })

  it('keeps keys apart and reset() clears one', async () => {
    const { store } = rig()
    await store.increment('a', 1000)
    await store.increment('b', 1000)
    await store.reset('a')
    expect(await store.get('a')).toBeNull()
    expect((await store.get('b'))?.count).toBe(1)
  })

  it('rejects a bad window', async () => {
    const { store } = rig()
    await expect(store.increment('k', 0)).rejects.toThrow()
    await expect(store.increment('k', Number.NaN)).rejects.toThrow()
  })

  it('increment is one statement', async () => {
    const { store, d1 } = rig()
    await store.increment('k', 1000)
    expect(d1.statements).toHaveLength(1)
  })

  it('runs the platform lockout on top: the 5th failure locks, and the lock expires', async () => {
    const { store, clock } = rig()
    const lockout = createLockout({ store, clock })
    const target = { account: 'u1' }
    for (let i = 0; i < LOCKOUT_MAX_FAILURES; i++) await lockout.recordFailure(target)
    expect((await lockout.check(target)).locked).toBe(true)
    clock.t = T0 + LOCKOUT_MS + 1
    expect((await lockout.check(target)).locked).toBe(false)
  })

  it('runs the platform address limiter on top: it refuses past the limit', async () => {
    const { store, clock } = rig()
    const limiter = createAddressLimiter({ store, clock })
    const verdicts = []
    for (let i = 0; i < 200; i++) verdicts.push(await limiter.hit('verify', '203.0.113.9'))
    expect(verdicts[0]).toEqual({ allowed: true })
    expect(verdicts.some((v) => !v.allowed)).toBe(true)
  })
})
