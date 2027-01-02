// @vitest-environment happy-dom
// The Transactions toolbar row folds by measured width: lead -> dropdown, search -> icon with a pop-out; the Filters
// button always stays and its panel is a pop-out. Widths are faked (happy-dom has no layout). Made-up data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import TxnToolbar from './TxnToolbar.vue'
import SegmentedControl from '../ui/SegmentedControl.vue'
import { defaultTxnViewPrefs } from '../../lib/budget/txnView'

let rootWidth = 0
let roCallback: (() => void) | null = null
let wrapper: VueWrapper | null = null

beforeEach(() => {
  rootWidth = 0
  roCallback = null
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { roCallback = cb } observe() {} disconnect() {} })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return (this as HTMLElement).classList.contains('txn-toolbar') ? rootWidth : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      const c = (this as HTMLElement).classList
      if (c.contains('tt-lead')) return (this as HTMLElement).querySelector('select') ? 76 : 124
      if ((this as HTMLElement).dataset.testid === 'txn-columns-toggle') return 80
      return c.contains('tt-toggle') ? 90 : 0
    },
  })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth
})

const OPTS = [{ value: 'cards', label: 'Cards' }, { value: 'table', label: 'Table' }]
async function mountBar(opts: { lead?: boolean; search?: string; width?: number } = {}) {
  rootWidth = opts.width ?? 0
  wrapper = mount(TxnToolbar, {
    attachTo: document.body,
    props: { modelValue: { ...defaultTxnViewPrefs(), search: opts.search ?? '' }, rows: [], categories: [], accounts: [], people: [], shown: 0 },
    slots: opts.lead === false ? {} : { lead: (p: { collapsed: boolean }) => h(SegmentedControl, { options: OPTS, modelValue: 'cards', label: 'View', size: 'compact', collapsed: p.collapsed }) },
  })
  await wrapper.vm.$nextTick()
  await wrapper.vm.$nextTick()
  return wrapper
}
async function resize(w: VueWrapper, width: number) {
  rootWidth = width
  roCallback?.()
  await w.vm.$nextTick()
  await w.vm.$nextTick()
}

describe('TxnToolbar fold', () => {
  it('draws everything inline when the room is not known or is wide', async () => {
    const w = await mountBar()
    expect(w.find('[role="radiogroup"]').exists()).toBe(true)
    expect(w.find('[data-testid="txn-search"]').exists()).toBe(true)
    await resize(w, 1200)
    expect(w.find('[role="radiogroup"]').exists()).toBe(true)
    expect(w.find('[data-testid="txn-search-toggle"]').exists()).toBe(false)
  })
  it('folds the lead into one dropdown first, then the search into an icon; Filters always stays', async () => {
    const w = await mountBar({ width: 1200 })
    await resize(w, 410) // inline needs 124 + 120 + (90 + 80 Filters and Columns) + 24 = 438; folded lead needs 390
    expect(w.find('[role="radiogroup"]').exists()).toBe(false)
    expect(w.find('select[aria-label="View"]').exists()).toBe(true)
    expect(w.find('[data-testid="txn-search"]').exists()).toBe(true)
    await resize(w, 240)
    expect(w.find('[data-testid="txn-search-toggle"]').exists()).toBe(true)
    expect(w.find('[data-testid="txn-search"]').exists()).toBe(false)
    expect(w.find('[data-testid="txn-filters-toggle"]').exists()).toBe(true)
    await resize(w, 900) // and back
    expect(w.find('[role="radiogroup"]').exists()).toBe(true)
    expect(w.find('[data-testid="txn-search"]').exists()).toBe(true)
  })
  it('without a lead, only the search folds', async () => {
    const w = await mountBar({ lead: false, width: 1200 })
    await resize(w, 320) // 120 + (90 + 80) + 16 = 306
    expect(w.find('[data-testid="txn-search-toggle"]').exists()).toBe(false)
    await resize(w, 200)
    expect(w.find('[data-testid="txn-search-toggle"]').exists()).toBe(true)
  })
})

describe('TxnToolbar pop-outs', () => {
  it('the search icon opens a labelled field, focuses it, and Escape closes it and returns focus', async () => {
    const w = await mountBar({ width: 240 })
    const btn = w.get('[data-testid="txn-search-toggle"]')
    expect(btn.attributes('aria-expanded')).toBe('false')
    expect(btn.attributes('aria-controls')).toBe('txn-tt-search')
    await btn.trigger('click')
    expect(btn.attributes('aria-expanded')).toBe('true')
    const input = w.get('#txn-tt-search [data-testid="txn-search"]')
    expect(input.attributes('aria-label')).toBe('Search transactions')
    expect(document.activeElement).toBe(input.element)
    const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    document.dispatchEvent(esc)
    expect(esc.defaultPrevented).toBe(true) // so the browser does not also wipe the search text
    await w.vm.$nextTick()
    expect(w.find('#txn-tt-search').exists()).toBe(false)
    expect(document.activeElement).toBe(btn.element)
  })
  it('shows that a search is on while the field is closed', async () => {
    const w = await mountBar({ width: 240, search: 'rice' })
    const btn = w.get('[data-testid="txn-search-toggle"]')
    expect(btn.classes()).toContain('tt-icon-on')
    expect(btn.find('.tt-dot').exists()).toBe(true)
    expect(btn.attributes('aria-label')).toContain('a search is on')
  })
  it('Filters toggles its panel (aria-expanded), Escape closes it and returns focus; opening one pop-out closes the other', async () => {
    const w = await mountBar({ width: 240 })
    const toggle = w.get('[data-testid="txn-filters-toggle"]')
    expect(toggle.attributes('aria-controls')).toBe('txn-tt-panel')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(w.get('#txn-tt-panel').isVisible()).toBe(true)
    await w.get('[data-testid="txn-search-toggle"]').trigger('click') // search opens, the panel closes
    expect(w.get('#txn-tt-panel').isVisible()).toBe(false)
    expect(w.find('#txn-tt-search').exists()).toBe(true)
    await toggle.trigger('click') // panel opens, the search closes
    expect(w.find('#txn-tt-search').exists()).toBe(false)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await w.vm.$nextTick()
    expect(w.get('#txn-tt-panel').isVisible()).toBe(false)
    expect(document.activeElement).toBe(toggle.element)
  })
  it('a tap outside closes the panel', async () => {
    const w = await mountBar({ width: 240 })
    await w.get('[data-testid="txn-filters-toggle"]').trigger('click')
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await w.vm.$nextTick()
    expect(w.get('#txn-tt-panel').isVisible()).toBe(false)
  })
})

describe('TxnToolbar dates', () => {
  function mountDates(prefs: { from: string; to: string }, bounds = { from: '2026-09-01', to: '2026-11-30' }) {
    wrapper = mount(TxnToolbar, {
      attachTo: document.body,
      props: { modelValue: { ...defaultTxnViewPrefs(), ...prefs }, rows: [], categories: [], accounts: [], people: [], shown: 0, bounds },
    })
    return wrapper
  }
  it('shows the filter range as words and fills a missing end from the period', async () => {
    const w = mountDates({ from: '2026-10-01', to: '2026-10-15' })
    expect((w.get('[data-testid="txn-date-input"]').element as HTMLInputElement).value).toBe('Oct 1 – Oct 15, 2026')
    await w.setProps({ modelValue: { ...defaultTxnViewPrefs(), from: '2026-10-20', to: '' } })
    expect((w.get('[data-testid="txn-date-input"]').element as HTMLInputElement).value).toContain('Oct 20')
    await w.setProps({ modelValue: defaultTxnViewPrefs() })
    expect((w.get('[data-testid="txn-date-input"]').element as HTMLInputElement).value).toBe('')
  })
  it('typing a range sets both ends in the prefs', async () => {
    const w = mountDates({ from: '', to: '' })
    const input = w.get('[data-testid="txn-date-input"]')
    await input.setValue('Oct 1 to Oct 15 2026')
    await input.trigger('keydown', { key: 'Enter' })
    const emitted = w.emitted('update:modelValue')
    expect(emitted).toBeTruthy()
    expect(emitted![0][0]).toMatchObject({ from: '2026-10-01', to: '2026-10-15' })
  })
  it('a range outside the period is refused with a hint and changes nothing', async () => {
    const w = mountDates({ from: '', to: '' })
    const input = w.get('[data-testid="txn-date-input"]')
    await input.setValue('Oct 1 to Dec 31 2026')
    await input.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('update:modelValue')).toBeFalsy()
    expect(w.find('[data-testid="txn-date-hint"]').exists()).toBe(true)
  })
  it('Clear dates shows only when a date is set and removes the date filter', async () => {
    const w = mountDates({ from: '', to: '' })
    expect(w.find('[data-testid="txn-date-clear"]').exists()).toBe(false)
    await w.setProps({ modelValue: { ...defaultTxnViewPrefs(), from: '2026-10-01', to: '2026-10-15' } })
    await w.get('[data-testid="txn-date-clear"]').trigger('click')
    const emitted = w.emitted('update:modelValue')!
    expect(emitted[emitted.length - 1][0]).toMatchObject({ from: '', to: '' })
    await w.setProps({ modelValue: defaultTxnViewPrefs() })
    expect((w.get('[data-testid="txn-date-input"]').element as HTMLInputElement).value).toBe('')
    expect(w.find('[data-testid="txn-date-clear"]').exists()).toBe(false)
  })
})

describe('TxnToolbar merchant and category combo boxes', () => {
  const facets = { merchants: [{ key: 'acme', label: 'Acme Market' }, { key: 'far', label: 'Far Away Store' }], categories: ['groceries', 'rent'] }
  function mountCombos(extra: Record<string, unknown> = {}) {
    wrapper = mount(TxnToolbar, {
      attachTo: document.body,
      props: { modelValue: defaultTxnViewPrefs(), rows: [], categories: [{ id: 'groceries', label: 'Groceries', color: null, sort: 1, parentId: null, taxLine: null }, { id: 'rent', label: 'Rent', color: null, sort: 2, parentId: null, taxLine: null }], accounts: [], people: [], shown: 0, facets, ...extra },
    })
    return wrapper
  }
  it('list every store and category of the range from the facets, though no row is loaded', async () => {
    const w = mountCombos()
    await w.get('[data-testid="txn-filter-merchants-input"]').trigger('click')
    expect(w.findAll('[data-testid="txn-filter-merchants-opt"]').map((o) => o.text())).toEqual(expect.arrayContaining([expect.stringContaining('Acme Market'), expect.stringContaining('Far Away Store')]))
    await w.get('[data-testid="txn-filter-categories-input"]').trigger('click')
    expect(w.findAll('[data-testid="txn-filter-categories-opt"]').map((o) => o.text().replace('✓', '').trim())).toEqual(['Groceries', 'Rent'])
  })
  it('picking two merchants puts both in the prefs', async () => {
    const w = mountCombos()
    await w.get('[data-testid="txn-filter-merchants-input"]').trigger('click')
    const opts = w.findAll('[data-testid="txn-filter-merchants-opt"]')
    await opts[0].trigger('click')
    await w.setProps({ modelValue: { ...defaultTxnViewPrefs(), merchants: ['acme market'] } })
    await w.findAll('[data-testid="txn-filter-merchants-opt"]')[1].trigger('click')
    const emitted = w.emitted('update:modelValue')!
    expect(emitted[emitted.length - 1][0]).toMatchObject({ merchants: ['acme market', 'far away store'] })
  })
  it('a saved merchant key shows as its name chip, and one option per name even when facets repeat a name', async () => {
    const rows = [{ id: 't1', accountId: 'a', postedDate: '2026-11-10', merchantKey: 'acme-north', merchantName: 'Acme Market', description: 'x', categoryId: 'rent', amountCents: -100, kind: 'spend' }]
    const dup = { merchants: [{ key: 'acme-north', label: 'Acme Market' }, { key: 'acme-south', label: 'ACME  market ' }], categories: ['rent'] }
    const w = mountCombos({ facets: dup, rows, modelValue: { ...defaultTxnViewPrefs(), merchants: ['acme-north'] } })
    expect(w.get('[data-testid="txn-filter-merchants-chip"]').text()).toContain('Acme Market')
    await w.get('[data-testid="txn-filter-merchants-input"]').trigger('click')
    expect(w.findAll('[data-testid="txn-filter-merchants-opt"]').length).toBe(1)
  })
  describe('with the Filters dates set', () => {
    const cats = ['groceries', 'rent', 'fun', 'tiny'].map((id, i) => ({ id, label: id[0].toUpperCase() + id.slice(1), color: null, sort: i }))
    const row = (id: string, categoryId: string, postedDate: string) => ({ id, accountId: 'a', postedDate, merchantKey: id, merchantName: `Shop ${id}`, description: 'x', categoryId, amountCents: -100, kind: 'spend' })
    const bounds = { from: '2026-11-01', to: '2026-11-30' }
    const dated = (from: string, to: string) => ({ ...defaultTxnViewPrefs(), from, to })
    const rangeFacets = { merchants: [{ key: 'shop one', label: 'Shop one' }, { key: 'shop tiny', label: 'Shop tiny' }], categories: ['groceries', 'rent', 'fun', 'tiny'] }
    const catOptions = async (w: VueWrapper) => {
      await w.get('[data-testid="txn-filter-categories-input"]').trigger('click')
      return w.findAll('[data-testid="txn-filter-categories-opt"]').map((o) => o.text().replace('✓', '').trim())
    }
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())
    it('lists every category of those dates from the server, with Needs review loading only flagged rows and one page', async () => {
      const loadFacets = vi.fn(async () => rangeFacets)
      // the table holds only the flagged rows of the first page: one category
      const w = mountCombos({ categories: cats, rows: [row('t1', 'rent', '2026-11-10')], bounds, loadFacets, modelValue: dated('2026-11-05', '2026-11-20') })
      expect(await catOptions(w)).toEqual(['Rent']) // loaded rows stand in while the request is in flight
      await vi.advanceTimersByTimeAsync(400)
      await w.vm.$nextTick()
      expect(loadFacets).toHaveBeenCalledTimes(1)
      expect(loadFacets).toHaveBeenCalledWith('2026-11-05', '2026-11-20')
      expect(await catOptions(w)).toEqual(['Fun', 'Groceries', 'Rent', 'Tiny'])
    })
    it('waits for a pause in typing, asks once per range, and not at all for dates that cover the period', async () => {
      const loadFacets = vi.fn(async () => rangeFacets)
      const w = mountCombos({ categories: cats, rows: [], bounds, loadFacets })
      await vi.advanceTimersByTimeAsync(1000)
      expect(loadFacets).not.toHaveBeenCalled() // no dates
      await w.setProps({ modelValue: dated('2026-11-03', '') })
      await w.setProps({ modelValue: dated('2026-11-02', '') })
      await w.setProps({ modelValue: dated('2026-11-02', '2026-11-30') })
      await vi.advanceTimersByTimeAsync(100)
      expect(loadFacets).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(400)
      expect(loadFacets).toHaveBeenCalledTimes(1)
      expect(loadFacets).toHaveBeenCalledWith('2026-11-02', '2026-11-30')
      await w.setProps({ rows: [row('t9', 'fun', '2026-11-09')] }) // rows change: same range, no new request
      await vi.advanceTimersByTimeAsync(1000)
      expect(loadFacets).toHaveBeenCalledTimes(1)
      await w.setProps({ modelValue: dated('2026-10-15', '2026-12-31') }) // wider than the period: the page's facets answer
      await vi.advanceTimersByTimeAsync(1000)
      expect(loadFacets).toHaveBeenCalledTimes(1)
      expect(await catOptions(w)).toEqual(['Fun', 'Groceries', 'Rent'])
    })
    it('keeps the loaded-rows choices when the request fails', async () => {
      const loadFacets = vi.fn(async () => null)
      const w = mountCombos({ categories: cats, rows: [row('t1', 'fun', '2026-11-10')], bounds, loadFacets, modelValue: dated('2026-11-05', '2026-11-20') })
      await vi.advanceTimersByTimeAsync(400)
      expect(await catOptions(w)).toEqual(['Fun'])
    })
  })
  it('fall back to the loaded rows when there are no facets', async () => {
    const w = mountCombos({ facets: null, rows: [{ id: 't1', accountId: 'a', postedDate: '2026-11-10', merchantKey: 'solo', merchantName: 'Solo Shop', description: 'x', categoryId: 'rent', amountCents: -100, kind: 'spend' }] })
    await w.get('[data-testid="txn-filter-merchants-input"]').trigger('click')
    expect(w.findAll('[data-testid="txn-filter-merchants-opt"]').map((o) => o.text().replace('✓', '').trim())).toEqual(['Solo Shop'])
  })
})

describe('TxnToolbar Columns control', () => {
  type Prefs = ReturnType<typeof defaultTxnViewPrefs>
  function mountCols(prefs: Prefs = defaultTxnViewPrefs()) {
    wrapper = mount(TxnToolbar, {
      attachTo: document.body,
      props: { modelValue: prefs, rows: [], categories: [], accounts: [], people: [], shown: 0 },
    })
    return wrapper
  }
  const last = (w: VueWrapper) => (w.emitted('update:modelValue')!.at(-1) as [Prefs])[0]
  const open = async (w: VueWrapper) => {
    await w.get('[data-testid="txn-columns-toggle"]').trigger('click')
    return w
  }

  it('is a button next to Filters that opens a labelled panel, one row per column in the default order', async () => {
    const w = mountCols()
    const toggle = w.get('[data-testid="txn-columns-toggle"]')
    expect(toggle.text()).toBe('Columns')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(w.get('[data-testid="txn-columns-panel"]').isVisible()).toBe(false)
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(w.get('[data-testid="txn-columns-panel"]').isVisible()).toBe(true)
    expect(w.findAll('[data-testid="txn-col-row"]').map((r) => r.text().replace(/[↑↓]/g, '').trim())).toEqual(['Date', 'Merchant', 'Note', 'Receipts', 'Account', 'Category', 'Amount', 'Included'])
  })
  it('unticking a column hides it, ticking shows it again', async () => {
    const w = await open(mountCols())
    await w.get('[data-testid="txn-col-toggle-receipts"]').setValue(false)
    expect(last(w).columns.hidden).toEqual(['receipts'])
    await w.setProps({ modelValue: last(w) })
    expect((w.get('[data-testid="txn-col-toggle-receipts"]').element as HTMLInputElement).checked).toBe(false)
    await w.get('[data-testid="txn-col-toggle-receipts"]').setValue(true)
    expect(last(w).columns.hidden).toEqual([])
  })
  it('has no move buttons: a column is moved by dragging its name in the table header, and the hint says so', async () => {
    const w = await open(mountCols())
    expect(w.findAll('[data-testid^="txn-col-up-"], [data-testid^="txn-col-down-"]')).toHaveLength(0)
    expect(w.findAll('[data-testid="txn-columns-panel"] button').map((b) => b.text())).toEqual(['Reset to default'])
    expect(w.get('.tt-colhint').text()).toContain('drag its name')
    expect(w.get('.tt-colhint').text()).toContain('press and hold')
  })
  it('the list shows the saved order, so a column dragged in the table is where the list says', async () => {
    const all = defaultTxnViewPrefs()
    const order = ['receipts', ...all.columns.order.filter((id) => id !== 'receipts')]
    const w = await open(mountCols({ ...all, columns: { order, hidden: [] } }))
    expect(w.findAll('[data-testid="txn-col-row"]')[0].text()).toBe('Receipts')
  })
  it('the last visible column cannot be unticked', async () => {
    const all = defaultTxnViewPrefs()
    const w = await open(mountCols({ ...all, columns: { order: [...all.columns.order], hidden: all.columns.order.filter((id) => id !== 'merchant') } }))
    expect((w.get('[data-testid="txn-col-toggle-merchant"]').element as HTMLInputElement).disabled).toBe(true)
    expect((w.get('[data-testid="txn-col-toggle-note"]').element as HTMLInputElement).disabled).toBe(false)
  })
  it('Reset to default restores the order and shows everything; it is off while the columns are the default', async () => {
    const all = defaultTxnViewPrefs()
    const w = await open(mountCols())
    expect((w.get('[data-testid="txn-cols-reset"]').element as HTMLButtonElement).disabled).toBe(true)
    await w.setProps({ modelValue: { ...all, columns: { order: ['merchant', 'postedDate', ...all.columns.order.slice(2)], hidden: ['account'] } } })
    const reset = w.get('[data-testid="txn-cols-reset"]')
    expect((reset.element as HTMLButtonElement).disabled).toBe(false)
    await reset.trigger('click')
    expect(last(w).columns).toEqual(all.columns)
  })
  it('Clear in the Filters panel leaves the columns alone', async () => {
    const all = defaultTxnViewPrefs()
    const cols = { order: [...all.columns.order].reverse(), hidden: ['note'] }
    const w = mountCols({ ...all, search: 'milk', columns: cols })
    await w.get('[data-testid="txn-filters-toggle"]').trigger('click')
    await w.get('[data-testid="txn-clear"]').trigger('click')
    const out = last(w)
    expect(out.search).toBe('')
    expect(out.columns).toEqual(cols)
  })
  it('opens one pop-out at a time and Escape closes it, returning focus to the button', async () => {
    const w = mountCols()
    await w.get('[data-testid="txn-filters-toggle"]').trigger('click')
    expect(w.get('#txn-tt-panel').isVisible()).toBe(true)
    await open(w)
    expect(w.get('#txn-tt-panel').isVisible()).toBe(false)
    expect(w.get('[data-testid="txn-columns-panel"]').isVisible()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await w.vm.$nextTick()
    expect(w.get('[data-testid="txn-columns-panel"]').isVisible()).toBe(false)
    expect(document.activeElement).toBe(w.get('[data-testid="txn-columns-toggle"]').element)
  })
  it('the Columns button is marked when the columns differ from the default', async () => {
    const all = defaultTxnViewPrefs()
    const w = mountCols()
    expect(w.get('[data-testid="txn-columns-toggle"]').classes()).not.toContain('tt-toggle-on')
    await w.setProps({ modelValue: { ...all, columns: { order: all.columns.order, hidden: ['note'] } } })
    expect(w.get('[data-testid="txn-columns-toggle"]').classes()).toContain('tt-toggle-on')
  })
})
