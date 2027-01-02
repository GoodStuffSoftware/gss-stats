// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { netGrid, netLabel } from '../../lib/budget/pairNet'
import type { AssetRow, AssetsResponse } from '../../lib/budget/types'
import NetTable from './NetTable.vue'

type DebtRow = AssetsResponse['debts'][number]
const asset = (o: Partial<AssetRow> & { id: string }): AssetRow => ({
  ref: { kind: 'bank', id: o.id }, label: o.id, mask: null, assetType: 'investment', taxType: 'taxable', propertyKind: null, personId: 'p1',
  balanceCents: 0, asOf: '2026-12-01', stale: false, counted: true, canEdit: false, overridden: false, canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null, rateBp: null, apyBp: null, business: false, ...o,
})
const debt = (o: Partial<DebtRow> & { accountId: string }): DebtRow => ({
  label: o.accountId, kind: 'card', last4: null, personId: 'p1', balanceCents: 0, asOf: '2026-12-01', source: 'statement',
  aprBp: null, creditLimitCents: null, aprSource: null, debtType: 'card', debtTypeFrom: 'account', ...o,
})
const ASSETS = [
  asset({ id: 'brk', label: 'Brokerage A', balanceCents: 1_000_000 }),
  asset({ id: 'sav', label: 'Savings', assetType: 'savings', balanceCents: 50_000, apyBp: 400, business: false }),
  asset({ id: 'rha', label: 'Example RHA', assetType: 'savings', balanceCents: 40_000, canWithdraw: false }),
]
const DEBTS = [
  debt({ accountId: 'd1', label: 'Card A', last4: '0001', balanceCents: 100_000, aprBp: 1200 }),
  debt({ accountId: 'd2', label: 'Car loan', balanceCents: 200_000, aprBp: null }),
]
const NOW = new Date(2026, 11, 2)
const mountIt = (o: Record<string, unknown> = {}) => mount(NetTable, { props: { assets: ASSETS, debts: DEBTS, years: 5, now: NOW, ...o } })

describe('NetTable', () => {
  it('matches netGrid cell for cell: the same net, sign, word and covers line', () => {
    const w = mountIt()
    const g = netGrid({ assets: ASSETS, debts: DEBTS, profiles: [], now: NOW, years: 5, pickedKey: null, typed: {}, payments: {} })
    const cells = w.findAll('[data-testid=compare-net-cell]').map((c) => c.text())
    const want = g.rows.flatMap((r) => r.cells.map((c) => {
      if (c.kind === 'net') {
        const sub = c.parts.coveredCents < c.parts.debtCents ? 1 : 0
        const t = netLabel(c.parts.netCents).text
        return sub ? expect.stringContaining(t) : t
      }
      return c.kind === 'wait' ? `needs a ${c.needs.join(' and ')}` : c.why
    }))
    expect(cells).toEqual(want)
    expect(g.columns.map((a) => a.label)).toEqual(['Brokerage A', 'Savings'])
  })

  it('has the panel test ids, the legend, the left-out lines and a scroll wrapper', () => {
    const w = mountIt()
    expect(w.get('[data-testid=compare-net-scroll]').find('[data-testid=compare-net-table]').exists()).toBe(true)
    expect(w.text()).toContain('A gain has + and is green; a loss has − and is red.')
    expect(w.get('[data-testid=compare-net-nowithdraw]').text()).toBe('Left out, can’t be withdrawn: Example RHA.')
    expect(w.get('[data-testid=compare-net-leftout]').text()).toContain('without a rate or balance')
    expect(w.findAll('[data-testid=compare-net-row]')).toHaveLength(1)
  })

  it('a picked asset uses the typed values; other columns do not', () => {
    const plain = mountIt()
    const typed = mountIt({ pickedKey: 'bank:brk', typed: { federalPct: 0, statePct: 0, penaltyPct: 0, returnPct: 50, taxLaterPct: 0, penaltyLaterPct: 0 } })
    const cells = (w: ReturnType<typeof mountIt>) => w.findAll('[data-testid=compare-net-cell]').map((c) => c.text())
    expect(cells(typed)[0]).not.toBe(cells(plain)[0])
    expect(cells(typed)[1]).toBe(cells(plain)[1])
    expect(typed.text()).toContain('Brokerage A column uses the rates above')
  })

  it('renders nothing with no debts, and a plain line (only when asked) with no asset', () => {
    expect(mountIt({ debts: [], showEmpty: true }).find('[data-testid=compare-net-no-assets]').exists()).toBe(false)
    const none = ASSETS.map((a) => ({ ...a, canWithdraw: false }))
    expect(mountIt({ assets: none }).text()).toBe('')
    expect(mountIt({ assets: none, showEmpty: true }).get('[data-testid=compare-net-no-assets]').text()).toContain('No asset can be compared')
  })
})
