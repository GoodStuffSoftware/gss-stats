import { describe, expect, it } from 'vitest'
import { sqliteD1 } from '../testing/sqliteD1'
import { createD1UserDirectory } from './users'

const make = () => createD1UserDirectory(sqliteD1())

describe('D1 UserDirectory', () => {
  it('creates with a generated id, lowercases the email, and round-trips', async () => {
    const dir = make()
    const r = await dir.create({ email: 'Ann@Example.com', emailVerified: true, displayName: 'Ann' })
    expect(r.status).toBe('created')
    if (r.status !== 'created') return
    expect(r.user.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(r.user).toMatchObject({ email: 'ann@example.com', emailVerified: true, displayName: 'Ann' })
    expect(await dir.get(r.user.id)).toEqual(r.user)
    expect(await dir.get('nope')).toBeNull()
  })

  it('omits absent email and display name', async () => {
    const r = await make().create({})
    expect(r.status === 'created' && r.user).toMatchObject({ emailVerified: false })
    if (r.status === 'created') expect('email' in r.user).toBe(false)
  })

  it('honours a given id', async () => {
    const dir = make()
    const r = await dir.create({ id: 'fixed-id', email: 'a@example.com' })
    expect(r.status === 'created' && r.user.id).toBe('fixed-id')
  })

  it('id-in-use when the id is taken, and never overwrites', async () => {
    const dir = make()
    await dir.create({ id: 'u1', email: 'a@example.com' })
    expect(await dir.create({ id: 'u1', email: 'b@example.com' })).toEqual({ status: 'id-in-use' })
    expect(await dir.findByEmail('b@example.com')).toBeNull()
    expect((await dir.get('u1'))?.email).toBe('a@example.com')
  })

  it('email-in-use, case-insensitive, and never merges by email', async () => {
    const dir = make()
    await dir.create({ id: 'u1', email: 'a@example.com' })
    expect(await dir.create({ id: 'u2', email: 'A@EXAMPLE.COM' })).toEqual({ status: 'email-in-use' })
    expect(await dir.get('u2')).toBeNull()
    expect((await dir.findByEmail('A@Example.Com'))?.id).toBe('u1')
    expect((await dir.findByEmail('A@EXAMPLE.COM'))?.id).toBe('u1')
  })

  it('finds a non-ASCII email by its lowercased form, as create stores it', async () => {
    const dir = make()
    await dir.create({ id: 'u1', email: 'Émile@example.com' })
    expect((await dir.findByEmail('ÉMILE@example.com'))?.id).toBe('u1')
  })

  it('allows several users without an email', async () => {
    const dir = make()
    expect((await dir.create({})).status).toBe('created')
    expect((await dir.create({})).status).toBe('created')
  })

  it('linkSubject: linked, idempotent, conflict, no-user', async () => {
    const dir = make()
    await dir.create({ id: 'u1' })
    await dir.create({ id: 'u2' })
    expect(await dir.linkSubject('google', 's1', 'u1')).toBe('linked')
    expect(await dir.linkSubject('google', 's1', 'u1')).toBe('already-linked')
    expect(await dir.linkSubject('google', 's1', 'u2')).toBe('conflict')
    expect(await dir.linkSubject('github', 's1', 'u2')).toBe('linked')
    expect(await dir.linkSubject('google', 's9', 'ghost')).toBe('no-user')
    expect((await dir.findBySubject('google', 's1'))?.id).toBe('u1')
    expect(await dir.findBySubject('google', 'zzz')).toBeNull()
  })

  it('unlinkSubject is scoped to the owner', async () => {
    const dir = make()
    await dir.create({ id: 'u1' })
    await dir.create({ id: 'u2' })
    await dir.linkSubject('google', 's1', 'u1')
    expect(await dir.unlinkSubject('google', 's1', 'u2')).toBe(false)
    expect((await dir.findBySubject('google', 's1'))?.id).toBe('u1')
    expect(await dir.unlinkSubject('google', 's1', 'u1')).toBe(true)
    expect(await dir.unlinkSubject('google', 's1', 'u1')).toBe(false)
    expect(await dir.findBySubject('google', 's1')).toBeNull()
  })

  it('concurrent creates with the same id or email leave one winner', async () => {
    const dir = make()
    const byId = await Promise.all(Array.from({ length: 10 }, () => dir.create({ id: 'same' })))
    expect(byId.filter((r) => r.status === 'created')).toHaveLength(1)
    const byEmail = await Promise.all(Array.from({ length: 10 }, (_, i) => dir.create({ email: i % 2 ? 'E@example.com' : 'e@example.com' })))
    expect(byEmail.filter((r) => r.status === 'created')).toHaveLength(1)
    expect(byEmail.filter((r) => r.status === 'email-in-use')).toHaveLength(9)
  })
})
