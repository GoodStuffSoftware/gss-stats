// @vitest-environment happy-dom
// The Receipts review list: rows, batch apply (50 max per call), outcome words, reject, dismiss, load more.
// Mocked fetch and made-up data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import ReceiptsReview from './ReceiptsReview.vue'

const fetchMock = vi.fn()
let wrapper: VueWrapper | null = null
interface Reply { status?: number; body: unknown }
let routes: Record<string, Reply[]> = {}
let calls: { key: string; body: any }[] = []

beforeEach(() => {
  routes = {}
  calls = []
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : null })
    const r = routes[key]?.shift()
    if (!r) throw new Error(`unrouted ${key}`)
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const GMAIL_ID = 'abcdef0123456789'
const match = (id: number, over: Record<string, unknown> = {}) => ({
  matchId: id, txnId: `t${id}`, groupKey: null, rule: 'exact', shareCents: null, score: 92, status: 'suggested',
  proposedCategoryId: 'groceries', linkedOther: false, categoryProtectedBy: null,
  txn: { postedDate: '2026-11-10', amountCents: -4250, merchantName: `Bank Shop ${id}`, accountLabel: 'Visa 1111', categoryId: null, categorySource: null, needsReview: false, updatedAt: `2026-11-11T00:00:0${id % 10}Z` },
  ...over,
})
const receipt = (n: number, matches: unknown[] = [match(n)], over: Record<string, unknown> = {}) => ({
  id: `r${n}`, emailDate: '2026-11-09', status: 'suggested', kind: 'purchase', merchant: `Store ${n}`, paymentVia: null, cardLast4: '1111',
  orderRef: null, receiptDate: '2026-11-09', relatedDate: null, currency: 'USD', totalCents: 4250, taxCents: 200, shippingCents: null,
  gmailMsgId: GMAIL_ID, items: [{ seq: 1, description: `Widget ${n}`, amountCents: 4050, quantity: 1, categoryHint: null }], matches, ...over,
})
const META = { people: [], accounts: [], categories: [{ id: 'groceries', label: 'Groceries', color: null, sort: 1 }, { id: 'home', label: 'Home', color: null, sort: 2 }], range: { min: null, max: null } }

async function mountList(receipts: unknown[], nextCursor: string | null = null, status = 'suggested') {
  routes[`GET /api/budget/email/receipts?status=${status}`] = [{ body: { receipts, nextCursor } }]
  routes['GET /api/budget/meta'] = [{ body: META }]
  wrapper = mount(ReceiptsReview as never, { attachTo: document.body, props: { categories: META.categories } } as never) as unknown as VueWrapper
  await flushPromises()
  return wrapper
}
const text = () => wrapper!.text()
const byId = (id: string) => wrapper!.find(`[data-testid="${id}"]`)
const all = (id: string) => wrapper!.findAll(`[data-testid="${id}"]`)
const applyCalls = () => calls.filter((c) => c.key === 'POST /api/budget/email/apply')

describe('ReceiptsReview', () => {
  it('renders each receipt with its match, items and strength in words', async () => {
    await mountList([receipt(1), receipt(2, [match(2, { score: 70 })])])
    expect(text()).toContain('Store 1')
    expect(text()).toContain('Widget 1')
    expect(text()).toContain('$42.50')
    expect(text()).toContain('Bank Shop 1')
    expect(text()).toContain('Visa 1111')
    expect(text()).toContain('Strong')
    expect(text()).toContain('Likely')
    expect(text()).not.toContain('92')
  })

  it('shows Strong only for the exact rule with a score of at least 90', async () => {
    const rows = [
      receipt(1, [match(1, { rule: 'exact', score: 92 })]),
      receipt(2, [match(2, { rule: 'exact', score: 89 })]),
      receipt(3, [match(3, { rule: 'split_charges', score: 99, groupKey: 'g3' }), match(33, { rule: 'split_charges', score: 99, groupKey: 'g3' })]),
      receipt(4, [match(4, { rule: 'refund', score: 97 })]),
      receipt(5, [match(5, { rule: 'decline_retry', score: 95 })]),
      receipt(6, [match(6, { rule: 'split_receipts', score: 96 })]),
    ]
    await mountList(rows)
    const cards = wrapper!.findAll('tbody tr')
    const strengthOf = (n: number) => cards.find((tr) => tr.text().includes(`Store ${n}`))!.text()
    expect(strengthOf(1)).toContain('Strong')
    for (const n of [2, 3, 4, 5, 6]) {
      expect(strengthOf(n)).toContain('Likely')
      expect(strengthOf(n)).not.toContain('Strong')
    }
  })

  it('says "Amount matches" when the bank amount equals the total, and the difference otherwise', async () => {
    const other = (n: number, cents: number) => match(n, { rule: 'refund', score: 95, txn: { ...match(n).txn, amountCents: cents } })
    await mountList([
      receipt(1),
      receipt(2, [other(2, -4000)]),
      receipt(3, [other(3, 4251)], {}),
    ])
    const lines = all('rr-amount-line').map((w) => w.text())
    expect(lines).toEqual(['Amount matches', 'Bank amount differs by $2.50', 'Bank amount differs by $0.01'])
  })

  it('a near match shows Likely (never Strong, even at a high score) and says how far the bank amount is off', async () => {
    const near = (n: number, score: number) => match(n, { rule: 'near', score, txn: { ...match(n).txn, amountCents: -4500 } })
    await mountList([receipt(1, [near(1, 75)]), receipt(2, [near(2, 99)])])
    const cards = wrapper!.findAll('tbody tr')
    for (const n of [1, 2]) {
      const t = cards.find((tr) => tr.text().includes(`Store ${n}`))!.text()
      expect(t).toContain('Likely')
      expect(t).not.toContain('Strong')
      expect(t).toContain('Bank amount differs by $2.50')
      expect(t).not.toContain('Amount matches')
    }
  })

  it('formats the difference to the cent and compares a split by the sum of its charges', async () => {
    const part = (id: number, cents: number) => match(id, { rule: 'split_charges', groupKey: 'g', score: 80, txn: { ...match(id).txn, amountCents: cents } })
    await mountList([
      receipt(1, [part(11, -2000), part(12, -2250)]),
      receipt(2, [part(21, -2000), part(22, -2000)]),
      receipt(3, [match(3, { txn: { ...match(3).txn, amountCents: -4249 } })], { totalCents: 4250 }),
      receipt(4, [match(4, { txn: { ...match(4).txn, amountCents: -100005 } })], { totalCents: 4250 }),
    ])
    const lines = all('rr-amount-line').map((w) => w.text())
    expect(lines[0]).toBe('Amount matches')
    expect(lines[1]).toBe('Bank amount differs by $2.50')
    expect(lines[2]).toBe('Bank amount differs by $0.01')
    expect(lines[3]).toBe('Bank amount differs by $957.55')
    expect(all('rr-split')[0].text()).toContain('Split: 2 charges add up to the total')
    expect(all('rr-split')[1].text()).toBe('2 charges')
  })

  it('shows no amount line when the receipt has no total', async () => {
    await mountList([receipt(1, [match(1)], { totalCents: null })])
    expect(all('rr-amount-line')).toHaveLength(0)
  })

  it('labels a person-set category "(set by you)" up front, and only then', async () => {
    await mountList([receipt(1, [match(1, { categoryProtectedBy: 'manual', proposedCategoryId: null })]), receipt(2)])
    expect(all('rr-kept')).toHaveLength(1)
    expect(byId('rr-kept').text()).toContain('(set by you)')
  })

  it('never shows a Gmail message id as text', async () => {
    await mountList([receipt(1)])
    expect(wrapper!.html()).not.toContain(GMAIL_ID)
  })

  it('shows the other candidates as "Also matches" and a split as N charges', async () => {
    await mountList([receipt(1, [match(1), match(5, { score: 65, txn: { ...match(5).txn, merchantName: 'Other Shop' } })]), receipt(2, [match(21, { groupKey: 'g' }), match(22, { groupKey: 'g' })])])
    expect(byId('rr-also').text()).toContain('Other Shop')
    expect(byId('rr-split').text()).toContain('2 charges')
  })

  it('Apply on one row sends its match, expectedUpdatedAt and the proposed category', async () => {
    await mountList([receipt(1)])
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [{ matchId: 1, txnId: 't1', categorySet: true, categoryKept: null, updatedAt: 'x' }], rejected: [], skipped: [] } }]
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body).toEqual({ items: [{ matchId: 1, expectedUpdatedAt: '2026-11-11T00:00:01Z', categoryId: 'groceries' }] })
    expect(text()).toContain('Linked, and the category was set.')
    expect(all('rr-apply')).toHaveLength(0)
  })

  it('selecting 60 rows and applying sends at most 50 match ids per call', async () => {
    await mountList(Array.from({ length: 60 }, (_, i) => receipt(i + 1)))
    const reply = (ids: number[]) => ({ body: { applied: ids.map((id) => ({ matchId: id, txnId: `t${id}`, categorySet: true, categoryKept: null, updatedAt: 'x' })), rejected: [], skipped: [] } })
    routes['POST /api/budget/email/apply'] = [reply(Array.from({ length: 50 }, (_, i) => i + 1)), reply(Array.from({ length: 10 }, (_, i) => i + 51))]
    const boxes = wrapper!.findAll('input[type="checkbox"]')
    // The first checkbox is select all (when drawn); tick every row box by choosing the header one.
    await boxes[0].setValue(true)
    expect(byId('rr-apply-selected').text()).toContain('(60)')
    await byId('rr-apply-selected').trigger('click')
    await flushPromises()
    const sent = applyCalls().map((c) => c.body.items.length)
    expect(sent).toEqual([50, 10])
    expect(Math.max(...sent)).toBeLessThanOrEqual(50)
  })

  it('says the category was kept for manual and person_edit', async () => {
    await mountList([receipt(1), receipt(2)])
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [
      { matchId: 1, txnId: 't1', categorySet: false, categoryKept: 'manual', updatedAt: 'x' },
      { matchId: 2, txnId: 't2', categorySet: false, categoryKept: 'person_edit', updatedAt: 'x' }], rejected: [], skipped: [] } }]
    await wrapper!.findAll('input[type="checkbox"]')[0].setValue(true)
    await byId('rr-apply-selected').trigger('click')
    await flushPromises()
    expect(byId('rr-results').text().match(/Linked; your category was kept\./g)).toHaveLength(2)
  })

  it.each([
    ['stale', 'Changed since loaded, refresh'],
    ['txn_linked', 'already has a receipt'],
    ['incomplete_group', 'Part of a split purchase is missing'],
    ['group_blocked', 'Another part of this split'],
    ['conflict', 'already linked to another bank row'],
    ['not_found', 'no longer there'],
    ['not_suggested', 'no longer a suggestion'],
  ])('skip reason %s is shown in plain words and the row stays', async (reason, words) => {
    await mountList([receipt(1)])
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [], rejected: [], skipped: [{ matchId: 1, reason }] } }]
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(byId('rr-results').text()).toContain(words)
    expect(byId('rr-apply').exists()).toBe(true)
  })

  it('Reject sends the match id under reject and removes the row', async () => {
    await mountList([receipt(1), receipt(2)])
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [], rejected: [1], skipped: [] } }]
    await all('rr-reject')[0].trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body).toEqual({ items: [], reject: [1] })
    expect(text()).toContain('Match rejected.')
    expect(all('rr-reject')).toHaveLength(1)
  })

  it('Dismiss patches the receipt and removes the row', async () => {
    await mountList([receipt(1)])
    routes['PATCH /api/budget/email/receipts/r1'] = [{ body: { id: 'r1', status: 'dismissed' } }]
    await byId('rr-dismiss').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.key.startsWith('PATCH'))?.body).toEqual({ dismissed: true })
    expect(text()).toContain('Dismissed.')
    expect(text()).not.toContain('Widget 1')
  })

  it('Load more appends the next page with the cursor', async () => {
    await mountList([receipt(1)], 'cur1')
    routes['GET /api/budget/email/receipts?status=suggested&cursor=cur1'] = [{ body: { receipts: [receipt(2)], nextCursor: null } }]
    await byId('rr-more').trigger('click')
    await flushPromises()
    expect(text()).toContain('Widget 1')
    expect(text()).toContain('Widget 2')
    expect(byId('rr-more').exists()).toBe(false)
  })

  it('the Unmatched tab lists receipts with Dismiss only', async () => {
    await mountList([])
    routes['GET /api/budget/email/receipts?status=unmatched'] = [{ body: { receipts: [receipt(3, [], { status: 'unmatched' })], nextCursor: null } }]
    await byId('rr-tab-unmatched').trigger('click')
    await flushPromises()
    expect(text()).toContain('Store 3')
    expect(byId('rr-dismiss').exists()).toBe(true)
    expect(byId('rr-apply').exists()).toBe(false)
  })

  async function mountApplied(receipts: unknown[]) {
    await mountList([])
    routes['GET /api/budget/email/receipts?status=applied'] = [{ body: { receipts, nextCursor: null } }]
    await byId('rr-tab-applied').trigger('click')
    await flushPromises()
  }
  const appliedReceipt = (n: number, auto: boolean) => receipt(n, [match(n, { status: 'applied', auto })], { status: 'applied' })

  it('the Applied tab tags an automatic apply "Auto" and offers Undo on it only', async () => {
    await mountApplied([appliedReceipt(1, true), appliedReceipt(2, false)])
    expect(all('rr-auto')).toHaveLength(1)
    expect(all('rr-undo')).toHaveLength(1)
    expect(text()).toContain('Auto')
  })

  it('Undo sends the match id under undo and removes the row', async () => {
    await mountApplied([appliedReceipt(1, true)])
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [], rejected: [], skipped: [], undone: [{ matchId: 1, txnId: 't1', restored: true }] } }]
    await byId('rr-undo').trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body).toEqual({ items: [], undo: [1] })
    expect(text()).toContain('back in Needs review')
    expect(all('rr-undo')).toHaveLength(0)
  })

  it('Undo says so when only the link was removed, and keeps the row on a skip', async () => {
    await mountApplied([appliedReceipt(1, true), appliedReceipt(2, true)])
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [], rejected: [], skipped: [], undone: [{ matchId: 1, txnId: 't1', restored: false }] } }]
    await all('rr-undo')[0].trigger('click')
    await flushPromises()
    expect(text()).toContain('keeps its category')
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [], rejected: [], skipped: [{ matchId: 2, reason: 'already_undone' }], undone: [] } }]
    await byId('rr-undo').trigger('click')
    await flushPromises()
    expect(text()).toContain('already undone')
    expect(all('rr-undo')).toHaveLength(1)
  })

  it('the Suggested tab never shows Undo or the Auto tag', async () => {
    await mountList([receipt(1, [match(1, { auto: true })])])
    expect(byId('rr-undo').exists()).toBe(false)
    expect(byId('rr-auto').exists()).toBe(false)
  })
})

describe('Suggested rows: both categories, the picker and the default', () => {
  // A bank row whose category is Home; the receipt proposes Groceries.
  const bankHome = (over: Record<string, unknown> = {}) => match(1, { txn: { ...match(1).txn, categoryId: 'home' }, ...over })
  const okReply = { body: { applied: [{ matchId: 1, txnId: 't1', categorySet: true, categoryKept: null, updatedAt: 'x' }], rejected: [], skipped: [] } }
  const combo = () => wrapper!.get('input[role="combobox"]')
  const optionTexts = () => wrapper!.findAll('[role="option"]').map((o) => o.text())
  const pick = async (label: string) => {
    await combo().trigger('click')
    await wrapper!.findAll('[role="option"]').find((o) => o.text() === label)!.trigger('click')
  }

  it('a business row offers business categories only and names the suggested line', async () => {
    const work = match(1, { proposedCategoryId: 'sc-supplies', txn: { ...match(1).txn, accountPurpose: 'business' } })
    routes['GET /api/budget/email/receipts?status=suggested'] = [{ body: { receipts: [receipt(1, [work])], nextCursor: null } }]
    routes['GET /api/budget/meta'] = [{ body: META }]
    const line = { id: 'sc-supplies', label: 'Supplies', color: null, sort: 900, parentId: null, taxLine: '22' }
    // A line the receipt did not suggest: the picker must list it too, not only the current value.
    const other = { id: 'sc-advertising', label: 'Advertising', color: null, sort: 800, parentId: null, taxLine: '8' }
    wrapper = mount(ReceiptsReview as never, { attachTo: document.body, props: { categories: [...META.categories, other, line] } } as never) as unknown as VueWrapper
    await flushPromises()
    expect(wrapper.get('[data-testid="rr-cat-suggested"]').text()).toContain('Line 22 · Supplies')
    await combo().trigger('click')
    expect(optionTexts()).toEqual(['Keep current category', 'Line 8 · Advertising', 'Line 22 · Supplies'])
  })

  it('shows the current and the suggested category when they differ', async () => {
    await mountList([receipt(1, [bankHome()])])
    expect(byId('rr-cat-current').text()).toContain('Home')
    expect(byId('rr-cat-suggested').text()).toContain('Groceries')
    expect(byId('rr-cat-suggested').text()).toContain('Receipt suggests')
    expect(all('rr-agrees')).toHaveLength(0)
  })

  it('shows one line when the suggestion equals the current category or there is none', async () => {
    await mountList([
      receipt(1, [match(1, { proposedCategoryId: 'home', txn: { ...match(1).txn, categoryId: 'home' } })]),
      receipt(2, [match(2, { proposedCategoryId: null, txn: { ...match(2).txn, categoryId: 'home' } })]),
    ])
    expect(all('rr-cat-suggested')).toHaveLength(0)
    expect(all('rr-cat-current')).toHaveLength(2)
    expect(all('rr-cat-current')[0].text()).toContain('Receipt agrees')
    expect(all('rr-cat-current')[1].text()).not.toContain('Receipt agrees')
    expect(all('rr-cat-current')[1].text()).toContain('Home')
  })

  it('the picker lists no business category', async () => {
    await mountList([receipt(1, [bankHome()])])
    await wrapper!.setProps({ categories: [...META.categories, { id: 'sc-office', label: 'Office expense', sort: 3 }, { id: 'bu-web-hosting', label: 'Web hosting', sort: 4 }] } as never)
    await combo().trigger('click')
    expect(wrapper!.findAll('[role="option"]').map((o) => o.text())).toEqual(['Keep current category', 'Groceries', 'Home'])
  })

  it('an unprotected row defaults to the suggested category and sends it', async () => {
    await mountList([receipt(1, [bankHome()])])
    expect((combo().element as HTMLInputElement).value).toBe('Groceries')
    expect(all('rr-kept')).toHaveLength(0)
    routes['POST /api/budget/email/apply'] = [okReply]
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body.items[0].categoryId).toBe('groceries')
  })

  it('a protected row shows both categories as text with no picker, a note, and sends null (no change)', async () => {
    await mountList([receipt(1, [bankHome({ categoryProtectedBy: 'person_edit' })])])
    expect(wrapper!.find('input[role="combobox"]').exists()).toBe(false)
    expect(byId('rr-cat-current').text()).toContain('Home')
    expect(byId('rr-cat-current').text()).toContain('(set by you)')
    expect(byId('rr-cat-suggested').text()).toContain('Groceries')
    expect(byId('rr-kept-note').text()).toContain('stays')
    expect(byId('rr-kept-note').text()).toContain('transaction')
    routes['POST /api/budget/email/apply'] = [okReply]
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body).toEqual({ items: [{ matchId: 1, expectedUpdatedAt: '2026-11-11T00:00:01Z', categoryId: null }] })
  })

  it('the picker is the shared searchable select: Keep is listed, typing filters, one pick is applied', async () => {
    await mountList([receipt(1, [bankHome()])])
    await combo().trigger('click')
    expect(optionTexts()).toEqual(['Keep current category', 'Groceries', 'Home'])
    await combo().setValue('hom')
    expect(optionTexts()).toEqual(['Home'])
    await wrapper!.findAll('[role="option"]')[0].trigger('click')
    expect((combo().element as HTMLInputElement).value).toBe('Home')
    routes['POST /api/budget/email/apply'] = [okReply]
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body.items[0].categoryId).toBe('home')
  })

  it('choosing Keep on an unprotected row sends null (no change)', async () => {
    await mountList([receipt(1, [bankHome()])])
    await pick('Keep current category')
    routes['POST /api/budget/email/apply'] = [okReply]
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body.items[0].categoryId).toBeNull()
  })

  it('Apply on a protected row links the receipt with categoryId null and the category is reported kept', async () => {
    await mountList([receipt(1, [bankHome({ categoryProtectedBy: 'manual' })])])
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [{ matchId: 1, txnId: 't1', categorySet: false, categoryKept: 'manual', updatedAt: 'x' }], rejected: [], skipped: [] } }]
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body.items[0].categoryId).toBeNull()
    expect(byId('rr-results').text()).toContain('your category was kept')
  })

  it('a protected row with no suggestion still has no picker and the note', async () => {
    await mountList([receipt(1, [match(1, { categoryProtectedBy: 'manual', proposedCategoryId: null })])])
    expect(wrapper!.find('input[role="combobox"]').exists()).toBe(false)
    expect(all('rr-cat-suggested')).toHaveLength(0)
    expect(all('rr-kept-note')).toHaveLength(1)
  })
})

describe('Suggested rows: a split purchase', () => {
  it('sends the pick on every charge of the split (Keep as null)', async () => {
    const split = receipt(1, [match(1, { groupKey: 'g', proposedCategoryId: 'groceries' }), match(2, { groupKey: 'g', proposedCategoryId: 'home' })])
    await mountList([split])
    routes['POST /api/budget/email/apply'] = [{ body: { applied: [], rejected: [], skipped: [] } }, { body: { applied: [], rejected: [], skipped: [] } }]
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(applyCalls()[0].body.items.map((i: any) => i.categoryId)).toEqual(['groceries', 'groceries'])
    await wrapper!.get('input[role="combobox"]').trigger('click')
    await wrapper!.findAll('[role="option"]').find((o) => o.text() === 'Keep current category')!.trigger('click')
    await byId('rr-apply').trigger('click')
    await flushPromises()
    expect(applyCalls()[1].body.items.map((i: any) => i.categoryId)).toEqual([null, null])
  })
})

describe('Receipts tab strip fit', () => {
  // happy-dom has no layout, so the measurements and the observer are stood in for.
  const observers: (() => void)[] = []
  const fire = () => observers.forEach((cb) => cb())
  let seg = { scroll: 0, client: 0 }
  let bar = 0
  // The width getters may sit on Element or HTMLElement in happy-dom; stand in on both so the nearer one cannot shadow the stub.
  const protos = [Element.prototype, HTMLElement.prototype]
  const saved = protos.map((p) => ({ scroll: Object.getOwnPropertyDescriptor(p, 'scrollWidth'), client: Object.getOwnPropertyDescriptor(p, 'clientWidth') }))
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
    for (const p of protos) {
      Object.defineProperty(p, 'scrollWidth', { configurable: true, get() { return (this as HTMLElement).classList.contains('rr-tabs') ? seg.scroll : 0 } })
      Object.defineProperty(p, 'clientWidth', { configurable: true, get() { const c = (this as HTMLElement).classList; return c.contains('rr-tabs') ? seg.client : c.contains('rr-bar') ? bar : 0 } })
    }
  })
  afterEach(() => {
    protos.forEach((p, i) => {
      for (const [name, d] of [['scrollWidth', saved[i].scroll], ['clientWidth', saved[i].client]] as const) {
        if (d) Object.defineProperty(p, name, d)
        else delete (p as any)[name]
      }
    })
  })

  it('folds the tabs into the shared dropdown when the buttons overflow, and unfolds when there is room', async () => {
    observers.length = 0
    seg = { scroll: 280, client: 200 }
    bar = 244
    await mountList([])
    expect(wrapper!.find('select.seg-select').exists()).toBe(false)
    fire()
    await flushPromises()
    const sel = wrapper!.get('select.seg-select')
    expect(sel.findAll('option').map((o) => o.text())).toEqual(['Suggested', 'Unmatched', 'Applied', 'My photos'])
    bar = 300 // 300 - 44 = 256 < 280: still folded
    fire()
    await flushPromises()
    expect(wrapper!.find('select.seg-select').exists()).toBe(true)
    bar = 330 // 330 - 44 = 286 >= 280: room again
    fire()
    await flushPromises()
    expect(wrapper!.find('select.seg-select').exists()).toBe(false)
    expect(all('rr-tab-photos')).toHaveLength(1)
  })

  it('stays as buttons when they fit', async () => {
    observers.length = 0
    seg = { scroll: 280, client: 280 }
    bar = 400
    await mountList([])
    fire()
    await flushPromises()
    expect(wrapper!.find('select.seg-select').exists()).toBe(false)
  })
})

describe('Suggested rows on a phone', () => {
  const widthBefore = window.innerWidth
  afterEach(() => {
    window.innerWidth = widthBefore
  })
  const photoMatch = () => receipt(1, [match(1)], { source: 'upload', mine: true, hasImage: true, imageUrl: '/api/budget/uploads/r1/image', gmailMsgId: undefined })

  it.each([390, 320])('at %i the rows are cards, with the bank row and categories in the card', async (w) => {
    window.innerWidth = w
    await mountList([receipt(1)])
    expect(wrapper!.find('.et-cards').exists()).toBe(true)
    expect(wrapper!.find('table').exists()).toBe(false)
    const card = wrapper!.get('.et-card')
    expect(card.find('[data-testid="rr-bank"]').exists()).toBe(true)
    expect(card.find('[data-testid="rr-cats"]').exists()).toBe(true)
    expect(card.find('input[role="combobox"]').exists()).toBe(true)
  })

  it('the actions are two groups so no button wraps alone: Apply / Reject, then View photo / Dismiss / Delete', async () => {
    window.innerWidth = 390
    await mountList([photoMatch()])
    const main = byId('rr-act-main')
    const more = byId('rr-act-more')
    expect(main.findAll('button').map((b) => b.text())).toEqual(['Apply', 'Reject'])
    expect(more.findAll('button').map((b) => b.text())).toEqual(['View photo', 'Dismiss', 'Delete'])
  })
})

describe('My photos tab and delete', () => {
  const photo = (over: Record<string, unknown> = {}) => receipt(1, [], { source: 'upload', mine: true, status: 'skipped', hasImage: true, imageUrl: '/api/budget/uploads/r1/image', gmailMsgId: undefined, ...over })
  it('lists a skipped photo, offers View photo, and asks before deleting', async () => {
    await mountList([], null)
    routes['GET /api/budget/email/receipts?status=photos'] = [{ body: { receipts: [photo()], nextCursor: null } }]
    await byId('rr-tab-photos').trigger('click')
    await flushPromises()
    expect(byId('rr-state').text()).toContain('Not a receipt')
    expect(byId('rr-view-photo').exists()).toBe(true)
    routes['DELETE /api/budget/uploads/r1'] = [{ body: {} }]
    await byId('rr-delete').trigger('click')
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(false)
    ;(document.querySelector('[data-testid="rr-delete-confirm"]') as HTMLElement).click()
    await flushPromises()
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(true)
    expect(all('rr-delete')).toHaveLength(0)
  })
  it('View photo opens the shared lightbox with that one photo (no stepper), and Close returns focus to the button', async () => {
    await mountList([], null)
    routes['GET /api/budget/email/receipts?status=photos'] = [{ body: { receipts: [photo()], nextCursor: null } }]
    await byId('rr-tab-photos').trigger('click')
    await flushPromises()
    const btn = byId('rr-view-photo').element as HTMLElement
    btn.focus()
    await byId('rr-view-photo').trigger('click')
    await flushPromises()
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
    expect(q('lightbox-title')!.textContent).toBe('Store 1 · $42.50')
    expect((q('receipt-photo-img') as HTMLImageElement).getAttribute('src')).toBe('/api/budget/uploads/r1/image')
    expect(q('lightbox-next')).toBeNull()
    q('lightbox-close')!.click()
    await flushPromises()
    expect(q('lightbox-title')).toBeNull()
    expect(document.activeElement).toBe(btn)
  })
  it('a photo the viewer may not see has no View photo button', async () => {
    await mountList([], null)
    routes['GET /api/budget/email/receipts?status=photos'] = [{ body: { receipts: [photo({ imageUrl: undefined })], nextCursor: null } }]
    await byId('rr-tab-photos').trigger('click')
    await flushPromises()
    expect(byId('rr-view-photo').exists()).toBe(false)
  })
})
