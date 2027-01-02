// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetRow, AssetsResponse } from '../../lib/budget/types'
import BaseChart from '../charts/BaseChart.vue'
import DrillPie from '../charts/DrillPie.vue'
import AssetsPage from './AssetsPage.vue'
import ComparePanel from './ComparePanel.vue'
import TaxProfileEditor from './TaxProfileEditor.vue'

vi.mock('../../session', () => ({ checkSessionExpired: vi.fn(async () => {}), isAuthError: () => false, isNetworkError: () => false }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const asset = (o: Partial<AssetRow> & { id: string }): AssetRow => ({
  ref: { kind: 'bank', id: o.id }, label: o.id, mask: null, assetType: 'cash', taxType: 'taxable', propertyKind: null, personId: 'p1',
  balanceCents: 0, asOf: '2026-12-01', stale: false, counted: true, canEdit: false, overridden: false, canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null, rateBp: null, apyBp: null, business: false, ...o,
})
const debt = (o: Partial<AssetsResponse['debts'][number]> & { accountId: string }): AssetsResponse['debts'][number] => ({
  label: o.accountId, kind: 'card', last4: null, personId: 'p1', balanceCents: 0, asOf: '2026-12-01', source: 'statement',
  aprBp: null, creditLimitCents: null, aprSource: null, debtType: o.kind === 'loan' ? 'loan' : o.kind === 'external_debt' ? 'other' : 'card', debtTypeFrom: 'account', ...o,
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
  possibleDuplicates: [],
}
let fetchMock: ReturnType<typeof vi.fn>
const mounted: VueWrapper[] = []
let archivedData: AssetRow[] = []
async function mountPage(data: AssetsResponse = DATA, person: string | null = null, extra: Record<string, unknown> = {}) {
  fetchMock = vi.fn(async (url?: string) => json(String(url).includes('archived=1') ? { assets: archivedData } : data))
  vi.stubGlobal('fetch', fetchMock)
  const w = mount(AssetsPage, { props: { person, people: [{ id: 'p1', label: 'Alex' }], ...extra }, attachTo: document.body, global: { stubs: { BaseChart: true } } })
  mounted.push(w)
  await flushPromises()
  return w
}
beforeEach(() => { document.body.innerHTML = ''; archivedData = [] })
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
    expect(w.get('[data-testid=interest-chart]').element.nextElementSibling?.getAttribute('data-testid')).toBe('compare-slot')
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
    expect(cabin.get('[data-testid=chip-tax]').text()).toBe('No tax group')
  })

  it('names the tax treatment, never the asset type, on the tax chip', async () => {
    const w = await mountPage({ ...DATA, assets: [asset({ id: 'k401', label: '401k', assetType: 'retirement', taxType: 'retirement', balanceCents: 500_000 })] })
    const row = w.get('[data-testid=asset-row]')
    expect(row.get('[data-testid=chip-type]').text()).toBe('Retirement')
    expect(row.get('[data-testid=chip-tax]').text()).toBe('Tax-advantaged')
  })

  it('shows people by name, Shared for none, and human debt kinds in the rows and the interest chart', async () => {
    const w = await mountPage({ ...DATA, debts: [
      debt({ accountId: 'd1', label: 'Card A', kind: 'card', balanceCents: 100_000, aprBp: 1999, aprSource: 'statement' }),
      debt({ accountId: 'd2', label: 'Other', kind: 'external_debt', balanceCents: 50_000, aprBp: 500, aprSource: 'typed' }),
    ] })
    const txt = w.get('[data-testid=group-assets]').text()
    expect(txt).toContain('Alex')
    expect(txt).not.toContain('p1')
    const debts = w.findAll('[data-testid=debt-row]').map((r) => r.text()).join(' ')
    expect(debts).toContain('Card')
    expect(debts).toContain('Other debt')
    expect(debts).not.toContain('external_debt')
    const labels = (w.findAllComponents(BaseChart).at(-1)!.props('config') as { data: { labels: string[] } }).data.labels
    expect(labels).toEqual(expect.arrayContaining(['Card', 'Other debt']))
  })

  it('shows the donut whenever a type has a balance above zero', async () => {
    const w = await mountPage()
    expect(w.findComponent(DrillPie).exists()).toBe(true)
    expect(w.find('[data-testid=assets-none]').exists()).toBe(false)
  })

  it('a debt with no rate says "Rate not known" once in the interest cells and no "About"', async () => {
    const w = await mountPage({ ...DATA, debts: [debt({ accountId: 'd2', label: 'Car loan', kind: 'loan', balanceCents: 200_000, aprBp: null })] })
    const m = w.get('[data-testid=debt-int-month]'), y = w.get('[data-testid=debt-int-year]')
    expect(m.text()).toBe('Rate not known')
    expect(y.text()).toBe('')
    expect(m.attributes('data-pre')).toBeUndefined()
    expect(y.attributes('data-pre')).toBeUndefined()
    expect(y.attributes('data-post')).toBeUndefined()
  })

  it('the row Compare button opens the Compare panel with that asset picked', async () => {
    const w = await mountPage()
    const rows = w.findAll('[data-testid=asset-row]')
    const brk = rows.find((r) => r.text().includes('Brokerage A'))!
    await brk.get('[data-testid=asset-compare]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid=compare-panel]').exists()).toBe(true)
    expect((w.get('[data-testid=compare-asset]').element as unknown as HTMLSelectElement).value).toBe('bank:brk')
  })

  it('a property row’s Compare button is disabled with a title; other rows are unchanged (T-A1)', async () => {
    const w = await mountPage()
    const rows = w.findAll('[data-testid=asset-row]')
    const cabin = rows.find((r) => r.text().includes('Lake cabin'))!.get('[data-testid=asset-compare]')
    expect((cabin.element as HTMLButtonElement).disabled).toBe(true)
    expect(cabin.attributes('title')).toBe('Property can’t be withdrawn')
    const brk = rows.find((r) => r.text().includes('Brokerage A'))!.get('[data-testid=asset-compare]')
    expect((brk.element as HTMLButtonElement).disabled).toBe(false)
    expect(brk.attributes('title')).toBeUndefined()
  })

  it('a can\'t-withdraw row: Compare is disabled with the reason as its title, and its Source says so', async () => {
    const data: AssetsResponse = { ...DATA, assets: [
      ...DATA.assets,
      asset({ id: 'rha', label: 'Example RHA', assetType: 'savings', balanceCents: 123_456, canWithdraw: false, withdrawAutoWhy: 'health' }),
      asset({ id: 'fund', label: 'Maple Giving Fund', assetType: 'savings', balanceCents: 50_000, canWithdraw: false, withdrawAutoWhy: 'giving' }),
      asset({ id: 'mine', label: 'Graham Checking', balanceCents: 70_000, canWithdraw: false, withdrawSet: false }),
    ] }
    const w = await mountPage(data)
    const row = (label: string) => w.findAll('[data-testid=asset-row]').find((r) => r.text().includes(label))!
    const rha = row('Example RHA').get('[data-testid=asset-compare]')
    expect((rha.element as HTMLButtonElement).disabled).toBe(true)
    expect(rha.attributes('title')).toBe('Can’t be withdrawn: a health reimbursement account pays only for medical costs')
    expect(row('Example RHA').text()).toContain('from bank (can’t withdraw)')
    expect(row('Maple Giving Fund').get('[data-testid=asset-compare]').attributes('title')).toBe('Can’t be withdrawn: a giving fund pays out only as grants to charities')
    expect(row('Graham Checking').get('[data-testid=asset-compare]').attributes('title')).toBe('Can’t be withdrawn: marked can’t withdraw on the Assets page')
    // a plain row and a property row are unchanged
    expect(row('Brokerage A').text()).not.toContain('can’t withdraw')
    expect(row('Lake cabin').text()).not.toContain('can’t withdraw')
    expect(row('Lake cabin').get('[data-testid=asset-compare]').attributes('title')).toBe('Property can’t be withdrawn')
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

  it('the Tax estimate details button shows only when editing is allowed; the tax profiles are fetched once, not per person', async () => {
    const v = await mountPage()
    expect(v.find('[data-testid=tax-profile-open]').exists()).toBe(false)
    const w = await mountPage(DATA, null, { canEdit: true })
    expect(w.find('[data-testid=tax-profile-open]').exists()).toBe(true)
    const taxCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('tax-profile'))
    expect(taxCalls().length).toBe(1)
    await w.setProps({ person: 'p1' })
    await flushPromises()
    expect(taxCalls().length).toBe(1)
  })

  it('the tax profiles reach the what-if panel, and saving in the editor fetches them again', async () => {
    const profile = { personId: 'p1', w2Year: 2025, filingStatus: 'single', wagesCents: 6_000_000, stateWagesCents: null, stateTaxCents: null, spouseId: null, birthYear: null, updatedAt: '2026-12-01T00:00:00.000Z' }
    fetchMock = vi.fn(async (url?: string) => json(String(url).includes('tax-profile') ? { profiles: [profile] } : DATA))
    vi.stubGlobal('fetch', fetchMock)
    const w = mount(AssetsPage, { props: { person: null, people: [{ id: 'p1', label: 'Alex' }], canEdit: true }, attachTo: document.body, global: { stubs: { BaseChart: true } } })
    mounted.push(w)
    await flushPromises()
    expect(w.getComponent(ComparePanel).props('taxProfiles')).toEqual([profile])
    const taxCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('tax-profile'))
    expect(taxCalls().length).toBe(1)
    w.getComponent(TaxProfileEditor).vm.$emit('saved')
    await flushPromises()
    expect(taxCalls().length).toBe(2)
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

  it('adds about-interest columns per debt and the yearly total to the Debts subtotal, cosigned shown but not totalled', async () => {
    const w = await mountPage()
    const card = w.findAll('[data-testid=debt-row]').find((r) => r.text().includes('Card A'))!
    expect(card.get('[data-testid=debt-int-month]').text()).toBe('$16.66')
    expect(card.get('[data-testid=debt-int-year]').text()).toBe('$199.92')
    const car = w.findAll('[data-testid=debt-row]').find((r) => r.text().includes('Car loan'))!
    expect(car.get('[data-testid=debt-int-month]').text()).toBe('Rate not known')
    expect(car.get('[data-testid=debt-int-year]').text()).toBe('')
    const cos = w.get('[data-testid=cosigned-row]')
    expect(cos.text()).toContain('$45.00') // $900.00 at 5%: 375 a month, 4500 a year
    expect(w.get('[data-testid=debts-interest-year]').text()).toBe('$199.92')
    expect(w.get('[data-testid=holdings-table]').text()).toContain('Interest / year (about)')
  })

  it('counts the debts with no rate and offers Add balance on them only when editing is allowed', async () => {
    const w = await mountPage()
    expect(w.get('[data-testid=debts-no-rate]').text()).toContain('1 without a rate')
    expect(w.find('[data-testid=debt-add-d2]').exists()).toBe(false)
    const e = await mountPage(DATA, null, { canEdit: true })
    expect(e.find('[data-testid=debt-add-d1]').exists()).toBe(false)
    await e.get('[data-testid=debt-add-d2]').trigger('click')
    expect(e.emitted('open-loan')).toEqual([['d2']])
  })

  it('sorts debts by Balance, Rate or Interest, plainly, with no highlight', async () => {
    const data: AssetsResponse = { ...DATA, debts: [
      debt({ accountId: 'a', label: 'Aa', balanceCents: 500_000, aprBp: 300, aprSource: 'typed' }), // 1500/mo? 500000*300/120000 = 1250
      debt({ accountId: 'b', label: 'Bb', balanceCents: 100_000, aprBp: 2500, aprSource: 'typed' }), // 2083
      debt({ accountId: 'c', label: 'Cc', balanceCents: 300_000, aprBp: 1000, aprSource: 'typed' }), // 2500
      debt({ accountId: 'n', label: 'Nn', balanceCents: 900_000, aprBp: null }),
    ] }
    const w = await mountPage(data)
    const order = () => w.findAll('[data-testid=debt-row] td:first-child').map((c) => c.text())
    expect(order()).toEqual(['Nn', 'Aa', 'Cc', 'Bb']) // balance
    await w.get('[data-testid=debts-sort-rate]').trigger('click')
    expect(order()).toEqual(['Bb', 'Cc', 'Aa', 'Nn'])
    await w.get('[data-testid=debts-sort-interest]').trigger('click')
    expect(order()).toEqual(['Cc', 'Bb', 'Aa', 'Nn'])
    expect(w.findAll('[data-testid=debt-row]').every((r) => r.classes().join(' ') === 'ap-row')).toBe(true)
  })

  it('draws "Yearly interest by type" under the table, one bar per type, and hides it when no debt has a rate', async () => {
    const data: AssetsResponse = { ...DATA, debts: [
      ...DATA.debts,
      debt({ accountId: 'd4', label: 'Card B', balanceCents: 50_000, aprBp: 2400, aprSource: 'typed' }),
    ] }
    const w = await mountPage(data)
    const card = w.get('[data-testid=interest-chart]')
    expect(card.text()).toContain('Yearly interest by type')
    expect(w.get('[data-testid=holdings]').element.nextElementSibling).toBe(card.element)
    expect(card.element.nextElementSibling?.getAttribute('data-testid')).toBe('compare-slot')
    const cfg = card.findComponent(BaseChart).props('config') as { type: string; data: { labels: string[]; datasets: Array<{ data: number[] }> } }
    expect(cfg.type).toBe('bar')
    expect(cfg.data.labels).toEqual(['Card']) // the car loan has no rate and the note is cosigned: no bars for them
    // stacked: one dataset per debt, each with its own part of the Card bar; the parts still sum to the old single total
    expect(cfg.data.datasets.length).toBe(2)
    expect(cfg.data.datasets.map((d) => d.data[0]).sort((a, b) => a - b)).toEqual([120, 199.92])
    expect(Math.round(cfg.data.datasets.reduce((s, d) => s + d.data[0], 0) * 100) / 100).toBe(319.92)
    const none = await mountPage({ ...DATA, debts: DATA.debts.map((d) => ({ ...d, aprBp: null })) })
    expect(none.find('[data-testid=interest-chart]').exists()).toBe(false)
  })

  it('collapses to the two-line form below 1024 px and keeps the full columns from 1024 px', async () => {
    const mql = (matches: boolean) => vi.fn(() => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.stubGlobal('matchMedia', mql(true))
    const phone = await mountPage()
    expect(phone.get('[data-testid=holdings-table]').classes()).toContain('ap-stack')
    vi.stubGlobal('matchMedia', mql(false))
    const wide = await mountPage()
    expect(wide.get('[data-testid=holdings-table]').classes()).not.toContain('ap-stack')
  })

  it('on a phone a debt with no rate says "Rate not known" once, in the Rate cell only', async () => {
    const mql = (matches: boolean) => vi.fn(() => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.stubGlobal('matchMedia', mql(true))
    const w = await mountPage({ ...DATA, debts: [debt({ accountId: 'd2', label: 'Car loan', kind: 'loan', balanceCents: 200_000, aprBp: null })] })
    expect(w.get('[data-testid=debt-rate]').text()).toContain('Rate not known')
    expect(w.get('[data-testid=debt-int-month]').text()).toBe('')
    expect(w.get('[data-testid=debt-row]').text().match(/Rate not known/g)).toHaveLength(1)
    vi.stubGlobal('matchMedia', mql(false))
  })

  describe('editor wiring', () => {
    const OWNED: AssetsResponse = { ...DATA, assets: [...DATA.assets.slice(0, 1).map((a) => ({ ...a, canEdit: true })), ...DATA.assets.slice(1)] }
    const body = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)

    it('shows no add, edit or Banks link when canEdit is off', async () => {
      const w = await mountPage(OWNED)
      expect(w.find('[data-testid=asset-add]').exists()).toBe(false)
      expect(w.find('[data-testid=asset-edit]').exists()).toBe(false)
      expect(w.find('[data-testid=asset-banks-link]').exists()).toBe(false)
    })

    it('Edit shows on typed-in rows and on an owned bank row, not on a bank row that belongs to someone else; the old Banks link is gone', async () => {
      const OWN_INV: AssetsResponse = { ...DATA, assets: DATA.assets.map((a) => (a.ref.id === 'chk' ? { ...a, assetType: 'investment' as const, canEdit: true } : a)) }
      const w = await mountPage(OWN_INV, null, { canEdit: true })
      expect(w.findAll('[data-testid=asset-edit]')).toHaveLength(2)
      expect(w.get('[data-key="manual:m0001"]').find('[data-testid=asset-edit]').exists()).toBe(true)
      expect(w.get('[data-key="bank:chk"]').get('[data-testid=asset-edit]').attributes('aria-label')).toBe('Edit Everyday checking')
      expect(w.get('[data-key="bank:brk"]').find('[data-testid=asset-edit]').exists()).toBe(false)
      expect(w.find('[data-testid=asset-banks-link]').exists()).toBe(false)
    })

    it('every kind of owned bank row gets Edit (cash, savings, investment, retirement), a not-owned one never does', async () => {
      const data: AssetsResponse = { ...DATA, assets: [
        asset({ id: 'k1', assetType: 'retirement', taxType: 'retirement', balanceCents: 5, canEdit: true }),
        asset({ id: 'sav', assetType: 'savings', balanceCents: 5, canEdit: true }),
        asset({ id: 'inv', assetType: 'investment', balanceCents: 5, canEdit: false }),
      ] }
      const w = await mountPage(data, null, { canEdit: true })
      expect(w.get('[data-key="bank:k1"]').find('[data-testid=asset-edit]').exists()).toBe(true)
      expect(w.get('[data-key="bank:sav"]').find('[data-testid=asset-edit]').exists()).toBe(true)
      expect(w.get('[data-key="bank:inv"]').find('[data-testid=asset-edit]').exists()).toBe(false)
    })

    it('a debt with a rate and no balance says "Balance not known" and is counted as left out', async () => {
      const w = await mountPage({ ...DATA, debts: [debt({ accountId: 'd9', label: 'Card Z', balanceCents: null, aprBp: 1500, aprSource: 'typed' })] })
      expect(w.get('[data-testid=debt-int-month]').text()).toBe('Balance not known')
      expect(w.get('[data-testid=debts-no-rate]').text()).toContain('1 without a rate or balance')
    })

    it('Add asset opens the add editor', async () => {
      const w = await mountPage(DATA, null, { canEdit: true })
      await w.get('[data-testid=asset-add]').trigger('click')
      await flushPromises()
      expect(body('ae-save')?.textContent).toContain('Add asset')
    })

    it('archiving hides the row behind "Show archived (N)"; unarchiving clears the count', async () => {
      const w = await mountPage(DATA, null, { canEdit: true })
      expect(w.find('[data-testid=archived-toggle]').exists()).toBe(false)
      let archivedNow: AssetRow[] = []
      const base = vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          archivedNow = JSON.parse(String(init.body)).archived ? [DATA.assets.find((a) => a.ref.id === 'm0001')!] : []
          return json({ ok: true })
        }
        if (String(url).includes('/values')) return json({ values: [] })
        if (String(url).includes('archived=1')) return json({ assets: archivedNow })
        return json({ ...DATA, assets: DATA.assets.filter((a) => !archivedNow.some((x) => x.ref.id === a.ref.id)) })
      })
      vi.stubGlobal('fetch', base)
      await w.get('[data-testid=asset-edit]').trigger('click')
      await flushPromises()
      body('ae-archive')!.click()
      await flushPromises()
      expect(w.get('[data-testid=archived-toggle]').text()).toBe('Show archived (1)')
      expect(w.find('[data-key="manual:m0001"]').exists()).toBe(false)
      await w.get('[data-testid=archived-toggle]').trigger('click')
      expect(w.get('[data-testid=archived-row]').text()).toContain('Lake cabin')
      await w.get('[data-testid=archived-edit-m0001]').trigger('click')
      await flushPromises()
      body('ae-unarchive')!.click()
      await flushPromises()
      expect(w.find('[data-testid=archived-toggle]').exists()).toBe(false)
    })

    it('archived assets from earlier visits show a count after load, and the list refetches when opened', async () => {
      const old = { ...DATA.assets.find((a) => a.ref.id === 'm0001')!, ref: { kind: 'manual' as const, id: 'm0002' }, label: 'Old boat' }
      archivedData = [old]
      const w = await mountPage(DATA, null, { canEdit: true })
      expect(fetchMock.mock.calls.some((c) => c[0] === '/api/budget/assets/manual?archived=1&person=all')).toBe(true)
      expect(w.get('[data-testid=archived-toggle]').text()).toBe('Show archived (1)')
      const before = fetchMock.mock.calls.length
      await w.get('[data-testid=archived-toggle]').trigger('click')
      await flushPromises()
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before)
      expect(w.get('[data-testid=archived-row]').text()).toContain('Old boat')
    })

    it('a saved edit refetches the summary', async () => {
      const w = await mountPage(DATA, null, { canEdit: true })
      const before = fetchMock.mock.calls.length
      await w.get('[data-testid=asset-edit]').trigger('click')
      await flushPromises()
      body('ae-save')!.click()
      await flushPromises()
      expect(fetchMock.mock.calls.slice(before).some((c) => String(c[0]).startsWith('/api/budget/assets?person='))).toBe(true)
    })
  })

  describe('debt types and the same account counted twice', () => {
    const TYPED: AssetsResponse = { ...DATA, debts: [
      debt({ accountId: 'h1', label: 'Sample Equity Line', kind: 'line_of_credit', last4: '0009', balanceCents: 400_000, aprBp: 825, aprSource: 'statement', debtType: 'home_equity', debtTypeFrom: 'bank' }),
      debt({ accountId: 'm1', label: 'Sample Payment-only', kind: 'external_debt', balanceCents: 900_000, aprBp: null, debtType: 'other', debtTypeFrom: 'unknown' }),
    ] }
    const PAIR: AssetsResponse = { ...TYPED, debts: [
      ...TYPED.debts,
      debt({ accountId: 'bk-1', label: 'Sample Equity (bank)', kind: 'loan', last4: '0009', balanceCents: 395_000, aprBp: null, debtType: 'home_equity', debtTypeFrom: 'bank' }),
    ], possibleDuplicates: [{ keepId: 'h1', copyId: 'bk-1', canMerge: true }] }
    const body = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid=${id}]`)
    const calls = () => fetchMock.mock.calls.filter((c) => (c[1] as { method?: string } | undefined)?.method)
    beforeEach(() => { localStorage.clear() })

    it('shows the type with where it came from, and "Set type" for an unknown type only when editing is allowed', async () => {
      const w = await mountPage(TYPED)
      const row = w.findAll('[data-testid=debt-row]').find((r) => r.text().includes('Sample Equity Line'))!
      expect(row.text()).toContain('Home equity')
      expect(row.get('[data-testid=debt-type-from]').text()).toBe('from bank')
      expect(w.find('[data-testid=debt-type-m1]').exists()).toBe(false)
      const e = await mountPage(TYPED, null, { canEdit: true })
      expect(e.get('[data-testid=debt-type-h1]').text()).toBe('Home equity')
      expect(e.get('[data-testid=debt-type-m1]').text()).toBe('Set type')
    })

    it('the picker saves the chosen type with PATCH and refetches; empty returns to the derived type', async () => {
      const w = await mountPage(TYPED, null, { canEdit: true })
      await w.get('[data-testid=debt-type-m1]').trigger('click')
      await flushPromises()
      const sel = body('debt-type-select') as unknown as HTMLSelectElement
      expect(sel.value).toBe('')
      sel.value = 'mortgage'
      sel.dispatchEvent(new Event('change'))
      body('debt-type-save')!.click()
      await flushPromises()
      const patch = calls().find((c) => c[1].method === 'PATCH')!
      expect(patch[0]).toBe('/api/budget/debts/m1')
      expect(JSON.parse(patch[1].body)).toEqual({ debtType: 'mortgage' })
      expect(fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('/api/budget/assets?person=')).length).toBe(2)
      expect(body('debt-type-form')).toBeNull()
      await w.get('[data-testid=debt-type-h1]').trigger('click')
      await flushPromises()
      ;(body('debt-type-select') as unknown as HTMLSelectElement).value = ''
      body('debt-type-select')!.dispatchEvent(new Event('change'))
      body('debt-type-save')!.click()
      await flushPromises()
      expect(JSON.parse(calls().filter((c) => c[1].method === 'PATCH')[1][1].body)).toEqual({ debtType: null })
    })

    it('the picker\'s first choice reads "Automatic" and a line under the box says where it takes the type from', async () => {
      const w = await mountPage(TYPED, null, { canEdit: true })
      await w.get('[data-testid=debt-type-m1]').trigger('click')
      await flushPromises()
      const sel = body('debt-type-select') as unknown as HTMLSelectElement
      expect(sel.options[0].value).toBe('')
      expect(sel.options[0].textContent).toBe('Automatic')
      const hint = body('debt-type-hint')!
      expect(hint.textContent).toBe('Automatic takes the type from the bank, the account or its name.')
      expect(sel.getAttribute('aria-describedby')).toBe(hint.id)
      const GUARD = /should|recommend|pay off|paid off|consider|better|makes sense|worth it|winner/i
      expect(GUARD.test(hint.textContent ?? '') || GUARD.test(sel.options[0].textContent ?? '')).toBe(false)
    })

    it('a failed save keeps the picker open with the error', async () => {
      const w = await mountPage(TYPED, null, { canEdit: true })
      await w.get('[data-testid=debt-type-m1]').trigger('click')
      await flushPromises()
      fetchMock.mockImplementation(async () => json({ error: 'forbidden' }, 403))
      body('debt-type-save')!.click()
      await flushPromises()
      expect(body('debt-type-error')!.textContent).toContain('do not have access')
    })

    it('names a possible duplicate pair; "Same account, count once" shows when the server says canMerge, even for a viewer', async () => {
      const v = await mountPage(PAIR)
      expect(v.get('[data-testid=debt-dup-text]').text()).toBe('Sample Equity (bank) ••0009 looks like the same account as Sample Equity Line ••0009. It is counted twice until you join them.')
      expect(v.find('[data-testid=debt-dup-join-bk-1]').exists()).toBe(true)
      const o = await mountPage(PAIR, null, { canEdit: true })
      await o.get('[data-testid=debt-dup-join-bk-1]').trigger('click')
      await flushPromises()
      const post = calls().find((c) => c[1].method === 'POST')!
      expect(post[0]).toBe('/api/budget/debts/bk-1/merge')
      expect(JSON.parse(post[1].body)).toEqual({ keepId: 'h1' })
    })

    it('without canMerge there is no join button, even for a Budget editor, and the note says the bank link owner can join them', async () => {
      const NOT_OWNER: AssetsResponse = { ...PAIR, possibleDuplicates: [{ keepId: 'h1', copyId: 'bk-1', canMerge: false }] }
      const w = await mountPage(NOT_OWNER, null, { canEdit: true })
      expect(w.find('[data-testid=debt-dup-join-bk-1]').exists()).toBe(false)
      expect(w.get('[data-testid=debt-dup-text]').text()).toBe("Sample Equity (bank) ••0009 looks like the same account as Sample Equity Line ••0009. It is counted twice. The bank link's owner can join them.")
      expect(w.find('[data-testid=debt-dup-dismiss-bk-1]').exists()).toBe(true)
    })

    it('"They are different" hides the note and keeps the pair in localStorage; a storage error does not break the page', async () => {
      const w = await mountPage(PAIR)
      await w.get('[data-testid=debt-dup-dismiss-bk-1]').trigger('click')
      expect(w.find('[data-testid=debt-dup]').exists()).toBe(false)
      expect(JSON.parse(localStorage.getItem('gss-stats-budget-dupdismiss')!)).toEqual(['h1|bk-1'])
      expect((await mountPage(PAIR)).find('[data-testid=debt-dup]').exists()).toBe(false)
      localStorage.clear()
      const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
      const x = await mountPage(PAIR)
      await x.get('[data-testid=debt-dup-dismiss-bk-1]').trigger('click')
      expect(x.find('[data-testid=debt-dup]').exists()).toBe(false)
      spy.mockRestore()
    })

    it('no note without a pair', async () => {
      expect((await mountPage(TYPED)).find('[data-testid=debt-dup]').exists()).toBe(false)
    })

    it('draws the interest chart stacked, one dataset per debt, with a text equivalent that lists the debts', async () => {
      const data: AssetsResponse = { ...DATA, debts: [
        debt({ accountId: 'a', label: 'Home loan', last4: '0006', kind: 'external_debt', balanceCents: 1_200_000, aprBp: 1000, aprSource: 'typed', debtType: 'mortgage' }),
        debt({ accountId: 'b', label: 'Second home', kind: 'external_debt', balanceCents: 600_000, aprBp: 1000, aprSource: 'typed', debtType: 'mortgage' }),
        debt({ accountId: 'c', label: 'Card B', balanceCents: 100_000, aprBp: 2000, aprSource: 'typed' }),
      ] }
      const w = await mountPage(data)
      const cfg = w.get('[data-testid=interest-chart]').findComponent(BaseChart).props('config') as unknown as { data: { labels: string[]; datasets: Array<{ data: Array<number | null>; stack: string }> }; options: { scales: { x: { stacked: boolean }; y: { stacked: boolean } } } }
      expect(cfg.data.labels).toEqual(['Mortgage', 'Card'])
      expect(cfg.data.datasets.length).toBe(3)
      expect(cfg.data.datasets.every((d) => d.stack === 'interest')).toBe(true)
      expect(cfg.options.scales.x.stacked && cfg.options.scales.y.stacked).toBe(true)
      expect(cfg.data.datasets.filter((d) => d.data[0] !== null).length).toBe(2)
      const aria = w.get('[data-testid=interest-aria]').attributes('aria-label')!
      expect(aria).toContain('Yearly interest by debt type, about: Mortgage $1,800.00')
      expect(aria).toContain('Home loan ••0006 $1,200.00')
      expect(aria).toContain('Card $')
    })
  })

  it('copy guard: no advice words in the component strings', () => {
    const src = readFileSync('src/components/budget/AssetsPage.vue', 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/.*$/gm, '').replace(/<style[\s\S]*<\/style>/, '')
    for (const word of ['should', 'recommend', 'pay off', 'consider', 'better', 'makes sense', 'worth it']) {
      expect(src.toLowerCase(), word).not.toContain(word)
    }
  })
})

describe('AssetsPage net table without a pick', () => {
  const cellText = (w: VueWrapper) => w.findAll('[data-testid=assets-net-cell]').map((c) => c.text())

  it('shows the table with no asset picked, one row per rated debt and a column per withdrawable asset', async () => {
    const w = await mountPage()
    expect(w.find('[data-testid=assets-net]').exists()).toBe(true)
    const heads = w.findAll('[data-testid=assets-net-table] thead th').map((t) => t.text())
    expect(heads).toEqual(['Debt', 'Everyday checking ••1111', 'Brokerage A'])
    expect(w.findAll('[data-testid=assets-net-row]')).toHaveLength(1)
    expect(w.get('[data-testid=assets-net-row]').text()).toContain('Card A ••0001')
    expect(w.get('[data-testid=assets-net-table-block]').text()).toContain('at the end of 5 years')
    expect(w.get('[data-testid=assets-net-leftout]').text()).toContain('left out')
    expect(w.get('[data-testid=assets-net-table-block]').text()).toContain('not tax advice')
    expect(w.find('[data-testid=compare-net-table]').exists()).toBe(false)
  })

  it('makes no extra request for it', async () => {
    await mountPage()
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/budget/assets'))).toHaveLength(1)
  })

  it('hides while the Compare panel is open on an asset and returns when the panel closes', async () => {
    const w = await mountPage()
    const brk = w.findAll('[data-testid=asset-row]').find((r) => r.text().includes('Brokerage A'))!
    await brk.get('[data-testid=asset-compare]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid=assets-net]').exists()).toBe(false)
    expect(w.find('[data-testid=assets-net-table]').exists()).toBe(false)
    expect(w.findAll('[data-testid=compare-net-table], [data-testid=assets-net-table]').length).toBeLessThanOrEqual(1)
    await w.get('[data-testid=compare-asset]').setValue('')
    await flushPromises()
    expect(w.find('[data-testid=assets-net]').exists()).toBe(true)
    expect(w.find('[data-testid=compare-net-table]').exists()).toBe(false)
  })

  describe('when the picked asset stops being pickable', () => {
    const cases: Array<[string, (a: AssetRow) => AssetRow]> = [
      ['marked can\'t withdraw', (a) => ({ ...a, canWithdraw: false, withdrawSet: false })],
      ['balance drops to 0', (a) => ({ ...a, balanceCents: 0 })],
    ]
    async function pickThenReload(change: (rows: AssetRow[]) => AssetRow[]) {
      const w = await mountPage()
      const brk = w.findAll('[data-testid=asset-row]').find((r) => r.text().includes('Brokerage A'))!
      await brk.get('[data-testid=asset-compare]').trigger('click')
      await flushPromises()
      expect(w.find('[data-testid=assets-net]').exists()).toBe(false)
      const next = { ...DATA, assets: change(DATA.assets) }
      vi.stubGlobal('fetch', vi.fn(async () => json(next)))
      await w.setProps({ person: 'p1' })
      await flushPromises()
      return w
    }
    const tables = (w: VueWrapper) => w.findAll('[data-testid=compare-net-table], [data-testid=assets-net-table]')
    for (const [name, fn] of cases) {
      it(`shows exactly one net table once the pick is ${name}`, async () => {
        const w = await pickThenReload((rows) => rows.map((a) => (a.ref.id === 'brk' ? fn(a) : a)))
        expect(tables(w)).toHaveLength(1)
        expect(w.find('[data-testid=assets-net-table]').exists()).toBe(true)
        expect((w.get('[data-testid=compare-asset]').element as unknown as HTMLSelectElement).value).toBe('')
      })
    }
    it('shows exactly one net table once the pick is archived (gone from the list)', async () => {
      const w = await pickThenReload((rows) => rows.filter((a) => a.ref.id !== 'brk'))
      expect(tables(w)).toHaveLength(1)
      expect(w.find('[data-testid=assets-net-table]').exists()).toBe(true)
    })
  })

  it('every disabled Compare button carries its reason as hidden text the button points to', async () => {
    const data: AssetsResponse = { ...DATA, assets: [...DATA.assets, asset({ id: 'rha', label: 'Example RHA', assetType: 'savings', balanceCents: 123_456, canWithdraw: false, withdrawAutoWhy: 'health' }), asset({ id: 'zero', label: 'Empty Savings', balanceCents: 0 })] }
    const w = await mountPage(data)
    for (const r of w.findAll('[data-testid=asset-row]')) {
      const btn = r.get('[data-testid=asset-compare]')
      const why = r.find('[data-testid=asset-compare-why]')
      if ((btn.element as HTMLButtonElement).disabled) {
        expect(why.exists()).toBe(true)
        expect(btn.attributes('aria-describedby')).toBe(why.attributes('id'))
        expect(why.text()).toBe(btn.attributes('title') ?? 'No balance to compare')
      } else {
        expect(why.exists()).toBe(false)
        expect(btn.attributes('aria-describedby')).toBeUndefined()
      }
    }
    expect(w.findAll('[data-testid=asset-compare-why]').map((x) => x.text())).toContain('No balance to compare')
  })

  it('a years change recomputes the cells and the heading', async () => {
    const w = await mountPage()
    const before = cellText(w)
    await w.get('[data-testid=assets-net-years]').setValue('1')
    expect(w.get('[data-testid=assets-net-table-block]').text()).toContain('at the end of 1 year')
    expect(cellText(w)).not.toEqual(before)
    await w.get('[data-testid=assets-net-years]').setValue('31')
    expect(w.get('[data-testid=assets-net-error]').text()).toContain('1 to 30')
    expect(w.find('[data-testid=assets-net-table]').exists()).toBe(false)
    await w.get('[data-testid=assets-net-years]').setValue('')
    expect(w.get('[data-testid=assets-net-error]').text()).toContain('Type the years')
  })

  it('shows no table with no debts', async () => {
    const w = await mountPage({ ...DATA, debts: [] })
    expect(w.find('[data-testid=assets-net]').exists()).toBe(false)
  })

  it('shows one plain line when there are debts but no asset to compare', async () => {
    const w = await mountPage({ ...DATA, assets: DATA.assets.map((a) => ({ ...a, canWithdraw: false })) })
    expect(w.find('[data-testid=assets-net-table]').exists()).toBe(false)
    expect(w.get('[data-testid=assets-net-no-assets]').text()).toContain('No asset can be compared')
  })
})
