// The sign-in A/B's per-request wiring (T8 plan, Decisions 2, 5, 6, 7). One deps object per request: the D1 stores,
// the `stats-google` bridge wrapped in `allowRole` (built per request because a provider receives no Request), the
// origin of this deployment and the org policy. Everything that can be wrong with the configuration is reported as
// the NAMES of the variables, never their values, and the caller answers 503 (fail closed).
import { defineSignIn } from '@platform/signin-core'
import type { MethodModule } from '@platform/signin-core'
import { POLICY_LIMITS, checkSession, createAuthHandler, resolveRelyingParty, systemClock } from '@platform/signin-server'
import type { AuthHandlerDeps, Clock, OrgLookup, RateLimitStore } from '@platform/signin-server'
import { b64urlDecode, devBypassEmail, isLoopbackHost, readAuthConfig } from '../auth'
import type { AuthEnv } from '../auth'
import { allowRole } from './providers/allowRole'
import { STATS_GOOGLE_ID, createStatsGoogleProvider } from './providers/statsGoogle'
import { createD1AuditPort } from './stores/audit'
import type { D1AuditPort } from './stores/audit'
import { createD1ChallengeStore } from './stores/challenges'
import { createD1CredentialStore } from './stores/credentials'
import { createD1RateLimitStore } from './stores/rateLimits'
import type { D1RateLimitStore } from './stores/rateLimits'
import { createD1SessionPort } from './stores/sessions'
import type { D1SessionPort } from './stores/sessions'
import { createD1UserDirectory } from './stores/users'
import type { D1Like } from './testing/sqliteD1'

/** The KV key (in STATS_CONFIG) that switches the A/B on: only the exact value `on` does. */
export const SIGNIN_AB_FLAG_KEY = 'signin:ab'
export const SIGNIN_AB_FLAG_ON = 'on'
/** Routes: the handler lives under `/auth/v2` (`/auth/me` and `/auth/logout` belong to the legacy login), the page at `/signin-ab`. */
export const SIGNIN_AB_BASE_PATH = '/auth/v2'
export const SIGNIN_AB_PAGE_PATH = '/signin-ab'
/** Cookie prefix: `__Host-gssab-session|attempt|next|pending|passkey` on https (the legacy names are `__Host-gss_*`). */
export const SIGNIN_AB_COOKIE_PREFIX = 'gssab'
export const SIGNIN_AB_PRODUCTION_ORIGIN = 'https://stats.goodstuff.software'
export const SIGNIN_AB_PASSKEY_METHOD = 'passkey'
const ENVIRONMENT = 'gss-stats'
const HMAC_NAMESPACE = 'gss-stats-signin-ab'
const RP_NAME = 'Good Stuff Stats'
const MIN_SECRET_BYTES = 32
const SWEEP_KEY = 'signin-ab:sweep'
const DAY_MS = 24 * 60 * 60 * 1000

/** The slice of the Pages env this module reads (the legacy auth settings come in through AuthEnv). */
export interface SigninAbEnv extends AuthEnv {
  /** The D1 database `gss-stats-signin`. */
  gss_signin?: D1Like
  /** 32 random bytes, base64url. A Pages secret. */
  SIGNIN_AB_SECRET?: string
  /** Local dev only: `http://localhost:<port>`. Ignored on a deployed host. */
  SIGNIN_AB_ORIGIN?: string
  /** The idle lock, in minutes (a plain var in wrangler.toml). */
  SIGNIN_AB_IDLE_LOCK_MINUTES?: string
  /** Set by `[env.preview]` only. */
  PREVIEW_HOST?: string
  /** The Pages static-asset binding (present in every Pages Function; the flag-off page answer reads the SPA shell through it). */
  ASSETS?: { fetch(request: Request): Promise<Response> }
}

/** Is the A/B on? Only the exact KV value `on`. A KV failure reads as off, so today's behaviour is what a failure falls back to. */
export async function signinAbFlagOn(env: AuthEnv): Promise<boolean> {
  try {
    return (await env.STATS_CONFIG?.get(SIGNIN_AB_FLAG_KEY)) === SIGNIN_AB_FLAG_ON
  } catch {
    return false
  }
}

export interface SigninAbBuilt {
  deps: AuthHandlerDeps
  /** `createAuthHandler(deps)`: every `/auth/v2/*` route. */
  handler: (request: Request) => Promise<Response>
  origin: string
  /** The validated SIGNIN_AB_IDLE_LOCK_MINUTES (the page's `<meta>` value). */
  idleLockMinutes: number
  sessions: D1SessionPort
  audit: D1AuditPort
  rateLimits: D1RateLimitStore
}
export type SigninAbBuild = { ok: true; built: SigninAbBuilt } | { ok: false; problems: string[] }

/** The origin this deployment signs in on, from the request host and config only, or null (this deployment does not mount the A/B). */
export function originFor(url: URL, env: SigninAbEnv): { origin: string } | { problem: string } | null {
  if (url.hostname === new URL(SIGNIN_AB_PRODUCTION_ORIGIN).hostname) return { origin: SIGNIN_AB_PRODUCTION_ORIGIN }
  const preview = env.PREVIEW_HOST
  if (typeof preview === 'string' && preview !== '' && url.hostname === preview) return { origin: `https://${preview}` }
  if (isLoopbackHost(url.hostname)) {
    const raw = env.SIGNIN_AB_ORIGIN
    if (typeof raw !== 'string' || !/^http:\/\/localhost:[0-9]{1,5}$/.test(raw)) return { problem: 'SIGNIN_AB_ORIGIN must be http://localhost:<port>' }
    return { origin: raw }
  }
  return null
}

function idleLockMinutes(raw: string | undefined): number | null {
  const limits = POLICY_LIMITS.idleLockMinutes
  if (raw === undefined || raw === '') return limits.default
  if (!/^[0-9]{1,3}$/.test(raw)) return null
  const n = Number(raw)
  return n >= limits.min && n <= limits.max ? n : null
}

// Server-side the methods are ids and kinds only; the browser half is the sign-in element.
const methods: MethodModule[] = [
  { id: STATS_GOOGLE_ID, kind: 'redirect', start: async () => ({ status: 'started' }) },
  { id: SIGNIN_AB_PASSKEY_METHOD, kind: 'passkey', start: async () => ({ status: 'started' }) },
]
const METHOD_IDS = methods.map((m) => m.id)
const SIGNIN_CONFIG = defineSignIn({ environments: { [ENVIRONMENT]: { allow: METHOD_IDS, mfaRequired: false } }, orgSelection: true, methods })

/** One deps object for this request. `{ ok: false }` lists the variable names that are missing or bad, never a value. */
export function buildSigninAb(request: Request, env: SigninAbEnv, options: { clock?: Clock } = {}): SigninAbBuild {
  const clock = options.clock ?? systemClock
  const url = new URL(request.url)
  const problems: string[] = []
  const where = originFor(url, env)
  if (where === null) return { ok: false, problems: ['host'] }
  if ('problem' in where) problems.push(where.problem)
  const legacy = readAuthConfig(env)
  if (!legacy.ok) problems.push(...legacy.problems)
  const db = env.gss_signin
  if (db === undefined || db === null || typeof db.prepare !== 'function') problems.push('gss_signin (D1 binding) is missing')
  const secret = typeof env.SIGNIN_AB_SECRET === 'string' ? b64urlDecode(env.SIGNIN_AB_SECRET) : null
  if (secret === null || secret.length < MIN_SECRET_BYTES) problems.push(`SIGNIN_AB_SECRET must be at least ${MIN_SECRET_BYTES} base64url bytes`)
  const lock = idleLockMinutes(env.SIGNIN_AB_IDLE_LOCK_MINUTES)
  if (lock === null) problems.push('SIGNIN_AB_IDLE_LOCK_MINUTES must be a whole number of minutes in range')
  if (problems.length > 0 || !('origin' in where) || !legacy.ok || db == null || secret === null || lock === null) return { ok: false, problems }

  try {
    const { origin } = where
    const users = createD1UserDirectory(db)
    const challenges = createD1ChallengeStore({ db, clock })
    const sessions = createD1SessionPort({ db, clock })
    const audit = createD1AuditPort({ db })
    const rateLimits = createD1RateLimitStore({ db, clock })
    const credentials = createD1CredentialStore(db)
    const provider = allowRole(createStatsGoogleProvider({ request, env }), {
      config: legacy.config,
      viewers: env.STATS_CONFIG,
      devBypass: devBypassEmail(env, url),
      users,
    })
    const org: OrgLookup = {
      status: 'found',
      org: {
        mfaRequired: false,
        methods: METHOD_IDS,
        factors: ['passkey'],
        stepUpFreshMinutes: POLICY_LIMITS.stepUpFreshMinutes.default,
        sessionIdleMinutes: POLICY_LIMITS.sessionIdleMinutes.default,
        sessionMaxHours: POLICY_LIMITS.sessionMaxHours.default,
        idleLockMinutes: lock,
      },
    }
    const deps: AuthHandlerDeps = {
      config: SIGNIN_CONFIG,
      environment: ENVIRONMENT,
      providers: [provider],
      allowedOrigins: [origin],
      secret,
      hmacNamespace: HMAC_NAMESPACE,
      cookiePrefix: SIGNIN_AB_COOKIE_PREFIX,
      basePath: SIGNIN_AB_BASE_PATH,
      signInPath: SIGNIN_AB_PAGE_PATH,
      clock,
      challenges,
      sessions,
      audit,
      users,
      rateLimits,
      clientAddress: (req) => req.headers.get('CF-Connecting-IP') ?? 'unknown',
      orgLookup: async () => org,
      passkey: { credentials, rpName: RP_NAME, relyingParty: resolveRelyingParty({ family: 'own', origins: [origin] }) },
    }
    return { ok: true, built: { deps, handler: createAuthHandler(deps), origin, idleLockMinutes: lock, sessions, audit, rateLimits } }
  } catch {
    return { ok: false, problems: ['sign-in A/B configuration'] }
  }
}

/** For the gate (L8): the live new-panel session behind the request's cookie, or null; `locked` per the org's idle lock. Never read the bare cookie. */
export function checkSigninAbSession(request: Request, built: SigninAbBuilt): ReturnType<typeof checkSession> {
  return checkSession(request, built.deps)
}

/**
 * Retention, at most once a day with no cron: the first caller in each 24-hour window (the window is a D1 row) deletes audit rows
 * older than 90 days, expired challenges and sessions, and rate-limit windows that ended over a day ago. Called on the sign-out path. Never throws; a sweep that fails is retried
 * by the next sign-out only after the window ends, which is fine for housekeeping.
 */
export async function sweepDaily(built: SigninAbBuilt, now: number = built.deps.clock.now()): Promise<void> {
  try {
    const window = await built.rateLimits.increment(SWEEP_KEY, DAY_MS)
    if (window.count !== 1) return
    await Promise.all([built.audit.sweep(now), built.sessions.sweep(now), built.rateLimits.sweep(now)])
  } catch (err) {
    console.error(`signin-ab: sweep failed: ${String((err as Error)?.message ?? err)}`)
  }
}
