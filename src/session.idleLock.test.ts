// @vitest-environment happy-dom
//
// The sign-in A/B's idle lock in the main SPA: a 423 `session-locked` answer navigates to /signin-ab; user input is reported
// (once a minute) only for a new-panel session; a legacy session makes no activity calls.
import { afterEach, describe, expect, it, vi } from 'vitest'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let current: typeof import('./session') | undefined
afterEach(() => {
  current?.startActivityReports()()
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function fresh() {
  vi.resetModules()
  current = await import('./session')
  return current
}

describe('423 handling', () => {
  it('a session-locked answer navigates to /signin-ab, once', async () => {
    const mod = await fresh()
    const stub = vi.fn(async () => json(423, { error: 'session-locked' }))
    window.fetch = stub as unknown as typeof fetch
    const navigate = vi.fn()
    mod.installLockGuard(navigate)
    await fetch('/api/sites')
    await fetch('/api/stats')
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith('/signin-ab')
  })
  it('a 423 session-locked answer from another origin does not navigate', async () => {
    const mod = await fresh()
    const other = json(423, { error: 'session-locked' })
    Object.defineProperty(other, 'url', { value: 'https://other.example/api/x' })
    window.fetch = vi.fn(async () => other) as unknown as typeof fetch
    const navigate = vi.fn()
    mod.installLockGuard(navigate)
    await fetch('https://other.example/api/x')
    expect(navigate).not.toHaveBeenCalled()
    const same = json(423, { error: 'session-locked' })
    Object.defineProperty(same, 'url', { value: location.origin + '/api/sites' })
    window.fetch = vi.fn(async () => same) as unknown as typeof fetch
    mod.installLockGuard(navigate)
    await fetch('/api/sites')
    expect(navigate).toHaveBeenCalledWith('/signin-ab')
  })
  it('other answers (200, 401, a 423 that is not ours) do not navigate', async () => {
    const mod = await fresh()
    const answers = [json(200, {}), json(401, { error: 'unauthorized' }), new Response('x', { status: 423 })]
    window.fetch = vi.fn(async () => answers.shift()!) as unknown as typeof fetch
    const navigate = vi.fn()
    mod.installLockGuard(navigate)
    for (let i = 0; i < 3; i++) await fetch('/api/sites')
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe('activity reports', () => {
  const press = () => document.dispatchEvent(new Event('keydown'))

  it('a new-panel session reports input at most once a minute (window of 15 min)', async () => {
    const mod = await fresh()
    const stub = vi.fn(async (url: string) => (url === '/auth/me' ? json(200, { email: 'a@example.com', via: 'signin-ab', idleLockMinutes: 15 }) : new Response(null, { status: 204 })))
    vi.stubGlobal('fetch', stub)
    let t = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => t)
    await mod.loadIdentity()
    const posts = () => stub.mock.calls.filter((c) => c[0] === '/auth/v2/activity').length
    press()
    press()
    expect(posts()).toBe(1)
    t += 30_000
    press()
    expect(posts()).toBe(1)
    t += 31_000
    press()
    expect(posts()).toBe(2)
    expect((stub.mock.calls as unknown as [string, RequestInit][]).find((c) => c[0] === '/auth/v2/activity')![1]).toMatchObject({ method: 'POST' })
    vi.restoreAllMocks()
  })

  it('the report interval is at most a third of the lock window: a 1 minute window reports every 20 s', async () => {
    const mod = await fresh()
    expect(mod.reportEveryMs(1)).toBe(20_000)
    expect(mod.reportEveryMs(3)).toBe(60_000)
    expect(mod.reportEveryMs(15)).toBe(60_000)
    expect(mod.reportEveryMs(undefined)).toBeLessThanOrEqual(20_000)
    const stub = vi.fn(async (url: string) => (url === '/auth/me' ? json(200, { email: 'a@example.com', via: 'signin-ab', idleLockMinutes: 1 }) : new Response(null, { status: 204 })))
    vi.stubGlobal('fetch', stub)
    let t = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => t)
    await mod.loadIdentity()
    const posts = () => stub.mock.calls.filter((c) => c[0] === '/auth/v2/activity').length
    press()
    expect(posts()).toBe(1) // the first input is reported at once
    t += 19_000
    press()
    expect(posts()).toBe(1)
    t += 2_000
    press()
    expect(posts()).toBe(2)
    vi.restoreAllMocks()
  })

  it('while reports run, a 60 s check of /auth/me finds the lock and the guard navigates; a hidden tab skips it', async () => {
    vi.useFakeTimers()
    try {
      const mod = await fresh()
      let locked = false
      const stub = vi.fn(async (url: string) => {
        if (url === '/auth/me') return locked ? json(423, { error: 'session-locked' }) : json(200, { email: 'a@example.com', via: 'signin-ab', idleLockMinutes: 15 })
        return new Response(null, { status: 204 })
      })
      window.fetch = stub as unknown as typeof fetch
      const navigate = vi.fn()
      mod.installLockGuard(navigate)
      await mod.loadIdentity()
      const checks = () => stub.mock.calls.filter((c) => (c as unknown[])[0] === '/auth/me').length
      expect(checks()).toBe(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(checks()).toBe(2)
      expect(navigate).not.toHaveBeenCalled()
      locked = true
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(checks()).toBe(2)
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(checks()).toBe(3)
      expect(navigate).toHaveBeenCalledWith('/signin-ab')
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('flag off / legacy session: no activity calls, however much input', async () => {
    const mod = await fresh()
    const stub = vi.fn(async () => json(200, { email: 'a@example.com', role: 'owner' }))
    vi.stubGlobal('fetch', stub)
    await mod.loadIdentity()
    press()
    press()
    expect(stub.mock.calls.filter((c) => (c as unknown[])[0] === '/auth/v2/activity')).toHaveLength(0)
  })
})
