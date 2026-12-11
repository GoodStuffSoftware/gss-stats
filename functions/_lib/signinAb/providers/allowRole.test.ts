import { describe, expect, it } from 'vitest'
import { createHmac } from '@platform/signin-server'
import type { ProviderContext, SignInProvider, VerifiedIdentity } from '@platform/signin-server'
import { createMemoryChallengeStore, createMemoryUserDirectory } from '@platform/signin-server/testing'
import type { AuthConfig } from '../../auth'
import { allowRole } from './allowRole'

const config: AuthConfig = { clientId: 'c', clientSecret: 's', sessionSecret: 'x'.repeat(40), allowedEmails: ['owner@example.com'], ttlSeconds: 3600 }
const input = { kind: 'redirect' as const, query: new URLSearchParams() }

async function ctx(): Promise<ProviderContext> {
  const clock = { now: () => 1_000_000 }
  return { clock, challenges: createMemoryChallengeStore({ clock }), hmac: await createHmac({ secret: new TextEncoder().encode('h'.repeat(40)), namespace: 'n' }), binding: 'b'.repeat(32) }
}

function inner(identity: VerifiedIdentity): SignInProvider {
  return { id: 'stats-google', kind: 'redirect', finish: async () => identity }
}

const google = (email: string | undefined, sub = 'g-1'): VerifiedIdentity => ({ provider: 'google', subject: sub, ...(email === undefined ? {} : { email }), emailVerified: true })

describe('allowRole', () => {
  it('refuses an email with no role as unknown-user and creates no user', async () => {
    const users = createMemoryUserDirectory()
    const provider = allowRole(inner(google('stranger@example.com')), { config, users })
    await expect(provider.finish(input, await ctx())).rejects.toMatchObject({ name: 'Refusal', why: 'unknown-user', attempted: 'google:g-1' })
    expect(await users.findByEmail('stranger@example.com')).toBeNull()
  })

  it('creates and links a user on first use, then finds it by subject', async () => {
    const users = createMemoryUserDirectory()
    const provider = allowRole(inner(google('Owner@Example.com')), { config, users })
    await provider.finish(input, await ctx())
    const first = await users.findBySubject('google', 'g-1')
    expect(first?.email).toBe('owner@example.com')
    await provider.finish(input, await ctx())
    expect((await users.findBySubject('google', 'g-1'))?.id).toBe(first?.id)
  })

  it('links an existing user found by email instead of creating a second one', async () => {
    const users = createMemoryUserDirectory()
    const created = await users.create({ email: 'owner@example.com', emailVerified: true })
    const provider = allowRole(inner(google('owner@example.com')), { config, users })
    await provider.finish(input, await ctx())
    expect((await users.findBySubject('google', 'g-1'))?.id).toBe(created.status === 'created' ? created.user.id : '')
  })

  it('admits a viewer key in KV, and refuses once the key is gone', async () => {
    const users = createMemoryUserDirectory()
    const kv = new Map([['auth:viewer:viewer@example.com', 'viewer']])
    const viewers = { get: async (k: string) => kv.get(k) ?? null }
    const provider = allowRole(inner(google('viewer@example.com', 'g-2')), { config, viewers, users })
    await expect(provider.finish(input, await ctx())).resolves.toMatchObject({ subject: 'g-2' })
    kv.clear()
    await expect(provider.finish(input, await ctx())).rejects.toMatchObject({ why: 'unknown-user' })
  })

  it('refuses an identity with no email or an unverified one', async () => {
    const users = createMemoryUserDirectory()
    await expect(allowRole(inner(google(undefined)), { config, users }).finish(input, await ctx())).rejects.toMatchObject({ why: 'unknown-user' })
    const unverified = { ...google('owner@example.com'), emailVerified: false }
    await expect(allowRole(inner(unverified), { config, users }).finish(input, await ctx())).rejects.toMatchObject({ why: 'unknown-user' })
  })

  it('counts the dev bypass email as an owner only when one is passed', async () => {
    const users = createMemoryUserDirectory()
    const id = google('dev@localhost', 'dev-bypass')
    await expect(allowRole(inner(id), { config, users, devBypass: 'dev@localhost' }).finish(input, await ctx())).resolves.toMatchObject({ subject: 'dev-bypass' })
    await expect(allowRole(inner(id), { config, users, devBypass: null }).finish(input, await ctx())).rejects.toMatchObject({ why: 'unknown-user' })
  })

  it('keeps the inner provider id and start', async () => {
    const provider = allowRole({ ...inner(google('owner@example.com')), start: async () => new Response(null, { status: 302 }) }, { config, users: createMemoryUserDirectory() })
    expect(provider.id).toBe('stats-google')
    expect((await provider.start!(await ctx())).status).toBe(302)
  })
})
