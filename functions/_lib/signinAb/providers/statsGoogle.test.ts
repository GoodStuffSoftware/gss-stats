import { describe, expect, it } from 'vitest'
import { CHALLENGE_TTL_MS, createHmac, Refusal } from '@platform/signin-server'
import type { ChallengeStore, Hmac, ProviderContext, ProviderInput } from '@platform/signin-server'
import { createMemoryChallengeStore } from '@platform/signin-server/testing'
import { defineProviderConformance } from '@platform/signin-server/conformance'
import type { ConformanceRig, IssueOptions } from '@platform/signin-server/conformance'
import { createSessionCookie, readAuthConfig, safeNext } from '../../auth'
import type { AuthEnv } from '../../auth'
import { createStatsGoogleProvider, sealStatsGoogleToken, STATS_GOOGLE_ISSUER } from './statsGoogle'
import type { LegacyIdentity } from './statsGoogle'

const HOST = 'https://stats.goodstuff.software'
const T0 = Date.UTC(2026, 11, 6, 12, 0, 0)
const OWNER = 'owner@example.com'
const SESSION_SECRET = 's'.repeat(40)
const CLIENT_SECRET = 'google-client-secret-value'
const ENV: AuthEnv = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: CLIENT_SECRET, SESSION_SECRET, ALLOWED_EMAILS: OWNER }
const BINDING = 'b'.repeat(32)

function clockAt() {
  let now = T0
  return { now: () => now, advance: (ms: number) => void (now += ms) }
}

async function sessionRequest(url: string, env: AuthEnv, identity: LegacyIdentity | null): Promise<Request> {
  const parsed = readAuthConfig(env)
  if (!parsed.ok || identity === null) return new Request(url)
  const setCookie = await createSessionCookie(new URL(url), parsed.config, identity, T0)
  return new Request(url, { headers: { Cookie: setCookie.split(';')[0]! } })
}

async function world(env: AuthEnv = ENV, identity: LegacyIdentity | null = { email: OWNER, sub: 'g-123' }, url = `${HOST}/auth/v2/stats-google/start`) {
  const clock = clockAt()
  const hmac = await createHmac({ secret: new TextEncoder().encode('h'.repeat(40)), namespace: 'gss-stats-signin-ab' })
  const challenges = createMemoryChallengeStore({ clock })
  const request = await sessionRequest(url, env, identity)
  const context: ProviderContext = { clock, challenges, hmac, binding: BINDING }
  const provider = createStatsGoogleProvider({ request, env })
  return { clock, hmac, challenges, context, provider, request }
}

function callback(response: Response): ProviderInput {
  return { kind: 'redirect', query: new URL(response.headers.get('location')!).searchParams }
}

describe('stats-google bridge', () => {
  it('start with a legacy session files an attempt and redirects to its own callback, with no identity in the URL', async () => {
    const w = await world()
    const response = await w.provider.start!(w.context)
    expect(response.status).toBe(302)
    expect(response.headers.has('set-cookie')).toBe(false)
    const location = response.headers.get('location')!
    expect(location.startsWith(`${HOST}/auth/v2/stats-google/callback?`)).toBe(true)
    for (const secret of [OWNER, encodeURIComponent(OWNER), 'g-123', 'owner']) expect(location).not.toContain(secret)
    // The claims inside the token carry no identity either.
    const code = new URL(location).searchParams.get('code')!
    const body = atob(code.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))
    expect(body).not.toContain('g-123')
    expect(body).not.toContain('example.com')
    const identity = await w.provider.finish(callback(response), w.context)
    expect(identity).toEqual({ provider: 'google', subject: 'g-123', email: OWNER, emailVerified: true })
  })

  it('start without a legacy session redirects to the legacy login, returning to the page that restarts the bridge', async () => {
    const w = await world(ENV, null)
    const response = await w.provider.start!(w.context)
    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location')!)
    expect(location.origin).toBe(HOST)
    expect(location.pathname).toBe('/auth/google/login')
    expect(location.searchParams.get('next')).toBe('/signin-ab?continue=stats-google')
    // The legacy safeNext keeps that return path, and would refuse an /auth/* one.
    expect(safeNext(location.searchParams.get('next'))).toBe('/signin-ab?continue=stats-google')
    expect(safeNext('/auth/v2/stats-google/callback')).toBe('/')
    // Nothing was filed: no attempt exists to be replayed later.
    expect(await w.challenges.take('sg.nothing')).toMatchObject({ ok: false })
  })

  it('refuses a replay of the callback', async () => {
    const w = await world()
    const input = callback(await w.provider.start!(w.context))
    await w.provider.finish(input, w.context)
    await expect(w.provider.finish(input, w.context)).rejects.toMatchObject({ name: 'Refusal', why: 'replay' })
  })

  it('refuses an attempt older than 5 minutes', async () => {
    const w = await world()
    const input = callback(await w.provider.start!(w.context))
    w.clock.advance(CHALLENGE_TTL_MS + 1000)
    await expect(w.provider.finish(input, w.context)).rejects.toMatchObject({ why: 'expired' })
  })

  it('refuses a token whose own expiry has passed even when the attempt is still held', async () => {
    const w = await world()
    const input = callback(await w.provider.start!(w.context))
    const code = await reseal(w.hmac, input.query.get('code')!, { exp: Math.floor(T0 / 1000) - 3600 })
    const query = new URLSearchParams(input.query)
    query.set('code', code)
    await expect(w.provider.finish({ kind: 'redirect', query }, w.context)).rejects.toMatchObject({ why: 'expired' })
  })

  it('refuses a tampered token, a tampered state, and a token from another attempt', async () => {
    const w = await world()
    const input = callback(await w.provider.start!(w.context))
    const code = input.query.get('code')!
    const [v, claims, mac] = code.split('.') as [string, string, string]
    const other = await sealStatsGoogleToken(w.hmac, { iss: STATS_GOOGLE_ISSUER })
    const flipped = `${v}.${claims}.${mac.slice(0, -2)}${mac.endsWith('AA') ? 'BB' : 'AA'}`
    for (const bad of [flipped, `${v}.${claims}x.${mac}`, other.slice(0, other.lastIndexOf('.')), 'garbage']) {
      const w2 = await world()
      const fresh = callback(await w2.provider.start!(w2.context))
      const query = new URLSearchParams(fresh.query)
      query.set('code', bad)
      await expect(w2.provider.finish({ kind: 'redirect', query }, w2.context)).rejects.toBeInstanceOf(Refusal)
    }
    const state = input.query.get('state')!
    const query = new URLSearchParams(input.query)
    query.set('state', `${state.slice(0, -2)}${state.endsWith('AA') ? 'BB' : 'AA'}`)
    await expect(w.provider.finish({ kind: 'redirect', query }, w.context)).rejects.toMatchObject({ why: 'nonce' })
    // The genuine callback is untouched by the failed forgeries.
    await expect(w.provider.finish(input, w.context)).resolves.toMatchObject({ subject: 'g-123' })
  })

  it('re-checks the legacy session at finish: a session that is gone or no longer allowed ends the bridge', async () => {
    const w = await world()
    const input = callback(await w.provider.start!(w.context))
    const signedOut = createStatsGoogleProvider({ request: new Request(`${HOST}/auth/v2/stats-google/callback`), env: ENV })
    await expect(signedOut.finish(input, w.context)).rejects.toMatchObject({ why: 'no-session' })
    // Same cookie, but the owner was removed from ALLOWED_EMAILS since start.
    const removed = createStatsGoogleProvider({ request: w.request, env: { ...ENV, ALLOWED_EMAILS: 'someone.else@example.com' } })
    const again = await world()
    const input2 = callback(await again.provider.start!(again.context))
    await expect(removed.finish(input2, again.context)).rejects.toMatchObject({ why: 'no-session' })
  })

  it('fails closed (Unavailable) when the legacy session cannot be read', async () => {
    const w = await world()
    const input = callback(await w.provider.start!(w.context))
    const broken = createStatsGoogleProvider({ request: w.request, env: ENV, legacySession: () => Promise.reject(new Error('kv down')) })
    await expect(broken.finish(input, w.context)).rejects.toMatchObject({ name: 'Unavailable' })
  })

  describe('AUTH_DEV_BYPASS', () => {
    const DEV: AuthEnv = { ...ENV, AUTH_DEV_BYPASS: '1', AUTH_DEV_EMAIL: OWNER }

    it('counts as a legacy session on a loopback host', async () => {
      const w = await world(DEV, null, 'http://localhost:8788/auth/v2/stats-google/start')
      const response = await w.provider.start!(w.context)
      expect(new URL(response.headers.get('location')!).pathname).toBe('/auth/v2/stats-google/callback')
      expect(await w.provider.finish(callback(response), w.context)).toEqual({ provider: 'google', subject: 'dev-bypass', email: OWNER, emailVerified: true })
    })

    it('never counts on a deployed host', async () => {
      const w = await world(DEV, null, `${HOST}/auth/v2/stats-google/start`)
      const response = await w.provider.start!(w.context)
      expect(new URL(response.headers.get('location')!).pathname).toBe('/auth/google/login')
    })

    it('needs the flag to be exactly "1"', async () => {
      const w = await world({ ...DEV, AUTH_DEV_BYPASS: 'true' }, null, 'http://localhost:8788/auth/v2/stats-google/start')
      const response = await w.provider.start!(w.context)
      expect(new URL(response.headers.get('location')!).pathname).toBe('/auth/google/login')
    })

    it('does not let a callback finish on a deployed host even with a state issued on loopback', async () => {
      const local = await world(DEV, null, 'http://localhost:8788/auth/v2/stats-google/start')
      const input = callback(await local.provider.start!(local.context))
      const deployed = createStatsGoogleProvider({ request: new Request(`${HOST}/auth/v2/stats-google/callback`), env: DEV })
      await expect(deployed.finish(input, local.context)).rejects.toMatchObject({ why: 'no-session' })
    })
  })

  it('is Unavailable, naming only the variable, when the legacy auth config is bad', async () => {
    const { SESSION_SECRET: _omit, ...rest } = ENV
    const w = await world()
    const provider = createStatsGoogleProvider({ request: new Request(`${HOST}/x`), env: rest })
    const error = await provider.start!(w.context).catch((e: unknown) => e)
    expect(error).toMatchObject({ name: 'Unavailable', variable: 'SESSION_SECRET' })
    expect(String((error as Error).message)).not.toContain(CLIENT_SECRET)
  })
})

async function reseal(hmac: Hmac, code: string, patch: Record<string, unknown>, omit: readonly string[] = []): Promise<string> {
  const json = atob(code.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))
  const claims = { ...(JSON.parse(json) as Record<string, unknown>), ...patch }
  for (const key of omit) delete claims[key]
  return sealStatsGoogleToken(hmac, claims)
}

// The shared provider conformance suite. The bridge's identity comes from the live legacy session, so the rig maps the
// suite's identity faults (email, subject) onto that session and its token faults onto the signed token.
async function conformanceRig(): Promise<ConformanceRig> {
  const clock = clockAt()
  const hmac = await createHmac({ secret: new TextEncoder().encode('h'.repeat(40)), namespace: 'gss-stats-signin-ab' })
  const wrong = await createHmac({ secret: new TextEncoder().encode('x'.repeat(40)), namespace: 'gss-stats-signin-ab' })
  const challenges: ChallengeStore = createMemoryChallengeStore({ clock })
  const live: { email: string; sub: string; broken: boolean } = { email: OWNER, sub: 'g-123', broken: false }
  const request = new Request(`${HOST}/auth/v2/stats-google/start`)
  const legacySession = async (): Promise<LegacyIdentity | null> => {
    if (live.broken) throw new Error('unreachable')
    return { email: live.email, sub: live.sub }
  }
  const context: ProviderContext = { clock, challenges, hmac, binding: BINDING }
  // The route id is `stats-google`; the suite compares the identity's provider (`google`, the link key) with the id.
  const provider = { ...createStatsGoogleProvider({ request, env: ENV, legacySession }), id: 'google' }
  return {
    provider,
    context,
    clock,
    async attempt(issue: IssueOptions = {}) {
      const claims = { ...issue.claims }
      if (typeof claims.email === 'string') live.email = claims.email
      delete claims.email
      if (issue.omit?.includes('sub')) live.sub = ''
      const response = await provider.start!(context)
      const query = new URL(response.headers.get('location')!).searchParams
      let code = await reseal(hmac, query.get('code')!, claims, (issue.omit ?? []).filter((k) => k !== 'sub'))
      if (issue.signWithUnknownKey || issue.forge) code = await reseal(wrong, code, {})
      query.set('code', code)
      return { kind: 'redirect' as const, query }
    },
    breakKeys: () => void (live.broken = true),
    unconfigured() {
      const { SESSION_SECRET: _omit, ...env } = ENV
      return { provider: createStatsGoogleProvider({ request, env, legacySession }), variable: 'SESSION_SECRET', secrets: [SESSION_SECRET, CLIENT_SECRET] }
    },
  }
}

defineProviderConformance('stats-google', conformanceRig)

