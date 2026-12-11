import { ref } from 'vue'
import { viewOnly } from './lib/viewOnly'

// Sign-in is enforced server-side by functions/_middleware.ts (Google sign-in; see
// README "Auth"). When the session lapses while the SPA is open, every /api/* call
// starts failing. Rather than show that on every chart, we detect it once and prompt
// a re-sign-in. Two shapes are recognised:
//   - 401 JSON from our own auth gate (the normal case), and
//   - an opaque cross-origin redirect, which is what an expired Cloudflare Access
//     session looked like (kept while Access is still in front during the rollout).
export const sessionExpired = ref(false)

// The signed-in account, from GET /auth/me (null until known, or under `npm run dev`
// where no Functions run).
export const signedInEmail = ref<string | null>(null)

// True only for genuine network-level failures (TypeError), not HTTP errors like
// "stats 500: …", which come back as readable responses.
export function isNetworkError(e: any): boolean {
  return e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(e?.message ?? '')
}

// True for an HTTP 401 surfaced by the API helpers as "<name> 401: …".
export function isAuthError(e: any): boolean {
  return /^\w+ 401:/.test(e?.message ?? '')
}

let probing = false
// Confirm with a manual-redirect probe so a transient blip doesn't false-trigger the
// banner: 401 = our gate says signed out; an opaque redirect (status 0) = Access.
export async function checkSessionExpired(): Promise<void> {
  if (sessionExpired.value || probing) return
  probing = true
  try {
    const res = await fetch('/api/config', { redirect: 'manual', cache: 'no-store' })
    if (res.status === 401 || res.type === 'opaqueredirect' || res.status === 0) sessionExpired.value = true
  } catch {
    // probe itself failed — can't be sure it's auth; leave the banner off
  } finally {
    probing = false
  }
}

export function reauth(): void {
  // A full document load hits the auth gate, which redirects to Google sign-in and
  // then back here with a fresh session cookie.
  location.reload()
}

// The account menu and the app shell both ask on load: they share one in-flight request.
let identityInFlight: Promise<void> | null = null
export function loadIdentity(): Promise<void> {
  identityInFlight ??= fetchIdentity().finally(() => {
    identityInFlight = null
  })
  return identityInFlight
}

async function fetchIdentity(): Promise<void> {
  try {
    const res = await fetch('/auth/me', { cache: 'no-store' })
    if (res.status === 401) {
      sessionExpired.value = true
      return
    }
    if (!res.ok) return
    const data = (await res.json()) as { email?: unknown; role?: unknown; via?: unknown; idleLockMinutes?: unknown }
    // A new-panel (sign-in A/B) session: report the person's input so the server's idle lock follows it, not background polling.
    if (data?.via === 'signin-ab') {
      const minutes = Number(data.idleLockMinutes)
      startActivityReports(undefined, Number.isFinite(minutes) && minutes > 0 ? minutes : undefined)
    }
    signedInEmail.value = typeof data?.email === 'string' ? data.email : null
    // Only an explicit "viewer" turns the edit controls off; the server enforces it either way.
    viewOnly.value = data?.role === 'viewer'
  } catch {
    // no Functions (vite-only dev) or offline — just don't show the account
  }
}

// ---- Idle lock (sign-in A/B) -------------------------------------------------------------------
// The server locks a new-panel session after a quiet spell and answers 423 `session-locked` to every call. Background
// requests (/auth/me, /build-id.json, live refetches) never count as activity, so the SPA reports the person's own input
// (at most once every min(60 s, a third of the lock window), so a person who keeps working never hits the lock) and, on a
// 423, goes to the sign-in page, which shows the unlock view. While reports run, a 60 s check of /auth/me (which never counts
// as activity) finds a lock that fell while the page sat unattended. A legacy session never answers 423 and never starts
// the reports: none of this runs.
export const SIGNIN_PAGE = '/signin-ab'
export const ACTIVITY_URL = '/auth/v2/activity'
export const ACTIVITY_EVERY_MS = 60_000
export const LOCK_CHECK_EVERY_MS = 60_000
/** How often input is reported: at most 60 s and at most a third of the lock window (20 s when the window is not known). */
export function reportEveryMs(idleLockMinutes?: number): number {
  return Math.min(ACTIVITY_EVERY_MS, idleLockMinutes === undefined ? ACTIVITY_EVERY_MS / 3 : (idleLockMinutes * 60_000) / 3)
}
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

function sameOrigin(url: string): boolean {
  if (url === '') return true
  try {
    return new URL(url, location.href).origin === location.origin
  } catch {
    return false
  }
}

/** Wraps `window.fetch`: a same-origin 423 `session-locked` answer navigates the top-level page to the sign-in page. Once only. */
export function installLockGuard(navigate: (path: string) => void = (path) => location.assign(path)): void {
  const original = window.fetch.bind(window)
  let leaving = false
  window.fetch = async (input, init) => {
    const res = await original(input, init)
    if (res.status === 423 && !leaving && sameOrigin(res.url)) {
      let locked = false
      try {
        locked = ((await res.clone().json()) as { error?: unknown } | null)?.error === 'session-locked'
      } catch {
        // not our JSON answer
      }
      if (locked) {
        leaving = true
        navigate(SIGNIN_PAGE)
      }
    }
    return res
  }
}

let reporting = false
/** Reports user input to the server, at most once per reportEveryMs(idleLockMinutes), while a new-panel session is active; the first input is
 *  reported at once. Also checks the lock every LOCK_CHECK_EVERY_MS while the tab is visible. Idempotent. */
export function startActivityReports(now: () => number = () => Date.now(), idleLockMinutes?: number): () => void {
  if (reporting) return stopReports
  reporting = true
  const every = reportEveryMs(idleLockMinutes)
  let last = 0
  const onInput = (): void => {
    const t = now()
    if (last !== 0 && t - last < every) return
    last = t
    fetch(ACTIVITY_URL, { method: 'POST', cache: 'no-store', credentials: 'same-origin' }).catch(() => {
      last = 0 // not delivered: the next input tries again
    })
  }
  // GET /auth/me answers 423 once the session is locked (the guard then navigates) and never counts as activity.
  const checkLock = (): void => {
    if (document.visibilityState === 'hidden') return
    fetch('/auth/me', { cache: 'no-store', credentials: 'same-origin' }).catch(() => {})
  }
  const timer = setInterval(checkLock, LOCK_CHECK_EVERY_MS)
  document.addEventListener('visibilitychange', checkLock)
  for (const name of ACTIVITY_EVENTS) document.addEventListener(name, onInput, { passive: true })
  stopReports = () => {
    for (const name of ACTIVITY_EVENTS) document.removeEventListener(name, onInput)
    document.removeEventListener('visibilitychange', checkLock)
    clearInterval(timer)
    reporting = false
  }
  return stopReports
}
let stopReports: () => void = () => {}
