// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetRow } from '../../lib/budget/types'
import AssetEditor from './AssetEditor.vue'

vi.mock('../../session', () => ({ checkSessionExpired: vi.fn(async () => {}), isNetworkError: () => false, isAuthError: () => false }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const CABIN: AssetRow = {
  ref: { kind: 'manual', id: 'm0123456789abcdef' }, label: 'Lake cabin', mask: null, assetType: 'property', taxType: null, propertyKind: 'home',
  personId: null, balanceCents: 500_000, asOf: '2026-11-01', stale: false, counted: true, canEdit: true, overridden: false,
}
const FUND: AssetRow = { ...CABIN, ref: { kind: 'manual', id: 'm00000000000000aa' }, label: 'Spare fund', assetType: 'savings', taxType: 'taxable', propertyKind: null }
const VALUES = [{ asOf: '2026-11-01', valueCents: 500_000, enteredAt: 'x', enteredBy: 'a' }, { asOf: '2026-10-01', valueCents: 480_000, enteredAt: 'x', enteredBy: 'a' }]

type Call = { url: string; method: string; body: unknown }
let calls: Call[]
let handler: (c: Call) => Response
const mounted: VueWrapper[] = []
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const qAll = (id: string) => [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const click = async (id: string) => { q(id)!.click(); await flushPromises() }
async function setVal(id: string, v: string) {
  const el = q(id) as HTMLInputElement
  el.value = v
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input'))
  await flushPromises()
}
async function mountEditor(asset: AssetRow | null, extra: Record<string, unknown> = {}) {
  const w = mount(AssetEditor, { props: { open: true, asset, people: [{ id: 'p1', label: 'Alex' }], today: '2026-12-02', ...extra }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return w
}
beforeEach(() => {
  document.body.innerHTML = ''
  calls = []
  handler = (c) => (c.method === 'GET' ? json({ values: VALUES }) : c.method === 'POST' ? json({ id: 'm0123456789abcdef' }, 201) : json({ ok: true }))
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const c = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined }
    calls.push(c)
    return handler(c)
  }))
})
afterEach(() => { mounted.splice(0).forEach((w) => w.unmount()); vi.unstubAllGlobals() })

describe('AssetEditor: add', () => {
  it.each([['cash'], ['savings'], ['investment'], ['retirement']])('adds a %s asset with a tax type and no kind', async (type) => {
    const w = await mountEditor(null)
    await setVal('ae-type', type)
    expect(q('ae-kind')).toBeNull()
    expect(q('ae-tax')).not.toBeNull()
    await setVal('ae-label', 'Test pot')
    await setVal('ae-tax', 'retirement')
    await setVal('ae-person', 'p1')
    await setVal('ae-value', '1,250.50')
    await click('ae-save')
    expect(calls[0]).toMatchObject({ url: '/api/budget/assets/manual', method: 'POST' })
    expect(calls[0].body).toEqual({ label: 'Test pot', assetType: type, personId: 'p1', valueCents: 125_050, asOf: '2026-12-02', taxType: 'retirement' })
    expect(w.emitted('saved')).toHaveLength(1)
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('Tax type follows the type until it is picked by hand', async () => {
    const tax = () => (q('ae-tax') as unknown as HTMLSelectElement).value
    await mountEditor(null)
    await setVal('ae-type', 'cash')
    expect(tax()).toBe('taxable')
    await setVal('ae-type', 'retirement')
    expect(tax()).toBe('retirement')
    await setVal('ae-type', 'cash')
    expect(tax()).toBe('taxable')
    await setVal('ae-tax', 'retirement')
    await setVal('ae-type', 'investment')
    expect(tax()).toBe('retirement')
  })

  it('rejects a name of only spaces and saves the name trimmed', async () => {
    await mountEditor(null)
    await setVal('ae-type', 'cash')
    await setVal('ae-value', '10')
    await setVal('ae-label', '   ')
    await click('ae-save')
    expect(calls).toHaveLength(0)
    await setVal('ae-label', '  Jar  ')
    await click('ae-save')
    expect(calls[0].body).toMatchObject({ label: 'Jar' })
  })

  it('property needs a kind and hides the tax type', async () => {
    const w = await mountEditor(null)
    await setVal('ae-type', 'property')
    expect(q('ae-tax')).toBeNull()
    await setVal('ae-label', 'Beach house')
    await setVal('ae-kind', 'vehicle')
    await setVal('ae-value', '30000')
    await click('ae-save')
    expect(calls[0].body).toEqual({ label: 'Beach house', assetType: 'property', personId: null, valueCents: 3_000_000, asOf: '2026-12-02', propertyKind: 'vehicle' })
    expect(w.emitted('saved')).toHaveLength(1)
  })

  it('enforces the label limits and a readable value, with no request', async () => {
    await mountEditor(null)
    await setVal('ae-value', '10')
    await setVal('ae-label', '')
    await click('ae-save')
    expect(q('ae-error')!.textContent).toContain('1 to 40')
    await setVal('ae-label', 'x'.repeat(41))
    await click('ae-save')
    expect(q('ae-error')!.textContent).toContain('1 to 40')
    await setVal('ae-label', 'x'.repeat(40))
    await setVal('ae-value', 'abc')
    await click('ae-save')
    expect(q('ae-error')!.textContent).toContain('dollars')
    await setVal('ae-value', '200000000')
    await click('ae-save')
    expect(q('ae-error')!.textContent).toContain('$100,000,000')
    expect(calls).toHaveLength(0)
  })

  it('shows a server refusal inline and stays open', async () => {
    handler = () => json({ error: 'bad_request', message: 'label: expected 1 to 40 characters' }, 400)
    const w = await mountEditor(null)
    await setVal('ae-label', 'Pot')
    await setVal('ae-value', '5')
    await click('ae-save')
    expect(q('ae-error')!.textContent).toContain('label: expected 1 to 40')
    expect(w.emitted('close')).toBeUndefined()
  })
})

describe('AssetEditor: edit', () => {
  it('renames and changes kind and person with one PATCH; the type is fixed text', async () => {
    const w = await mountEditor(CABIN)
    expect(q('ae-type')).toBeNull()
    expect(q('ae-type-fixed')!.textContent).toContain('Property')
    expect(q('ae-type-hint')!.textContent).toContain('archive this asset and add a new one')
    await setVal('ae-label', 'Lake house')
    await setVal('ae-kind', 'other')
    await setVal('ae-person', 'p1')
    await click('ae-save')
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.url).toBe('/api/budget/assets/manual/m0123456789abcdef')
    expect(patch.body).toEqual({ label: 'Lake house', personId: 'p1', propertyKind: 'other' })
    expect(w.emitted('saved')).toHaveLength(1)
  })

  it('a money asset edits its tax type, not a kind', async () => {
    await mountEditor(FUND)
    expect(q('ae-kind')).toBeNull()
    await setVal('ae-tax', 'retirement')
    await click('ae-save')
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ label: 'Spare fund', personId: null, taxType: 'retirement' })
  })

  it('archives and reports it for the page toggle', async () => {
    const w = await mountEditor(CABIN)
    await click('ae-archive')
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ archived: true })
    expect(w.emitted('archive-change')![0]).toEqual([{ asset: CABIN, archived: true }])
    expect(w.emitted('saved')).toHaveLength(1)
  })

  it('unarchives an archived asset', async () => {
    const w = await mountEditor(CABIN, { archived: true })
    expect(q('ae-archive')).toBeNull()
    await click('ae-unarchive')
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ archived: false })
    expect(w.emitted('archive-change')![0]).toEqual([{ asset: CABIN, archived: false }])
  })

  it('deletes only after a confirm step', async () => {
    const w = await mountEditor(CABIN)
    await click('ae-delete')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    expect(q('ae-confirm')).not.toBeNull()
    await click('ae-delete-cancel')
    expect(q('ae-confirm')).toBeNull()
    await click('ae-delete')
    await click('ae-delete-confirm')
    expect(calls.find((c) => c.method === 'DELETE')!.url).toBe('/api/budget/assets/manual/m0123456789abcdef')
    expect(w.emitted('saved')).toHaveLength(1)
    expect(w.emitted('close')).toHaveLength(1)
  })
})

describe('AssetEditor: value history', () => {
  it('lists the values newest first', async () => {
    await mountEditor(CABIN)
    expect(calls[0].url).toBe('/api/budget/assets/manual/m0123456789abcdef/values')
    const rows = qAll('ae-val').map((r) => r.textContent!.replace(/\s+/g, ' ').trim())
    expect(rows[0]).toContain('$5,000.00')
    expect(rows[1]).toContain('$4,800.00')
  })

  it('adds or replaces a dated value, then refetches the list and tells the page', async () => {
    const w = await mountEditor(CABIN)
    await setVal('ae-value', '5,250')
    await click('ae-value-save')
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.url).toBe('/api/budget/assets/manual/m0123456789abcdef/values')
    expect(put.body).toEqual({ asOf: '2026-12-02', valueCents: 525_000 })
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2)
    expect(w.emitted('saved')).toHaveLength(1)
    expect(q('ae-value-note')!.textContent).toContain('Saved')
  })

  it('rejects an unreadable value without a request', async () => {
    await mountEditor(CABIN)
    await setVal('ae-value', '12.345')
    await click('ae-value-save')
    expect(q('ae-value-error')!.textContent).toContain('dollars')
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('deletes one value', async () => {
    const w = await mountEditor(CABIN)
    await click('ae-val-del-2026-10-01')
    const del = calls.find((c) => c.method === 'DELETE')!
    expect(del.url).toBe('/api/budget/assets/manual/m0123456789abcdef/values?asOf=2026-10-01')
    expect(w.emitted('saved')).toHaveLength(1)
  })

  it('shows the last-value 409 as fixed text', async () => {
    handler = (c) => (c.method === 'DELETE' ? json({ error: 'last_value', message: 'x' }, 409) : json({ values: [VALUES[0]] }))
    const w = await mountEditor(CABIN)
    await click('ae-val-del-2026-11-01')
    expect(q('ae-value-error')!.textContent).toBe('This is the only value on record, so it cannot be removed. Archive the asset instead.')
    expect(w.emitted('saved')).toBeUndefined()
  })
})

describe('AssetEditor: copy', () => {
  it('copy guard: no advice words in the component strings', () => {
    const src = readFileSync('src/components/budget/AssetEditor.vue', 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/.*$/gm, '').replace(/<style[\s\S]*<\/style>/, '')
    for (const word of ['should', 'recommend', 'pay off', 'consider', 'better', 'makes sense', 'worth it']) {
      expect(src.toLowerCase(), word).not.toContain(word)
    }
  })
})
