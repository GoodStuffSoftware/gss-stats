// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineSigninPanel } from '@platform/signin-element'
import type { SigninPanelConfig } from '@platform/signin-element'
import { bridgeMethod, localhostTarget, mountPage, panelConfig, readIdleLockMinutes, wantsBridge } from './main'

function loc(href: string): Location {
  const url = new URL(href)
  return { hostname: url.hostname, port: url.port, pathname: url.pathname, search: url.search, hash: url.hash, replace: vi.fn(), assign: vi.fn() } as unknown as Location
}

beforeEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = '<div id="signin-ab-content"></div><signin-panel id="signin-ab-panel"></signin-panel>'
  document.documentElement.className = ''
  globalThis.sessionStorage?.clear()
})

// The unit tests above never mount the real element, and the element refuses any copy key outside signin-core's DEFAULT_COPY
// (it then shows "Sign-in is unavailable" and emits signin-error). This mounts the real element with the shipped panelConfig.
describe('signin-ab page with the real <signin-panel>', () => {
  it('renders the Google button with its label and no config error', async () => {
    const errors: unknown[] = []
    const host = document.getElementById('signin-ab-panel') as HTMLElement & { config?: SigninPanelConfig }
    host.addEventListener('signin-error', (e) => errors.push((e as CustomEvent).detail))
    defineSigninPanel()
    const anonymous = (): Promise<Response> => Promise.resolve(new Response(JSON.stringify({ kind: 'anonymous' }), { status: 200, headers: { 'content-type': 'application/json' } }))
    host.config = { ...panelConfig(undefined), fetch: anonymous as unknown as typeof fetch }
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0))
    expect(errors).toEqual([])
    const shadow = host.shadowRoot as ShadowRoot
    expect(shadow.textContent).not.toContain('Sign-in is unavailable')
    const labels = [...shadow.querySelectorAll('button')].map((b) => b.textContent?.trim())
    expect(labels).toContain('Continue with Google')
  })
})

describe('signin-ab page', () => {
  it('hides its content on a locked state and shows it again after', () => {
    expect(mountPage({ loc: loc('http://localhost:8788/signin-ab') })).toBe(true)
    const panel = document.getElementById('signin-ab-panel')!
    const content = document.getElementById('signin-ab-content')!
    panel.dispatchEvent(new CustomEvent('signin-state', { detail: { state: 'locked', locked: true } }))
    expect(content.hidden).toBe(true)
    panel.dispatchEvent(new CustomEvent('signin-state', { detail: { state: 'signed-in' } }))
    expect(content.hidden).toBe(false)
  })

  it('reads the idle-lock minutes from the meta tag', () => {
    const set = (c: string) => {
      document.head.innerHTML = `<meta name="signin-idle-lock-minutes" content="${c}">`
      return readIdleLockMinutes(document)
    }
    expect(set('15')).toBe(15)
    expect(set('0')).toBeUndefined()
    expect(set('abc')).toBeUndefined()
    expect(set('-5')).toBeUndefined()
    document.head.innerHTML = ''
    expect(readIdleLockMinutes(document)).toBeUndefined()
    expect(panelConfig(15).options?.idleLockMinutes).toBe(15)
    expect(panelConfig(undefined).options).not.toHaveProperty('idleLockMinutes')
    expect(panelConfig(1).base).toBe('/auth/v2')
  })

  it('starts the bridge for ?continue=stats-google, once per minute', () => {
    expect(wantsBridge('?continue=stats-google')).toBe(true)
    expect(wantsBridge('?continue=other')).toBe(false)
    expect(wantsBridge('')).toBe(false)
    const navigate = vi.fn()
    void bridgeMethod(navigate).start({})
    expect(navigate).toHaveBeenCalledWith('/auth/v2/stats-google/start?next=%2F')
    const here = loc('http://localhost:8788/signin-ab?continue=stats-google')
    mountPage({ loc: here })
    mountPage({ loc: here })
    expect(here.assign).toHaveBeenCalledTimes(1)
    expect(here.assign).toHaveBeenCalledWith('/auth/v2/stats-google/start?next=%2F')
  })

  it('redirects 127.0.0.1 to localhost and mounts nothing', () => {
    expect(localhostTarget(loc('http://127.0.0.1:8788/signin-ab?continue=stats-google#x'))).toBe('http://localhost:8788/signin-ab?continue=stats-google#x')
    expect(localhostTarget(loc('http://localhost:8788/signin-ab'))).toBeNull()
    const here = loc('http://127.0.0.1:8788/signin-ab')
    expect(mountPage({ loc: here })).toBe(false)
    expect(here.replace).toHaveBeenCalledWith('http://localhost:8788/signin-ab')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })
})
