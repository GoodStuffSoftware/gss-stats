// The sign-in A/B page: the shared <signin-panel> against the new /auth/v2 routes, themed from the stats tokens.
import { defineSignIn } from '@platform/signin-core'
import type { MethodModule } from '@platform/signin-core'
import { passkey } from '@platform/signin-core/methods/passkey'
import { defineSigninPanel } from '@platform/signin-element'
import type { SigninPanelConfig } from '@platform/signin-element'
import { readDarkPref } from '../lib/viewerPrefs'
import '../style.css'
import './theme.css'

export const BASE_PATH = '/auth/v2'
export const ENVIRONMENT = 'stats'
export const IDLE_LOCK_META = 'signin-idle-lock-minutes'
const BRIDGE_ID = 'stats-google'
const BRIDGE_TRIED_KEY = 'signin-ab:bridge-tried'
// A bridge start tried this recently is not repeated, so a failing bridge cannot loop through the legacy login.
const BRIDGE_RETRY_MS = 60_000


/** 127.0.0.1 and [::1] cannot sign in (the relying party id and cookies are `localhost`): the same page on `localhost`, or null. */
export function localhostTarget(loc: Pick<Location, 'hostname' | 'port' | 'pathname' | 'search' | 'hash'>): string | null {
  if (loc.hostname !== '127.0.0.1' && loc.hostname !== '[::1]') return null
  const port = loc.port === '' ? '' : `:${loc.port}`
  return `http://localhost${port}${loc.pathname}${loc.search}${loc.hash}`
}

/** The idle-lock minutes the serving Function wrote into the page; undefined (no idle lock) when absent or not a positive integer. */
export function readIdleLockMinutes(doc: Document): number | undefined {
  const raw = doc.querySelector(`meta[name="${IDLE_LOCK_META}"]`)?.getAttribute('content')?.trim() ?? ''
  if (!/^\d{1,6}$/.test(raw)) return undefined
  const n = Number(raw)
  return n > 0 ? n : undefined
}

/** True for `?continue=stats-google`: the legacy login sent the user back to finish the bridge. */
export function wantsBridge(search: string): boolean {
  return new URLSearchParams(search).get('continue') === BRIDGE_ID
}

/** The bridge method: a redirect to this app's own start route, which mints a new-panel session from a valid legacy one. */
export function bridgeMethod(navigate: (url: string) => void = (url) => globalThis.location.assign(url)): MethodModule {
  return {
    id: BRIDGE_ID,
    kind: 'redirect',
    start() {
      navigate(`${BASE_PATH}/${BRIDGE_ID}/start?next=%2F`)
      return Promise.resolve({ status: 'started' })
    },
  }
}

export function panelConfig(idleLockMinutes: number | undefined, navigate?: (url: string) => void): SigninPanelConfig {
  const methods: MethodModule[] = [bridgeMethod(navigate), passkey({ family: 'own', basePath: BASE_PATH })]
  const ids = methods.map((m) => m.id)
  return {
    install: defineSignIn({ environments: { [ENVIRONMENT]: { allow: ids, mfaRequired: false } }, methods }),
    environment: ENVIRONMENT,
    base: BASE_PATH,
    options: {
      returnTo: '/',
      ...(idleLockMinutes === undefined ? {} : { idleLockMinutes }),
      // The element detects nothing itself: without `capabilities` the passkey method and the backup offer never show.
      capabilities: { webauthn: typeof globalThis.PublicKeyCredential !== 'undefined', apple: false },
    },
    // The element has no per-method label and rejects copy keys outside signin-core's DEFAULT_COPY ("unknown copy key",
    // shown as "Sign-in is unavailable"). A method id without its own key (stats-google) falls back to `method.link`, so
    // that key is the sanctioned label. The passkey method has its own key and is not affected.
    copy: { 'method.link': 'Continue with Google' },
  }
}

function startBridgeOnce(navigate: () => void): void {
  try {
    const last = Number(globalThis.sessionStorage?.getItem(BRIDGE_TRIED_KEY) ?? 0)
    if (Date.now() - last < BRIDGE_RETRY_MS) return
    globalThis.sessionStorage?.setItem(BRIDGE_TRIED_KEY, String(Date.now()))
  } catch {
    // Storage blocked: the redirect still runs once per page load.
  }
  navigate()
}

export interface MountDeps {
  readonly doc?: Document
  readonly loc?: Location
}

/** Wire the page. Returns false when the page was sent to `localhost` instead. */
export function mountPage({ doc = document, loc = globalThis.location }: MountDeps = {}): boolean {
  const elsewhere = localhostTarget(loc)
  if (elsewhere !== null) {
    loc.replace(elsewhere)
    return false
  }
  doc.documentElement.classList.toggle('dark', readDarkPref())

  defineSigninPanel()
  const panel = doc.getElementById('signin-ab-panel') as HTMLElement & { config?: SigninPanelConfig }
  const content = doc.getElementById('signin-ab-content')
  // The element cannot hide the host's own content: it says so (`locked`) and the page hides the rest while the lock screen shows.
  panel.addEventListener('signin-state', (event) => {
    const detail = (event as CustomEvent<{ locked?: true }>).detail
    if (content) content.hidden = detail?.locked === true
  })
  panel.config = panelConfig(readIdleLockMinutes(doc), (url) => loc.assign(url))

  if (wantsBridge(loc.search)) startBridgeOnce(() => void bridgeMethod((url) => loc.assign(url)).start({}))
  return true
}

if (document.getElementById('signin-ab-panel')) mountPage()
