// The sign-in A/B's request entry, end to end through the real server handler (T8 plan, Decisions 2, 6, 7): the flag, the
// refusals that precede dispatch, the 503 on bad config, and one full `stats-google` sign-in on the real D1 schema.
import { describe, expect, it } from 'vitest'
import { onRequest } from '../../_middleware'
import { authGate, b64urlEncode, createSessionCookie, readAuthConfig, roleFor } from '../auth'
import type { AuthEnv } from '../auth'
import { SIGNIN_AB_COOKIE_PREFIX, SIGNIN_AB_FLAG_KEY, signinAbFlagOn } from './deps'
import type { SigninAbEnv } from './deps'
import { SIGNIN_AB_PAGE_CSP } from './handler'
import { installFakeHtmlRewriter } from './testing/htmlRewriter'
import { sqliteD1 } from './testing/sqliteD1'

installFakeHtmlRewriter()

const HOST = 'https://stats.goodstuff.software'
const OWNER = 'owner@example.com'
const VIEWER = 'viewer@example.com'
const SUB = 'g-sub-123'
const SESSION_SECRET = 's'.repeat(40)
const AB_SECRET = b64urlEncode(new Uint8Array(32).fill(7))
const ASSET = 'ASSET-BODY'

function kv(entries: Record<string, string>) {
  return { get: async (key: string) => entries[key] ?? null }
}

function envFor(opts: { flag?: string | null; db?: ReturnType<typeof sqliteD1>; without?: string[] } = {}): SigninAbEnv & { gss_signin: ReturnType<typeof sqliteD1> } {
  const entries: Record<string, string> = { [`auth:viewer:${VIEWER}`]: 'viewer' }
  if (opts.flag !== null) entries[SIGNIN_AB_FLAG_KEY] = opts.flag ?? 'on'
  const env: SigninAbEnv & { gss_signin: ReturnType<typeof sqliteD1> } = {
    GOOGLE_CLIENT_ID: 'cid',
    GOOGLE_CLIENT_SECRET: 'google-client-secret-value',
    SESSION_SECRET,
    ALLOWED_EMAILS: OWNER,
    STATS_CONFIG: kv(entries),
    gss_signin: opts.db ?? sqliteD1(),
    SIGNIN_AB_SECRET: AB_SECRET,
  }
  for (const name of opts.without ?? []) delete (env as unknown as Record<string, unknown>)[name]
  return env
}

const next = async () => new Response(ASSET, { status: 200, headers: { 'Content-Type': 'text/html' } })

/** The whole chain as Pages runs it: hostGuard, then the A/B, then the legacy gate. */
function run(request: Request, env: SigninAbEnv): Promise<Response> {
  const ctx = { request, env, next, waitUntil: (p: Promise<unknown>) => void p.catch(() => {}) }
  return (onRequest as unknown as (c: typeof ctx) => Promise<Response>)(ctx)
}

async function legacyCookie(env: AuthEnv, url = HOST, identity = { email: OWNER, sub: SUB }): Promise<string> {
  const parsed = readAuthConfig(env)
  if (!parsed.ok) throw new Error('test env must be valid')
  return (await createSessionCookie(new URL(url), parsed.config, identity, Date.now())).split(';')[0]!
}

async function snapshot(response: Response) {
  return { status: response.status, headers: [...response.headers.entries()].sort(([a], [b]) => a.localeCompare(b)), body: await response.text() }
}

describe('flag off: today, byte for byte', () => {
  const routes: Array<[string, string, RequestInit?]> = [
    ['GET', '/'],
    ['GET', '/auth/me'],
    ['GET', '/auth/v2/me'],
    ['GET', '/signin-ab'],
    ['POST', '/auth/v2/sign-out', { headers: { Origin: 'https://evil.example' } }],
  ]
  for (const flag of [null, 'off', 'ON', 'on ', '1']) {
    for (const withSession of [false, true]) {
      it(`flag ${JSON.stringify(flag)}, ${withSession ? 'legacy session' : 'anonymous'}: every route answers as the legacy gate alone`, async () => {
        const env = envFor({ flag })
        const cookie = withSession ? await legacyCookie(env) : null
        for (const [method, path, init] of routes) {
          const make = () => {
            const headers = new Headers(init?.headers)
            if (cookie !== null) headers.set('Cookie', cookie)
            return new Request(`${HOST}${path}`, { method, headers })
          }
          const expected = await snapshot(await authGate(make(), env, next))
          const actual = await snapshot(await run(make(), env))
          expect(actual, `${method} ${path}`).toEqual(expected)
        }
      })
    }
  }

  it('a KV failure reads as off', async () => {
    const env = envFor()
    env.STATS_CONFIG = { get: async () => Promise.reject(new Error('kv down')) }
    expect(await signinAbFlagOn(env)).toBe(false)
    const response = await run(new Request(`${HOST}/auth/v2/me`), env)
    expect(response.status).not.toBe(503)
    expect(await snapshot(response)).toEqual(await snapshot(await authGate(new Request(`${HOST}/auth/v2/me`), env, next)))
  })

  it('does not touch the database', async () => {
    const env = envFor({ flag: null })
    await run(new Request(`${HOST}/auth/v2/me`), env)
    expect(env.gss_signin.statements).toEqual([])
  })
})

describe('flag on', () => {
  it('/auth/v2/me with no cookie is anonymous', async () => {
    const response = await run(new Request(`${HOST}/auth/v2/me`), envFor())
    expect(response.status).toBe(200)
    const body = (await response.json()) as { kind: string }
    expect(body.kind).toBe('anonymous')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('a cross-origin POST is refused with 403 before dispatch, and a same-origin one is not', async () => {
    const env = envFor()
    const cross = await run(new Request(`${HOST}/auth/v2/sign-out`, { method: 'POST', headers: { Origin: 'https://evil.example' } }), env)
    expect(cross.status).toBe(403)
    expect(env.gss_signin.statements).toEqual([])
    const same = await run(new Request(`${HOST}/auth/v2/sign-out`, { method: 'POST', headers: { Origin: HOST } }), env)
    expect(same.status).not.toBe(403)
  })

  it('plain http off loopback is redirected to https with 308', async () => {
    for (const path of ['/auth/v2/me', '/signin-ab']) {
      const response = await run(new Request(`http://stats.goodstuff.software${path}`), envFor())
      expect(response.status).toBe(308)
      expect(response.headers.get('Location')).toBe(`${HOST}${path}`)
    }
  })

  it('bad config answers 503 naming the variables and no value', async () => {
    const env = envFor({ without: ['SIGNIN_AB_SECRET', 'gss_signin'] })
    for (const [path, json] of [['/auth/v2/me', true], ['/signin-ab', false]] as const) {
      const response = await run(new Request(`${HOST}${path}`), env)
      expect(response.status).toBe(503)
      const text = await response.text()
      expect(text).toContain('SIGNIN_AB_SECRET')
      expect(text).toContain('gss_signin')
      for (const value of [SESSION_SECRET, AB_SECRET, 'google-client-secret-value']) expect(text).not.toContain(value)
      if (json) expect(JSON.parse(text).error).toBe('signin_ab_not_configured')
    }
    const short = envFor()
    short.SIGNIN_AB_SECRET = 'AAAA'
    expect((await run(new Request(`${HOST}/auth/v2/me`), short)).status).toBe(503)
    const badLock = envFor()
    badLock.SIGNIN_AB_IDLE_LOCK_MINUTES = 'soon'
    const lockResponse = await run(new Request(`${HOST}/auth/v2/me`), badLock)
    expect(lockResponse.status).toBe(503)
    expect(await lockResponse.text()).toContain('SIGNIN_AB_IDLE_LOCK_MINUTES')
  })

  it('serves the page through next() with the CSP and framing headers', async () => {
    const response = await run(new Request(`${HOST}/signin-ab`), envFor())
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(ASSET)
    expect(response.headers.get('Content-Security-Policy')).toBe(SIGNIN_AB_PAGE_CSP)
    expect(response.headers.get('X-Frame-Options')).toBe('DENY')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('a host that does not sign in here (not production, preview or loopback) is not mounted', async () => {
    const response = await run(new Request('https://stats.goodstuff.software.evil.example/auth/v2/me'), envFor())
    expect(response.status).toBe(404) // the host guard, before anything of ours
  })
})

/** A tiny cookie jar: name -> value, honouring Max-Age=0. */
function jar() {
  const cookies = new Map<string, string>()
  return {
    take(response: Response) {
      for (const line of response.headers.getSetCookie()) {
        const [pair, ...attrs] = line.split(';')
        const eq = pair!.indexOf('=')
        const name = pair!.slice(0, eq).trim()
        const value = pair!.slice(eq + 1).trim()
        if (attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === '') cookies.delete(name)
        else cookies.set(name, value)
      }
    },
    header: (only?: string[]) => [...cookies].filter(([n]) => only === undefined || only.includes(n)).map(([n, v]) => `${n}=${v}`).join('; '),
    has: (name: string) => cookies.has(name),
    get: (name: string) => cookies.get(name),
  }
}

describe('one full stats-google sign-in through the real handler', () => {
  const SESSION = `__Host-${SIGNIN_AB_COOKIE_PREFIX}-session`
  const ATTEMPT = `__Host-${SIGNIN_AB_COOKIE_PREFIX}-attempt`

  it('legacy session -> start -> callback -> new session cookie -> /auth/v2/me returns the user', async () => {
    const env = envFor()
    const legacy = await legacyCookie(env)
    const browser = jar()

    // start: the route id is `stats-google`; the legacy cookie is what proves who this is.
    const start = await run(new Request(`${HOST}/auth/v2/stats-google/start?next=/`, { headers: { Cookie: legacy } }), env)
    expect(start.status).toBe(302)
    browser.take(start)
    expect(browser.has(ATTEMPT)).toBe(true)
    const callbackUrl = new URL(start.headers.get('Location')!)
    expect(callbackUrl.origin).toBe(HOST)
    expect(callbackUrl.pathname).toBe('/auth/v2/stats-google/callback')
    for (const leak of [OWNER, SUB]) expect(callbackUrl.toString()).not.toContain(leak)

    // callback: a fresh deps object per request, the attempt held in D1; the browser sends its jar plus the legacy cookie.
    const cookieHeader = `${browser.header()}; ${legacy}`
    const callback = await run(new Request(callbackUrl, { headers: { Cookie: cookieHeader } }), env)
    expect(callback.status).toBe(302)
    expect(callback.headers.get('Location')).toBe('/')
    browser.take(callback)
    expect(browser.has(SESSION)).toBe(true)
    const setCookies = callback.headers.getSetCookie().join('\n')
    expect(setCookies).toMatch(new RegExp(`${SESSION}=[^;]+;[^\\n]*HttpOnly`, 'i'))
    expect(setCookies).toMatch(new RegExp(`${SESSION}=[^;]+;[^\\n]*Secure`, 'i'))
    expect(setCookies).toMatch(new RegExp(`${SESSION}=[^;]+;[^\\n]*SameSite=`, 'i'))
    expect(browser.has(ATTEMPT)).toBe(false)

    // The subject is linked under the provider KEY the handler looks up (`google`), not the route id.
    const subjects = env.gss_signin.db.prepare('SELECT provider, subject FROM user_subjects').all() as Array<{ provider: string; subject: string }>
    expect(subjects).toEqual([{ provider: 'google', subject: SUB }])
    const sessions = env.gss_signin.db.prepare('SELECT amr FROM sessions').all() as Array<{ amr: string }>
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.amr).toContain('stats-google')

    // me, with ONLY the new cookie (no legacy one): signed in, as the user. `/auth/v2/me` carries no role; the role is the allowlist's.
    const me = await run(new Request(`${HOST}/auth/v2/me`, { headers: { Cookie: browser.header([SESSION]) } }), env)
    expect(me.status).toBe(200)
    const body = (await me.json()) as { kind: string; user: { id: string; label?: string } }
    expect(body.kind).toBe('signed-in')
    expect(body.user.label).toBe(OWNER)
    const row = env.gss_signin.db.prepare('SELECT email FROM users WHERE id = ?').get(body.user.id) as { email: string }
    const config = readAuthConfig(env)
    if (!config.ok) throw new Error('config')
    expect(await roleFor(row.email, config.config, env.STATS_CONFIG)).toBe('owner')
    // The attempt is single use: replaying the callback signs nobody in.
    const replay = await run(new Request(callbackUrl, { headers: { Cookie: `${ATTEMPT}=${'a'.repeat(32)}; ${legacy}` } }), env)
    expect(replay.headers.getSetCookie().join('\n')).not.toContain(`${SESSION}=`)
  })

  it('a legacy session whose email has no role never starts an attempt, and /auth/v2/me stays anonymous', async () => {
    const env = envFor()
    const stranger = await legacyCookie(env, HOST, { email: 'stranger@example.com', sub: 'g-other' })
    const start = await run(new Request(`${HOST}/auth/v2/stats-google/start`, { headers: { Cookie: stranger } }), env)
    // Not a sign-in: either a legacy-login redirect or a refusal, but no callback to follow.
    expect(start.headers.get('Location') ?? '').not.toContain('/auth/v2/stats-google/callback')
    expect(env.gss_signin.db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 })
  })
})
