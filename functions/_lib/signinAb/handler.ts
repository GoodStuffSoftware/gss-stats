// The sign-in A/B's one entry in the request chain (T8 plan, Decisions 2, 6, 7): `hostGuard ?? signinAb ?? authGate`.
// Returns `null` (fall through to today's gate, byte for byte) unless the request is on a new-panel route AND the KV flag
// `signin:ab` is exactly `on`. The routes: `/auth/v2/*` (the server handler) and `GET /signin-ab` (the page, public).
// Requests that carry a new-panel session cookie go to the gate (gate.ts). With the flag off, the page and its assets answer as an unknown path.
import type { Clock } from '@platform/signin-server'
import { authGate, isLoopbackHost } from '../auth'
import { SIGNIN_AB_BASE_PATH, SIGNIN_AB_PAGE_PATH, buildSigninAb, signinAbFlagOn, sweepDaily } from './deps'
import type { SigninAbEnv } from './deps'
import { hasSigninAbSessionCookie, signinAbGate } from './gate'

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

/** The page's own assets, exactly what dist/signin-ab.html references (checked against `npm run build`): its entry chunk and
 *  stylesheet (`signin-ab-<hash>`) and the shared `viewerPrefs-<hash>` chunk. Case-sensitive, on the raw pathname, nothing else
 *  under /assets/. The hash is Vite's 8 base64url characters; the range allows a different hash length. */
export const SIGNIN_AB_ASSET_PATTERN = /^\/assets\/(?:signin-ab|viewerPrefs)-[A-Za-z0-9_-]{6,16}\.(?:js|css)$/

/** Flag off, these answer as an unknown path always did: any path whose decoded, lower-cased form names `signin-ab` (Pages
 *  also serves the page at `/SIGNIN-AB`, `//signin-ab`, `/signin-ab/index.html`, `/%73ignin-ab` and more). `/api`, `/auth`
 *  and `/hooks` Functions are not touched. */
function namesSigninAb(pathname: string): boolean {
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // an undecodable path is judged on its raw form
  }
  const lower = decoded.toLowerCase()
  if (/^\/+(?:api|auth|hooks)(?:\/|$)/.test(lower)) return false
  return lower.includes('signin-ab') || pathname.toLowerCase().includes('signin-ab')
}

/** Adds the page's security headers to what `next()` served (a copy: a Pages asset response has immutable headers). */
function secured(served: Response, options: { page: boolean }): Response {
  const out = new Response(served.body, served)
  out.headers.set('Content-Security-Policy', SIGNIN_AB_PAGE_CSP)
  out.headers.set('X-Frame-Options', 'DENY')
  out.headers.set('X-Content-Type-Options', 'nosniff')
  if (options.page) out.headers.set('Cache-Control', 'no-store')
  return out
}

/** The page, with the org's idle-lock minutes written into its `<meta name="signin-idle-lock-minutes">`. */
function pageResponse(served: Response, idleLockMinutes: number): Response {
  const out = secured(served, { page: true })
  if (!(out.headers.get('Content-Type') ?? '').toLowerCase().includes('text/html')) return out
  return new HTMLRewriter()
    .on('meta[name="signin-idle-lock-minutes"]', {
      element(el) {
        el.setAttribute('content', String(idleLockMinutes))
      },
    })
    .transform(out)
}

/** What an unknown path answers: Pages' SPA fallback, the shell `/` serves (status, headers and body of index.html). */
function unknownPathNext(request: Request, env: SigninAbEnv, next: () => Promise<Response>): () => Promise<Response> {
  return () => {
    if (env.ASSETS === undefined) return next()
    const shell = new URL('/', request.url)
    return env.ASSETS.fetch(new Request(shell, { method: request.method, headers: request.headers }))
  }
}

export async function signinAb(
  request: Request,
  env: SigninAbEnv,
  next: () => Promise<Response>,
  options: SigninAbOptions = {},
): Promise<Response | null> {
  const url = new URL(request.url)
  const method = request.method.toUpperCase()
  const read = method === 'GET' || method === 'HEAD'
  const isApi = isSigninAbApiPath(url.pathname)
  const isPage = url.pathname === SIGNIN_AB_PAGE_PATH && read
  const isAsset = read && SIGNIN_AB_ASSET_PATTERN.test(url.pathname)
  const hidden = !isApi && namesSigninAb(url.pathname)
  const carriesSession = !isApi && !isPage && !isAsset && hasSigninAbSessionCookie(request)
  if (!isApi && !isPage && !isAsset && !hidden && !carriesSession) return null
  const insecure = url.protocol === 'http:' && !isLoopbackHost(url.hostname)

  // Off loopback, never serve or set a cookie over plain http: the legacy 308, repeated before any KV read.
  if (insecure && !carriesSession) {
    url.protocol = 'https:'
    return Response.redirect(url.toString(), 308)
  }
  if (insecure) return null

  if (!(await signinAbFlagOn(env))) {
    // Flag off: the page and its assets are not reachable, even signed in. They answer as an unknown path did before this
    // branch: the legacy gate, then the SPA shell. (The shared viewerPrefs chunk is the main app's too and stays as it was.)
    if (hidden) return authGate(request, env, unknownPathNext(request, env, next))
    return null
  }
  // Flag on: a path that merely names signin-ab (and carries no new session) is the legacy gate's, as before.
  if (!isApi && !isPage && !isAsset && !carriesSession) return null

  // The legacy CSRF rule, repeated: a state-changing request whose Origin is not this origin is refused before dispatch.
  if (isApi && !SAFE_METHODS.has(method)) {
    const origin = request.headers.get('Origin')
    if (origin !== null && origin !== url.origin) return refusal(403, 'cross-origin request refused')
  }

  const build = buildSigninAb(request, env, options.clock === undefined ? {} : { clock: options.clock })
  if (!build.ok) {
    // A request that only carries a session cookie falls back to the legacy gate; the routes themselves fail closed.
    if (carriesSession) return null
    return notConfigured(isPage, build.problems)
  }

  if (isPage) return pageResponse(await next(), build.built.idleLockMinutes)
  if (isAsset) return secured(await next(), { page: false })
  if (carriesSession) return signinAbGate(request, env, next, build.built)

  const response = await build.built.handler(request)
  if (url.pathname === `${SIGNIN_AB_BASE_PATH}/sign-out` && method === 'POST') {
    const sweep = sweepDaily(build.built)
    if (options.waitUntil !== undefined) options.waitUntil(sweep)
    else await sweep
  }
  return response
}
