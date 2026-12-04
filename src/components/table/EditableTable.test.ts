// @vitest-environment happy-dom
// The generic editable table: layout by container width, read-only mode, select and text editors, keyboard,
// row notes and actions, the live region and highlighting. It knows nothing of any one data set; made-up rows only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import EditableTable, { TABLE_MIN_WIDTH, MIN_COL_WIDTH, loadColumnWidths, saveColumnWidths, clampColumnWidth, type EditableColumn, type RowStatus } from './EditableTable.vue'
import tableSrc from './EditableTable.vue?raw'
import { LONG_PRESS_MS, PRESS_SLOP } from '../../lib/columnDrag'

interface Row { id: string; name: string; size: string; note: string }
const ROWS: Row[] = [
  { id: 'r1', name: 'Alpha', size: 'small', note: 'first' },
  { id: 'r2', name: 'Beta', size: 'large', note: 'second' },
]
const COLUMNS: EditableColumn<Row>[] = [
  { key: 'name', label: 'Name', editor: null },
  { key: 'size', label: 'Size', editor: 'select', options: [
    { value: 'small', label: 'Small' }, { value: 'large', label: 'Large' }, { value: 'huge', label: 'Huge', group: 'Special' },
  ] },
  { key: 'note', label: 'Note', editor: 'text' },
]

let width = 800
let observerCallback: (() => void) | null = null
class FakeObserver {
  constructor(cb: () => void) { observerCallback = cb }
  observe() {}
  disconnect() {}
}
let wrapper: VueWrapper | null = null
beforeEach(() => {
  width = 800
  observerCallback = null
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
  vi.stubGlobal('ResizeObserver', FakeObserver)
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
})

async function mountTable(props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) {
  wrapper = mount(EditableTable as never, {
    props: { columns: COLUMNS, rows: ROWS, rowKey: 'id', editable: true, ...props },
    slots: slots as never,
    attachTo: document.body,
  } as never) as unknown as VueWrapper
  await wrapper.vm.$nextTick() // the width is measured on mount; the layout follows
  return wrapper
}

describe('EditableTable layout', () => {
  it('draws a table from the minimum width and cards below it', async () => {
    expect(TABLE_MIN_WIDTH).toBe(600)
    width = 600
    const w = await mountTable()
    expect(w.find('table').exists()).toBe(true)
    expect(w.find('ul.et-list').exists()).toBe(false)
    width = 599
    observerCallback?.()
    await w.vm.$nextTick()
    expect(w.find('table').exists()).toBe(false)
    expect(w.findAll('li.et-card')).toHaveLength(2)
  })

  it('layout "cards" and "table" force one', async () => {
    width = 1000
    expect((await mountTable({ layout: 'cards' })).find('ul.et-list').exists()).toBe(true)
    wrapper?.unmount()
    width = 300
    expect((await mountTable({ layout: 'table' })).find('table').exists()).toBe(true)
  })

  it('card layout: line 1 is the plain columns, line 2 the editors; touch targets are 44 px', async () => {
    width = 400
    const w = await mountTable()
    const card = w.get('li.et-card')
    expect(card.get('.et-line1').text()).toContain('Alpha')
    expect(card.find('.et-line1 select').exists()).toBe(false)
    expect(card.findAll('.et-line2 .et-field')).toHaveLength(2)
    expect(card.find('.et-line2 select').exists()).toBe(true)
    // happy-dom does not apply scoped CSS, so read the rule from the source
    expect(tableSrc).toMatch(/\.et-cards \.et-select[^}]*min-height: 44px/s)
  })

  it('cardLabels: every value in a card has its column label above it; off by default', async () => {
    width = 400
    const plain = await mountTable({ editable: false })
    expect(plain.findAll('[data-testid="card-label"]')).toHaveLength(0)
    plain.unmount()
    const cols: EditableColumn<Row>[] = [
      { key: 'name', label: 'Name', editor: null },
      { key: 'size', label: 'Size', editor: null },
      { key: 'note', label: 'Note', editor: null, cardLine: 2 },
    ]
    const w = await mountTable({ columns: cols, editable: false, cardLabels: true })
    const card = w.get('li.et-card')
    expect(card.findAll('.et-line1 [data-testid="card-label"]').map((l) => l.text())).toEqual(['Name', 'Size'])
    expect(card.findAll('.et-line2 [data-testid="card-label"]').map((l) => l.text())).toEqual(['Note'])
    expect(card.get('.et-line1').classes()).toContain('et-labelled')
    // the table layout never repeats the labels per row (its header has them)
    wrapper?.unmount()
    width = 800
    expect((await mountTable({ columns: cols, cardLabels: true })).findAll('[data-testid="card-label"]')).toHaveLength(0)
  })

  it('a column can leave the card (cardLine 0) and pick its line', async () => {
    width = 400
    const cols: EditableColumn<Row>[] = [
      { key: 'name', label: 'Name', editor: null },
      { key: 'size', label: 'Size', editor: null, cardLine: 0 },
      { key: 'note', label: 'Note', editor: null, cardLine: 2 },
    ]
    const w = await mountTable({ columns: cols })
    expect(w.get('.et-line1').text()).toContain('Alpha')
    expect(w.get('.et-line1').text()).not.toContain('small')
    expect(w.get('.et-line2').text()).toContain('first')
  })
})

describe('EditableTable editing', () => {
  it('read-only: no select, button or input', async () => {
    const w = await mountTable({ editable: false })
    expect(w.find('select').exists()).toBe(false)
    expect(w.find('button').exists()).toBe(false)
    expect(w.find('input').exists()).toBe(false)
    expect(w.text()).toContain('Large') // the option's label, not the raw value
    wrapper?.unmount()
    width = 400
    const c = await mountTable({ editable: false })
    expect(c.find('select').exists()).toBe(false)
    expect(c.find('button').exists()).toBe(false)
  })

  it('a select emits edit(rowKey, field, value), with option groups', async () => {
    const w = await mountTable()
    const select = w.get('tbody tr[data-row-key="r1"] select')
    expect(select.findAll('optgroup')).toHaveLength(1)
    expect((select.element as unknown as HTMLSelectElement).value).toBe('small')
    await select.setValue('large')
    expect(w.emitted('edit')).toEqual([['r1', 'size', 'large']])
  })

  it('a select the parent does not update goes back to its value', async () => {
    const w = await mountTable()
    const select = w.get('tbody tr[data-row-key="r1"] select')
    await select.setValue('large')
    await w.vm.$nextTick()
    expect((select.element as unknown as HTMLSelectElement).value).toBe('small')
  })

  it('text editor by keyboard: Enter opens, Enter saves', async () => {
    const w = await mountTable()
    const btn = w.get('tbody tr[data-row-key="r1"] button.et-text-btn')
    expect(btn.attributes('aria-label')).toBe('Edit Note, r1')
    await btn.trigger('click') // a button's Enter/Space press is a click
    const input = w.get('input.et-input')
    expect((input.element as HTMLInputElement).value).toBe('first')
    await input.setValue('changed')
    await input.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('edit')).toEqual([['r1', 'note', 'changed']])
    expect(w.find('input.et-input').exists()).toBe(false)
  })

  it('Escape cancels without emitting and gives focus back to the button', async () => {
    const w = await mountTable()
    await w.get('tbody tr[data-row-key="r2"] button.et-text-btn').trigger('click')
    const input = w.get('input.et-input')
    await input.setValue('nope')
    await input.trigger('keydown', { key: 'Escape' })
    await w.vm.$nextTick()
    expect(w.emitted('edit')).toBeUndefined()
    expect(w.find('input.et-input').exists()).toBe(false)
    expect(document.activeElement).toBe(w.get('tbody tr[data-row-key="r2"] button.et-text-btn').element)
  })

  it('leaving the field saves a change and ignores an unchanged value', async () => {
    const w = await mountTable()
    await w.get('button.et-text-btn').trigger('click')
    await w.get('input.et-input').trigger('blur')
    expect(w.emitted('edit')).toBeUndefined()
    await w.get('button.et-text-btn').trigger('click')
    const input = w.get('input.et-input')
    await input.setValue('other')
    await input.trigger('blur')
    expect(w.emitted('edit')).toEqual([['r1', 'note', 'other']])
  })

  it('an editor slot takes over the editor and commits through its scope', async () => {
    const w = await mountTable({}, {
      'editor-size': `<template #editor-size="{ row, commit, label }"><button class="mine" :aria-label="label" @click="commit('large')">{{ row.id }}</button></template>`,
    })
    const mine = w.get('tbody tr[data-row-key="r1"] button.mine')
    expect(mine.attributes('aria-label')).toBe('Size, r1')
    await mine.trigger('click')
    expect(w.emitted('edit')).toEqual([['r1', 'size', 'large']])
  })
})

describe('EditableTable row status', () => {
  it('shows an error with role=alert, dims, and disables a pending row', async () => {
    const rowStatus: Record<string, RowStatus> = {
      r1: { error: 'Could not save', dimmed: true },
      r2: { pending: true },
    }
    const w = await mountTable({ rowStatus })
    expect(w.get('[role="alert"]').text()).toBe('Could not save')
    expect(w.get('tr[data-row-key="r1"]').classes()).toContain('et-dimmed')
    expect(w.get('tr[data-row-key="r2"] select').attributes('disabled')).toBeDefined()
    expect(w.get('tr[data-row-key="r2"] button.et-text-btn').attributes('disabled')).toBeDefined()
  })

  it('an action button emits action(rowKey, id), in both layouts', async () => {
    const rowStatus: Record<string, RowStatus> = { r1: { message: 'Saved', action: { id: 'more', label: 'Do more' } } }
    const w = await mountTable({ rowStatus })
    expect(w.text()).toContain('Saved')
    await w.get('button.et-action').trigger('click')
    expect(w.emitted('action')).toEqual([['r1', 'more']])
    wrapper?.unmount()
    width = 400
    const c = await mountTable({ rowStatus })
    await c.get('li[data-row-key="r1"] button.et-action').trigger('click')
    expect(c.emitted('action')).toEqual([['r1', 'more']])
  })

  it('a busy action is disabled', async () => {
    const w = await mountTable({ rowStatus: { r1: { action: { id: 'x', label: 'Go', busy: true } } } })
    expect(w.get('button.et-action').attributes('disabled')).toBeDefined()
  })

  it('status text goes to a polite live region', async () => {
    const w = await mountTable({ status: 'Saved Alpha' })
    const live = w.get('[role="status"]')
    expect(live.attributes('aria-live')).toBe('polite')
    expect(live.text()).toBe('Saved Alpha')
  })

  it('empty: shows the empty slot, not while loading', async () => {
    const w = await mountTable({ rows: [] }, { empty: 'Nothing here' })
    expect(w.text()).toContain('Nothing here')
    wrapper?.unmount()
    expect((await mountTable({ rows: [], loading: true }, { empty: 'Nothing here' })).text()).not.toContain('Nothing here')
  })
})

describe('EditableTable highlight', () => {
  it('scrolls to the row and marks it, once per key', async () => {
    const scroll = vi.fn()
    HTMLElement.prototype.scrollIntoView = scroll
    const w = await mountTable({ highlightKey: 'r2' })
    await w.vm.$nextTick()
    await w.vm.$nextTick()
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(w.get('tr[data-row-key="r2"]').classes()).toContain('et-highlight')
    expect(w.get('tr[data-row-key="r1"]').classes()).not.toContain('et-highlight')
    await w.setProps({ rows: [...ROWS] })
    await w.vm.$nextTick()
    expect(scroll).toHaveBeenCalledTimes(1)
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView
  })

  it('waits for a row that is not there yet', async () => {
    const scroll = vi.fn()
    HTMLElement.prototype.scrollIntoView = scroll
    const w = await mountTable({ highlightKey: 'r3', rows: [ROWS[0]] })
    await w.vm.$nextTick()
    expect(scroll).not.toHaveBeenCalled()
    await w.setProps({ rows: [...ROWS, { id: 'r3', name: 'Gamma', size: 'small', note: '' }] })
    await w.vm.$nextTick()
    await w.vm.$nextTick()
    expect(scroll).toHaveBeenCalledTimes(1)
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView
  })
})

describe('EditableTable is generic', () => {
  it('has no budget words in it', async () => {
    expect(tableSrc).not.toMatch(/budget|categor|merchant|transaction|amount|cents|account/i)
  })
})

describe('EditableTable hold-to-edit columns', () => {
  const HOLD_COLS: EditableColumn<Row>[] = COLUMNS.map((c) => (c.key === 'note' ? { ...c, editGesture: 'hold' as const } : c))
  const btn = (w: VueWrapper, id: string) => w.get(`tr[data-row-key="${id}"] button.et-text-btn`)
  afterEach(() => vi.useRealTimers())

  it('a plain column still edits on click, and says nothing about peeking', async () => {
    const w = await mountTable()
    await btn(w, 'r1').trigger('click')
    expect(w.find('input.et-input').exists()).toBe(true)
    expect(w.emitted('peek')).toBeUndefined()
  })
  it('a click on a hold column peeks and does not edit', async () => {
    const w = await mountTable({ columns: HOLD_COLS })
    await btn(w, 'r1').trigger('click')
    expect(w.find('input.et-input').exists()).toBe(false)
    const [rowKey, field, el, source] = w.emitted('peek')![0] as [string, string, HTMLElement, string]
    expect([rowKey, field, source]).toEqual(['r1', 'note', 'click'])
    expect(el).toBe(btn(w, 'r1').element)
  })
  it('a click on an empty hold cell edits it (there is nothing to peek at)', async () => {
    const w = await mountTable({ columns: HOLD_COLS, rows: [{ id: 'r1', name: 'Alpha', size: 'small', note: '' }] })
    await btn(w, 'r1').trigger('click')
    expect(w.find('input.et-input').exists()).toBe(true)
    expect(w.emitted('peek')).toBeUndefined()
  })
  it('holding for 500 ms edits, emits edit-start, and the release does not peek', async () => {
    vi.useFakeTimers()
    const w = await mountTable({ columns: HOLD_COLS })
    await btn(w, 'r1').trigger('pointerdown', { button: 0, clientX: 5, clientY: 5, pointerType: 'touch' })
    vi.advanceTimersByTime(499)
    expect(w.find('input.et-input').exists()).toBe(false)
    vi.advanceTimersByTime(1)
    await w.vm.$nextTick()
    expect(w.find('input.et-input').exists()).toBe(true)
    expect(w.emitted('edit-start')![0]).toEqual(['r1', 'note'])
    expect(w.emitted('peek')).toBeUndefined()
  })
  it('after a hold the next click is not swallowed once the pointer is released without one (touch)', async () => {
    vi.useFakeTimers()
    const w = await mountTable({ columns: HOLD_COLS })
    await btn(w, 'r1').trigger('pointerdown', { button: 0, clientX: 5, clientY: 5, pointerType: 'touch' })
    vi.advanceTimersByTime(500)
    await w.vm.$nextTick()
    document.dispatchEvent(new Event('pointercancel'))
    vi.advanceTimersByTime(100)
    await w.get('input.et-input').trigger('keydown', { key: 'Escape' })
    await btn(w, 'r1').trigger('click') // a keyboard activation: no pointerdown first
    expect((w.emitted('peek') as unknown[][]).some((e) => e[3] === 'click')).toBe(true)
  })
  it('moving more than 8 px, or lifting early, cancels the hold', async () => {
    vi.useFakeTimers()
    const w = await mountTable({ columns: HOLD_COLS })
    await btn(w, 'r1').trigger('pointerdown', { button: 0, clientX: 5, clientY: 5, pointerType: 'touch' })
    document.dispatchEvent(new MouseEvent('pointermove', { clientX: 5, clientY: 20 }))
    vi.advanceTimersByTime(600)
    expect(w.find('input.et-input').exists()).toBe(false)
    await btn(w, 'r1').trigger('pointerdown', { button: 0, clientX: 5, clientY: 5, pointerType: 'touch' })
    document.dispatchEvent(new MouseEvent('pointermove', { clientX: 8, clientY: 8 })) // within the slop
    document.dispatchEvent(new Event('pointerup'))
    vi.advanceTimersByTime(600)
    expect(w.find('input.et-input').exists()).toBe(false)
  })
  it('a scroll cancels the hold', async () => {
    vi.useFakeTimers()
    const w = await mountTable({ columns: HOLD_COLS })
    await btn(w, 'r1').trigger('pointerdown', { button: 0, clientX: 5, clientY: 5, pointerType: 'touch' })
    window.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(600)
    expect(w.find('input.et-input').exists()).toBe(false)
  })
  it('Enter and F2 edit; focus peeks', async () => {
    const w = await mountTable({ columns: HOLD_COLS })
    await btn(w, 'r1').trigger('keydown', { key: 'Enter' })
    expect(w.find('input.et-input').exists()).toBe(true)
    await w.get('input.et-input').trigger('keydown', { key: 'Escape' })
    await btn(w, 'r2').trigger('keydown', { key: 'F2' })
    expect(w.find('input.et-input').exists()).toBe(true)
    await w.get('input.et-input').trigger('keydown', { key: 'Escape' })
    await btn(w, 'r2').trigger('focus')
    expect(w.emitted('peek')!.at(-1)!.filter((x) => typeof x === 'string')).toEqual(['r2', 'note', 'focus'])
  })
})

describe('EditableTable resizable columns', () => {
  const KEY = 'test-table-cols'
  beforeEach(() => window.localStorage.clear())
  const handles = (w: VueWrapper) => w.findAll('[data-testid="col-resizer"]')
  async function drag(w: VueWrapper, i: number, dx: number) {
    const h = handles(w)[i]
    await h.trigger('pointerdown', { button: 0, clientX: 100, pointerId: 1 })
    await h.trigger('pointermove', { clientX: 100 + dx, pointerId: 1 })
    await h.trigger('pointerup', { clientX: 100 + dx, pointerId: 1 })
  }
  function stubHeaderWidths(px = 150) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: px, height: 20, top: 0, left: 0, right: px, bottom: 20, x: 0, y: 0, toJSON() {} })
  }
  afterEach(() => vi.restoreAllMocks())

  it('is off by default: no handles, no colgroup, no wrapper scroll', async () => {
    const w = await mountTable()
    expect(handles(w)).toHaveLength(0)
    expect(w.find('colgroup').exists()).toBe(false)
    expect(w.find('.et-resizable').exists()).toBe(false)
  })
  it('shows a handle on each header and no fixed layout until something is sized', async () => {
    const w = await mountTable({ resizable: true, storageKey: KEY })
    expect(handles(w)).toHaveLength(COLUMNS.length)
    expect(w.get('table').classes()).not.toContain('et-fixed')
  })
  it('dragging sets that column, fixes the layout, and saves per device', async () => {
    stubHeaderWidths(150)
    const w = await mountTable({ resizable: true, storageKey: KEY })
    await drag(w, 0, 40)
    expect(w.get('table').classes()).toContain('et-fixed')
    const cols = w.findAll('col').map((c) => c.attributes('style'))
    expect(cols[0]).toContain('190px')
    expect(cols[1]).toContain('150px')
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({ name: 190, size: 150, note: 150 })
  })
  it('with selectable too, each column freezes at its own width (the checkbox column is skipped)', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const px = this.classList.contains('et-selcell') ? 30 : this.textContent?.includes('Name') ? 210 : 150
      return { width: px, height: 20, top: 0, left: 0, right: px, bottom: 20, x: 0, y: 0, toJSON() {} } as DOMRect
    })
    const w = await mountTable({ resizable: true, storageKey: KEY, selectable: true, selected: new Set<string>() })
    await drag(w, 1, 0)
    const saved = JSON.parse(window.localStorage.getItem(KEY)!)
    expect(saved.name).toBe(210)
    expect(saved.size).toBe(150)
  })
  it('keeps a minimum width', async () => {
    stubHeaderWidths(150)
    const w = await mountTable({ resizable: true, storageKey: KEY })
    await drag(w, 1, -500)
    expect(JSON.parse(window.localStorage.getItem(KEY)!).size).toBe(MIN_COL_WIDTH)
  })
  it('double-click resets that column only', async () => {
    stubHeaderWidths(150)
    const w = await mountTable({ resizable: true, storageKey: KEY })
    await drag(w, 0, 40)
    await handles(w)[0].trigger('dblclick')
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({ size: 150, note: 150 })
  })
  it('resetting the last sized column goes back to automatic layout and clears the key', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ name: 200 }))
    const w = await mountTable({ resizable: true, storageKey: KEY })
    expect(w.get('table').classes()).toContain('et-fixed')
    await handles(w)[0].trigger('dblclick')
    expect(w.get('table').classes()).not.toContain('et-fixed')
    expect(window.localStorage.getItem(KEY)).toBeNull()
  })
  it('reads saved widths at mount (and drops junk)', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ name: 222, size: 5, note: 'wide', other: 100 }))
    const w = await mountTable({ resizable: true, storageKey: KEY })
    expect(w.findAll('col')[0].attributes('style')).toContain('222px')
    // An unsized column gets the default width, never "whatever is left".
    expect(w.findAll('col')[1].attributes('style')).toContain('120px')
  })
  it('a reset column goes back to its minWidth, or the default; the others keep theirs', async () => {
    stubHeaderWidths(150)
    const columns = COLUMNS.map((c) => (c.key === 'name' ? { ...c, minWidth: 140 } : c))
    const w = await mountTable({ resizable: true, storageKey: KEY, columns })
    await drag(w, 0, 200)
    await drag(w, 1, 10)
    await handles(w)[0].trigger('dblclick')
    expect(w.findAll('col')[0].attributes('style')).toContain('140px')
    expect(w.findAll('col')[1].attributes('style')).toContain('160px')
  })
  it('the scroll box and tableMinWidth exist only when resizable', async () => {
    const off = await mountTable({ tableMinWidth: 880 })
    expect(off.find('.et-scroll').exists()).toBe(false)
    expect(off.get('table').element.parentElement?.classList.contains('et')).toBe(true)
    const on = await mountTable({ resizable: true, storageKey: KEY, tableMinWidth: 880 })
    expect(on.get('.et-scroll').attributes('style')).toContain('overflow-x: auto')
    expect(on.get('table').attributes('style')).toContain('min-width: 880px')
  })
  it('emits narrow when the width is under the table minimum', async () => {
    const wide = await mountTable()
    expect(wide.emitted('narrow')?.at(-1) ?? [false]).toEqual([false])
    width = 400
    const phone = await mountTable({ layout: 'table' })
    expect(phone.emitted('narrow')?.at(-1)).toEqual([true])
    expect(phone.find('table').exists()).toBe(true)
  })
  it('arrow keys on a handle nudge the column', async () => {
    stubHeaderWidths(150)
    const w = await mountTable({ resizable: true, storageKey: KEY })
    await handles(w)[2].trigger('keydown', { key: 'ArrowRight' })
    expect(JSON.parse(window.localStorage.getItem(KEY)!).note).toBe(166)
  })
  it('does not break when localStorage throws', async () => {
    stubHeaderWidths(150)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const w = await mountTable({ resizable: true, storageKey: KEY })
    await drag(w, 0, 30)
    expect(w.findAll('col')[0].attributes('style')).toContain('180px')
  })
  it('card layout has no handles', async () => {
    const w = await mountTable({ resizable: true, storageKey: KEY, layout: 'cards' })
    expect(handles(w)).toHaveLength(0)
  })
  it('loadColumnWidths / saveColumnWidths survive bad storage and bad JSON', () => {
    window.localStorage.setItem(KEY, '{nope')
    expect(loadColumnWidths(KEY)).toEqual({})
    window.localStorage.setItem(KEY, '[1,2]')
    expect(loadColumnWidths(KEY)).toEqual({})
    saveColumnWidths(KEY, { a: 100 })
    expect(loadColumnWidths(KEY)).toEqual({ a: 100 })
    expect(clampColumnWidth(5)).toBe(MIN_COL_WIDTH)
  })
})

describe('EditableTable selectable', () => {
  it('off by default: no checkboxes', async () => {
    const w = await mountTable()
    expect(w.find('[data-testid="select-all"]').exists()).toBe(false)
    expect(w.find('[data-testid="select-row"]').exists()).toBe(false)
  })
  it('on: a box per row; select all and none skip disabled rows', async () => {
    const w = await mountTable({ selectable: true, selected: new Set(['r1']), selectDisabled: (r: Row) => (r.id === 'r2' ? 'locked' : null) })
    expect(w.findAll('[data-testid="select-row"]')).toHaveLength(2)
    expect(w.findAll('[data-testid="select-row"]')[1].attributes('disabled')).toBeDefined()
    await w.find('[data-testid="select-all"]').setValue(false)
    expect((w.emitted('update:selected')?.at(-1)?.[0] as Set<string>).size).toBe(0)
    await w.setProps({ selected: new Set<string>() })
    await w.find('[data-testid="select-all"]').setValue(true)
    expect([...(w.emitted('update:selected')?.at(-1)?.[0] as Set<string>)]).toEqual(['r1'])
  })
  it('a row box toggles that row', async () => {
    const w = await mountTable({ selectable: true, selected: new Set<string>() })
    await w.findAll('[data-testid="select-row"]')[1].setValue(true)
    expect([...(w.emitted('update:selected')?.at(-1)?.[0] as Set<string>)]).toEqual(['r2'])
  })
})

describe('EditableTable markdown notes (opt-ins markdown, multiline, hasPeek)', () => {
  const MD_ROWS: Row[] = [
    { id: 'r1', name: 'Alpha', size: 'small', note: 'see **bold** and [site](https://example.com/a)' },
    { id: 'r2', name: 'Beta', size: 'large', note: '[bad](javascript:alert(1)) <b>x</b>' },
  ]
  const withNote = (extra: Partial<EditableColumn<Row>>): EditableColumn<Row>[] => COLUMNS.map((c) => (c.key === 'note' ? { ...c, ...extra } : c))
  const btn = (w: VueWrapper, id: string) => w.get(`tr[data-row-key="${id}"] button.et-text-btn`)

  it('a column with markdown shows formatted text, inline', async () => {
    const w = await mountTable({ columns: withNote({ markdown: true }), rows: MD_ROWS })
    const cell = btn(w, 'r1')
    expect(cell.find('span.md.md-inline strong').text()).toBe('bold')
    const a = cell.get('a')
    expect(a.attributes('href')).toBe('https://example.com/a')
    expect(a.attributes('rel')).toBe('noopener noreferrer')
  })
  it('an unsafe link and raw HTML stay inert text', async () => {
    const w = await mountTable({ columns: withNote({ markdown: true }), rows: MD_ROWS })
    const cell = btn(w, 'r2')
    expect(cell.find('a').exists()).toBe(false)
    expect(cell.find('b').exists()).toBe(false)
    expect(cell.text()).toContain('<b>x</b>')
  })
  it('a read-only markdown column renders too', async () => {
    const w = await mountTable({ columns: withNote({ markdown: true, editor: null }), rows: MD_ROWS, editable: false })
    expect(w.get('tr[data-row-key="r1"] td:nth-child(3) strong').text()).toBe('bold')
  })
  it('a column without the opt-ins is unchanged: exact text, no markdown element, an input editor', async () => {
    const w = await mountTable({ rows: MD_ROWS })
    expect(btn(w, 'r1').html()).not.toContain('class="md')
    expect(btn(w, 'r1').text()).toBe('see **bold** and [site](https://example.com/a)')
    expect(btn(w, 'r1').find('a').exists()).toBe(false)
    await btn(w, 'r1').trigger('click')
    expect(w.find('textarea').exists()).toBe(false)
    expect(w.find('input.et-input').exists()).toBe(true)
  })
  it('multiline: a textarea editor, Enter adds a line, Ctrl+Enter saves plain text', async () => {
    const w = await mountTable({ columns: withNote({ multiline: true }) })
    await btn(w, 'r1').trigger('click')
    const ta = w.get('textarea.et-input')
    expect(w.find('input.et-input').exists()).toBe(false)
    await ta.setValue('line one\n- item')
    await ta.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('edit')).toBeUndefined()
    expect(w.find('textarea').exists()).toBe(true)
    await ta.trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(w.emitted('edit')![0]).toEqual(['r1', 'note', 'line one\n- item'])
    expect(w.find('textarea').exists()).toBe(false)
  })
  it('multiline: leaving the field saves, Esc cancels', async () => {
    const w = await mountTable({ columns: withNote({ multiline: true }) })
    await btn(w, 'r1').trigger('click')
    await w.get('textarea').setValue('changed')
    await w.get('textarea').trigger('blur')
    expect(w.emitted('edit')![0]).toEqual(['r1', 'note', 'changed'])
    await btn(w, 'r2').trigger('click')
    await w.get('textarea').setValue('nope')
    await w.get('textarea').trigger('keydown', { key: 'Escape' })
    expect(w.find('textarea').exists()).toBe(false)
    expect(w.emitted('edit')).toHaveLength(1)
  })
  it('multiline + markdown shows a live preview of the draft', async () => {
    const w = await mountTable({ columns: withNote({ multiline: true, markdown: true }) })
    await btn(w, 'r1').trigger('click')
    await w.get('textarea').setValue('**hi**')
    expect(w.get('[data-testid="md-preview"] strong').text()).toBe('hi')
  })
  it('hasPeek: an empty hold cell peeks when the row has something else to show', async () => {
    const rows = [{ id: 'r1', name: 'Alpha', size: 'small', note: '' }]
    const w = await mountTable({ columns: withNote({ editGesture: 'hold', hasPeek: () => true }), rows })
    await btn(w, 'r1').trigger('click')
    expect(w.find('input.et-input').exists()).toBe(false)
    expect(w.emitted('peek')![0][0]).toBe('r1')
  })

  describe('links inside a note cell', () => {
    const HOLD_MD = () => withNote({ editGesture: 'hold', markdown: true, multiline: true })
    it('a click on a link neither peeks nor edits', async () => {
      const w = await mountTable({ columns: HOLD_MD(), rows: MD_ROWS })
      await btn(w, 'r1').get('a').trigger('click')
      expect(w.emitted('peek')).toBeUndefined()
      expect(w.emitted('edit-start')).toBeUndefined()
      expect(w.find('textarea').exists()).toBe(false)
    })
    it('Enter on a link does not open the editor', async () => {
      const w = await mountTable({ columns: HOLD_MD(), rows: MD_ROWS })
      await btn(w, 'r1').get('a').trigger('keydown', { key: 'Enter' })
      expect(w.emitted('edit-start')).toBeUndefined()
      expect(w.find('textarea').exists()).toBe(false)
    })
    it('a hold on a link does not open the editor', async () => {
      vi.useFakeTimers()
      try {
        const w = await mountTable({ columns: HOLD_MD(), rows: MD_ROWS })
        await btn(w, 'r1').get('a').trigger('pointerdown', { button: 0, clientX: 5, clientY: 5, pointerType: 'touch' })
        vi.advanceTimersByTime(700)
        expect(w.emitted('edit-start')).toBeUndefined()
        expect(w.find('textarea').exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })
    it('Enter on the cell itself (not on a link) still opens the editor', async () => {
      const w = await mountTable({ columns: HOLD_MD(), rows: MD_ROWS })
      await btn(w, 'r1').trigger('keydown', { key: 'Enter' })
      expect(w.find('textarea').exists()).toBe(true)
    })
  })

  describe('multiline Save and Cancel buttons', () => {
    const open = async (note = 'first') => {
      const w = await mountTable({ columns: withNote({ multiline: true, maxLength: 500 }) })
      await btn(w, 'r1').trigger('click')
      await w.get('textarea').setValue(note)
      return w
    }
    it('Save saves exactly once, even when the field then blurs', async () => {
      const w = await open('changed')
      const save = w.get('[data-testid="note-save"]')
      await save.trigger('mousedown') // @mousedown.prevent keeps the textarea from blurring first
      await save.trigger('click')
      await w.vm.$nextTick()
      expect(w.emitted('edit')).toEqual([['r1', 'note', 'changed']])
      expect(w.find('textarea').exists()).toBe(false)
    })
    it('Save does not blur the field on mousedown', async () => {
      const w = await open('changed')
      const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      w.get('[data-testid="note-save"]').element.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
      expect(w.find('textarea').exists()).toBe(true)
    })
    it('Cancel discards the draft and saves nothing, even if a blur follows', async () => {
      const w = await open('changed')
      const ta = w.get('textarea')
      await w.get('[data-testid="note-cancel"]').trigger('click')
      expect(w.find('textarea').exists()).toBe(false)
      ta.element.dispatchEvent(new Event('blur'))
      expect(w.emitted('edit')).toBeUndefined()
    })
    it('the buttons are only on the multiline editor', async () => {
      const w = await mountTable()
      await btn(w, 'r1').trigger('click')
      expect(w.find('[data-testid="note-save"]').exists()).toBe(false)
    })
    it('the textarea is capped at the column maxLength', async () => {
      const w = await open()
      expect(w.get('textarea').attributes('maxlength')).toBe('500')
    })
  })

  describe('IME composition', () => {
    it('Ctrl+Enter and Esc during composition neither save nor cancel', async () => {
      const w = await mountTable({ columns: withNote({ multiline: true }) })
      await btn(w, 'r1').trigger('click')
      const ta = w.get('textarea')
      await ta.setValue('changed')
      await ta.trigger('keydown', { key: 'Enter', ctrlKey: true, isComposing: true })
      await ta.trigger('keydown', { key: 'Escape', isComposing: true })
      expect(w.emitted('edit')).toBeUndefined()
      expect(w.find('textarea').exists()).toBe(true)
      await ta.trigger('keydown', { key: 'Enter', ctrlKey: true })
      expect(w.emitted('edit')).toEqual([['r1', 'note', 'changed']])
    })
  })
})

describe('header drag to reorder (opt-in)', () => {
  const ths = (w: VueWrapper) => w.findAll('thead th')
  const grips = (w: VueWrapper) => w.findAll('[data-testid="col-drag"]')
  /** Three 100 px headers side by side (happy-dom lays nothing out): name 0-100, size 100-200, note 200-300. */
  function layOut(w: VueWrapper) {
    ths(w).forEach((th, i) => {
      ;(th.element as HTMLElement).getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, top: 0, bottom: 30, width: 100, height: 30, x: i * 100, y: 0, toJSON: () => ({}) })
    })
  }
  /** A pointer event on the window (the table listens there once a press starts). */
  function fire(type: string, init: Record<string, unknown> = {}) {
    const e = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(e, { pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: 0, ...init })
    window.dispatchEvent(e)
    return e
  }
  const mouseDown = (w: VueWrapper, i: number, x: number) => grips(w)[i].trigger('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: 10 })
  const touchDown = (w: VueWrapper, i: number, x: number) => grips(w)[i].trigger('pointerdown', { button: 0, pointerId: 1, pointerType: 'touch', clientX: x, clientY: 10 })
  const ghost = () => document.querySelector('[data-testid="col-ghost"]')

  async function reorderable() {
    const w = await mountTable({ reorderable: true })
    layOut(w)
    return w
  }

  it('has no handles unless reorderable', async () => {
    const w = await mountTable()
    expect(w.find('[data-testid="col-drag"]').exists()).toBe(false)
    expect(w.find('[data-testid="col-moved"]').exists()).toBe(false)
  })
  it('the card layout has no header to drag', async () => {
    width = 400
    const w = await mountTable({ reorderable: true })
    expect(w.find('[data-testid="col-drag"]').exists()).toBe(false)
  })

  describe('mouse', () => {
    it('pressing a name and moving left lifts it (ghost, dimmed header, line on the landing header); letting go emits reorder', async () => {
      const w = await reorderable()
      await mouseDown(w, 2, 250)
      expect(ghost()).toBeNull() // pressed, not yet moved
      fire('pointermove', { clientX: 20 })
      await w.vm.$nextTick()
      expect(ghost()?.textContent).toBe('Note')
      expect(ths(w)[2].classes()).toContain('et-dragging')
      expect(ths(w)[0].classes()).toContain('et-drop-before')
      fire('pointerup', { clientX: 20 })
      await w.vm.$nextTick()
      expect(w.emitted('reorder')).toEqual([['note', 'name']])
      expect(ghost()).toBeNull()
      expect(ths(w)[2].classes()).not.toContain('et-dragging')
      expect(w.get('[data-testid="col-moved"]').text()).toBe('Note moved to place 1 of 3')
    })
    it('dropping on the right half of the last header means the end', async () => {
      const w = await reorderable()
      await mouseDown(w, 0, 50)
      fire('pointermove', { clientX: 290 })
      await w.vm.$nextTick()
      expect(ths(w)[2].classes()).toContain('et-drop-after')
      fire('pointerup', { clientX: 290 })
      expect(w.emitted('reorder')).toEqual([['name', null]])
    })
    it('dropping on itself, or just before its follower, emits nothing and shows no landing line', async () => {
      const w = await reorderable()
      await mouseDown(w, 1, 150)
      fire('pointermove', { clientX: 130 })
      await w.vm.$nextTick()
      expect(ghost()).not.toBeNull()
      expect(ths(w).some((th) => th.classes().some((c) => c.startsWith('et-drop-')))).toBe(false)
      fire('pointermove', { clientX: 230 })
      await w.vm.$nextTick()
      expect(ths(w).some((th) => th.classes().some((c) => c.startsWith('et-drop-')))).toBe(false)
      fire('pointerup', { clientX: 230 })
      expect(w.emitted('reorder')).toBeUndefined()
    })
    it('a plain click lifts nothing and emits nothing', async () => {
      const w = await reorderable()
      await mouseDown(w, 1, 150)
      fire('pointermove', { clientX: 152 })
      fire('pointerup', { clientX: 152 })
      await w.vm.$nextTick()
      expect(ghost()).toBeNull()
      expect(w.emitted('reorder')).toBeUndefined()
    })
    it('only the main button lifts a column', async () => {
      const w = await reorderable()
      await grips(w)[1].trigger('pointerdown', { button: 2, pointerId: 1, pointerType: 'mouse', clientX: 150, clientY: 10 })
      fire('pointermove', { clientX: 20 })
      await w.vm.$nextTick()
      expect(ghost()).toBeNull()
    })
    it('Escape-free cancel: a pointercancel drops nothing', async () => {
      const w = await reorderable()
      await mouseDown(w, 2, 250)
      fire('pointermove', { clientX: 20 })
      fire('pointercancel')
      await w.vm.$nextTick()
      expect(ghost()).toBeNull()
      expect(w.emitted('reorder')).toBeUndefined()
    })
  })

  describe('touch: a long press lifts, a short press or a scroll does not', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('holding for the long-press time lifts the column; moving then dropping reorders it', async () => {
      const w = await reorderable()
      await touchDown(w, 2, 250)
      vi.advanceTimersByTime(LONG_PRESS_MS - 1)
      await w.vm.$nextTick()
      expect(ghost()).toBeNull()
      vi.advanceTimersByTime(1)
      await w.vm.$nextTick()
      expect(ghost()?.textContent).toBe('Note')
      expect(ths(w)[2].classes()).toContain('et-dragging')
      fire('pointermove', { pointerType: 'touch', clientX: 110 })
      await w.vm.$nextTick()
      expect(ths(w)[1].classes()).toContain('et-drop-before')
      fire('pointerup', { pointerType: 'touch', clientX: 110 })
      expect(w.emitted('reorder')).toEqual([['note', 'size']])
    })
    it('a short tap lifts nothing and emits nothing', async () => {
      const w = await reorderable()
      await touchDown(w, 1, 150)
      vi.advanceTimersByTime(200)
      fire('pointerup', { pointerType: 'touch', clientX: 150 })
      vi.advanceTimersByTime(2000)
      await w.vm.$nextTick()
      expect(ghost()).toBeNull()
      expect(w.emitted('reorder')).toBeUndefined()
    })
    it('a finger that moves before the time is up is scrolling: the press is dropped, the table is not blocked', async () => {
      const w = await reorderable()
      await touchDown(w, 2, 250)
      fire('pointermove', { pointerType: 'touch', clientX: 250 - PRESS_SLOP - 5 })
      vi.advanceTimersByTime(LONG_PRESS_MS * 3)
      await w.vm.$nextTick()
      expect(ghost()).toBeNull()
      const t = new Event('touchmove', { bubbles: true, cancelable: true })
      window.dispatchEvent(t)
      expect(t.defaultPrevented).toBe(false)
      fire('pointerup', { pointerType: 'touch', clientX: 200 })
      expect(w.emitted('reorder')).toBeUndefined()
    })
    it('a small wobble inside the slop does not cancel the long press', async () => {
      const w = await reorderable()
      await touchDown(w, 2, 250)
      fire('pointermove', { pointerType: 'touch', clientX: 250 - PRESS_SLOP + 2, clientY: 10 })
      vi.advanceTimersByTime(LONG_PRESS_MS)
      await w.vm.$nextTick()
      expect(ghost()).not.toBeNull()
    })
    it('vertical page scroll is blocked only while a column is lifted', async () => {
      const w = await reorderable()
      await touchDown(w, 2, 250)
      const before = new Event('touchmove', { bubbles: true, cancelable: true })
      window.dispatchEvent(before)
      expect(before.defaultPrevented).toBe(false)
      vi.advanceTimersByTime(LONG_PRESS_MS)
      const during = new Event('touchmove', { bubbles: true, cancelable: true })
      window.dispatchEvent(during)
      expect(during.defaultPrevented).toBe(true)
      fire('pointerup', { pointerType: 'touch', clientX: 250 })
      const after = new Event('touchmove', { bubbles: true, cancelable: true })
      window.dispatchEvent(after)
      expect(after.defaultPrevented).toBe(false)
    })
    it('the browser menu is blocked on a pressed or lifted name only', async () => {
      const w = await reorderable()
      const menu = () => {
        const e = new Event('contextmenu', { bubbles: true, cancelable: true })
        grips(w)[2].element.dispatchEvent(e)
        return e.defaultPrevented
      }
      expect(menu()).toBe(false)
      await touchDown(w, 2, 250)
      expect(menu()).toBe(true)
      vi.advanceTimersByTime(LONG_PRESS_MS)
      expect(menu()).toBe(true)
      fire('pointerup', { pointerType: 'touch', clientX: 250 })
      expect(menu()).toBe(false)
    })
    it('the browser taking over the touch (pointercancel) ends the lift without a reorder', async () => {
      const w = await reorderable()
      await touchDown(w, 2, 250)
      vi.advanceTimersByTime(LONG_PRESS_MS)
      fire('pointermove', { pointerType: 'touch', clientX: 20 })
      fire('pointercancel', { pointerType: 'touch' })
      await w.vm.$nextTick()
      expect(ghost()).toBeNull()
      expect(w.emitted('reorder')).toBeUndefined()
    })
    it('leaving the page mid-press stops listening', async () => {
      const w = await reorderable()
      await touchDown(w, 2, 250)
      w.unmount()
      wrapper = null
      vi.advanceTimersByTime(LONG_PRESS_MS * 2)
      expect(ghost()).toBeNull()
    })
  })

  describe('edge scroll', () => {
    it('a lifted column near the scroll box edge scrolls it sideways, and the landing line follows', async () => {
      const frames: Array<() => void> = []
      vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb))
      vi.stubGlobal('cancelAnimationFrame', () => {})
      const w = await mountTable({ reorderable: true, resizable: true, storageKey: '' })
      layOut(w)
      const box = w.get('.et-scroll').element as HTMLElement
      Object.defineProperty(box, 'scrollWidth', { configurable: true, value: 900 })
      Object.defineProperty(box, 'clientWidth', { configurable: true, value: 300 })
      box.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 30, width: 300, height: 30, x: 0, y: 0, toJSON: () => ({}) })
      await mouseDown(w, 0, 50)
      fire('pointermove', { clientX: 299 })
      await w.vm.$nextTick()
      expect(box.scrollLeft).toBe(0)
      frames.shift()?.()
      expect(box.scrollLeft).toBeGreaterThan(0)
      fire('pointerup', { clientX: 299 })
    })
    it('the middle of the box does not scroll it', async () => {
      const frames: Array<() => void> = []
      vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb))
      vi.stubGlobal('cancelAnimationFrame', () => {})
      const w = await mountTable({ reorderable: true, resizable: true, storageKey: '' })
      layOut(w)
      const box = w.get('.et-scroll').element as HTMLElement
      Object.defineProperty(box, 'scrollWidth', { configurable: true, value: 900 })
      Object.defineProperty(box, 'clientWidth', { configurable: true, value: 300 })
      box.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 30, width: 300, height: 30, x: 0, y: 0, toJSON: () => ({}) })
      await mouseDown(w, 0, 50)
      fire('pointermove', { clientX: 150 })
      frames.shift()?.()
      expect(box.scrollLeft).toBe(0)
      fire('pointerup', { clientX: 150 })
    })
  })

  describe('keyboard', () => {
    const key = (w: VueWrapper, i: number, k: string, init: Record<string, unknown> = {}) => grips(w)[i].trigger('keydown', { key: k, altKey: true, ...init })
    it('the names are focusable', async () => {
      const w = await reorderable()
      expect(grips(w).every((g) => g.attributes('tabindex') === '0')).toBe(true)
    })
    it('Alt+ArrowLeft moves the focused column one place left; Alt+ArrowRight one place right', async () => {
      const w = await reorderable()
      await key(w, 2, 'ArrowLeft')
      expect(w.emitted('reorder')).toEqual([['note', 'size']])
      await key(w, 0, 'ArrowRight')
      expect(w.emitted('reorder')?.[1]).toEqual(['name', 'note'])
      expect(w.get('[data-testid="col-moved"]').text()).toBe('Name moved to place 2 of 3')
    })
    it('the second-last column moving right goes to the end', async () => {
      const w = await reorderable()
      await key(w, 1, 'ArrowRight')
      expect(w.emitted('reorder')).toEqual([['size', null]])
    })
    it('at an end nothing is emitted and it says so', async () => {
      const w = await reorderable()
      await key(w, 0, 'ArrowLeft')
      await key(w, 2, 'ArrowRight')
      expect(w.emitted('reorder')).toBeUndefined()
      expect(w.get('[data-testid="col-moved"]').text()).toBe('Note is already the last column')
    })
    it('plain arrows, or Alt with other modifiers, are left alone', async () => {
      const w = await reorderable()
      await key(w, 1, 'ArrowLeft', { altKey: false })
      await key(w, 1, 'ArrowLeft', { shiftKey: true })
      await key(w, 1, 'ArrowLeft', { ctrlKey: true })
      await key(w, 1, 'Enter')
      expect(w.emitted('reorder')).toBeUndefined()
    })
    it('the moved name keeps keyboard focus once the parent has reordered', async () => {
      // The parent applies the move in the same tick as the event, as BudgetTable does.
      const w = await mountTable({ reorderable: true, onReorder: () => void wrapper!.setProps({ columns: [COLUMNS[0], COLUMNS[2], COLUMNS[1]] }) })
      ;(grips(w)[2].element as HTMLElement).focus()
      await key(w, 2, 'ArrowLeft')
      await w.vm.$nextTick()
      await w.vm.$nextTick()
      expect(document.activeElement).toBe(grips(w)[1].element)
      expect(grips(w)[1].text()).toBe('Note')
    })
  })
})
