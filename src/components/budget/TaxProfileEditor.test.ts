// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaxProfile } from '../../lib/budget/types'
import TaxProfileEditor from './TaxProfileEditor.vue'

vi.mock('../../session', () => ({ checkSessionExpired: vi.fn(async () => {}), isNetworkError: () => false, isAuthError: () => false }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const PEOPLE = [{ id: 'alex', label: 'Alex' }, { id: 'sam', label: 'Sam' }]
const NOW = new Date(2026, 11, 2)
const SAVED: TaxProfile = {
  personId: 'sam', w2Year: 2025, filingStatus: 'single', wagesCents: 4_000_000, stateWagesCents: 4_000_000, stateTaxCents: 160_000, spouseId: null, birthYear: 1990, updatedAt: 'x',
}

type Call = { url: string; method: string; body: unknown }
let calls: Call[]
let handler: (c: Call) => Response
const mounted: VueWrapper[] = []
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = async (id: string) => { q(id)!.click(); await flushPromises() }
async function setVal(id: string, v: string) {
  const el = q(id) as HTMLInputElement
  el.value = v
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input'))
  await flushPromises()
}
async function mountEditor(profiles: TaxProfile[] = []) {
  const w = mount(TaxProfileEditor, { props: { open: true, people: PEOPLE, profiles, now: NOW }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return w
}
beforeEach(() => {
  document.body.innerHTML = ''
  calls = []
  handler = () => json({ ok: true })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const c = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined }
    calls.push(c)
    return handler(c)
  }))
})
afterEach(() => { mounted.splice(0).forEach((w) => w.unmount()); vi.unstubAllGlobals() })

describe('TaxProfileEditor', () => {
  it('shows the fields, the fixed hint and last year as the default W-2 year', async () => {
    await mountEditor()
    for (const id of ['tp-person', 'tp-year', 'tp-status', 'tp-box1', 'tp-box16', 'tp-box17', 'tp-birth', 'tp-save', 'tp-cancel']) expect(q(id), id).not.toBeNull()
    expect((q('tp-year') as HTMLInputElement).value).toBe('2025')
    expect(q('tp-hint')!.textContent).toBe("Type only these boxes. Do not upload the W-2; it carries a Social Security number. The other person's W-2 is optional. They feed an estimate, not tax advice.")
    expect(q('tp-delete')).toBeNull()
    const labels = [...document.body.querySelectorAll('.tp-field > span')].map((s) => s.textContent)
    expect(labels).toContain('Box 1 Wages, tips, other compensation ($)')
    expect(labels).toContain('Box 16 State wages, tips, etc. ($)')
    expect(labels).toContain('Box 17 State income tax ($)')
  })

  it('offers the spouse select only on a joint return, without the person themselves', async () => {
    await mountEditor()
    expect(q('tp-spouse')).toBeNull()
    await setVal('tp-status', 'mfj')
    const sel = q('tp-spouse') as unknown as HTMLSelectElement
    expect([...sel.options].map((o) => o.value)).toEqual(['', 'sam'])
    await setVal('tp-status', 'mfs')
    expect(q('tp-spouse')).toBeNull()
  })

  it('saves the typed boxes as cents with null for the empty optional ones', async () => {
    const w = await mountEditor()
    await setVal('tp-box1', '60,000.00')
    await click('tp-save')
    expect(calls[0]).toMatchObject({ url: '/api/budget/tax-profile', method: 'PUT' })
    expect(calls[0].body).toEqual({ personId: 'alex', w2Year: 2025, filingStatus: 'single', wagesCents: 6_000_000, stateWagesCents: null, stateTaxCents: null, spouseId: null, birthYear: null })
    expect(w.emitted('saved')).toHaveLength(1)
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('saves a joint return with the state boxes, the spouse and the birth year', async () => {
    await mountEditor()
    await setVal('tp-status', 'mfj')
    await setVal('tp-box1', '60000')
    await setVal('tp-box16', '60000')
    await setVal('tp-box17', '2400')
    await setVal('tp-spouse', 'sam')
    await setVal('tp-birth', '1970')
    await click('tp-save')
    expect(calls[0].body).toEqual({ personId: 'alex', w2Year: 2025, filingStatus: 'mfj', wagesCents: 6_000_000, stateWagesCents: 6_000_000, stateTaxCents: 240_000, spouseId: 'sam', birthYear: 1970 })
  })

  it('refuses Box 16 without Box 17 (and the reverse) and sends nothing', async () => {
    await mountEditor()
    await setVal('tp-box1', '60000')
    await setVal('tp-box16', '60000')
    await click('tp-save')
    expect(q('tp-error')!.textContent).toBe('Box 16 and Box 17 go together: type both or leave both empty.')
    await setVal('tp-box16', '')
    await setVal('tp-box17', '100')
    await click('tp-save')
    expect(q('tp-error')!.textContent).toContain('go together')
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['tp-box1', '', 'Box 1 is required'],
    ['tp-box1', 'abc', 'Box 1 is required'],
    ['tp-year', '2019', 'The W-2 year must be from 2020 to 2026.'],
    ['tp-year', '2027', 'The W-2 year must be from 2020 to 2026.'],
    ['tp-birth', '1899', 'The birth year must be from 1900 to 2026.'],
  ])('refuses %s = "%s"', async (id, value, text) => {
    await mountEditor()
    await setVal('tp-box1', '60000')
    await setVal(id, value)
    await click('tp-save')
    expect(q('tp-error')!.textContent).toContain(text)
    expect(calls).toHaveLength(0)
  })

  it('refuses Box 17 above Box 16', async () => {
    await mountEditor()
    await setVal('tp-box1', '60000')
    await setVal('tp-box16', '1000')
    await setVal('tp-box17', '2000')
    await click('tp-save')
    expect(q('tp-error')!.textContent).toBe('Box 17 cannot be more than Box 16.')
    expect(calls).toHaveLength(0)
  })

  it('fills the form from the saved profile of the picked person', async () => {
    await mountEditor([SAVED])
    expect((q('tp-person') as unknown as HTMLSelectElement).value).toBe('alex')
    expect((q('tp-box1') as HTMLInputElement).value).toBe('')
    await setVal('tp-person', 'sam')
    expect((q('tp-box1') as HTMLInputElement).value).toBe('40000.00')
    expect((q('tp-box17') as HTMLInputElement).value).toBe('1600.00')
    expect((q('tp-birth') as HTMLInputElement).value).toBe('1990')
    expect(q('tp-delete')).not.toBeNull()
  })

  it('removes a saved profile after a confirm step', async () => {
    const w = await mountEditor([{ ...SAVED, personId: 'alex' }])
    await click('tp-delete')
    expect(calls).toHaveLength(0)
    expect(q('tp-confirm')).not.toBeNull()
    await click('tp-delete-confirm')
    expect(calls[0]).toMatchObject({ url: '/api/budget/tax-profile?person=alex', method: 'DELETE' })
    expect(w.emitted('saved')).toHaveLength(1)
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('shows the server refusal text on a 409 and keeps the sheet open', async () => {
    handler = () => json({ error: 'conflict', message: "That person's profile says a different return." }, 409)
    const w = await mountEditor()
    await setVal('tp-status', 'mfj')
    await setVal('tp-box1', '60000')
    await setVal('tp-spouse', 'sam')
    await click('tp-save')
    expect(q('tp-error')!.textContent).toContain('different return')
    expect(w.emitted('close')).toBeUndefined()
  })
})
