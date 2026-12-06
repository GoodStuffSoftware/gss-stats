// The sign-in A/B's one entry in the request chain (T8 plan, Decisions 2, 6, 7): `hostGuard ?? signinAb ?? authGate`.
// Returns `null` (fall through to today's gate, byte for byte) unless the request is on a new-panel route AND the KV flag
// `signin:ab` is exactly `on`. The routes: `/auth/v2/*` (the server handler) and `GET /signin-ab` (the page, public).
// Requests that carry a new-panel session cookie but no legacy one are the gate's job (L8), not this file's.
import type { Clock } from '@platform/signin-server'
import { isLoopbackHost } from '../auth'
import { SIGNIN_AB_BASE_PATH, SIGNIN_AB_PAGE_PATH, buildSigninAb, signinAbFlagOn, sweepDaily } from './deps'
import type { SigninAbEnv } from './deps'

/** The page's CSP (Decision 7). A violation is fixed with a hash, never `'unsafe-inline'`. */
export const SIGNIN_AB_PAGE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export interface SigninAbOptions {
  /** Pages `ctx.waitUntil`: the daily sweep runs after the response. Absent: it is awaited. */
  waitUntil?: (promise: Promise<unknown>) => void
  clock?: Clock
}

export function isSigninAbApiPath(pathname: string): boolean {
  return pathname === SIGNIN_AB_BASE_PATH || pathname.startsWith(`${SIGNIN_AB_BASE_PATH}/`)
}

function refusal(status: number, error: string, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ error, ...extra }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

/** Names the missing or bad variables, never a value (the same style as the legacy gate's 503). */
function notConfigured(isPage: boolean, problems: string[]): Response {
  console.error(`signin-ab: refusing, not configured: ${problems.join('; ')}`)
  if (isPage) {
    return new Response(`Sign-in is not configured: ${problems.join('; ')}.`, {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  }
  return refusal(503, 'signin_ab_not_configured', { problems })
}

/** Adds the page's security headers to what `next()` served (a copy: a Pages asset response has immutable headers). */
function pageResponse(served: Response): Response {
  const out = new Response(served.body, served)
  out.headers.set('Content-Security-Policy', SIGNIN_AB_PAGE_CSP)
  out.headers.set('X-Frame-Options', 'DENY')
  out.headers.set('X-Content-Type-Options', 'nosniff')
  out.headers.set('Cache-Control', 'no-store')
  return out
}

export async function signinAb(
  request: Request,
  env: SigninAbEnv,
  next: () => Promise<Response>,
  options: SigninAbOptions = {},
): Promise<Response | null> {
  const url = new URL(request.url)
  const method = request.method.toUpperCase()
  const isApi = isSigninAbApiPath(url.pathname)
  const isPage = url.pathname === SIGNIN_AB_PAGE_PATH && (method === 'GET' || method === 'HEAD')
  if (!isApi && !isPage) return null

  // Off loopback, never serve or set a cookie over plain http: the legacy 308, repeated before any KV read.
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    url.protocol = 'https:'
    return Response.redirect(url.toString(), 308)
  }

  if (!(await signinAbFlagOn(env))) return null

  // The legacy CSRF rule, repeated: a state-changing request whose Origin is not this origin is refused before dispatch.
  if (!SAFE_METHODS.has(method)) {
    const origin = request.headers.get('Origin')
    if (origin !== null && origin !== url.origin) return refusal(403, 'cross-origin request refused')
  }

  const build = buildSigninAb(request, env, options.clock === undefined ? {} : { clock: options.clock })
  if (!build.ok) return notConfigured(isPage, build.problems)

  if (isPage) return pageResponse(await next())

  const response = await build.built.handler(request)
  if (url.pathname === `${SIGNIN_AB_BASE_PATH}/sign-out` && method === 'POST') {
    const sweep = sweepDaily(build.built)
    if (options.waitUntil !== undefined) options.waitUntil(sweep)
    else await sweep
  }
  return response
}
