// @vitest-environment happy-dom
// The shared searchable multi-select: narrowing, picking, chips, the keyboard paths and the ARIA wiring (made-up options).
import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h, ref } from 'vue'
import ComboBox from './ComboBox.vue'

const OPTIONS = [
  { value: 'acme', label: 'Acme Market' },
  { value: 'bob', label: 'Bobs Diner' },
  { value: 'zed', label: 'Zed Cinema' },
  { value: 'zip', label: 'Zip Cafe' },
]
let wrapper: VueWrapper | null = null
afterEach(() => { wrapper?.unmount(); wrapper = null })

/** A host that keeps the picks, like the toolbar does. */
function mountBox(start: string[] = [], outer?: { onKeydown: (e: KeyboardEvent) => void }) {
  const picks = ref<string[]>(start)
  wrapper = mount({
    setup: () => () => h('div', { onKeydown: outer?.onKeydown }, [
      h(ComboBox, { modelValue: picks.value, options: OPTIONS, label: 'Merchant', noun: 'merchants', testid: 'cb', 'onUpdate:modelValue': (v: string[]) => { picks.value = v } }),
    ]),
  }, { attachTo: document.body })
  return { w: wrapper, picks }
}
const input = (w: VueWrapper) => w.get('[data-testid="cb-input"]')
const labels = (w: VueWrapper) => w.findAll('[data-testid="cb-opt"]').map((o) => o.text().replace('✓', '').trim())

describe('ComboBox', () => {
  it('opens on click and Down; lists every option; ARIA combobox + multiselectable listbox', async () => {
    const { w } = mountBox()
    expect(w.find('[data-testid="cb-list"]').exists()).toBe(false)
    await input(w).trigger('click')
    await input(w).trigger('keydown', { key: 'ArrowDown' })
    expect(labels(w)).toEqual(['Acme Market', 'Bobs Diner', 'Zed Cinema', 'Zip Cafe'])
    const list = w.get('[data-testid="cb-list"]')
    expect(list.attributes('role')).toBe('listbox')
    expect(list.attributes('aria-multiselectable')).toBe('true')
    expect(input(w).attributes('role')).toBe('combobox')
    expect(input(w).attributes('aria-expanded')).toBe('true')
    expect(input(w).attributes('aria-controls')).toBe(list.attributes('id'))
    expect(w.findAll('[role="option"]').length).toBe(4)
  })

  it('search narrows the list, anywhere in the label and ignoring case; no match says so', async () => {
    const { w } = mountBox()
    await input(w).setValue('ZI')
    expect(labels(w)).toEqual(['Zip Cafe'])
    await input(w).setValue('cinema')
    expect(labels(w)).toEqual(['Zed Cinema'])
    await input(w).setValue('nothing')
    expect(labels(w)).toEqual([])
    expect(w.text()).toContain('No matching merchants.')
  })

  it('multi-select: clicking picks several in order, shows a chip each, and the list stays open', async () => {
    const { w, picks } = mountBox()
    await input(w).trigger('click')
    await w.findAll('[data-testid="cb-opt"]')[2].trigger('click')
    await w.findAll('[data-testid="cb-opt"]')[0].trigger('click')
    expect(picks.value).toEqual(['zed', 'acme'])
    expect(w.findAll('[data-testid="cb-chip"]').map((c) => c.text().replace('×', '').trim())).toEqual(['Zed Cinema', 'Acme Market'])
    expect(w.find('[data-testid="cb-list"]').exists()).toBe(true)
    expect(w.findAll('[role="option"]').filter((o) => o.attributes('aria-selected') === 'true').length).toBe(2)
    // clicking a picked option again unpicks it
    await w.findAll('[data-testid="cb-opt"]')[2].trigger('click')
    expect(picks.value).toEqual(['acme'])
  })

  it('each chip has its own remove button', async () => {
    const { w, picks } = mountBox(['acme', 'bob'])
    await w.findAll('[data-testid="cb-chip-x"]')[0].trigger('click')
    expect(picks.value).toEqual(['bob'])
  })

  it('keyboard: arrows move the active option (wrapping), Enter picks it', async () => {
    const { w, picks } = mountBox()
    await input(w).trigger('keydown', { key: 'ArrowDown' }) // opens, first option active
    const active = () => input(w).attributes('aria-activedescendant')
    const idOf = (i: number) => w.findAll('[role="option"]')[i].attributes('id')
    expect(active()).toBe(idOf(0))
    await input(w).trigger('keydown', { key: 'ArrowDown' })
    expect(active()).toBe(idOf(1))
    await input(w).trigger('keydown', { key: 'ArrowUp' })
    await input(w).trigger('keydown', { key: 'ArrowUp' })
    expect(active()).toBe(idOf(3)) // wrapped to the last
    await input(w).trigger('keydown', { key: 'Enter' })
    expect(picks.value).toEqual(['zip'])
  })

  it('keyboard: Enter on a narrowed list picks the match and clears the search', async () => {
    const { w, picks } = mountBox()
    await input(w).setValue('bob')
    await input(w).trigger('keydown', { key: 'Enter' })
    expect(picks.value).toEqual(['bob'])
    expect((input(w).element as HTMLInputElement).value).toBe('')
  })

  it('keyboard: Escape closes only the list; with it closed, Escape goes on to the panel around it', async () => {
    const seen: string[] = []
    const { w } = mountBox([], { onKeydown: (e) => seen.push(e.key) })
    await input(w).trigger('keydown', { key: 'ArrowDown' })
    expect(w.find('[data-testid="cb-list"]').exists()).toBe(true)
    await input(w).trigger('keydown', { key: 'Escape' })
    expect(w.find('[data-testid="cb-list"]').exists()).toBe(false)
    expect(seen).not.toContain('Escape')
    await input(w).trigger('keydown', { key: 'Escape' })
    expect(seen).toContain('Escape')
  })

  it('keyboard: Backspace in the empty box removes the last pick; with text typed it edits the text', async () => {
    const { w, picks } = mountBox(['acme', 'zed'])
    await input(w).trigger('keydown', { key: 'Backspace' })
    expect(picks.value).toEqual(['acme'])
    await input(w).setValue('x')
    await input(w).trigger('keydown', { key: 'Backspace' })
    expect(picks.value).toEqual(['acme'])
    await input(w).setValue('')
    await input(w).trigger('keydown', { key: 'Backspace' })
    expect(picks.value).toEqual([])
  })

  it('a pick that is not among the options still shows its chip (by its value)', () => {
    const { w } = mountBox(['gone'])
    expect(w.get('[data-testid="cb-chip"]').text()).toContain('gone')
  })
})

describe('ComboBox on a phone: every part of the field puts the focus in the text box', () => {
  it.each([['chips area', '.cb-chip-text'], ['chip gap', '.cb-chip'], ['field blank space', '.cb-field'], ['chevron', '.cb-caret']])('a tap on the %s focuses the input', async (_n, sel) => {
    const { w } = mountBox(['acme'])
    const el = w.get(sel)
    ;(document.activeElement as HTMLElement | null)?.blur()
    // a tap is touch events, then the mouse events a phone synthesises: mousedown (default prevented, focus moved by hand), mouseup, click
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    el.element.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(input(w).element)
    await el.trigger('click')
    expect(document.activeElement).toBe(input(w).element)
    expect(w.find('[data-testid="cb-list"]').exists()).toBe(true)
  })
  it('the text box is a plain editable box: no readonly, no inputmode none', () => {
    const { w } = mountBox()
    expect(input(w).attributes('readonly')).toBeUndefined()
    expect(input(w).attributes('inputmode')).toBeUndefined()
    expect((input(w).element as HTMLInputElement).readOnly).toBe(false)
  })
})
