import { describe, expect, it } from 'vitest'
import type { PasskeyRecord } from '@platform/signin-server'
import { sqliteD1 } from '../testing/sqliteD1'
import { createD1CredentialStore } from './credentials'

const make = () => createD1CredentialStore(sqliteD1())
const rec = (over: Partial<PasskeyRecord> = {}): PasskeyRecord => ({
  id: 'c1',
  userId: 'u1',
  rpId: 'stats.example.com',
  publicKey: new Uint8Array([1, 2, 3, 250, 0, 255]),
  signCount: 5,
  transports: ['internal', 'hybrid'],
  backupEligible: true,
  backupState: false,
  uvAtRegistration: true,
  aaguid: 'aa-guid',
  label: 'Phone',
  createdAt: '2026-01-02T03:04:05.000Z',
  status: 'active',
  ...over,
})
const revoked = { at: '2026-02-01T00:00:00.000Z', by: 'u1', reason: 'user' as const }

describe('D1 CredentialStore', () => {
  it('round-trips a record: public key as Uint8Array, transports as JSON', async () => {
    const s = make()
    expect(await s.create(rec())).toBe('created')
    const got = await s.get('c1')
    expect(got).toEqual(rec())
    expect(got?.publicKey).toBeInstanceOf(Uint8Array)
    expect([...(got?.publicKey ?? [])]).toEqual([1, 2, 3, 250, 0, 255])
    expect(await s.get('nope')).toBeNull()
  })

  it('decodes a public_key that D1 returns as a number[] (workerd and miniflare)', async () => {
    const row = { id: 'c1', user_id: 'u1', rp_id: 'stats.example.com', public_key: [1, 2, 3, 250, 0, 255], sign_count: 5, transports: '["internal"]', backup_eligible: 1, backup_state: 0, uv_at_registration: 1, aaguid: null, label: null, created_at: 0, last_used_at: null, status: 'active', revoked_at: null, revoked_by: null, revoked_reason: null }
    const db = { prepare: () => ({ bind: () => ({ first: () => Promise.resolve(row) }) }) } as unknown as Parameters<typeof createD1CredentialStore>[0]
    const got = await createD1CredentialStore(db).get('c1')
    expect(got?.publicKey).toBeInstanceOf(Uint8Array)
    expect([...(got?.publicKey ?? [])]).toEqual([1, 2, 3, 250, 0, 255])
  })

  it('stores public_key as a BLOB and transports as JSON text', async () => {
    const d1 = sqliteD1()
    await createD1CredentialStore(d1).create(rec())
    const row = await d1.prepare('SELECT typeof(public_key) AS t, transports FROM passkeys').first<{ t: string; transports: string }>()
    expect(row).toEqual({ t: 'blob', transports: '["internal","hybrid"]' })
  })

  it('omits optional fields when absent', async () => {
    const s = make()
    const { aaguid: _a, ...bare } = rec({ transports: [] })
    await s.create(bare)
    const got = await s.get('c1')
    expect(got && 'aaguid' in got).toBe(false)
    expect(got && 'lastUsedAt' in got).toBe(false)
    expect(got?.transports).toEqual([])
  })

  it('create reports duplicate and keeps the first record', async () => {
    const s = make()
    await s.create(rec())
    expect(await s.create(rec({ userId: 'u2', label: 'Other' }))).toBe('duplicate')
    expect((await s.get('c1'))?.userId).toBe('u1')
  })

  it('listByUser filters by user and excludes revoked unless asked', async () => {
    const s = make()
    await s.create(rec({ id: 'a' }))
    await s.create(rec({ id: 'b', createdAt: '2026-01-03T00:00:00.000Z' }))
    await s.create(rec({ id: 'c', userId: 'u2' }))
    await s.revoke('b', revoked)
    expect((await s.listByUser('u1')).map((r) => r.id)).toEqual(['a'])
    expect((await s.listByUser('u1', { includeRevoked: true })).map((r) => r.id)).toEqual(['a', 'b'])
    expect(await s.listByUser('nobody')).toEqual([])
  })

  it('update applies the patch when sign_count and status match', async () => {
    const s = make()
    await s.create(rec())
    const ok = await s.update('c1', { signCount: 5, status: 'active' }, { signCount: 6, backupState: true, lastUsedAt: '2026-03-01T00:00:00.000Z', label: 'New' })
    expect(ok).toBe(true)
    expect(await s.get('c1')).toMatchObject({ signCount: 6, backupState: true, lastUsedAt: '2026-03-01T00:00:00.000Z', label: 'New', status: 'active' })
  })

  it('update leaves unpatched fields alone and can set status suspect', async () => {
    const s = make()
    await s.create(rec())
    expect(await s.update('c1', { signCount: 5, status: 'active' }, { status: 'suspect' })).toBe(true)
    expect(await s.get('c1')).toMatchObject({ signCount: 5, label: 'Phone', backupState: false, status: 'suspect' })
  })

  it('update is false on a sign_count or status mismatch, or unknown id', async () => {
    const s = make()
    await s.create(rec())
    expect(await s.update('c1', { signCount: 4, status: 'active' }, { signCount: 9 })).toBe(false)
    expect(await s.update('c1', { signCount: 5, status: 'suspect' }, { signCount: 9 })).toBe(false)
    expect(await s.update('ghost', { signCount: 5, status: 'active' }, { signCount: 9 })).toBe(false)
    expect((await s.get('c1'))?.signCount).toBe(5)
  })

  it('update never touches a revoked credential, and ignores a runtime revoked status', async () => {
    const s = make()
    await s.create(rec())
    expect(await s.update('c1', { signCount: 5, status: 'active' }, { status: 'revoked' } as never)).toBe(true)
    expect((await s.get('c1'))?.status).toBe('active')
    await s.revoke('c1', revoked)
    expect(await s.update('c1', { signCount: 5, status: 'revoked' }, { signCount: 9 })).toBe(false)
    expect((await s.get('c1'))?.signCount).toBe(5)
  })

  it('revoke records who/when/why, and a second revoke is false', async () => {
    const s = make()
    await s.create(rec())
    expect(await s.revoke('c1', revoked)).toBe(true)
    expect(await s.get('c1')).toMatchObject({ status: 'revoked', revoked })
    expect(await s.revoke('c1', { ...revoked, by: 'admin' })).toBe(false)
    expect((await s.get('c1'))?.revoked?.by).toBe('u1')
    expect(await s.revoke('ghost', revoked)).toBe(false)
  })

  it('10 parallel CAS updates from the same sign_count leave exactly one winner', async () => {
    const s = make()
    await s.create(rec())
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => s.update('c1', { signCount: 5, status: 'active' }, { signCount: 6, label: `w${i}` })),
    )
    expect(results.filter(Boolean)).toHaveLength(1)
    expect((await s.get('c1'))?.signCount).toBe(6)
  })
})
