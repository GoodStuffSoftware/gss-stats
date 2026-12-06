// D1 AuditPort (T8 plan, Decision 3). One row per event; the promise rejects when the write fails, so a
// caller that writes before a session or credential change stops the change. No free text: the event type
// carries only names, ids and the closed reason set. `sweep` is the retention pass (90 days) and also
// drops expired challenges.
import type { AuditPort } from '@platform/signin-server'
import type { D1Like } from '../testing/sqliteD1'

export const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

export interface D1AuditPort extends AuditPort {
  /** Deletes audit rows older than 90 days and challenges expired at `now`; returns the counts. */
  sweep(now: number): Promise<{ audit: number; challenges: number }>
}

export function createD1AuditPort(options: { db: D1Like }): D1AuditPort {
  const { db } = options
  return {
    async record(event) {
      const at = Date.parse(event.at)
      if (!Number.isFinite(at)) throw new Error('audit event "at" must be an ISO 8601 time')
      await db
        .prepare('INSERT INTO audit (name, outcome, actor_id, attempted, method, credential_ref, purpose, reason, request_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(event.name, event.outcome, event.actorId ?? null, event.attempted ?? null, event.method, event.credentialRef ?? null, event.purpose ?? null, event.reason ?? null, event.requestId, at)
        .run()
    },
    async sweep(now) {
      const audit = await db.prepare('DELETE FROM audit WHERE at < ?').bind(now - AUDIT_RETENTION_MS).run()
      const challenges = await db.prepare('DELETE FROM challenges WHERE expires_at <= ?').bind(now).run()
      return { audit: audit.meta.changes, challenges: challenges.meta.changes }
    },
  }
}
