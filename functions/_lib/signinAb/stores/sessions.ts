// D1 adapter for the platform SessionPort. Semantics follow the in-memory reference adapter:
// only the SHA-256 of the session id is stored, `get` never slides the idle window, `touch` is a
// single UPDATE ... WHERE live ... RETURNING, and a session ends on idle, absolute expiry or revoke.

import { hashId, randomToken } from '@platform/signin-server'
import type { Clock, CreateSession, SessionPort, SessionRecord, StepUpRecord } from '@platform/signin-server'
import type { D1Like } from '../testing/sqliteD1'

export interface D1SessionPort extends SessionPort {
  /** Deletes sessions that expired or were revoked more than a day ago. Returns the count. */
  sweep(now?: number): Promise<number>
}

interface SessionRow {
  id_hash: string
  user_id: string
  created_at: number
  last_seen_at: number
  last_activity_at: number
  idle_ms: number
  expires_at: number
  amr: string
  enroll_only: number
  enroll_reason: string | null
  step_up: string | null
}

const DAY_MS = 86_400_000
/** A session is live when it is not revoked, inside the absolute limit and inside the idle window. */
const LIVE = 'revoked_at IS NULL AND ? < expires_at AND ? < last_seen_at + idle_ms'

function toRecord(row: SessionRow): SessionRecord {
  return {
    idHash: row.id_hash,
    userId: row.user_id,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    lastActivityAt: row.last_activity_at,
    idleMs: row.idle_ms,
    expiresAt: row.expires_at,
    amr: JSON.parse(row.amr) as string[],
    enrollOnly: row.enroll_only === 1,
    ...(row.enroll_only === 1 && row.enroll_reason ? { enrollReason: row.enroll_reason as 'recovery' | 'admin-reset' } : {}),
    ...(row.step_up ? { stepUp: JSON.parse(row.step_up) as StepUpRecord } : {}),
  }
}

export function createD1SessionPort(options: { db: D1Like; clock: Clock }): D1SessionPort {
  const { db, clock } = options

  return {
    async create(input: CreateSession) {
      for (const [name, value] of [['idleMinutes', input.idleMinutes], ['maxHours', input.maxHours]] as const) {
        if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive finite number`)
      }
      const id = randomToken(32)
      const idHash = await hashId(id)
      const now = clock.now()
      const enrollOnly = input.enrollOnly === true
      const record: SessionRecord = {
        idHash,
        userId: input.userId,
        createdAt: now,
        lastSeenAt: now,
        lastActivityAt: now,
        idleMs: input.idleMinutes * 60_000,
        expiresAt: now + input.maxHours * 3_600_000,
        amr: [...(input.amr ?? [])],
        enrollOnly,
        ...(enrollOnly && input.enrollReason !== undefined ? { enrollReason: input.enrollReason } : {}),
      }
      await db
        .prepare(
          `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, last_activity_at, idle_ms, expires_at, amr, enroll_only, enroll_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(idHash, record.userId, now, now, now, record.idleMs, record.expiresAt, JSON.stringify(record.amr), enrollOnly ? 1 : 0, record.enrollReason ?? null)
        .run()
      return { id, record }
    },

    async get(id) {
      const now = clock.now()
      const row = await db
        .prepare(`SELECT * FROM sessions WHERE id_hash = ? AND ${LIVE}`)
        .bind(await hashId(id), now, now)
        .first<SessionRow>()
      return row ? toRecord(row) : null
    },

    async touch(id) {
      const now = clock.now()
      const res = await db
        .prepare(`UPDATE sessions SET last_seen_at = ?, last_activity_at = ? WHERE id_hash = ? AND ${LIVE} RETURNING *`)
        .bind(now, now, await hashId(id), now, now)
        .all<SessionRow>()
      return res.results[0] ? toRecord(res.results[0]) : null
    },

    async recordStepUp(id, step) {
      const now = clock.now()
      const stepUp: StepUpRecord = { at: now, purpose: step.purpose, method: step.method }
      const res = await db
        .prepare(`UPDATE sessions SET step_up = ? WHERE id_hash = ? AND ${LIVE} RETURNING id_hash`)
        .bind(JSON.stringify(stepUp), await hashId(id), now, now)
        .all()
      return res.results.length > 0
    },

    async freshWithin(id, purpose, minutes) {
      const stepUp = (await this.get(id))?.stepUp
      return stepUp !== undefined && stepUp.purpose === purpose && clock.now() - stepUp.at <= minutes * 60_000
    },

    async revoke(id) {
      const now = clock.now()
      const res = await db
        .prepare(`UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND ${LIVE} RETURNING id_hash`)
        .bind(now, await hashId(id), now, now)
        .all()
      return res.results.length > 0
    },

    async revokeAllForUser(userId) {
      const now = clock.now()
      const res = await db
        .prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND ${LIVE} RETURNING id_hash`)
        .bind(now, userId, now, now)
        .all()
      return res.results.length
    },

    async sweep(now = clock.now()) {
      const cutoff = now - DAY_MS
      const res = await db
        .prepare(
          `DELETE FROM sessions
           WHERE (revoked_at IS NOT NULL AND revoked_at < ?)
              OR expires_at < ?
              OR last_seen_at + idle_ms < ?
           RETURNING id_hash`,
        )
        .bind(cutoff, cutoff, cutoff)
        .all()
      return res.results.length
    },
  }
}
