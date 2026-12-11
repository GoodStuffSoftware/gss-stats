// The sign-in A/B's gate and flag-gated page serving (T8 plan, Decisions 6 and 7), through the whole chain as Pages runs it
// (`hostGuard ?? signinAb ?? authGate`) on the real D1 schema. A new-panel session is made straight in the session store.
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequest } from '../../_middleware'
import { authGate, b64urlEncode, createSessionCookie, readAuthConfig } from '../auth'
import type { AuthEnv } from '../auth'
import { SIGNIN_AB_FLAG_KEY } from './deps'
import type { SigninAbEnv } from './deps'
import { SIGNIN_AB_ASSET_PATTERN, SIGNIN_AB_PAGE_CSP, resetSweepMemo } from './handler'
import { createD1SessionPort } from './stores/sessions'
import { createD1UserDirectory } from './stores/users'
import { installFakeHtmlRewriter } from './testing/htmlRewriter'
import { sqliteD1 } from './testing/sqliteD1'

installFakeHtmlRewriter()

const HOST = 'https://stats.goodstuff.software'
const OWNER = 'owner@example.com'
const VIEWER = 'viewer@example.com'
const AB_COOKIE = '__Host-gssab-session'
const PAGE = '<html><head><meta name="signin-idle-lock-minutes" content="0" /></head></html>'
const SHELL = '<html><body>SPA-SHELL</body></html>'

type Db = ReturnType<typeof sqliteD1>
const allowed = { value: OWNER }

function envFor(opts: { flag?: string | null; db?: Db; idle?: string; shell?: boolean } = {}): SigninAbEnv & { gss_signin: Db } {
  const entries: Record<string, string> = { [`auth:viewer:${VIEWER}`]: 'viewer' }
  if (opts.flag !== null) entries[SIGNIN_AB_FLAG_KEY] = opts.flag ?? 'on'
  return {
    GOOGLE_CLIENT_ID: 'cid',
    GOOGLE_CLIENT_SECRET: 'google-client-secret-value',
    SESSION_SECRET: 's'.repeat(40),
    ALLOWED_EMAILS: allowed.value,
    STATS_CONFIG: { get: async (key: string) => entries[key] ?? null },
    gss_signin: opts.db ?? sqliteD1(),
    SIGNIN_AB_SECRET: b64urlEncode(new Uint8Array(32).fill(7)),
    SIGNIN_AB_IDLE_LOCK_MINUTES: opts.idle ?? '15',
    ...(opts.shell === false
      ? {}
      : { ASSETS: { fetch: async () => new Response(SHELL, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }) } }),
  }
}

/** What Pages' next() serves: the page for /signin-ab and a marker for anything else. */
const next = async (path = '') =>
  path === '/signin-ab' ? new Response(PAGE, { headers: { 'Content-Type': 'text/html' } }) : new Response('ASSET', { status: 200, headers: { 'Content-Type': 'text/plain' } })

function run(request: Request, env: SigninAbEnv): Promise<Response> {
  const path = new URL(request.url).pathname
  const ctx = { request, env, next: () => next(path), waitUntil: (p: Promise<unknown>) => void p.catch(() => {}) }
  return (onRequest as unknown as (c: typeof ctx) => Promise<Response>)(ctx)
}

/** A new-panel session for `email` (null: a user with no email). `ageMinutes` back-dates it, so it can be idle-locked. */
async function newSession(env: { gss_signin: Db }, email: string | null, ageMinutes = 0): Promise<string> {
  const clock = { now: () => Date.now() - ageMinutes * 60_000 }
  const created = await createD1UserDirectory(env.gss_signin).create(email === null ? {} : { email, emailVerified: true })
  if (created.status !== 'created') throw new Error('user not created')
  const { id } = await createD1SessionPort({ db: env.gss_signin, clock }).create({ userId: created.user.id, idleMinutes: 30, maxHours: 12, amr: ['stats-google'] })
  return `${AB_COOKIE}=${id}`
}

async function legacyCookie(env: AuthEnv): Promise<string> {
  const parsed = readAuthConfig(env)
  if (!parsed.ok) throw new Error('env must be valid')
  return (await createSessionCookie(new URL(HOST), parsed.config, { email: OWNER, sub: 'g-1' }, Date.now())).split(';')[0]!
}

const get = (path: string, cookie?: string, init: RequestInit = {}) =>
  new Request(`${HOST}${path}`, { ...init, headers: { ...(cookie === undefined ? {} : { Cookie: cookie }), ...(init.headers as Record<string, string> | undefined) } })

describe('the gate lets a new-panel session through', () => {
  it('passes pages and the API with the gated headers', async () => {
    const env = envFor()
    const cookie = await newSession(env, OWNER)
    for (const path of ['/', '/api/sites']) {
      const res = await run(get(path, cookie), env)
      expect(res.status, path).toBe(200)
      expect(await res.text()).toBe('ASSET')
      expect(res.headers.get('Cache-Control')).toBe('private, no-store')
      expect(res.headers.get('X-Frame-Options')).toBe('DENY')
    }
  })

  it('a viewer reads but its write gets 403', async () => {
    const env = envFor()
    const cookie = await newSession(env, VIEWER)
    expect((await run(get('/api/sites', cookie), env)).status).toBe(200)
    const write = await run(get('/api/config', cookie, { method: 'PUT' }), env)
    expect(write.status).toBe(403)
    expect(((await write.json()) as { error: string }).error).toBe('view_only')
  })

  it('an address on neither list has no role: the legacy gate answers 401 / sign-in', async () => {
    const env = envFor()
    const cookie = await newSession(env, 'stranger@example.com')
    expect((await run(get('/api/sites', cookie), env)).status).toBe(401)
    const page = await run(get('/', cookie), env)
    expect(page.status).toBe(302)
    expect(page.headers.get('Location')).toContain('/auth/google/login')
  })

  it('removing the email from the allowlist locks the user out on the next request', async () => {
    allowed.value = OWNER
    const env = envFor()
    const cookie = await newSession(env, OWNER)
    expect((await run(get('/api/sites', cookie), env)).status).toBe(200)
    const removed = { ...env, ALLOWED_EMAILS: 'someone-else@example.com' }
    expect((await run(get('/api/sites', cookie), removed)).status).toBe(401)
  })

  it('a user with no email, a bad cookie, or no session at all falls to the legacy gate', async () => {
    const env = envFor()
    expect((await run(get('/api/sites', await newSession(env, null)), env)).status).toBe(401)
    expect((await run(get('/api/sites', `${AB_COOKIE}=not-a-session`), env)).status).toBe(401)
  })

  it('the legacy cookie wins when both are present, and a stale legacy cookie does not block a live new session', async () => {
    const env = envFor()
    const both = `${await legacyCookie(env)}; ${await newSession(env, VIEWER)}`
    // The legacy cookie is the owner: /auth/me answers the legacy shape (no `via`), and a write is allowed.
    const me = (await (await run(get('/auth/me', both), env)).json()) as Record<string, unknown>
    expect(me.email).toBe(OWNER)
    expect(me.via).toBeUndefined()
    expect((await run(get('/api/config', both, { method: 'PUT' }), env)).status).toBe(200)
    const stale = `__Host-gss_session=garbage; ${await newSession(env, OWNER)}`
    expect((await run(get('/api/sites', stale), env)).status).toBe(200)
  })

  it('/auth/me with only a new session answers {email, exp, role, via}', async () => {
    const env = envFor()
    const res = await run(get('/auth/me', await newSession(env, OWNER)), env)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { email: string; exp: number; role: string; via: string }
    expect(body).toMatchObject({ email: OWNER, role: 'owner', via: 'signin-ab', idleLockMinutes: 15 })
    expect(body.exp).toBeGreaterThan(Date.now() / 1000)
  })

  it('a cross-origin write is refused before anything else', async () => {
    const env = envFor()
    const res = await run(get('/api/config', await newSession(env, OWNER), { method: 'PUT', headers: { Origin: 'https://evil.example' } }), env)
    expect(res.status).toBe(403)
  })

  it('the public routes stay the legacy gate\'s: privacy, sign-in and the signed-out page', async () => {
    const env = envFor()
    const cookie = await newSession(env, OWNER)
    expect((await run(get('/privacy', cookie), env)).headers.get('Cache-Control')).toBe('public, max-age=300')
    expect((await run(get('/auth/google/login', cookie), env)).status).toBe(302)
    expect((await run(get('/auth/signed-out', cookie), env)).status).toBe(200)
  })

  it('flag off: a new-panel cookie is ignored (rollback locks the new sessions out)', async () => {
    const env = envFor({ flag: 'off' })
    const cookie = await newSession(env, OWNER)
    const request = () => get('/api/sites', cookie)
    expect(await (await run(request(), env)).status).toBe(401)
    expect((await run(request(), env)).status).toBe((await authGate(request(), env, next)).status)
  })
})

describe('the idle lock', () => {
  it('answers 423 for the API and /auth/me, and 302 to /signin-ab for a page', async () => {
    const env = envFor({ idle: '1' })
    const cookie = await newSession(env, OWNER, 5)
    for (const path of ['/api/sites', '/auth/me']) {
      const res = await run(get(path, cookie), env)
      expect(res.status, path).toBe(423)
      expect(((await res.json()) as { error: string }).error).toBe('session-locked')
    }
    expect((await run(get('/api/config', cookie, { method: 'PUT' }), env)).status).toBe(423)
    const page = await run(get('/', cookie), env)
    expect(page.status).toBe(302)
    expect(page.headers.get('Location')).toBe('/signin-ab')
    expect(await page.text()).toBe('')
  })
})

describe('background traffic never slides the idle lock', () => {
  beforeEach(() => resetSweepMemo())
  const lastActivity = async (env: { gss_signin: Db }): Promise<number> =>
    (await env.gss_signin.prepare('SELECT last_activity_at AS a FROM sessions').first<{ a: number }>())!.a
  const BACKGROUND = ['/auth/me', '/build-id.json', '/assets/index-abc12345.js', '/api/live', '/api/sites']

  it('a locked session stays locked after /auth/me, /build-id.json and asset requests', async () => {
    const env = envFor({ idle: '1' })
    const cookie = await newSession(env, OWNER, 5)
    const before = await lastActivity(env)
    for (const path of BACKGROUND) await run(get(path, cookie), env)
    expect(await lastActivity(env)).toBe(before)
    expect((await run(get('/api/sites', cookie), env)).status).toBe(423)
  })

  it('polling does not move last_activity_at, so a session polled past the window locks', async () => {
    const env = envFor({ idle: '15' })
    const cookie = await newSession(env, OWNER, 10)
    const before = await lastActivity(env)
    for (let i = 0; i < 3; i++) for (const path of BACKGROUND) expect((await run(get(path, cookie), env)).status, path).toBe(200)
    expect(await lastActivity(env)).toBe(before)
    // The same polling a few minutes on: still no touch, and the window has now passed.
    await env.gss_signin.prepare('UPDATE sessions SET last_activity_at = ?').bind(before - 6 * 60_000).run()
    expect((await run(get('/build-id.json', cookie), env)).status).toBe(302)
    expect(await lastActivity(env)).toBe(before - 6 * 60_000)
  })

  it('a top-level navigation slides the window', async () => {
    const env = envFor({ idle: '15' })
    const cookie = await newSession(env, OWNER, 10)
    const before = await lastActivity(env)
    expect((await run(get('/', cookie, { headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } }), env)).status).toBe(200)
    expect(await lastActivity(env)).toBeGreaterThan(before + 5 * 60_000)
  })

  it('an iframe navigation (Sec-Fetch-Dest: iframe), or a navigation without a Dest, does not slide the window', async () => {
    const env = envFor({ idle: '15' })
    const cookie = await newSession(env, OWNER, 10)
    const before = await lastActivity(env)
    const cases: Record<string, string>[] = [{ 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' }, { 'Sec-Fetch-Mode': 'navigate' }]
    for (const headers of cases) {
      await run(get('/', cookie, { headers }), env)
      expect(await lastActivity(env)).toBe(before)
    }
  })

  it('a real API write slides the window; a timed GET with Sec-Fetch-Mode cors does not', async () => {
    const env = envFor({ idle: '15' })
    const cookie = await newSession(env, OWNER, 10)
    const before = await lastActivity(env)
    await run(get('/api/sites', cookie, { headers: { 'Sec-Fetch-Mode': 'cors' } }), env)
    expect(await lastActivity(env)).toBe(before)
    const write = await run(get('/api/layout', cookie, { method: 'PUT', headers: { Origin: HOST } }), env)
    expect(write.status).toBe(200)
    expect(await lastActivity(env)).toBeGreaterThan(before + 5 * 60_000)
  })

  it('a read-only POST (a live-push refetch) does not slide the window', async () => {
    const env = envFor({ idle: '15' })
    const cookie = await newSession(env, OWNER, 10)
    const before = await lastActivity(env)
    for (const path of ['/api/stats', '/api/metrics', '/api/geo', '/api/popups', '/api/completions', '/api/features']) {
      expect((await run(get(path, cookie, { method: 'POST', headers: { Origin: HOST } }), env)).status, path).toBe(200)
    }
    expect(await lastActivity(env)).toBe(before)
  })

  it('POST /auth/v2/activity slides the window (same-origin only)', async () => {
    const env = envFor({ idle: '15' })
    const cookie = await newSession(env, OWNER, 10)
    const before = await lastActivity(env)
    expect((await run(get('/auth/v2/activity', cookie, { method: 'POST' }), env)).status).toBe(403)
    expect((await run(get('/auth/v2/activity', cookie, { method: 'POST', headers: { Origin: 'https://evil.example' } }), env)).status).toBe(403)
    expect(await lastActivity(env)).toBe(before)
    expect((await run(get('/auth/v2/activity', cookie, { method: 'POST', headers: { Origin: HOST } }), env)).status).toBe(204)
    expect(await lastActivity(env)).toBeGreaterThan(before + 5 * 60_000)
  })

  it('an activity report on a locked session answers 423 and does not unlock it', async () => {
    const env = envFor({ idle: '1' })
    const cookie = await newSession(env, OWNER, 5)
    const before = await lastActivity(env)
    expect((await run(get('/auth/v2/activity', cookie, { method: 'POST', headers: { Origin: HOST } }), env)).status).toBe(423)
    expect(await lastActivity(env)).toBe(before)
  })

  it('an authenticated /auth/v2 request runs the daily sweep once, not on every request', async () => {
    const env = envFor({ idle: '15' })
    const cookie = await newSession(env, OWNER, 1)
    const sweeps = () => env.gss_signin.statements.filter((q) => /rate_limit|rate_window/i.test(q)).length
    const report = () => run(get('/auth/v2/activity', cookie, { method: 'POST', headers: { Origin: HOST } }), env)
    await report()
    await new Promise((r) => setTimeout(r, 20))
    const first = sweeps()
    expect(first).toBeGreaterThan(0)
    await report()
    await new Promise((r) => setTimeout(r, 20))
    expect(sweeps()).toBe(first)
  })
})

describe('/auth/logout', () => {
  it('revokes the new session, clears its cookie and the legacy one, and the session no longer passes', async () => {
    const env = envFor()
    const cookie = await newSession(env, OWNER)
    const out = await run(get('/auth/logout', cookie, { method: 'POST', headers: { Origin: HOST } }), env)
    expect(out.status).toBe(303)
    expect(out.headers.get('Location')).toBe('/auth/signed-out')
    expect(out.headers.get('Clear-Site-Data')).toBe('"cache"')
    const cookies = out.headers.getSetCookie()
    expect(cookies.some((c) => c.startsWith(`${AB_COOKIE}=;`) && c.includes('Max-Age=0'))).toBe(true)
    expect(cookies.some((c) => c.startsWith('__Host-gss_session=;'))).toBe(true)
    expect((await run(get('/api/sites', cookie), env)).status).toBe(401)
  })

  it('also ends the new session when a legacy cookie is present too', async () => {
    const env = envFor()
    const both = `${await legacyCookie(env)}; ${await newSession(env, OWNER)}`
    expect((await run(get('/auth/logout', both, { method: 'POST', headers: { Origin: HOST } }), env)).status).toBe(303)
    expect((await run(get('/api/sites', both.split('; ')[1]!), env)).status).toBe(401)
  })

  it('works while the session is idle-locked, and a cross-origin logout is refused', async () => {
    const env = envFor({ idle: '1' })
    const cookie = await newSession(env, OWNER, 5)
    expect((await run(get('/auth/logout', cookie, { method: 'POST', headers: { Origin: 'https://evil.example' } }), env)).status).toBe(403)
    expect((await run(get('/auth/logout', cookie, { method: 'POST', headers: { Origin: HOST } }), env)).status).toBe(303)
  })
})

describe('the page and its assets, flag on', () => {
  it('serves the page without the legacy gate, with the idle minutes, CSP and framing headers', async () => {
    const res = await run(get('/signin-ab'), envFor({ idle: '7' }))
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('<meta name="signin-idle-lock-minutes" content="7" />')
    expect(res.headers.get('Content-Security-Policy')).toBe(SIGNIN_AB_PAGE_CSP)
    expect(res.headers.get('X-Frame-Options')).toBe('DENY')
    for (const part of ["script-src 'self'", "style-src 'self'", "img-src 'self' data:", "frame-ancestors 'none'"]) {
      expect(SIGNIN_AB_PAGE_CSP).toContain(part)
    }
  })

  it('its own assets pass anonymously; nothing else under /assets/ does', async () => {
    const env = envFor()
    for (const path of ['/assets/signin-ab-BByH-b1h.js', '/assets/signin-ab-Jh8j_k5m.css', '/assets/viewerPrefs-Bo_yk69f.js', '/assets/viewerPrefs-B3oIwwNf.css']) {
      const res = await run(get(path), env)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('Content-Security-Policy')).toBe(SIGNIN_AB_PAGE_CSP)
    }
    for (const path of ['/assets/main-Bmo_JU6l.js', '/assets/BudgetSection-Cu6bvTqk.js', '/assets/signin-ab.js', '/assets/signin-ab-BByH-b1h.js.map', '/assets/SIGNIN-AB-BByH-b1h.js', '/assets/x/signin-ab-BByH-b1h.js']) {
      const res = await run(get(path), env)
      expect(res.status, path).not.toBe(200)
      expect(SIGNIN_AB_ASSET_PATTERN.test(path), path).toBe(false)
    }
  })
})

describe('flag off: the page and its assets answer as an unknown path did', () => {
  const paths = [
    '/signin-ab',
    '/signin-ab.html',
    '/signin-ab/',
    '/SIGNIN-AB',
    '/%73ignin-ab',
    '/signin-ab/index.html',
    '/assets/signin-ab-BByH-b1h.js',
    '/assets/signin-ab-Jh8j_k5m.css',
  ]
  for (const flag of [null, 'off']) {
    it(`flag ${JSON.stringify(flag)}: a signed-in legacy user gets the SPA shell (what an unknown path answers), anonymous gets the sign-in redirect`, async () => {
      const env = envFor({ flag })
      const cookie = await legacyCookie(env)
      const unknown = await authGate(get('/no-such-page', cookie), env, async () => new Response(SHELL, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))
      for (const path of paths) {
        const res = await run(get(path, cookie), env)
        expect(res.status, path).toBe(unknown.status)
        expect(await res.text(), path).toBe(SHELL)
        expect(res.headers.get('Content-Type'), path).toBe(unknown.headers.get('Content-Type'))
        expect(res.headers.get('Cache-Control'), path).toBe(unknown.headers.get('Cache-Control'))
        expect(res.headers.get('Content-Security-Policy'), path).toBe(unknown.headers.get('Content-Security-Policy'))
        const anon = await run(get(path), env)
        expect(anon.status, path).toBe(302)
        expect(anon.headers.get('Location'), path).toContain('/auth/google/login')
      }
    })
  }

  it('the shared viewerPrefs chunk is untouched (the main app uses it)', async () => {
    const env = envFor({ flag: 'off' })
    const res = await run(get('/assets/viewerPrefs-Bo_yk69f.js', await legacyCookie(env)), env)
    expect(await res.text()).toBe('ASSET')
  })

  it('does not read the database', async () => {
    const env = envFor({ flag: null })
    await run(get('/signin-ab', await legacyCookie(env)), env)
    expect(env.gss_signin.statements).toEqual([])
  })
})
