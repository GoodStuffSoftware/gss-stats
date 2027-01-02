// @vitest-environment happy-dom
// The searchable category list: filtering, keyboard, the Add choice and its roles. Made-up categories.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import CategorySelect from './CategorySelect.vue'
import type { SelectOption } from '../table/EditableTable.vue'
import { categoryOptions } from '../../lib/budget/tableModel'
import type { Category, Txn } from '../../lib/budget/types'

const OPTIONS: SelectOption[] = [
  { value: 'groceries', label: 'Groceries' },
  { value: 'fuel', label: 'Fuel' },
  { value: 'dining', label: 'Dining out' },
  { value: 'u-pet-food', label: 'Pet food' },
  { value: '', label: 'Uncategorized' },
  { value: 'kind:transfer', label: 'Transfer', group: 'Not spending' },
  { value: 'kind:income', label: 'Income', group: 'Not spending' },
]

let w: VueWrapper | null = null
afterEach(() => {
  w?.unmount()
  w = null
})
function make(over: Record<string, unknown> = {}) {
  w = mount(CategorySelect, { props: { value: 'fuel', options: OPTIONS, color: '#E0722C', label: 'Category, Shop A', allowAdd: true, ...over }, attachTo: document.body })
  return w
}
const input = () => w!.get('input[role="combobox"]')
const labels = () => w!.findAll('[role="option"]').map((o) => o.text())
async function type(text: string) {
  const el = input().element as HTMLInputElement
  el.value = text
  await input().trigger('input')
}
const key = (k: string) => input().trigger('keydown', { key: k })

describe('CategorySelect roles', () => {
  it('is a combobox with a name, shows the current label and has no list until opened', () => {
    make()
    const i = input()
    expect(i.attributes('aria-label')).toBe('Category, Shop A')
    expect(i.attributes('aria-autocomplete')).toBe('list')
    expect(i.attributes('aria-expanded')).toBe('false')
    expect(i.attributes('aria-controls')).toBeUndefined()
    expect((i.element as HTMLInputElement).value).toBe('Fuel')
    expect(w!.find('[role="listbox"]').exists()).toBe(false)
  })

  it('opened: the input controls a labelled listbox of options, the current one selected, groups labelled', async () => {
    make()
    await input().trigger('click')
    const list = w!.get('[role="listbox"]')
    expect(input().attributes('aria-expanded')).toBe('true')
    expect(input().attributes('aria-controls')).toBe(list.attributes('id'))
    expect(list.attributes('aria-label')).toBe('Category, Shop A choices')
    expect(labels()).toEqual(['Groceries', 'Fuel', 'Dining out', 'Pet food', 'Uncategorized', 'Transfer', 'Income'])
    const selected = w!.findAll('[role="option"]').filter((o) => o.attributes('aria-selected') === 'true')
    expect(selected.map((o) => o.text())).toEqual(['Fuel'])
    expect(w!.get('[role="group"]').attributes('aria-label')).toBe('Not spending')
    // the active option is the current one, named by aria-activedescendant
    const active = input().attributes('aria-activedescendant')
    expect(w!.get(`[id="${active}"]`).text()).toBe('Fuel')
  })
})

describe('CategorySelect search', () => {
  it('typing filters case-insensitively, matching anywhere in the name', async () => {
    make()
    await input().trigger('click')
    await type('OD')
    expect(labels().filter((l) => !l.startsWith('Add'))).toEqual(['Pet food']) // "od" is in the middle of "Pet food" only
    await type('ing')
    expect(labels().filter((l) => !l.startsWith('Add'))).toEqual(['Dining out'])
    await type('  fuel ')
    expect(labels()).toEqual(['Fuel'])
  })

  it('no match and no Add: says so; nothing to choose', async () => {
    make({ allowAdd: false })
    await input().trigger('click')
    await type('zzz')
    expect(labels()).toEqual([])
    expect(w!.text()).toContain('No matching category')
    await key('Enter')
    expect(w!.emitted('change')).toBeUndefined()
    expect(w!.emitted('add')).toBeUndefined()
  })

  it('clearing the text shows everything again', async () => {
    make()
    await input().trigger('click')
    await type('fu')
    await type('')
    expect(labels()).toHaveLength(7)
  })
})

describe('CategorySelect keyboard and mouse', () => {
  it('ArrowDown opens, arrows move (wrapping), Enter picks the active option', async () => {
    make({ value: 'groceries' })
    await key('ArrowDown')
    expect(input().attributes('aria-expanded')).toBe('true')
    await key('ArrowDown')
    await key('ArrowDown')
    await key('Enter')
    expect(w!.emitted('change')).toEqual([['dining']])
    expect(input().attributes('aria-expanded')).toBe('false')
    await key('ArrowDown') // opens on the current value (the first option)
    await key('ArrowUp') // up from the first wraps to the last
    await key('Enter')
    expect(w!.emitted('change')![1]).toEqual(['kind:income'])
  })

  it('typing then Enter picks the first match', async () => {
    make()
    await input().trigger('click')
    await type('pet')
    await key('Enter')
    expect(w!.emitted('change')).toEqual([['u-pet-food']])
  })

  it('Esc closes, keeps the old value and reports nothing', async () => {
    make()
    await input().trigger('click')
    await type('din')
    await key('Escape')
    expect(w!.find('[role="listbox"]').exists()).toBe(false)
    expect((input().element as HTMLInputElement).value).toBe('Fuel')
    expect(w!.emitted('change')).toBeUndefined()
  })

  it('Tab and leaving the field close it without a change; picking the current value reports nothing', async () => {
    make()
    await input().trigger('click')
    await key('Tab')
    expect(w!.find('[role="listbox"]').exists()).toBe(false)
    await input().trigger('click')
    await input().trigger('blur')
    expect(w!.find('[role="listbox"]').exists()).toBe(false)
    await input().trigger('click')
    await key('Enter') // the active option is the current value
    expect(w!.emitted('change')).toBeUndefined()
  })

  it('a tap or click on an option picks it (touch emits click); a disabled option does not', async () => {
    make({ options: [...OPTIONS, { value: 'kind:card_payment', label: 'Card payment', group: 'Not spending', disabled: true }] })
    await input().trigger('click')
    await w!.findAll('[role="option"]').find((o) => o.text() === 'Card payment')!.trigger('click')
    expect(w!.emitted('change')).toBeUndefined()
    await w!.findAll('[role="option"]').find((o) => o.text() === 'Groceries')!.trigger('click')
    expect(w!.emitted('change')).toEqual([['groceries']])
  })

  it('a disabled field does not open', async () => {
    make({ disabled: true })
    await input().trigger('click')
    expect(w!.find('[role="listbox"]').exists()).toBe(false)
  })
})

describe('CategorySelect "Add category"', () => {
  it('offers Add category "<text>" for text that matches nothing, last in the list, and Enter adds the trimmed name', async () => {
    make()
    await input().trigger('click')
    await type('  Boat   fees ')
    expect(labels()).toEqual(['Add category "Boat fees"'])
    expect(input().attributes('aria-activedescendant')).toBeTruthy()
    await key('Enter')
    expect(w!.emitted('add')).toEqual([['Boat fees']])
    expect(w!.emitted('change')).toBeUndefined()
    expect(w!.find('[role="listbox"]').exists()).toBe(false)
  })

  it('is offered after partial matches too, and clicking it adds', async () => {
    make()
    await input().trigger('click')
    await type('fuel tax')
    await type('Fu')
    expect(labels()).toEqual(['Fuel', 'Add category "Fu"'])
    await w!.findAll('[role="option"]')[1].trigger('click')
    expect(w!.emitted('add')).toEqual([['Fu']])
  })

  it('is not offered when the text equals an existing choice in any case (a built-in one included)', async () => {
    make()
    await input().trigger('click')
    for (const t of ['fuel', 'FUEL ', 'pet FOOD', 'income', 'Uncategorized']) {
      await type(t)
      expect(labels().some((l) => l.startsWith('Add category')), t).toBe(false)
    }
  })

  it('is not offered when the owner did not allow it, for empty text, or for a name that is too long', async () => {
    make({ allowAdd: false })
    await input().trigger('click')
    await type('Boat fees')
    expect(labels()).toEqual([])
    w!.unmount()
    make()
    await input().trigger('click')
    expect(labels().some((l) => l.startsWith('Add'))).toBe(false)
    await type('   ')
    expect(labels().some((l) => l.startsWith('Add'))).toBe(false)
    await type('x'.repeat(41))
    expect(labels()).toEqual([])
    expect(w!.text()).toContain('at most 40 characters')
  })
})

// Business categories (ADR 0015): the list a business row gets, as tableModel's categoryOptions builds it.
const category = (id: string, label: string, sort: number, parentId: string | null = null, taxLine: string | null = null): Category => ({ id, label, sort, color: null, parentId, taxLine })
const CATEGORIES = [
  category('shopping', 'Shopping', 10),
  category('travel', 'Travel', 20),
  category('sc-advertising', 'Advertising', 2008, null, '8'),
  category('sc-office', 'Office expense', 2020, null, '18'),
  category('bu-web-hosting', 'Web hosting', 2040, 'sc-advertising'),
]
const businessRow = (categoryId: string | null) => ({ kind: 'spend', categoryId }) as Txn
const business = (value: string) =>
  make({ purpose: 'business', value, options: categoryOptions(CATEGORIES, businessRow(value || null), 'business') })
const categoryLabels = () => labels().slice(0, labels().indexOf('Uncategorized'))

describe('CategorySelect purpose', () => {
  it('personal list is unchanged', async () => {
    // Business ids are dropped even from a caller that passes every category.
    make({ options: [...OPTIONS, { value: 'sc-office', label: 'Office expense' }, { value: 'bu-web-hosting', label: 'Web hosting' }] })
    await input().trigger('click')
    expect(labels()).toEqual(['Groceries', 'Fuel', 'Dining out', 'Pet food', 'Uncategorized', 'Transfer', 'Income'])
    expect(categoryOptions(CATEGORIES).slice(0, 3).map((o) => o.label)).toEqual(['Shopping', 'Travel', 'Uncategorized'])
  })

  it('business list shows lines then children', async () => {
    business('')
    await input().trigger('click')
    expect(categoryLabels()).toEqual(['Line 8 · Advertising', 'Advertising › Web hosting', 'Line 18 · Office expense'])
    expect(labels().filter((l) => l === 'Shopping' || l === 'Travel')).toEqual([])
  })

  it('a business row filed with a household category still shows it, with no other household category', async () => {
    business('shopping')
    expect((input().element as HTMLInputElement).value).toBe('Shopping')
    await input().trigger('click')
    expect(categoryLabels()).toEqual(['Line 8 · Advertising', 'Advertising › Web hosting', 'Line 18 · Office expense', 'Shopping'])
  })

  it('business add compares the names themselves, not the line decoration, across every line', async () => {
    business('')
    await input().trigger('click')
    for (const taken of ['web hosting', 'ADVERTISING', 'Office expense']) {
      await type(taken)
      expect(labels().some((l) => l.startsWith('Add category')), taken).toBe(false)
    }
  })

  it('a household name can still be added to the business, and a business name to the household', async () => {
    business('shopping') // the row's household category is listed, and does not take the name
    await input().trigger('click')
    await type('Shopping')
    expect(labels()).toContain('Add category "Shopping"')
    w!.unmount()
    make({ options: [...OPTIONS, ...categoryOptions(CATEGORIES, businessRow(null), 'business').slice(0, 3)] })
    await input().trigger('click')
    await type('Web hosting')
    expect(labels()).toContain('Add category "Web hosting"')
  })

  it('business add sends parentId', async () => {
    business('')
    await input().trigger('click')
    await type('Domain names')
    await w!.findAll('[role="option"]').find((o) => o.text() === 'Add category "Domain names"')!.trigger('click')
    expect(w!.emitted('add')).toBeUndefined()
    const form = w!.get('form[aria-label="Add a category"]')
    expect((form.get('input').element as HTMLInputElement).value).toBe('Domain names')
    const line = form.get('select')
    expect((line.element as HTMLSelectElement).value).toBe('') // no current line: one must be picked
    expect(form.get('button[type="submit"]').attributes('disabled')).toBeDefined()
    await form.trigger('submit')
    expect(w!.emitted('add')).toBeUndefined()
    await line.setValue('sc-office')
    await form.trigger('submit')
    expect(w!.emitted('add')).toEqual([['Domain names', 'sc-office']])
    expect(w!.find('form').exists()).toBe(false)
  })

  it('the line starts on the line of the current category, and Cancel adds nothing', async () => {
    business('bu-web-hosting')
    await input().trigger('click')
    await type('Banner ads')
    await key('ArrowUp') // the Add choice is last
    await key('Enter')
    const form = w!.get('form[aria-label="Add a category"]')
    expect((form.get('select').element as HTMLSelectElement).value).toBe('sc-advertising')
    await form.findAll('button')[1].trigger('click')
    expect(w!.find('form').exists()).toBe(false)
    expect(w!.emitted('add')).toBeUndefined()
  })
})

describe('CategorySelect taken business name', () => {
  const openForm = async () => {
    business('')
    await input().trigger('click')
    await type('Domain names')
    await w!.findAll('[role="option"]').find((o) => o.text() === 'Add category "Domain names"')!.trigger('click')
    const form = w!.get('form[aria-label="Add a category"]')
    await form.get('select').setValue('sc-office')
    return form
  }
  const disabled = (form: ReturnType<VueWrapper['get']>) => form.get('button[type="submit"]').attributes('disabled')

  it('the disabled Add button is styled as disabled', () => {
    const sfc = readFileSync('src/components/budget/CategorySelect.vue', 'utf8')
    expect(sfc).toMatch(/\.cs-actions \.btn:disabled \{\s*opacity: 0\.5;\s*cursor: default;\s*\}/)
  })

  it('business add refuses a name already used under another line', async () => {
    const form = await openForm()
    await form.get('input').setValue('  web   hosting ')
    expect(form.get('[role="status"]').text()).toBe('Already a category under Line 8 · Advertising. Pick it from the list, or type another name.')
    expect(disabled(form)).toBeDefined()
    await form.trigger('submit')
    expect(w!.emitted('add')).toBeUndefined()
  })

  it("refuses a line's own name and names the line", async () => {
    const form = await openForm()
    await form.get('input').setValue('office expense')
    expect(form.get('[role="status"]').text()).toContain('under Line 18 · Office expense.')
    expect(disabled(form)).toBeDefined()
  })

  it('a free name still adds, even one a household category has', async () => {
    const form = await openForm()
    await form.get('input').setValue('Shopping')
    expect(form.get('[role="status"]').text()).toBe('')
    expect(disabled(form)).toBeUndefined()
    await form.trigger('submit')
    expect(w!.emitted('add')).toEqual([['Shopping', 'sc-office']])
  })
})
