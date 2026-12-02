// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { addDays } from '../../lib/budget/dates'
import type { AssetTrendResponse } from '../../lib/budget/types'
import { todayIso } from '../../lib/budget/viewState'
import AssetTrendCard from './AssetTrendCard.vue'

const fetchAssetTrend = vi.fn()
vi.mock('../../lib/budget/clientRead', () => ({ fetchAssetTrend: (...a: unknown[]) => fetchAssetTrend(...a) }))

const ChartStub = defineComponent({ name: 'BaseChart', props: { config: Object, drillOpen: Boolean }, template: '<div class="chart-stub" />' })
const zero = { cash: 0, savings: 0, investment: 0, retirement: 0, property: 0 }
const TREND: AssetTrendResponse = {
  from: '2026-09-01', to: '2026-12-01', firstDay: '2026-11-01',
  points: [
    { day: '2026-11-01', assetsCents: 100000, debtsCents: 40000, netWorthCents: 60000, byType: zero },
    { day: '2026-11-02', assetsCents: 110000, debtsCents: 40000, netWorthCents: 70000, byType: zero },
  ],
}

class FakeIO {
  static instances: FakeIO[] = []
  cb: IntersectionObserverCallback
  constructor(cb: IntersectionObserverCallback) { this.cb = cb; FakeIO.instances.push(this) }
  observe() {}
  unobserve() {}
  disconnect() {}
  fire() { this.cb([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
}

function make(person = 'all') {
  return mount(AssetTrendCard, { props: { person, dark: false }, global: { stubs: { BaseChart: ChartStub } } })
}

beforeEach(() => {
  FakeIO.instances = []
  vi.stubGlobal('IntersectionObserver', FakeIO)
  fetchAssetTrend.mockReset()
  fetchAssetTrend.mockResolvedValue(TREND)
})
afterEach(() => vi.unstubAllGlobals())

describe('AssetTrendCard', () => {
  it('fetches nothing until the card is visible, then loads the last 90 days', async () => {
    const w = make('p1')
    await flushPromises()
    expect(fetchAssetTrend).not.toHaveBeenCalled()
    expect(w.find('[data-testid="trend-loading"]').exists()).toBe(true)
    FakeIO.instances[0].fire()
    await flushPromises()
    const to = todayIso()
    expect(fetchAssetTrend).toHaveBeenCalledTimes(1)
    expect(fetchAssetTrend).toHaveBeenCalledWith('p1', addDays(to, -89), to)
    expect(w.find('.chart-stub').exists()).toBe(true)
  })

  it('maps each chip to its from/to window (Max = the 400-day cap)', async () => {
    const w = make()
    FakeIO.instances[0].fire()
    await flushPromises()
    const to = todayIso()
    await w.find('[data-testid="trend-range-1y"]').trigger('click')
    await flushPromises()
    expect(fetchAssetTrend).toHaveBeenLastCalledWith('all', addDays(to, -364), to)
    await w.find('[data-testid="trend-range-max"]').trigger('click')
    await flushPromises()
    expect(fetchAssetTrend).toHaveBeenLastCalledWith('all', addDays(to, -399), to)
    expect(fetchAssetTrend).toHaveBeenCalledTimes(3)
  })

  it('refetches when the person changes', async () => {
    const w = make('p1')
    FakeIO.instances[0].fire()
    await flushPromises()
    await w.setProps({ person: 'p2' })
    await flushPromises()
    expect(fetchAssetTrend).toHaveBeenCalledTimes(2)
    expect(fetchAssetTrend.mock.calls[1][0]).toBe('p2')
  })

  it('does not fetch on a person change before it has been seen', async () => {
    const w = make('p1')
    await w.setProps({ person: 'p2' })
    await flushPromises()
    expect(fetchAssetTrend).not.toHaveBeenCalled()
  })

  it('draws three labelled lines, and says so when there is no history', async () => {
    const w = make()
    FakeIO.instances[0].fire()
    await flushPromises()
    const labels = (w.findComponent(ChartStub).props('config') as { data: { datasets: Array<{ label: string }> } }).data.datasets.map((d) => d.label)
    expect(labels).toEqual(['Net worth', 'Assets', 'Debts'])
    fetchAssetTrend.mockResolvedValue({ from: 'a', to: 'b', firstDay: null, points: [] })
    await w.find('[data-testid="trend-range-1y"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="debt-chart-none"]').exists()).toBe(true)
  })

  it('shows an error with Retry', async () => {
    fetchAssetTrend.mockRejectedValueOnce(new Error('x'))
    const w = make()
    FakeIO.instances[0].fire()
    await flushPromises()
    expect(w.find('[data-testid="trend-error"]').exists()).toBe(true)
    await w.find('[data-testid="trend-retry"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="trend-error"]').exists()).toBe(false)
    expect(w.find('.chart-stub').exists()).toBe(true)
  })
})
