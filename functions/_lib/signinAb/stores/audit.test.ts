import { describe, expect, it } from 'vitest'
import type { SignInAuditEvent } from '@platform/signin-server'
import { sqliteD1 } from '../testing/sqliteD1'
import type { D1Like } from '../testing/sqliteD1'
import { AUDIT_RETENTION_MS, createD1AuditPort } from './audit'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-06T12:00:00Z')
const event = (over: Partial<SignInAuditEvent> = {}): SignInAuditEvent => ({
  name: 'signin.factor',
  outcome: 'denied',
  attempted: 'someone',
  method: 'passkey',
  reason: 'signature',
  requestId: 'req-1',
  at: new Date(NOW).toISOString(),
  ...over,
})

describe('D1 audit port', () => {
  it('writes one row per event with the fields mapped', async () => {
    const d1 = sqliteD1()
    const audit = createD1AuditPort({ db: d1 })
    await audit.record(event({ actorId: 'u1', credentialRef: 'ref', purpose: 'step-up' }))
    await audit.record(event({ requestId: 'req-2' }))
    const rows = d1.db.prepare('SELECT * FROM audit ORDER BY id').all()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ name: 'signin.factor', outcome: 'denied', actor_id: 'u1', attempted: 'someone', method: 'passkey', credential_ref: 'ref', purpose: 'step-up', reason: 'signature', request_id: 'req-1', at: NOW })
    expect(rows[1]).toMatchObject({ actor_id: null, credential_ref: null, purpose: null, request_id: 'req-2' })
  })

  it('rejects when the write fails, and when the time is not ISO', async () => {
    const failing: D1Like = {
      prepare: () => {
        throw new Error('D1 down')
      },
    }
    await expect(createD1AuditPort({ db: failing }).record(event())).rejects.toThrow('D1 down')
    const d1 = sqliteD1()
    d1.db.exec('DROP TABLE audit')
    await expect(createD1AuditPort({ db: d1 }).record(event())).rejects.toThrow()
    await expect(createD1AuditPort({ db: sqliteD1() }).record(event({ at: 'yesterday' }))).rejects.toThrow(/ISO/)
  })

  it('sweep drops audit rows older than 90 days (boundary kept) and expired challenges', async () => {
    const d1 = sqliteD1()
    const audit = createD1AuditPort({ db: d1 })
    await audit.record(event({ requestId: 'old', at: new Date(NOW - AUDIT_RETENTION_MS - 1).toISOString() }))
    await audit.record(event({ requestId: 'edge', at: new Date(NOW - AUDIT_RETENTION_MS).toISOString() }))
    await audit.record(event({ requestId: 'new', at: new Date(NOW - DAY).toISOString() }))
    const ins = d1.db.prepare('INSERT INTO challenges (id, challenge, purpose, expires_at, used) VALUES (?, ?, ?, ?, ?)')
    ins.run('dead', 'c', 'sign-in', NOW, 0)
    ins.run('spent-dead', 'c', 'sign-in', NOW - 1, 1)
    ins.run('live', 'c', 'sign-in', NOW + 1, 0)
    expect(await audit.sweep(NOW)).toEqual({ audit: 1, challenges: 2 })
    expect(d1.db.prepare('SELECT request_id FROM audit ORDER BY id').all().map((r) => (r as { request_id: string }).request_id)).toEqual(['edge', 'new'])
    expect(d1.db.prepare('SELECT id FROM challenges').all().map((r) => (r as { id: string }).id)).toEqual(['live'])
  })
})
