// @vitest-environment happy-dom
// The Business page (ADR 0015): BudgetSection at `b_page=business`. Made-up data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

vi.mock('../../session', () => ({ checkSessionExpired: vi.fn(async () => {}) }))
import { resetAccessProbe } from '../../lib/budget/clientRead'
import type { MetaResponse, SummaryResponse } from '../../lib/budget/types'
import BudgetFilters from './BudgetFilters.vue'
import BudgetSection from './BudgetSection.vue'
import BudgetTable from './BudgetTable.vue'
import DebtPanel from './DebtPanel.vue'
import SpendingPanel from './SpendingPanel.vue'
import { installHistoryStub, type HistoryStub } from '../../testing/historyStub'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const META: MetaResponse = {
  people: [{ id: 'p1', label: 'Person One' }],
  accounts: [{ id: 'acct-biz', label: 'Business Checking', kind: 'checking', personId: 'p1', last4: '0002', isDebt: false, inSpending: true, creditLimitCents: null, aprBp: null, purpose: 'business' }],
  categories: [
    { id: 'sc-advertising', label: 'Advertising', color: null, sort: 2008, parentId: null, taxLine: '8' },
    { id: 'bu-flyers', label: 'Flyers', color: null, sort: 3000, parentId: 'sc-advertising', taxLine: null },
  ],
  range: { min: '2026-01-02', max: '2026-11-18' },
}
const one = (level: SummaryResponse['level'], key: string, label: string): SummaryResponse => ({ level, slices: [{ key, label, netCents: 4200, count: 1 }], totalCents: 4200, reviewCount: 1 })
const LINES = one('category', 'sc-advertising', 'Line 8 · Advertising')
const UNDER = one('merchant', 'bu-flyers', 'Flyers')
const BOUGHT = one('purchase', 'txn-1', 'Maple Print')

let fetchMock: ReturnType<typeof vi.fn>
const asked = (path: string) => fetchMock.mock.calls.map((c) => new URL(c[0] as string, 'http://x')).filter((u) => u.pathname === path)
const lastAsked = (path: string) => Object.fromEntries(asked(path).at(-1)!.searchParams)
let stub: HistoryStub
const mounted: VueWrapper[] = []
async function mountAt(url = '/?section=budget&b_page=business') {
  history.replaceState(null, '', url)
  const w = mount(BudgetSection, { props: { dark: false, today: '2026-11-20' }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return w
}
async function settle() {
  await new Promise((r) => setTimeout(r, 5))
  await flushPromises()
}
const drill = async (w: VueWrapper, level: 'category' | 'merchant', key: string, label: string) => {
  w.findComponent(SpendingPanel).vm.$emit('drill', { level, key, label })
  await settle()
}

beforeEach(() => {
  resetAccessProbe()
  stub = installHistoryStub()
  fetchMock = vi.fn(async (input: string) => {
    const u = new URL(input, 'http://x')
    if (u.pathname === '/api/budget/access') return json({ ok: true, email: 'a@example.com' })
    if (u.pathname === '/api/budget/meta') return json(META)
    if (u.pathname === '/api/budget/summary') {
      if (u.searchParams.get('purpose') !== 'business') return json(one('category', 'groceries', 'Groceries'))
      return json(u.searchParams.get('sub') ? BOUGHT : u.searchParams.get('category') ? UNDER : LINES)
    }
    if (u.pathname === '/api/budget/debts') return json({ debts: [] })
    if (u.pathname === '/api/budget/transactions') return json({ rows: [], nextCursor: null })
    throw new Error(`unmocked ${input}`)
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount()
  stub.restore()
  vi.unstubAllGlobals()
})

describe('Business page', () => {
  it('sends purpose=business for the summary and the list, for this month, with no tabs or debts', async () => {
    const w = await mountAt()
    expect(lastAsked('/api/budget/summary')).toMatchObject({ purpose: 'business', from: '2026-11-01', to: '2026-11-20' })
    expect(lastAsked('/api/budget/transactions').purpose).toBe('business')
    expect(asked('/api/budget/debts')).toHaveLength(0)
    expect(w.find('[role="tablist"]').exists()).toBe(false)
    expect(w.findComponent(DebtPanel).exists()).toBe(false)
    expect(w.findComponent(BudgetFilters).props('rangeHidden')).toBe(false)
    expect(w.findComponent(BudgetTable).exists()).toBe(true)
    expect(w.text()).toContain('Line 8 · Advertising')
  })

  it('drills a line to its categories (sent as sub), then to purchases', async () => {
    const w = await mountAt()
    await drill(w, 'category', 'sc-advertising', 'Line 8 · Advertising')
    expect(w.get('[data-testid="group-merchant"]').text()).toBe('Categories')
    await drill(w, 'merchant', 'bu-flyers', 'Flyers')
    for (const path of ['/api/budget/summary', '/api/budget/transactions']) {
      expect(lastAsked(path)).toMatchObject({ purpose: 'business', category: 'sc-advertising', sub: 'bu-flyers' })
      expect(lastAsked(path).merchant).toBeUndefined()
    }
  })

  it('wording: nothing on the page advises', async () => {
    const w = await mountAt()
    await drill(w, 'category', 'sc-advertising', 'Line 8 · Advertising')
    expect(w.text()).not.toMatch(/\b(should|better|recommend\w*|pay off|paid off|consider|makes sense|worth it|winner)\b/i)
  })

  it('each pie page keeps its own drill, and Back returns to it', async () => {
    const w = await mountAt('/?section=budget')
    await drill(w, 'category', 'groceries', 'Groceries')
    const section = w.vm as unknown as { goPage: (p: string) => void }
    section.goPage('business')
    await settle()
    expect(lastAsked('/api/budget/summary').category).toBeUndefined()
    expect(lastAsked('/api/budget/summary').purpose).toBe('business')
    await drill(w, 'category', 'sc-advertising', 'Line 8 · Advertising')
    history.back()
    await settle()
    expect(lastAsked('/api/budget/summary')).toMatchObject({ purpose: 'business' })
    expect(lastAsked('/api/budget/summary').category).toBeUndefined()
    history.back()
    await settle()
    expect(lastAsked('/api/budget/summary').purpose).toBeUndefined()
    expect(lastAsked('/api/budget/summary').category).toBe('groceries')
    history.forward()
    await settle()
    expect(lastAsked('/api/budget/summary').purpose).toBe('business')
    expect(lastAsked('/api/budget/summary').category).toBeUndefined()
  })
})
