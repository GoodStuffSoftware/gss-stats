// D1 RateLimitStore (T8 plan, Decision 3). `increment` is one upsert with the window reset in a CASE, so
// concurrent increments never lose a count. createLockout and createAddressLimiter run on top unchanged.
import type { Clock, RateLimitStore } from '@platform/signin-server'
import type { D1Like } from '../testing/sqliteD1'

const SWEEP_GRACE_MS = 24 * 60 * 60 * 1000

export interface D1RateLimitStore extends RateLimitStore {
  /** Retention: delete windows that ended more than a day ago (rate and lockout rows carry an unsalted hash of an address or subject). Returns the rows removed. */
  sweep(now: number): Promise<number>
}

export function createD1RateLimitStore(options: { db: D1Like; clock: Clock }): D1RateLimitStore {
  const { db, clock } = options
  return {
    async increment(key, windowMs) {
      if (!Number.isFinite(windowMs) || windowMs <= 0) throw new Error('windowMs must be a positive finite number')
      const now = clock.now()
      const row = await db
        .prepare(
          `INSERT INTO rate_windows (key, count, reset_at) VALUES (?, 1, ?)
           ON CONFLICT(key) DO UPDATE SET
             count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
             reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END
           RETURNING count, reset_at`,
        )
        .bind(key, now + windowMs, now, now, now + windowMs)
        .first<{ count: number; reset_at: number }>()
      if (!row) throw new Error('rate window upsert returned no row')
      return { count: row.count, resetAt: row.reset_at }
    },
    async get(key) {
      const row = await db.prepare('SELECT count, reset_at FROM rate_windows WHERE key = ? AND reset_at > ?').bind(key, clock.now()).first<{ count: number; reset_at: number }>()
      return row ? { count: row.count, resetAt: row.reset_at } : null
    },
    async reset(key) {
      await db.prepare('DELETE FROM rate_windows WHERE key = ?').bind(key).run()
    },
    async sweep(now) {
      const r = await db.prepare('DELETE FROM rate_windows WHERE reset_at < ?').bind(now - SWEEP_GRACE_MS).run()
      return r.meta.changes
    },
  }
}
