// The sign-in A/B's gate (T8 plan, Decision 6): lets a request that carries a new-panel session through the same
// rules `authGate` applies to a legacy session (role from the CURRENT allowlist or viewer list, the view-only write
// rule, the budget list, `gatedResponse` headers). `signinAb` calls it only when the flag is on and the request
// carries the new session cookie. It returns `null` (fall through to the legacy gate, which redirects to Google or
// answers 401, as today) in every case it does not positively let the request in or answer it itself.
//
// Order of precedence: the legacy cookie wins when it is valid, so anyone who never opens /signin-ab sees no change.
// The one exception is POST /auth/logout, which ends the new session too whichever cookie wins.
import type { SigninAbBuilt } from './deps'
import { isLocked } from '@platform/signin-server'
import type { SessionRecord } from '@platform/signin-server'
import { SIGNIN_AB_BASE_PATH, SIGNIN_AB_COOKIE_PREFIX, SIGNIN_AB_PAGE_PATH, checkSigninAbSession } from './deps'
import type { AuthEnv } from '../auth'
import {
  BUDGET_DENIED,
  CALLBACK_PATH,
  LOGIN_PATH,
  LOGOUT_PATH,
  ME_PATH,
  PLAID_HOOK_PATH,
  PRIVACY_PATH,
  SIGNED_OUT_PATH,
  budgetAllowed,
  clearCookie,
  gatedResponse,
  getCookie,
  isBudgetPath,
  isLoopbackHost,
  isResolvedBudgetPath,
  readAuthConfig,
  readSession,
  roleFor,
  sessionCookieName,
  viewerMayRequest,
} from '../auth'

/** The new session cookie's name: `__Host-gssab-session` on https, `gssab-session` on loopback http. */
export function signinAbSessionCookieName(url: URL): string {
  return `${url.protocol === 'https:' ? '__Host-' : ''}${SIGNIN_AB_COOKIE_PREFIX}-session`
}

/** Does the request carry the new session cookie at all? A cheap test, so a request without it never touches KV or D1. */
export function hasSigninAbSessionCookie(request: Request): boolean {
  const value = getCookie(request, signinAbSessionCookieName(new URL(request.url)))
  return value !== null && value !== ''
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

function isSafeMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
}

function jsonResponse(status: number, body: unknown, cookies: readonly string[] = []): Response {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  for (const c of cookies) headers.append('Set-Cookie', c)
  return new Response(JSON.stringify(body), { status, headers })
}

/**
 * Does this request count as the person acting (and so slide the idle lock and the session's idle end)? A top-level document
 * navigation (not an iframe) or a real API write (not one of the read-only POSTs the dashboard refetches with). Everything else
 * is background traffic (`/auth/me`, assets, `/build-id.json`, live-push refetches, timed GETs) and only checks the lock: see
 * ADR 0008 (`me` and timed polling must not count as activity). The page's own input is reported through
 * `POST /auth/v2/activity` (handler.ts).
 */
function countsAsActivity(request: Request, method: string, path: string): boolean {
  if (request.headers.get('Sec-Fetch-Mode') === 'navigate' && request.headers.get('Sec-Fetch-Dest') === 'document') return true
  return isApiPath(path) && !isSafeMethod(method) && !viewerMayRequest(method, path)
}

/** The lock check without the touch: the live session behind the cookie and whether it is idle-locked. Mirrors `checkSession` minus `touch`. */
async function peekSession(request: Request, built: SigninAbBuilt): Promise<{ session: SessionRecord; locked: boolean } | null> {
  const id = getCookie(request, signinAbSessionCookieName(new URL(request.url)))
  if (id === null || id === '') return null
  const record = await built.deps.sessions.get(id)
  if (record === null || record.enrollOnly) return null
  return { session: record, locked: isLocked(record, { idleLockMinutes: built.idleLockMinutes }, built.deps.clock.now()) }
}

/** Paths the legacy gate answers the same for everyone (public sign-in routes, the privacy page, Plaid's webhook). */
function legacyOnly(method: string, url: URL): boolean {
  const path = url.pathname
  if (path === LOGIN_PATH || path === CALLBACK_PATH || path === SIGNED_OUT_PATH) return true
  if (path === PLAID_HOOK_PATH && method === 'POST' && url.search === '') return true
  return path === PRIVACY_PATH && (method === 'GET' || method === 'HEAD')
}

/** POST /auth/logout: end the new session (through the handler's own sign-out, which audits it) and answer like the legacy sign-out. */
async function logout(request: Request, built: SigninAbBuilt): Promise<Response | null> {
  const url = new URL(request.url)
  const headers = new Headers({ Origin: built.origin })
  const cookie = request.headers.get('Cookie')
  if (cookie !== null) headers.set('Cookie', cookie)
  let out: Response
  try {
    out = await built.handler(new Request(`${built.origin}${SIGNIN_AB_BASE_PATH}/sign-out`, { method: 'POST', headers }))
  } catch {
    out = new Response(null, { status: 503 })
  }
  // A sign-out that did not happen must not look like one: the browser keeps its cookies and can try again.
  if (out.status >= 400) return jsonResponse(503, { error: 'signin_ab_unavailable' })
  const res = new Response(null, { status: 303 })
  res.headers.set('Location', SIGNED_OUT_PATH)
  res.headers.set('Cache-Control', 'no-store')
  for (const c of out.headers.getSetCookie()) res.headers.append('Set-Cookie', c)
  res.headers.append('Set-Cookie', clearCookie(url, sessionCookieName(url)))
  res.headers.set('Clear-Site-Data', '"cache"')
  return res
}

export interface GateOptions {
  /** Epoch ms; tests pin it. The new session's own clock is the handler deps' clock. */
  now?: () => number
}

/**
 * The gate for a request carrying the new session cookie. `built` is this request's deps (from `buildSigninAb`).
 * Returns the response, or `null` to fall through to the legacy gate.
 */
export async function signinAbGate(
  request: Request,
  env: AuthEnv,
  next: () => Promise<Response>,
  built: SigninAbBuilt,
  options: GateOptions = {},
): Promise<Response | null> {
  const url = new URL(request.url)
  const path = url.pathname
  const method = request.method.toUpperCase()
  // Off loopback, plain http is the legacy gate's 308; never serve or set a cookie here.
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) return null
  if (legacyOnly(method, url)) return null

  // The legacy CSRF rule, repeated: a state-changing request whose Origin is not this origin is refused.
  if (!isSafeMethod(method)) {
    const origin = request.headers.get('Origin')
    if (origin !== null && origin !== url.origin) return jsonResponse(403, { error: 'cross-origin request refused' })
  }

  if (path === LOGOUT_PATH && method === 'POST') return logout(request, built)

  const resolved = readAuthConfig(env)
  if (!resolved.ok) return null
  const config = resolved.config
  const nowMs = (options.now ?? Date.now)()

  // The legacy cookie wins when it is a valid session; a stale or removed one does not block a live new session.
  if (getCookie(request, sessionCookieName(url)) !== null && (await readSession(request, config, nowMs, env.STATS_CONFIG)) !== null) {
    return null
  }

  let checked: Awaited<ReturnType<typeof checkSigninAbSession>>
  let email: string | undefined
  try {
    checked = countsAsActivity(request, method, path) ? await checkSigninAbSession(request, built) : await peekSession(request, built)
    if (checked === null) return null
    email = (await built.deps.users.get(checked.session.userId))?.email
  } catch (err) {
    console.error(`signin-ab: session check failed: ${String((err as Error)?.message ?? err)}`)
    return null
  }
  // The role is looked up on every request from the CURRENT lists: an address removed from them is locked out at once,
  // before the idle lock is even considered. A user with no email (passkey only, never bridged) has no role.
  if (email === undefined) return null
  email = email.toLowerCase()
  const role = await roleFor(email, config, env.STATS_CONFIG)
  if (role === null) return null

  if (checked.locked) {
    // No dashboard content while locked. The page's own element shows the unlock view.
    if (isApiPath(path) || path === ME_PATH || !(method === 'GET' || method === 'HEAD')) {
      return jsonResponse(423, { error: 'session-locked' })
    }
    return new Response(null, { status: 302, headers: { Location: SIGNIN_AB_PAGE_PATH, 'Cache-Control': 'no-store' } })
  }

  if (path === ME_PATH) {
    return jsonResponse(200, { email, exp: Math.floor(checked.session.expiresAt / 1000), role, via: 'signin-ab', idleLockMinutes: built.idleLockMinutes })
  }
  if (path === '/auth' || path.startsWith('/auth/')) {
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } })
  }

  if (isBudgetPath(path)) {
    if (!budgetAllowed(email, env)) {
      const denied = gatedResponse(jsonResponse(403, BUDGET_DENIED))
      denied.headers.set('Vary', 'Cookie')
      return denied
    }
    if (role === 'owner' || isResolvedBudgetPath(path)) return gatedResponse(await next())
  }
  if (role !== 'owner' && !viewerMayRequest(method, path)) {
    return gatedResponse(jsonResponse(403, { error: 'view_only', message: 'View-only access: this account can’t change anything.' }))
  }
  return gatedResponse(await next())
}
