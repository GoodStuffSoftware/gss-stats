// @vitest-environment happy-dom
// The Receipts column on Budget transactions: where it sits, an accepted receipt, suggested ones (marked, with Accept and
// dismiss), the empty cell, a click that opens the viewer, hidden and moved columns, and untrusted text staying text.
// Made-up data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import BudgetTable from './BudgetTable.vue'
import { formatDate } from '../../lib/budget/tableModel'
import type { Account, BudgetTableProps, Category, Txn, TxnQuery } from '../../lib/budget/types'

const CATS: Category[] = [
  { id: 'groceries', label: 'Groceries', color: null, sort: 10, parentId: null, taxLine: null },
  { id: 'fun', label: 'Fun', color: null, sort: 20, parentId: null, taxLine: null },
]
const ACCOUNTS: Account[] = [{ id: 'a1', label: 'Checking A', kind: 'checking', personId: null, last4: '0001', isDebt: false, inSpending: true, creditLimitCents: null, aprBp: null, purpose: 'personal' }]
const QUERY: TxnQuery = { from: '2026-10-01', to: '2026-10-31', person: 'all', scope: 'spending' }
const hex = (n: number) => n.toString(16).padStart(32, '0')
const A = hex(1)
const B = hex(2)
const C = hex(3)

function txn(id: string, over: Partial<Txn> = {}): Txn {
  return {
    id, accountId: 'a1', postedDate: '2026-10-05', txnDate: null, amountCents: -1234, description: 'CHAIN X 0001', merchantKey: 'chain-x',
    merchantName: 'Chain X', storeNo: null, kind: 'spend', kindSource: 'auto', categoryId: 'groceries', categorySource: 'auto', ruleId: null,
    confidence: 50, needsReview: false, reviewReason: null, pairId: null, debtAccountId: null, principalCents: null, interestCents: null,
    note: null, updatedAt: '2026-10-06T00:00:00Z', updatedBy: 'user@example.com', ruleSafe: true, ...over,
  }
}
const receipt = (over: Record<string, unknown> = {}) => ({
  merchant: 'Corner Shop', date: '2026-10-05', totalCents: 1234, taxCents: 98, currency: 'USD', orderRef: 'ORD-1', cardLast4: '4242',
  items: [{ description: 'Widget', quantity: 2, amountCents: 500, categoryId: null, category: null }], ...over,
})
const suggestion = (matchId: number, over: Record<string, unknown> = {}) => ({
  matchId, rule: 'exact', score: 95, proposedCategoryId: 'fun', proposedCategory: 'Fun', link: receipt({ merchant: 'Maybe Mart' }), ...over,
})

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
let calls: Array<{ path: string; method: string; body: Record<string, unknown> | undefined }> = []
function mockApi(rows: Txn[], links: Record<string, unknown>, suggestions: Record<string, unknown>, apply?: (body: Record<string, unknown>) => Response) {
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'https://stats.example.com')
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ path: url.pathname, method: init?.method ?? 'GET', body })
    if (url.pathname === '/api/budget/email/links') return json({ links, suggestions })
    if (url.pathname === '/api/budget/email/apply') return apply ? apply(body) : json({ applied: [], skipped: [], rejected: [] })
    if (url.pathname === '/api/budget/transactions') return json({ rows, nextCursor: null })
    return json({})
  }))
}
const applyCalls = () => calls.filter((c) => c.path === '/api/budget/email/apply')

let width = 800
let wrapper: VueWrapper | null = null
beforeEach(() => {
  width = 800
  window.localStorage.clear()
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
})
async function mountTable(over: Partial<BudgetTableProps> = {}) {
  wrapper = mount(BudgetTable, { props: { query: QUERY, categories: CATS, accounts: ACCOUNTS, canEdit: true, refreshKey: 0, highlightId: null, ...over }, attachTo: document.body })
  await flushPromises()
  return wrapper
}
const rowEl = (w: VueWrapper, id: string) => w.get(`[data-row-key="${id}"]`)
const heads = (w: VueWrapper) => w.findAll('thead th').map((th) => th.text().replace(/\s+/g, ' ').trim()).filter(Boolean)
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

describe('the Receipts column', () => {
  it('sits right after Note by default', async () => {
    mockApi([txn(A)], {}, {})
    const w = await mountTable()
    const h = heads(w)
    expect(h.indexOf('Receipts')).toBe(h.indexOf('Note') + 1)
    expect(h.slice(0, 4)).toEqual(['Date', 'Merchant', 'Note', 'Receipts'])
  })
  it('an accepted receipt shows the seller, total and date, and what was bought', async () => {
    mockApi([txn(A)], { [A]: receipt({ items: ['Milk', 'Bread', 'Eggs'].map((description) => ({ description, quantity: 1, amountCents: 100, categoryId: null, category: null })) }) }, {})
    const w = await mountTable()
    const cell = rowEl(w, A)
    expect(cell.get('[data-testid="row-receipt"] .bt-rc-head').text()).toBe(`Corner Shop · $12.34 · ${formatDate('2026-10-05')}`)
    expect(cell.get('[data-testid="row-receipt-items"]').text()).toBe('Milk, Bread +1 more')
    expect(cell.find('[data-testid="receipt-suggested-badge"]').exists()).toBe(false)
  })
  it('a row with no receipt has an empty cell, and the note cell holds only the note', async () => {
    mockApi([txn(A, { note: 'weekly shop' }), txn(C)], {}, {})
    const w = await mountTable()
    for (const id of [A, C]) {
      expect(rowEl(w, id).find('[data-testid="row-receipt"]').exists()).toBe(false)
      expect(rowEl(w, id).find('[data-testid="receipt-suggestion"]').exists()).toBe(false)
    }
    expect(rowEl(w, A).get('[data-testid="row-note"]').text()).toBe('weekly shop')
  })
  it('a click on the receipt opens the viewer', async () => {
    mockApi([txn(A)], { [A]: receipt() }, {})
    const w = await mountTable()
    expect(q('lightbox-title')).toBeNull()
    await rowEl(w, A).get('[data-testid="row-receipt"]').trigger('click')
    expect(q('lightbox-title')!.textContent).toBe('Corner Shop · $12.34')
  })
  it('seller and items are text: markup in them is never drawn as HTML', async () => {
    mockApi([txn(A)], { [A]: receipt({ merchant: '<img src=x onerror=alert(1)>', items: [{ description: '<b>bold</b>', quantity: 1, amountCents: 1, categoryId: null, category: null }] }) }, {})
    const w = await mountTable()
    const cell = rowEl(w, A)
    expect(cell.find('[data-testid="row-receipt"] img').exists()).toBe(false)
    expect(cell.find('[data-testid="row-receipt"] b').exists()).toBe(false)
    expect(cell.get('[data-testid="row-receipt"]').text()).toContain('<img src=x onerror=alert(1)>')
  })
})

describe('suggested receipts in the column', () => {
  it('are marked as suggestions, with the seller, total and date, and never in the applied slot', async () => {
    mockApi([txn(A)], {}, { [A]: [suggestion(11)] })
    const w = await mountTable()
    const cell = rowEl(w, A)
    expect(cell.get('[data-testid="receipt-suggested-badge"]').text()).toBe('Suggested')
    expect(cell.get('[data-testid="row-receipt-suggested"] .bt-rc-head').text()).toBe(`Maybe Mart · $12.34 · ${formatDate('2026-10-05')}`)
    expect(cell.find('[data-testid="row-receipt"]').exists()).toBe(false)
  })
  it('a suggested receipt opens the viewer on its own', async () => {
    mockApi([txn(A)], {}, { [A]: [suggestion(11)] })
    const w = await mountTable()
    await rowEl(w, A).get('[data-testid="row-receipt-suggested"]').trigger('click')
    expect(q('lightbox-title')!.textContent).toBe('Maybe Mart · $12.34')
    expect(q('lightbox-next')).toBeNull()
  })
  it('Accept links it with the version the row was read at, then the cell shows it as the row\'s receipt', async () => {
    mockApi([txn(A)], {}, { [A]: [suggestion(11)] }, () => json({ applied: [{ matchId: 11, txnId: A, categorySet: true, categoryKept: null, updatedAt: '2026-10-07T00:00:00Z' }], skipped: [], rejected: [] }))
    const w = await mountTable()
    await rowEl(w, A).get('[data-testid="receipt-accept"]').trigger('click')
    await flushPromises()
    expect(applyCalls()).toHaveLength(1)
    expect(applyCalls()[0].body).toEqual({ items: [{ matchId: 11, expectedUpdatedAt: '2026-10-06T00:00:00Z' }] })
    const cell = rowEl(w, A)
    expect(cell.find('[data-testid="receipt-suggested-badge"]').exists()).toBe(false)
    expect(cell.get('[data-testid="row-receipt"] .bt-rc-head').text()).toContain('Maybe Mart')
  })
  it('dismiss rejects it and the suggestion goes away', async () => {
    mockApi([txn(A)], {}, { [A]: [suggestion(11), suggestion(12, { link: receipt({ merchant: 'Other Mart' }) })] }, () => json({ applied: [], skipped: [], rejected: [11] }))
    const w = await mountTable()
    expect(rowEl(w, A).findAll('[data-testid="receipt-suggestion"]')).toHaveLength(2)
    await rowEl(w, A).findAll('[data-testid="receipt-dismiss"]')[0].trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body).toEqual({ items: [], reject: [11] })
    expect(rowEl(w, A).findAll('[data-testid="receipt-suggestion"]')).toHaveLength(1)
    expect(rowEl(w, A).get('[data-testid="row-receipt-suggested"]').text()).toContain('Other Mart')
  })
  it('a split purchase is not accepted here: a note points to the Receipts page and there are no buttons', async () => {
    mockApi([txn(A)], {}, { [A]: [suggestion(11, { rule: 'split_charges' })] })
    const w = await mountTable()
    const cell = rowEl(w, A)
    expect(cell.get('[data-testid="receipt-split-note"]').text()).toContain('Receipts page')
    expect(cell.find('[data-testid="receipt-accept"]').exists()).toBe(false)
    expect(cell.find('[data-testid="receipt-dismiss"]').exists()).toBe(false)
  })
  it('a viewer without edit rights sees the suggestion but has no Accept or dismiss', async () => {
    mockApi([txn(A)], {}, { [A]: [suggestion(11)] })
    const w = await mountTable({ canEdit: false })
    const cell = rowEl(w, A)
    expect(cell.find('[data-testid="receipt-suggested-badge"]').exists()).toBe(true)
    expect(cell.find('[data-testid="receipt-accept"]').exists()).toBe(false)
  })
  it('one batched request covers the page; nothing is asked per row', async () => {
    mockApi([txn(A), txn(B), txn(C)], {}, {})
    await mountTable()
    expect(calls.filter((c) => c.path === '/api/budget/email/links')).toHaveLength(1)
  })
})

describe('hidden and moved columns', () => {
  it('a hidden Receipts column is not drawn', async () => {
    mockApi([txn(A)], { [A]: receipt() }, {})
    const w = await mountTable()
    expect(heads(w)).toContain('Receipts')
    // Same table through the toolbar's Columns control.
    await w.get('[data-testid="txn-columns-toggle"]').trigger('click')
    await w.get('[data-testid="txn-col-toggle-receipts"]').setValue(false)
    await flushPromises()
    expect(heads(w)).not.toContain('Receipts')
    expect(rowEl(w, A).find('[data-testid="row-receipt"]').exists()).toBe(false)
  })
  const grip = (w: VueWrapper, label: string) => w.findAll('[data-testid="col-drag"]').find((g) => g.text() === label)!
  const prefsPuts = () => calls.filter((c) => c.path === '/api/budget/prefs' && c.method === 'PUT')
  const savedOrder = () => ((prefsPuts().at(-1)?.body as { txnView: { columns: { order: string[] } } }).txnView.columns.order)
  it('Alt+ArrowRight on a header moves that column right, and the new order is saved to the login', async () => {
    mockApi([txn(A)], {}, {})
    const w = await mountTable()
    await grip(w, 'Receipts').trigger('keydown', { key: 'ArrowRight', altKey: true })
    await flushPromises()
    const h = heads(w)
    expect(h.indexOf('Account')).toBeLessThan(h.indexOf('Receipts'))
    expect(prefsPuts()).toHaveLength(0) // saved after a short pause, or when the page is left
    window.dispatchEvent(new Event('pagehide'))
    await flushPromises()
    expect(prefsPuts()).toHaveLength(1)
    expect(savedOrder()).toEqual(['postedDate', 'merchant', 'note', 'account', 'receipts', 'category', 'amountCents', 'included'])
  })
  it('dragging a header name with the mouse reorders the table and saves the same prefs shape', async () => {
    mockApi([txn(A)], {}, {})
    const w = await mountTable()
    const ths = w.findAll('thead th[data-col]')
    ths.forEach((th, i) => {
      ;(th.element as HTMLElement).getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, top: 0, bottom: 30, width: 100, height: 30, x: i * 100, y: 0, toJSON: () => ({}) })
    })
    const at = (label: string) => ths.findIndex((th) => th.text() === label)
    await grip(w, 'Amount').trigger('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientX: at('Amount') * 100 + 50, clientY: 10 })
    const move = new Event('pointermove', { bubbles: true, cancelable: true })
    Object.assign(move, { pointerId: 1, clientX: at('Merchant') * 100 + 10, clientY: 10 })
    window.dispatchEvent(move)
    const up = new Event('pointerup', { bubbles: true, cancelable: true })
    Object.assign(up, { pointerId: 1, clientX: at('Merchant') * 100 + 10, clientY: 10 })
    window.dispatchEvent(up)
    await flushPromises()
    expect(heads(w).slice(0, 3)).toEqual(['Date', 'Amount', 'Merchant'])
    window.dispatchEvent(new Event('pagehide'))
    await flushPromises()
    expect(savedOrder()).toEqual(['postedDate', 'amountCents', 'merchant', 'note', 'receipts', 'account', 'category', 'included'])
  })
  it('on the phone Table view a drag keeps what is drawn: Amount stays second, and the saved order is that picture', async () => {
    window.localStorage.setItem('gss-stats-budget-txn-view', 'table')
    width = 400
    mockApi([txn(A)], {}, {})
    const w = await mountTable()
    expect(heads(w).slice(0, 3)).toEqual(['Date', 'Merchant', 'Amount'])
    await grip(w, 'Receipts').trigger('keydown', { key: 'ArrowLeft', altKey: true })
    await flushPromises()
    expect(heads(w)).toEqual(['Date', 'Merchant', 'Amount', 'Receipts', 'Note', 'Account', 'Category', 'Included'])
    window.dispatchEvent(new Event('pagehide'))
    await flushPromises()
    expect(savedOrder()).toEqual(['postedDate', 'merchant', 'amountCents', 'receipts', 'note', 'account', 'category', 'included'])
  })
  it('with a column hidden, a move steps over it and it keeps its place among the rest', async () => {
    mockApi([txn(A)], {}, {})
    const w = await mountTable()
    await w.get('[data-testid="txn-columns-toggle"]').trigger('click')
    await w.get('[data-testid="txn-col-toggle-account"]').setValue(false)
    await flushPromises()
    expect(heads(w)).not.toContain('Account')
    await grip(w, 'Category').trigger('keydown', { key: 'ArrowLeft', altKey: true })
    await flushPromises()
    expect(heads(w).slice(3, 6)).toEqual(['Category', 'Receipts', 'Amount']) // one visible place left (past the hidden Account), so it now sits before Receipts
    window.dispatchEvent(new Event('pagehide'))
    await flushPromises()
    expect(savedOrder()).toEqual(['postedDate', 'merchant', 'note', 'category', 'receipts', 'account', 'amountCents', 'included'])
  })
})
