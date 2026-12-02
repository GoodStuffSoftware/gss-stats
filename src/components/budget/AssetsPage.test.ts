// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetRow, AssetsResponse } from '../../lib/budget/types'
import DrillPie from '../charts/DrillPie.vue'
import AssetsPage from './AssetsPage.vue'

vi.mock('../../session', () => ({ checkSessionExpired: vi.fn(async () => {}) }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const asset = (o: Partial<AssetRow> & { id: string }): AssetRow => ({
  ref: { kind: 'bank', id: o.id }, label: o.id, mask: null, assetType: 'cash', taxType: 'taxable', propertyKind: null, personId: 'p1',
  balanceCents: 0, asOf: '2026-12-01', stale: false, counted: true, canEdit: false, overridden: false, ...o,
})
const debt = (o: Partial<AssetsResponse['debts'][number]> & { accountId: string }): AssetsResponse['debts'][number] => ({
  label: o.accountId, kind: 'card', last4: null, personId: 'p1', balanceCents: 0, asOf: '2026-12-01', source: 'statement',
  aprBp: null, creditLimitCents: null, aprSource: null, ...o,
})
const DATA: AssetsResponse = {
  assetsCents: 1_500_000, debtsCents: 300_000, netWorthCents: 1_200_000, cosignedCents: 90_000,
  byType: [{ type: 'cash', cents: 200_000, count: 1 }, { type: 'investment', cents: 800_000, count: 1 }, { type: 'property', cents: 500_000, count: 1 }],
  byTax: { taxable: 1_000_000, retirement: 0, property: 500_000 },
  assets: [
    asset({ id: 'chk', label: 'Everyday checking', mask: '1111', balanceCents: 200_000, stale: true }),
    asset({ id: 'brk', label: 'Brokerage A', assetType: 'investment', balanceCents: 800_000 }),
    asset({ ref: { kind: 'manual', id: 'm0001' }, id: 'm0001', label: 'Lake cabin', assetType: 'property', taxType: null, propertyKind: 'home', balanceCents: 500_000, personId: null }),
  ],
  debts: [
    debt({ accountId: 'd1', label: 'Card A', last4: '0001', balanceCents: 100_000, aprBp: 1999, aprSource: 'statement' }),
    debt({ accountId: 'd2', label: 'Car loan', kind: 'loan', balanceCents: 200_000, aprBp: null }),
    debt({ accountId: 'd3', label: 'Cosigned note', kind: 'loan', balanceCents: 90_000, cosigned: true, aprBp: 500, aprSource: 'typed' }),
  ],
  firstDay: '2026-11-01',
}
let fetchMock: ReturnType<typeof vi.fn>
const mounted: VueWrapper[] = []
async function mountPage(data: AssetsResponse = DATA, person: string | null = null) {
  fetchMock = vi.fn(async () => json(data))
  vi.stubGlobal('fetch', fetchMock)
  const w = mount(AssetsPage, { props: { person, people: [{ id: 'p1', label: 'Alex' }] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return w
}
beforeEach(() => { document.body.innerHTML = '' })
afterEach(() => { mounted.splice(0).forEach((w) => w.unmount()); vi.unstubAllGlobals() })

describe('AssetsPage', () => {
  it('shows net worth, the assets minus debts line, the as-of date and the stale count', async () => {
    const w = await mountPage()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/budget/assets?person=all')
    expect(w.get('[data-testid=networth]').text()).toBe('$12,000.00')
    expect(w.get('[data-testid=networth-parts]').text()).toBe('Assets $15,000.00 − Debts $3,000.00')
    expect(w.get('[data-testid=networth-asof]').text()).toContain('Dec 1')
    expect(w.get('[data-testid=networth-stale]').text()).toContain('1 linked balance is more than 3 days old')
    expect(w.get('[data-testid=networth-cosigned]').text()).toContain('$900.00')
  })

  it('is one table: Assets group above Debts, subtotals, cosigned under Debts, Net worth row last, compare slot after it', async () => {
    const w = await mountPage()
    const order = w.findAll('[data-testid=holdings-table] > tbody, [data-testid=holdings-table] > tfoot').map((g) => g.attributes('data-testid'))
    expect(order).toEqual(['group-assets', 'group-debts', 'group-cosigned', 'group-networth'])
    const rows = w.findAll('[data-testid=holdings-table] tr').map((r) => r.text())
    expect(rows.findIndex((r) => r.startsWith('Total assets'))).toBeLessThan(rows.findIndex((r) => r.startsWith('Total debts')))
    expect(rows.at(-1)).toBe('Net worth$12,000.00')
    expect(w.get('[data-testid=assets-subtotal]').text()).toContain('$15,000.00')
    expect(w.get('[data-testid=debts-subtotal]').text()).toContain('$3,000.00')
    expect(w.find('[data-testid=assets-list]').exists()).toBe(false)
    expect(w.get('[data-testid=holdings]').element.nextElementSibling?.getAttribute('data-testid')).toBe('compare-slot')
  })

  it('lists every asset with chips, person, as-of and its source', async () => {
    const w = await mountPage()
    const rows = w.findAll('[data-testid=asset-row]')
    expect(rows).toHaveLength(3)
    const text = rows.map((r) => r.text())
    expect(text[0]).toContain('Brokerage A')
    expect(text[0]).toContain('Investment')
    expect(text[0]).toContain('from bank')
    expect(text[0]).toContain('Alex')
    const cabin = rows.find((r) => r.text().includes('Lake cabin'))!
    expect(cabin.text()).toContain('entered')
    expect(cabin.text()).toContain('Shared')
    expect(cabin.get('[data-testid=chip-tax]').text()).toBe('Property')
  })

  it('shows "Rate not known", keeps cosigned debts apart, and sorts by Balance then Rate', async () => {
    const w = await mountPage()
    const own = () => w.findAll('[data-testid=debt-row]').map((r) => r.text())
    expect(own()).toHaveLength(2)
    expect(own()[0]).toContain('Car loan')
    expect(own()[0]).toContain('Rate not known')
    expect(own()[1]).toContain('19.99%')
    expect(own()[1]).toContain('from statement')
    expect(own().join(' ')).not.toContain('Cosigned note')
    const cos = w.findAll('[data-testid=cosigned-row]')
    expect(cos).toHaveLength(1)
    expect(cos[0].text()).toContain('Cosigned note')
    await w.get('[data-testid=debts-sort-rate]').trigger('click')
    expect(own()[0]).toContain('Card A') // a known rate first, an unknown one last
    await w.get('[data-testid=debts-sort-balance]').trigger('click')
    expect(own()[0]).toContain('Car loan')
  })

  it('draws the donut by type, regroups by tax group, and a slice drills to its accounts with crumbs back', async () => {
    const w = await mountPage()
    const pie = () => w.findComponent(DrillPie)
    expect(pie().props('slices').map((s: { key: string }) => s.key)).toEqual(['cash', 'investment', 'property'])
    await w.get('[data-testid=assets-group-tax]').trigger('click')
    expect(pie().props('slices').map((s: { key: string }) => s.key)).toEqual(['taxable', 'retirement', 'property'])
    await w.get('[data-testid=assets-group-type]').trigger('click')
    pie().vm.$emit('select', 'cash')
    await flushPromises()
    expect(pie().props('slices').map((s: { label: string }) => s.label)).toEqual(['Everyday checking'])
    expect(w.get('[data-testid=crumbs]').text()).toContain('Cash')
    await w.get('[data-testid=crumb-0]').trigger('click')
    expect(pie().props('slices')).toHaveLength(3)
  })

  it('refetches for another person', async () => {
    const w = await mountPage()
    await w.setProps({ person: 'p1' })
    await flushPromises()
    expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/budget/assets?person=p1')
  })

  it('a second investment account appears in the lists and the donut with no code change', async () => {
    const more: AssetsResponse = {
      ...DATA,
      byType: DATA.byType.map((t) => (t.type === 'investment' ? { ...t, cents: 1_000_000, count: 2 } : t)),
      assets: [...DATA.assets, asset({ id: 'brk2', label: 'Brokerage B', assetType: 'investment', balanceCents: 200_000 })],
    }
    const w = await mountPage(more)
    expect(w.findAll('[data-testid=asset-row]')).toHaveLength(4)
    expect(w.text()).toContain('Brokerage B')
    w.findComponent(DrillPie).vm.$emit('select', 'investment')
    await flushPromises()
    expect(w.findComponent(DrillPie).props('slices').map((s: { label: string }) => s.label).sort()).toEqual(['Brokerage A', 'Brokerage B'])
  })

  it('carries the fixed footnote and a Retry after a failure', async () => {
    const w = await mountPage()
    expect(w.get('[data-testid=assets-footnote]').text()).toBe('Facts only. This page does not give financial advice.')
    fetchMock.mockImplementation(async () => json({ error: 'x' }, 500))
    await w.setProps({ person: 'p2' })
    await flushPromises()
    expect(w.find('[data-testid=assets-retry]').exists()).toBe(true)
  })

  it('copy guard: no advice words in the component strings', () => {
    const src = readFileSync('src/components/budget/AssetsPage.vue', 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/.*$/gm, '').replace(/<style[\s\S]*<\/style>/, '')
    for (const word of ['should', 'recommend', 'pay off', 'consider', 'better', 'makes sense', 'worth it']) {
      expect(src.toLowerCase(), word).not.toContain(word)
    }
  })
})
