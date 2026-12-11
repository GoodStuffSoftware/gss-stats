// The `stats-google` bridge: the sign-in panel's way to reuse a person who is already signed in through the legacy
// Google login (T8 plan, Decision 4). It never talks to Google. `start` checks the legacy session cookie, files a
// 5-minute single-use attempt in the challenge store, and redirects to its own callback with an opaque signed state
// and token. `finish` takes the attempt once, checks the token, and re-reads the legacy session at that moment: the
// identity comes from that live session, never from the URL. The email and the subject are not in any URL.
//
// A provider only receives the route's query and context (no Request), so the provider is built per request and
// closes over the request it serves. Pattern lifted from the platform pilot's dev provider.
import { CHALLENGE_TTL_MS, Refusal, Unavailable, hashId, normalizeEmail, randomToken, sameSecret } from '@platform/signin-server'
import type { Hmac, ProviderContext, ProviderInput, SignInProvider, VerifiedIdentity } from '@platform/signin-server'
import { devBypassEmail, readAuthConfig, readSession } from '../../auth'
import type { AuthConfig, AuthEnv } from '../../auth'

export const STATS_GOOGLE_ID = 'stats-google'
/** The identity's provider: a legacy Google subject, so the user link key is `google:<sub>`. */
export const STATS_GOOGLE_IDENTITY_PROVIDER = 'google'
export const STATS_GOOGLE_ISSUER = 'gss-stats:stats-google'
export const STATS_GOOGLE_AUDIENCE = 'gss-stats:signin-ab'
/** The sub the loopback dev bypass signs in as. */
export const DEV_BYPASS_SUBJECT = 'dev-bypass'
/** Where `start` sends someone with no legacy session; the sign-in page restarts the bridge after Google returns. */
export const STATS_GOOGLE_RETURN = '/signin-ab?continue=stats-google'
const LEGACY_LOGIN = '/auth/google/login'
const CALLBACK_PATH = `/auth/v2/${STATS_GOOGLE_ID}/callback`

const STATE_PREFIX = 'sg.'
const BINDING_PURPOSE = 'stats-google-attempt-binding'
const TOKEN_PURPOSE = 'stats-google-token'
const TOKEN_VERSION = 'v1'
const MIN_BINDING_LENGTH = 16
const CLOCK_SKEW_SECONDS = 60

export interface LegacyIdentity {
  email: string
  sub: string
}

export interface StatsGoogleOptions {
  /** The request this provider instance serves: its legacy session cookie and host decide everything. */
  request: Request
  /** The Pages env: the legacy auth settings (a bad one makes the provider Unavailable) and AUTH_DEV_BYPASS. */
  env: AuthEnv
  /** Resolves the legacy session on each call. Tests inject one; the default is `readSession` plus the loopback bypass. */
  legacySession?: (request: Request, nowMs: number) => Promise<LegacyIdentity | null>
}

interface TokenClaims {
  iss: string
  aud: string
  iat: number
  exp: number
  nbf?: number
  nonce: string
  email_verified: boolean
}

function b64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function unb64(text: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4))
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
  } catch {
    return null
  }
}

/** `v1.<claims>.<mac>`: the claims carry no identity, only the attempt's nonce and timing. */
export async function sealStatsGoogleToken(hmac: Hmac, claims: Record<string, unknown>): Promise<string> {
  const body = `${TOKEN_VERSION}.${b64(JSON.stringify(claims))}`
  return `${body}.${await hmac.sign(TOKEN_PURPOSE, body)}`
}

async function openToken(hmac: Hmac, token: string): Promise<Record<string, unknown>> {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) throw new Refusal('malformed', 'not a token this provider issued')
  if (!(await hmac.verify(TOKEN_PURPOSE, `${parts[0]}.${parts[1]}`, parts[2]!))) throw new Refusal('signature', 'signature does not verify')
  const json = unb64(parts[1]!)
  let claims: unknown
  try {
    claims = json === null ? null : JSON.parse(json)
  } catch {
    claims = null
  }
  if (claims === null || typeof claims !== 'object' || Array.isArray(claims)) throw new Refusal('malformed', 'not a valid token')
  return claims as Record<string, unknown>
}

/** The legacy session, or the loopback dev bypass. `devBypassEmail` is null unless the flag is "1" AND the host is loopback. */
export function defaultLegacySession(env: AuthEnv, config: AuthConfig): (request: Request, nowMs: number) => Promise<LegacyIdentity | null> {
  return async (request, nowMs) => {
    const bypass = devBypassEmail(env, new URL(request.url))
    if (bypass !== null) return { email: bypass, sub: DEV_BYPASS_SUBJECT }
    const session = await readSession(request, config, nowMs, env.STATS_CONFIG)
    return session === null ? null : { email: session.email, sub: session.sub }
  }
}

export function createStatsGoogleProvider(options: StatsGoogleOptions): SignInProvider {
  const { request, env } = options
  const parsed = readAuthConfig(env)

  function configured(): AuthConfig {
    if (!parsed.ok) {
      const variable = parsed.problems[0]?.split(' ')[0] ?? 'SESSION_SECRET'
      throw new Unavailable(`stats sign-in is not configured: ${parsed.problems.join('; ')}`, variable)
    }
    return parsed.config
  }

  /** A legacy-session read that fails (the KV is down) is not "signed out": it fails closed as Unavailable. */
  async function readLegacy(config: AuthConfig, nowMs: number): Promise<LegacyIdentity | null> {
    try {
      return await (options.legacySession ?? defaultLegacySession(env, config))(request, nowMs)
    } catch {
      throw new Unavailable('the legacy session could not be read')
    }
  }

  return {
    id: STATS_GOOGLE_ID,
    kind: 'redirect',

    async start(ctx: ProviderContext): Promise<Response> {
      const config = configured()
      if (ctx.binding.length < MIN_BINDING_LENGTH) throw new TypeError('start: the attempt binding must be an opaque random string')
      const origin = new URL(request.url).origin
      const now = ctx.clock.now()
      const session = await readLegacy(config, now)
      if (session === null) {
        // `next` is the page that restarts the bridge; the legacy safeNext keeps it (it only refuses /auth/*).
        const login = new URL(LEGACY_LOGIN, origin)
        login.searchParams.set('next', STATS_GOOGLE_RETURN)
        return new Response(null, { status: 302, headers: { Location: login.toString(), 'Cache-Control': 'no-store' } })
      }
      const stateBody = `${STATE_PREFIX}${randomToken(24)}`
      const state = `${stateBody}.${await ctx.hmac.sign(BINDING_PURPOSE, `${stateBody}\0${ctx.binding}`)}`
      const nonce = randomToken(32)
      const target = new URL(CALLBACK_PATH, origin)
      await ctx.challenges.put({
        id: state,
        challenge: nonce,
        purpose: 'sign-in',
        sessionIdHash: await hashId(ctx.binding),
        rpId: target.hostname,
        origin: target.origin,
        expiresAt: now + CHALLENGE_TTL_MS,
      })
      const iat = Math.floor(now / 1000)
      const claims: TokenClaims = {
        iss: STATS_GOOGLE_ISSUER,
        aud: STATS_GOOGLE_AUDIENCE,
        iat,
        exp: iat + CHALLENGE_TTL_MS / 1000,
        nonce,
        email_verified: true, // the legacy login only ever admits a verified Google email
      }
      target.searchParams.set('code', await sealStatsGoogleToken(ctx.hmac, { ...claims }))
      target.searchParams.set('state', state)
      return new Response(null, { status: 302, headers: { Location: target.toString(), 'Cache-Control': 'no-store' } })
    },

    async finish(input: ProviderInput, ctx: ProviderContext): Promise<VerifiedIdentity> {
      const config = configured()
      const query = input.query
      const state = query.get('state')
      if (!state) throw new Refusal('malformed', 'callback carries no state')
      if (!state.startsWith(STATE_PREFIX)) throw new Refusal('nonce', 'state is not one this provider issued')
      const dot = state.lastIndexOf('.')
      if (dot <= STATE_PREFIX.length || !(await ctx.hmac.verify(BINDING_PURPOSE, `${state.slice(0, dot)}\0${ctx.binding}`, state.slice(dot + 1)))) {
        throw new Refusal('nonce', 'callback came from another browser')
      }
      const taken = await ctx.challenges.take(state)
      if (!taken.ok) throw new Refusal(taken.reason === 'used' ? 'replay' : taken.reason === 'expired' ? 'expired' : 'nonce', `attempt ${taken.reason}`)
      const attempt = taken.record
      if (attempt.purpose !== 'sign-in') throw new Refusal('nonce', 'attempt is not a sign-in attempt')
      if (!sameSecret(attempt.sessionIdHash ?? '', await hashId(ctx.binding))) throw new Refusal('nonce', 'callback came from another browser')
      const code = query.get('code')
      if (!code) throw new Refusal('malformed', 'callback carries no code')

      const nowMs = ctx.clock.now()
      const now = Math.floor(nowMs / 1000)
      const claims = await openToken(ctx.hmac, code)
      if (claims.iss !== STATS_GOOGLE_ISSUER) throw new Refusal('issuer', 'wrong issuer')
      if (claims.aud !== STATS_GOOGLE_AUDIENCE) throw new Refusal('audience', 'wrong audience')
      if (typeof claims.exp !== 'number' || typeof claims.iat !== 'number') throw new Refusal('malformed', 'token has no timing')
      if (claims.exp + CLOCK_SKEW_SECONDS <= now) throw new Refusal('expired', 'token expired')
      if (claims.iat > now + CLOCK_SKEW_SECONDS) throw new Refusal('not-yet-valid', 'token issued in the future')
      if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now + CLOCK_SKEW_SECONDS)) throw new Refusal('not-yet-valid', 'token not yet valid')
      if (typeof claims.nonce !== 'string' || !sameSecret(claims.nonce, attempt.challenge)) throw new Refusal('nonce', 'token does not carry the nonce of this attempt')
      if (claims.email_verified !== true) throw new Refusal('email-unverified', 'email is not verified')

      // Re-check the legacy session now: signing out, a removed allowlist entry or a deleted viewer key ends the bridge.
      const session = await readLegacy(config, nowMs)
      if (session === null) throw new Refusal('no-session', 'the stats sign-in is no longer valid')
      if (typeof session.sub !== 'string' || session.sub === '') throw new Refusal('malformed', 'no subject')
      const email = normalizeEmail(session.email)
      if (email === null) throw new Refusal('malformed', 'email is not plain printable ASCII')
      return { provider: STATS_GOOGLE_IDENTITY_PROVIDER, subject: session.sub, email, emailVerified: true }
    },
  }
}
