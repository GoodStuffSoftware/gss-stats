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

  it('a new-panel session reports input at most once a minute', async () => {
    const mod = await fresh()
    const stub = vi.fn(async (url: string) => (url === '/auth/me' ? json(200, { email: 'a@example.com', via: 'signin-ab' }) : new Response(null, { status: 204 })))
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
