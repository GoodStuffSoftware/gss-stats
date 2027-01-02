// @vitest-environment happy-dom
// The Business page (ADR 0015): BudgetSection at `b_page=business`. Made-up data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

vi.mock('../../session', () => ({ checkSessionExpired: vi.fn(async () => {}) }))
import { resetAccessProbe } from '../../lib/budget/clientRead'
import type { BusinessYearResponse, MetaResponse, SummaryResponse } from '../../lib/budget/types'
import BudgetFilters from './BudgetFilters.vue'
import BudgetSection from './BudgetSection.vue'
import BudgetTable from './BudgetTable.vue'
import BusinessYear from './BusinessYear.vue'
import DebtPanel from './DebtPanel.vue'
import SpendingPanel from './SpendingPanel.vue'
import SegmentedControl from '../ui/SegmentedControl.vue'
import TxnToolbar from './TxnToolbar.vue'
import { defaultTxnViewPrefs, type TxnViewPrefs } from '../../lib/budget/txnView'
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

const YEAR: BusinessYearResponse = {
  year: 2026, from: '2026-01-01', to: '2026-11-20', note: 'An estimate, not tax advice.',
  lines: [
    { id: 'sc-advertising', label: 'Advertising', taxLine: '8', netCents: 4200, count: 2 },
    { id: 'sc-office', label: 'Office expense', taxLine: '18', netCents: 0, count: 0 },
    { id: '__none__', label: 'Uncategorized', taxLine: null, netCents: 300, count: 1 },
  ],
  totalCents: 4500, grossReceiptsCents: 90000,
  moves: [
    { id: 'm1', date: '2026-11-03', accountId: 'acct-biz', pairAccountId: 'acct-home', label: 'Move', amountCents: -50000, type: 'draw', unlinked: false, returned: false },
    { id: 'm2', date: '2026-10-02', accountId: 'acct-biz', pairAccountId: null, label: 'Move', amountCents: 25000, type: 'contribution', unlinked: false, returned: false },
  ],
  movesCount: 2, drawsCents: 50000, contributionsCents: 25000,
}
let yearAnswer: BusinessYearResponse
let fetchMock: ReturnType<typeof vi.fn>
let tableRow: Record<string, unknown>
/** The toolbar blocks the server holds, by the `scope` of the prefs route ('' = household). */
let savedToolbars: Record<string, TxnViewPrefs>
const ROW = {
  id: 't1', accountId: 'acct-biz', postedDate: '2026-11-05', txnDate: null, amountCents: -4200, description: 'MAPLE PRINT 0002', merchantKey: 'maple-print',
  merchantName: 'Maple Print', storeNo: null, kind: 'spend', kindSource: 'auto', categoryId: 'bu-flyers', categorySource: 'auto', ruleId: null,
  confidence: 90, needsReview: false, reviewReason: null, pairId: null, debtAccountId: null, principalCents: null, interestCents: null,
  note: null, updatedAt: '2026-11-06T00:00:00Z', updatedBy: 'a@example.com', ruleSafe: true,
}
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
  localStorage.clear()
  savedToolbars = {}
  yearAnswer = YEAR
  tableRow = ROW
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const u = new URL(input, 'http://x')
    if (u.pathname === '/api/budget/prefs') {
      const scope = u.searchParams.get('scope') ?? ''
      const body = init?.body ? (JSON.parse(String(init.body)) as { txnView?: TxnViewPrefs }) : null
      if (body?.txnView) savedToolbars[scope] = body.txnView
      return json(savedToolbars[scope] ? { txnView: savedToolbars[scope] } : {})
    }
    if (u.pathname === '/api/budget/access') return json({ ok: true, email: 'a@example.com' })
    if (u.pathname === '/api/budget/meta') return json(META)
    if (u.pathname === '/api/budget/summary') {
      if (u.searchParams.get('purpose') !== 'business') return json(one('category', 'groceries', 'Groceries'))
      return json(u.searchParams.get('sub') ? BOUGHT : u.searchParams.get('category') ? UNDER : LINES)
    }
    if (u.pathname === '/api/budget/business') return json({ ...yearAnswer, year: Number(u.searchParams.get('year')) })
    if (u.pathname === '/api/budget/debts') return json({ debts: [] })
    if (u.pathname === '/api/budget/transactions') return json({ rows: [tableRow], nextCursor: null })
    if (u.pathname === '/api/budget/transactions/t1' && init?.method === 'PATCH') {
      const { expectedUpdatedAt: _sent, ...changes } = JSON.parse(String(init.body)) as Record<string, unknown>
      return json({ txn: { ...tableRow, ...changes, needsReview: false, reviewReason: null } })
    }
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

  const toolbarPrefs = (w: VueWrapper) => w.findComponent(TxnToolbar).props('modelValue') as TxnViewPrefs
  const pick = async (w: VueWrapper, patch: Partial<TxnViewPrefs>) => {
    w.findComponent(TxnToolbar).vm.$emit('update:modelValue', { ...toolbarPrefs(w), ...patch })
    await settle()
  }
  const goPage = async (w: VueWrapper, page: 'overview' | 'business') => {
    ;(w.vm as unknown as { goPage: (p: string) => void }).goPage(page)
    await settle()
  }

  it('a household table filter never reaches the Business page', async () => {
    const w = await mountAt('/?section=budget')
    await pick(w, { categories: ['groceries'], search: 'milk' })
    await goPage(w, 'business')
    expect(toolbarPrefs(w)).toEqual(defaultTxnViewPrefs())
    expect(savedToolbars['']).toMatchObject({ categories: ['groceries'], search: 'milk' })
    expect(savedToolbars.business).toBeUndefined()
    await goPage(w, 'overview')
    expect(toolbarPrefs(w)).toMatchObject({ categories: ['groceries'], search: 'milk' })
  })

  it('a Business table filter never leaves the Business page', async () => {
    const w = await mountAt()
    await pick(w, { categories: ['bu-flyers'], merchants: ['maple-print'] })
    await goPage(w, 'overview')
    expect(toolbarPrefs(w)).toEqual(defaultTxnViewPrefs())
    expect(savedToolbars.business).toMatchObject({ categories: ['bu-flyers'], merchants: ['maple-print'] })
    expect(savedToolbars['']).toBeUndefined()
    await goPage(w, 'business')
    expect(toolbarPrefs(w)).toMatchObject({ categories: ['bu-flyers'], merchants: ['maple-print'] })
  })

  it('on a new device each page loads only its own saved filters', async () => {
    savedToolbars[''] = { ...defaultTxnViewPrefs(), categories: ['groceries'] }
    const w = await mountAt()
    expect(toolbarPrefs(w)).toEqual(defaultTxnViewPrefs())
    await goPage(w, 'overview')
    expect(toolbarPrefs(w).categories).toEqual(['groceries'])
  })

  it('estimate caption present, with gross receipts, every line, a total, draws and contributions', async () => {
    const w = await mountAt()
    expect(lastAsked('/api/budget/business')).toEqual({ year: '2026', person: 'all' })
    const year = w.findComponent(BusinessYear)
    expect(year.get('[data-testid="year-note"]').text()).toBe('An estimate, not tax advice.')
    const lines = year.get('[data-testid="year-lines"]').text()
    for (const text of ['Gross receipts', '$900.00', 'Advertising', 'Uncategorized', 'Total expenses', '$45.00']) expect(lines).toContain(text)
    expect(lines).not.toContain('Office expense') // $0 and no rows
    expect(lines).toContain('Lines with no spending are hidden.')
    expect(year.get('[data-testid="fact-draws"]').text()).toBe('$500.00')
    expect(year.get('[data-testid="fact-contributions"]').text()).toBe('$250.00')
    const moves = year.get('[data-testid="year-moves"]').text()
    for (const text of ['Nov 3', 'Business Checking', 'Owner draw', 'Contribution', '-$500.00', '$250.00']) expect(moves).toContain(text)
    expect(year.find('[data-testid="year-capped"]').exists()).toBe(false)
  })

  it('a payment to an account that is not linked says so in the draws list', async () => {
    yearAnswer = { ...YEAR, moves: [{ ...YEAR.moves[0], id: 'm3', pairAccountId: null, unlinked: true }, YEAR.moves[1]] }
    const w = await mountAt()
    const moves = w.findComponent(BusinessYear).get('[data-testid="year-moves"]').text()
    expect(moves).toContain('Owner draw, to an account not linked')
    expect(moves).not.toContain('Contribution, from')
    expect(moves).toContain('Move') // the row's description
  })

  it('money in from an account that is not linked says so', async () => {
    yearAnswer = { ...YEAR, moves: [{ ...YEAR.moves[1], unlinked: true, label: 'Example Client' }] }
    const w = await mountAt()
    const moves = w.findComponent(BusinessYear).get('[data-testid="year-moves"]').text()
    expect(moves).toContain('Contribution, from an account not linked')
    expect(moves).toContain('Example Client')
  })

  it('a line that nets to $0 but has rows stays; with nothing hidden there is no note', async () => {
    yearAnswer = { ...YEAR, lines: [{ ...YEAR.lines[1], netCents: 0, count: 2 }] }
    const w = await mountAt()
    const lines = w.findComponent(BusinessYear).get('[data-testid="year-lines"]').text()
    expect(lines).toContain('Office expense')
    expect(lines).not.toContain('are hidden')
  })

  it('a returned payment is marked as returned', async () => {
    yearAnswer = { ...YEAR, moves: [{ ...YEAR.moves[0], amountCents: 50000, returned: true, unlinked: true }, { ...YEAR.moves[1], amountCents: -25000, returned: true }] }
    const w = await mountAt()
    const moves = w.findComponent(BusinessYear).get('[data-testid="year-moves"]').text()
    for (const text of ['Owner draw returned', 'Contribution returned']) expect(moves).toContain(text)
    expect(moves).not.toContain('not linked')
  })

  const patched = () => fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH').map((c) => JSON.parse(String((c[1] as RequestInit).body)) as Record<string, unknown>)
  const settleYear = async () => {
    await new Promise((r) => setTimeout(r, 1100))
    await settle()
  }

  it('confirming a row rereads the pie but not the year', async () => {
    tableRow = { ...ROW, needsReview: true, reviewReason: 'low_confidence' }
    const w = await mountAt()
    const [year, pie] = [asked('/api/budget/business').length, asked('/api/budget/summary').length]
    await w.get('[data-testid="review-confirm"]').trigger('click')
    await settleYear()
    expect(patched()).toEqual([expect.objectContaining({ categoryId: 'bu-flyers' })])
    expect(asked('/api/budget/summary').length).toBeGreaterThan(pie)
    expect(asked('/api/budget/business').length).toBe(year)
  }, 15_000)

  it('editing a note does not reread the year', async () => {
    const w = await mountAt()
    const year = asked('/api/budget/business').length
    const row = () => w.get('[data-row-key="t1"]')
    await row().get('button.et-text-btn').trigger('keydown', { key: 'Enter' })
    await row().get('textarea.et-input').setValue('Made-up note')
    await row().get('textarea.et-input').trigger('keydown', { key: 'Enter', ctrlKey: true })
    await settleYear()
    expect(patched()).toEqual([expect.objectContaining({ note: 'Made-up note' })])
    expect(asked('/api/budget/business').length).toBe(year)
  }, 15_000)

  it('the year is read again only for an edit dated in it, once for a burst', async () => {
    const w = await mountAt()
    const reads = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/budget/business')).length
    const table = w.findComponent(BudgetTable)
    const wait = async () => {
      await new Promise((r) => setTimeout(r, 1100))
      await settle()
    }
    const edit = (postedDate?: string) => table.vm.$emit('edited', { txnId: 't1', ruleApplied: false, reapplied: 0, postedDate })
    const before = reads()
    edit('2025-03-01')
    await wait()
    expect(reads()).toBe(before)
    edit('2026-03-01')
    edit('2026-03-02')
    edit() // several rows at once
    await wait()
    expect(reads()).toBe(before + 1)
  }, 15_000)

  it('a year with nothing shows zeros; another year and a person ask again; the household page has no year', async () => {
    yearAnswer = { ...YEAR, lines: YEAR.lines.map((l) => ({ ...l, netCents: 0, count: 0 })), totalCents: 0, grossReceiptsCents: 0, moves: [], movesCount: 0, drawsCents: 0, contributionsCents: 0 }
    const w = await mountAt()
    const year = w.findComponent(BusinessYear)
    expect(year.text()).toContain('No owner draws or contributions in 2026.')
    expect(year.get('[data-testid="fact-draws"]').text()).toBe('$0.00')
    year.findComponent(SegmentedControl).vm.$emit('update:modelValue', '2025')
    await settle()
    expect(lastAsked('/api/budget/business')).toEqual({ year: '2025', person: 'all' })
    w.findComponent(BudgetFilters).vm.$emit('person', 'p1')
    await settle()
    expect(lastAsked('/api/budget/business')).toEqual({ year: '2025', person: 'p1' })
    ;(w.vm as unknown as { goPage: (p: string) => void }).goPage('overview')
    await settle()
    expect(w.findComponent(BusinessYear).exists()).toBe(false)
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
