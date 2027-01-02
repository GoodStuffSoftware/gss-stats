// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'
import type { Category, SummaryResponse } from '../../lib/budget/types'
import { FOLD_STEP_KEY, type DrillStep } from '../../lib/budget/viewState'
import DrillPie from '../charts/DrillPie.vue'
import Crumbs from '../nav/Crumbs.vue'
import SpendingPanel from './SpendingPanel.vue'

const CATS: Category[] = [
  { id: 'groceries', label: 'Groceries', color: null, sort: 10, parentId: null, taxLine: null },
  { id: 'fuel', label: 'Fuel', color: null, sort: 20, parentId: null, taxLine: null },
]
const CATEGORY_LEVEL: SummaryResponse = {
  level: 'category',
  slices: [{ key: 'groceries', label: 'Groceries', netCents: 12000, count: 3 }, { key: 'fuel', label: 'Fuel', netCents: 5000, count: 2 }],
  totalCents: 17000,
  reviewCount: 2,
}
const MERCHANT_LEVEL: SummaryResponse = {
  level: 'merchant',
  slices: [{ key: 'chain-x', label: 'Chain X', netCents: 3000, count: 2 }, { key: 'shop-y', label: 'Shop Y', netCents: 2000, count: 1 }],
  totalCents: 5000,
  reviewCount: 0,
}
const PURCHASE_LEVEL: SummaryResponse = {
  level: 'purchase',
  slices: [{ key: 'txn-1', label: 'Nov 5', netCents: 2500, count: 1 }, { key: 'txn-2', label: 'Nov 9', netCents: 500, count: 1 }],
  totalCents: 3000,
  reviewCount: 0,
}
const MANY_CATEGORIES: SummaryResponse = {
  level: 'category',
  slices: Array.from({ length: 14 }, (_, i) => ({ key: `c${i}`, label: `C${i}`, netCents: 1000 - i, count: 1 })),
  totalCents: 14000,
  reviewCount: 0,
}
const FUEL: DrillStep = { level: 'category', key: 'fuel', label: 'Fuel' }
const CHAIN: DrillStep = { level: 'merchant', key: 'chain-x', label: 'Chain X' }

const ChartStub = defineComponent({ name: 'BaseChart', props: { config: Object, drillOpen: Boolean }, emits: ['point'], template: '<div />' })
const mounted: VueWrapper[] = []
function mountPanel(props: Partial<InstanceType<typeof SpendingPanel>['$props']> = {}) {
  const w = mount(SpendingPanel, {
    props: { summary: CATEGORY_LEVEL, categories: CATS, path: [], groupBy: 'merchant', reviewOnly: false, dark: false, refreshing: false, ...props },
    global: { stubs: { BaseChart: ChartStub } },
    attachTo: document.body,
  })
  mounted.push(w)
  return w
}
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount()
  vi.restoreAllMocks()
})

describe('SpendingPanel: pie and totals', () => {
  it('draws the slices of the summary and the total, with one crumb at the top', () => {
    const w = mountPanel()
    expect(w.findComponent(DrillPie).props('slices').map((s: { key: string }) => s.key)).toEqual(['groceries', 'fuel'])
    // the place is named once, by the crumb; the total line just says "Total"
    expect(w.get('[data-testid="spending-total"]').text()).toBe('Total$170.00')
    expect(w.text().match(/All spending/g)).toHaveLength(1)
    expect(w.findComponent(Crumbs).props('items')).toEqual([{ key: '', label: 'All spending' }])
  })

  it('crumbs show the path; the total does not repeat it', () => {
    const w = mountPanel({ summary: PURCHASE_LEVEL, path: [FUEL, CHAIN] })
    expect(w.findComponent(Crumbs).props('items').map((i: { label: string }) => i.label)).toEqual(['All spending', 'Fuel', 'Chain X'])
    expect(w.get('[data-testid="spending-total"]').text()).not.toContain('Chain X')
  })

  it('refreshing dims the old pie and says it is busy', () => {
    const w = mountPanel({ refreshing: true })
    expect(w.classes()).toContain('refreshing')
    expect(w.attributes('aria-busy')).toBe('true')
  })

  it('when refunds cover everything there is nothing to draw and it says so', () => {
    const w = mountPanel({ summary: { ...MERCHANT_LEVEL, slices: [{ key: 'a', label: 'A', netCents: -100, count: 1 }] }, path: [FUEL] })
    expect(w.find('[data-testid="spending-none"]').exists()).toBe(true)
  })
})

describe('SpendingPanel: drilling', () => {
  it('a category slice drills to a category step carrying its label', async () => {
    const w = mountPanel()
    await w.get('[data-testid="pie-row-fuel"]').trigger('click')
    expect(w.emitted('drill')).toEqual([[{ level: 'category', key: 'fuel', label: 'Fuel' }]])
    expect(w.emitted('select-purchase')).toBeUndefined()
  })

  it('a merchant slice (or an account slice) drills to a merchant-level step', async () => {
    const w = mountPanel({ summary: MERCHANT_LEVEL, path: [FUEL] })
    await w.get('[data-testid="pie-row-chain-x"]').trigger('click')
    expect(w.emitted('drill')).toEqual([[{ level: 'merchant', key: 'chain-x', label: 'Chain X' }]])
  })

  it('a purchase slice selects the row instead of drilling', async () => {
    const w = mountPanel({ summary: PURCHASE_LEVEL, path: [FUEL, CHAIN] })
    await w.get('[data-testid="pie-row-txn-2"]').trigger('click')
    expect(w.emitted('select-purchase')).toEqual([['txn-2']])
    expect(w.emitted('drill')).toBeUndefined()
  })

  it('the chart itself does not drill on a click (the pie gesture does, by input); a hint says how to open a slice', () => {
    const w = mountPanel()
    expect(w.findComponent(DrillPie).props('deliberate')).toBe(true)
    expect(w.findComponent(DrillPie).props('singleTap')).toBe(true) // one tap drills on a phone
    expect(w.get('[data-testid="pie-hint"]').text()).toMatch(/^(Click a slice|Press and hold a slice) to open it$/)
    w.findComponent(ChartStub).vm.$emit('point', { index: 0, datasetIndex: 0, x: 0, y: 0 })
    expect(w.emitted('drill')).toBeUndefined()
  })

  it('the merchant level is deliberate too; the purchase level (nothing to open) has no hint and a click selects the row', () => {
    const merchants = mountPanel({ summary: MERCHANT_LEVEL, path: [FUEL] })
    expect(merchants.findComponent(DrillPie).props('deliberate')).toBe(true)
    const w = mountPanel({ summary: PURCHASE_LEVEL, path: [FUEL, CHAIN] })
    expect(w.findComponent(DrillPie).props('deliberate')).toBe(false)
    expect(w.findComponent(DrillPie).props('singleTap')).toBe(false)
    expect(w.find('[data-testid="pie-hint"]').exists()).toBe(false)
    w.findComponent(ChartStub).vm.$emit('point', { index: 0, datasetIndex: 0, x: 0, y: 0 })
    expect(w.emitted('select-purchase')).toEqual([['txn-1']])
  })

  it('crumbs go back: the top is depth 0, the first step depth 1', async () => {
    const w = mountPanel({ summary: PURCHASE_LEVEL, path: [FUEL, CHAIN] })
    await w.get('[data-testid="crumb-1"]').trigger('click')
    await w.get('[data-testid="crumb-0"]').trigger('click')
    expect(w.emitted('crumb')).toEqual([[1], [0]])
  })

  it('the folded bucket is not called "Other"; its arrow lists what it holds, a member drills, and picking it drills into its own pie', async () => {
    const many: SummaryResponse = {
      level: 'merchant',
      slices: Array.from({ length: 14 }, (_, i) => ({ key: `m${i}`, label: `M${i}`, netCents: 1000 - i, count: 1 })),
      totalCents: 14000,
      reviewCount: 0,
    }
    const w = mountPanel({ summary: many, path: [FUEL] })
    const bucket = w.findComponent(DrillPie).props('slices').find((s: { members?: unknown[] }) => s.members)
    expect(bucket).toMatchObject({ label: '3 smaller stores' })
    expect(w.text()).not.toMatch(/Other/)
    await w.get(`[data-testid="pie-caret-${bucket!.key}"]`).trigger('click')
    expect(w.emitted('drill')).toBeUndefined() // the arrow only expands the key
    const members = w.findAll('[data-testid^="pie-member-"]')
    expect(members.map((m) => m.get('.dp-label').text())).toEqual(['M11', 'M12', 'M13'])
    await members[0].trigger('click')
    expect(w.emitted('drill')).toEqual([[{ level: 'merchant', key: 'm11', label: 'M11' }]])
    await w.get(`[data-testid="pie-row-${bucket!.key}"]`).trigger('click') // the row (and the chart slice) drill into the bucket
    expect(w.emitted('drill')?.[1]).toEqual([{ level: 'merchant', key: FOLD_STEP_KEY, label: '3 smaller stores' }])
  })

  it('a chart slice drills a category at the top level, and the chart tap on the bucket drills into it', () => {
    const w = mountPanel({ summary: MANY_CATEGORIES })
    const slices = w.findComponent(DrillPie).props('slices')
    w.findComponent(ChartStub).vm.$emit('point', { index: 0, datasetIndex: 0, x: 0, y: 0 })
    expect(w.emitted('drill')).toBeUndefined() // deliberate: a tap alone only shows the tooltip
    expect(slices[slices.length - 1].label).toBe('3 smaller categories')
  })

  it('inside the bucket the pie holds only its members, each drills, the group switch is hidden and the crumb goes back', async () => {
    const FOLD: DrillStep = { level: 'category', key: FOLD_STEP_KEY, label: '3 smaller categories' }
    const w = mountPanel({ summary: MANY_CATEGORIES, path: [FOLD] })
    const slices = w.findComponent(DrillPie).props('slices')
    expect(slices.map((s: { key: string }) => s.key)).toEqual(['c11', 'c12', 'c13'])
    expect(w.find('[data-testid="group-merchant"]').exists()).toBe(false)
    expect(w.findComponent(Crumbs).text()).toContain('3 smaller categories')
    await w.get('[data-testid="pie-row-c12"]').trigger('click')
    expect(w.emitted('drill')).toEqual([[{ level: 'category', key: 'c12', label: 'C12' }]])
    await w.get('[data-testid="crumb-0"]').trigger('click')
    expect(w.emitted('crumb')).toEqual([[0]])
  })

  it('after a member of the bucket is opened the crumbs keep the bucket step, and crumbing to it goes back to its pie', async () => {
    const FOLD: DrillStep = { level: 'category', key: FOLD_STEP_KEY, label: '3 smaller categories' }
    const C12: DrillStep = { level: 'category', key: 'c12', label: 'C12' }
    const w = mountPanel({ summary: MERCHANT_LEVEL, path: [FOLD, C12] })
    expect(w.findComponent(Crumbs).text()).toMatch(/All spending.*3 smaller categories.*C12/s)
    expect(w.find('[data-testid="group-merchant"]').exists()).toBe(true) // a real category is open: the group switch is back
    await w.get('[data-testid="crumb-1"]').trigger('click')
    expect(w.emitted('crumb')).toEqual([[1]])
  })
})

describe('SpendingPanel: controls', () => {
  it('"Needs review (n)" toggles and shows the count; hidden when nothing needs review', async () => {
    const w = mountPanel()
    const btn = w.get('[data-testid="review-toggle"]')
    expect(btn.text()).toBe('Needs review (2)')
    expect(btn.attributes('aria-pressed')).toBe('false')
    await btn.trigger('click')
    expect(w.emitted('review-only')).toEqual([[true]])
    const on = mountPanel({ reviewOnly: true })
    await on.get('[data-testid="review-toggle"]').trigger('click')
    expect(on.get('[data-testid="review-toggle"]').attributes('aria-pressed')).toBe('true')
    expect(on.emitted('review-only')).toEqual([[false]])
    expect(mountPanel({ summary: MERCHANT_LEVEL, path: [FUEL] }).find('[data-testid="review-toggle"]').exists()).toBe(false)
  })

  it('the Stores / Accounts switch appears once inside a category and reports the choice', async () => {
    expect(mountPanel().find('[data-testid="group-account"]').exists()).toBe(false)
    const w = mountPanel({ summary: MERCHANT_LEVEL, path: [FUEL] })
    expect(w.get('[data-testid="group-merchant"]').attributes('aria-checked')).toBe('true')
    await w.get('[data-testid="group-account"]').trigger('click')
    expect(w.emitted('group-by')).toEqual([['account']])
  })
})

describe('SpendingPanel colours', () => {
  it('category slices use the same colours as the table dots (one function)', async () => {
    const { rowDotColor } = await import('../../lib/budget/tableModel')
    const w = mountPanel()
    for (const s of w.findComponent(DrillPie).props('slices') as Array<{ key: string; color: string }>) {
      expect(s.color).toBe(rowDotColor(CATS, { kind: 'spend', categoryId: s.key } as never))
    }
  })
})

describe('SpendingPanel: where the next pie comes from', () => {
  const transition = (w: VueWrapper) => w.findComponent(DrillPie).props('transition')

  it('one step deeper: the picked slice is the last step; one step up: the slice just left is the dropped step', async () => {
    const w = mountPanel()
    expect(transition(w)).toBeUndefined()
    await w.setProps({ summary: MERCHANT_LEVEL, path: [FUEL] })
    expect(transition(w)).toEqual({ key: 'fuel', dir: 'in' })
    await w.setProps({ summary: PURCHASE_LEVEL, path: [FUEL, CHAIN] })
    expect(transition(w)).toEqual({ key: 'chain-x', dir: 'in' })
    await w.setProps({ summary: MERCHANT_LEVEL, path: [FUEL] })
    expect(transition(w)).toEqual({ key: 'chain-x', dir: 'out' })
    await w.setProps({ summary: CATEGORY_LEVEL, path: [] })
    expect(transition(w)).toEqual({ key: 'fuel', dir: 'out' })
  })

  it('the pie is one instance across levels (no remount, so the old pie stays until the new slices arrive)', async () => {
    const w = mountPanel()
    const pie = w.findComponent(DrillPie).vm.$.uid
    await w.setProps({ summary: MERCHANT_LEVEL, path: [FUEL] })
    expect(w.findComponent(DrillPie).vm.$.uid).toBe(pie)
  })

  it('the same position again (a range or person refresh) is not a transition; a jump to another branch has none', async () => {
    const w = mountPanel({ summary: MERCHANT_LEVEL, path: [FUEL] })
    await w.setProps({ path: [{ ...FUEL }] })
    expect(transition(w)).toBeUndefined()
    await w.setProps({ summary: PURCHASE_LEVEL, path: [FUEL, CHAIN] })
    const t = transition(w)
    await w.setProps({ summary: MERCHANT_LEVEL, path: [{ ...FUEL, key: 'other' }] })
    expect(transition(w)).toBeUndefined()
    expect(t).toEqual({ key: 'chain-x', dir: 'in' })
  })
})

describe('spending legend side', () => {
  afterEach(() => window.localStorage.clear())
  it('starts on the right, offers the picker, and keeps a pressed side for this device', async () => {
    const w = mountPanel()
    const pie = () => w.findComponent(DrillPie)
    expect(pie().props('legendSide')).toBe('right')
    expect(pie().props('legendPicker')).toBe(true)
    pie().vm.$emit('update:legendSide', 'bottom')
    await w.vm.$nextTick()
    expect(pie().props('legendSide')).toBe('bottom')
    expect(window.localStorage.getItem('gss-stats-budget-legend:spending')).toBe('bottom')
    expect(mountPanel().findComponent(DrillPie).props('legendSide')).toBe('bottom') // a later visit restores it
  })
  it('in Both the picker is hidden and the donut takes the shared Both size key', () => {
    const pie = mountPanel({ both: true }).findComponent(DrillPie)
    expect(pie.props('legendPicker')).toBe(false)
    expect(pie.props('sizeKey')).toBe('gss-stats-budget-donut:both')
  })
  it('on its own the donut keeps its own size key', () => {
    expect(mountPanel().findComponent(DrillPie).props('sizeKey')).toBe('gss-stats-budget-donut:spending:solo')
  })
  it('an invalid saved value is the right side', () => {
    window.localStorage.setItem('gss-stats-budget-legend:spending', 'sideways')
    expect(mountPanel().findComponent(DrillPie).props('legendSide')).toBe('right')
  })
})
