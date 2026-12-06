import { describe, expect, it } from 'vitest'
import { hashId } from '@platform/signin-server'
import { sqliteD1 } from '../testing/sqliteD1'
import { createD1SessionPort } from './sessions'

const MIN = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000

function rig() {
  const d1 = sqliteD1()
  let now = 1_000_000_000_000
  const clock = { now: () => now }
  const port = createD1SessionPort({ db: d1, clock })
  return { d1, port, advance: (ms: number) => (now += ms), at: () => now }
}
const open = (r: ReturnType<typeof rig>, extra: object = {}) =>
  r.port.create({ userId: 'u1', idleMinutes: 15, maxHours: 8, amr: ['pwd'], ...extra })

describe('D1 SessionPort', () => {
  it('stores only the hash, never the raw id', async () => {
    const r = rig()
    const { id, record } = await open(r)
    expect(record.idHash).toBe(await hashId(id))
    const rows = r.d1.db.prepare('SELECT * FROM sessions').all() as Record<string, unknown>[]
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(id)
    expect(rows[0]!.id_hash).toBe(record.idHash)
    expect(await r.port.get(id)).toEqual(record)
  })

  it('get never slides the idle window; touch does and sets lastActivityAt', async () => {
    const r = rig()
    const { id, record } = await open(r)
    r.advance(10 * MIN)
    const got = await r.port.get(id)
    expect(got?.lastSeenAt).toBe(record.createdAt)
    expect(got?.lastActivityAt).toBe(record.createdAt)
    r.advance(6 * MIN) // 16 min since creation: get must not have rescued it
    expect(await r.port.get(id)).toBeNull()

    const r2 = rig()
    const s = await open(r2)
    r2.advance(10 * MIN)
    const touched = await r2.port.touch(s.id)
    expect(touched?.lastSeenAt).toBe(r2.at())
    expect(touched?.lastActivityAt).toBe(r2.at())
    r2.advance(10 * MIN)
    expect((await r2.port.get(s.id))?.lastActivityAt).toBe(r2.at() - 10 * MIN)
  })

  it('expires on idle and on the absolute limit, and touch cannot revive either', async () => {
    const r = rig()
    const { id } = await open(r)
    r.advance(15 * MIN)
    expect(await r.port.get(id)).toBeNull()
    expect(await r.port.touch(id)).toBeNull()

    const r2 = rig()
    const s = await open(r2)
    for (let i = 0; i < 47; i++) {
      r2.advance(10 * MIN)
      expect(await r2.port.touch(s.id)).not.toBeNull()
    }
    r2.advance(10 * MIN - 1) // 8h - 1ms: still inside the absolute limit
    expect(await r2.port.touch(s.id)).not.toBeNull()
    r2.advance(1)
    expect(await r2.port.get(s.id)).toBeNull()
    expect(await r2.port.touch(s.id)).toBeNull()
  })

  it('touch is one UPDATE ... RETURNING statement', async () => {
    const r = rig()
    const { id } = await open(r)
    r.d1.statements.length = 0
    await r.port.touch(id)
    expect(r.d1.statements).toHaveLength(1)
    expect(r.d1.statements[0]).toMatch(/UPDATE sessions[\s\S]*RETURNING/)
  })

  it('persists enrollOnly and enrollReason', async () => {
    const r = rig()
    const a = await open(r, { enrollOnly: true, enrollReason: 'admin-reset' })
    expect((await r.port.get(a.id))?.enrollReason).toBe('admin-reset')
    expect((await r.port.touch(a.id))?.enrollReason).toBe('admin-reset')
    const b = await open(r, { enrollOnly: true })
    const gotB = await r.port.get(b.id)
    expect(gotB?.enrollOnly).toBe(true)
    expect(gotB?.enrollReason).toBeUndefined()
    const c = await open(r)
    const gotC = await r.port.get(c.id)
    expect(gotC?.enrollOnly).toBe(false)
    expect(gotC && 'enrollReason' in gotC).toBe(false)
    expect(gotC?.amr).toEqual(['pwd'])
  })

  it('step-up: freshWithin honours purpose and window, and needs a live session', async () => {
    const r = rig()
    const { id } = await open(r)
    expect(await r.port.freshWithin(id, 'delete', 5)).toBe(false)
    expect(await r.port.recordStepUp(id, { purpose: 'delete', method: 'passkey' })).toBe(true)
    expect(await r.port.freshWithin(id, 'delete', 5)).toBe(true)
    expect(await r.port.freshWithin(id, 'other', 5)).toBe(false)
    r.advance(5 * MIN)
    await r.port.touch(id)
    expect(await r.port.freshWithin(id, 'delete', 5)).toBe(true)
    r.advance(1)
    expect(await r.port.freshWithin(id, 'delete', 5)).toBe(false)
    expect((await r.port.get(id))?.stepUp).toMatchObject({ purpose: 'delete', method: 'passkey' })
    expect(await r.port.recordStepUp('nope', { purpose: 'x', method: 'y' })).toBe(false)
    await r.port.revoke(id)
    expect(await r.port.recordStepUp(id, { purpose: 'x', method: 'y' })).toBe(false)
    expect(await r.port.freshWithin(id, 'delete', 5)).toBe(false)
  })

  it('revoke ends a live session once', async () => {
    const r = rig()
    const { id } = await open(r)
    expect(await r.port.revoke(id)).toBe(true)
    expect(await r.port.get(id)).toBeNull()
    expect(await r.port.touch(id)).toBeNull()
    expect(await r.port.revoke(id)).toBe(false)
    expect(await r.port.revoke('unknown')).toBe(false)
  })

  it('revokeAllForUser ends only that user\'s live sessions and counts them', async () => {
    const r = rig()
    const a = await open(r)
    const b = await open(r)
    const other = await r.port.create({ userId: 'u2', idleMinutes: 15, maxHours: 8 })
    const dead = await open(r)
    await r.port.revoke(dead.id)
    expect(await r.port.revokeAllForUser('u1')).toBe(2)
    expect(await r.port.get(a.id)).toBeNull()
    expect(await r.port.get(b.id)).toBeNull()
    expect(await r.port.get(other.id)).not.toBeNull()
    expect(await r.port.revokeAllForUser('u1')).toBe(0)
  })

  it('revokeAllForUser does not count idle-expired sessions', async () => {
    const r = rig()
    await open(r)
    r.advance(20 * MIN)
    expect(await r.port.revokeAllForUser('u1')).toBe(0)
  })

  it('create throws on non-positive or non-finite minutes and hours', async () => {
    const r = rig()
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(r.port.create({ userId: 'u1', idleMinutes: bad, maxHours: 8 })).rejects.toThrow(/idleMinutes/)
      await expect(r.port.create({ userId: 'u1', idleMinutes: 15, maxHours: bad })).rejects.toThrow(/maxHours/)
    }
    expect(r.d1.db.prepare('SELECT count(*) AS n FROM sessions').get()).toEqual({ n: 0 })
  })

  it('unknown ids read as null', async () => {
    const r = rig()
    expect(await r.port.get('nope')).toBeNull()
    expect(await r.port.touch('nope')).toBeNull()
  })

  it('sweep deletes expired and revoked sessions older than a day, keeps the rest', async () => {
    const r = rig()
    const idle = await open(r) // idle-expires after 15 min
    const revoked = await open(r)
    await r.port.revoke(revoked.id)
    const live = await r.port.create({ userId: 'u1', idleMinutes: 60 * 72, maxHours: 24 * 7 })
    r.advance(12 * HOUR)
    // idle and revoked are less than a day past their end: kept
    expect(await r.port.sweep()).toBe(0)
    r.advance(DAY)
    expect(await r.port.sweep()).toBe(2)
    expect(await r.port.get(live.id)).not.toBeNull()
    expect(r.d1.db.prepare('SELECT count(*) AS n FROM sessions').get()).toEqual({ n: 1 })
    expect(idle.id).not.toBe(revoked.id)
  })

  it('sweep removes absolute-expired sessions after a day', async () => {
    const r = rig()
    const { id } = await r.port.create({ userId: 'u1', idleMinutes: 60 * 72, maxHours: 8 })
    r.advance(8 * HOUR + DAY - 1)
    expect(await r.port.sweep()).toBe(0)
    r.advance(2)
    expect(await r.port.get(id)).toBeNull()
    expect(await r.port.sweep()).toBe(1)
  })
})
