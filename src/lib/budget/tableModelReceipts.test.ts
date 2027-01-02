// The Transactions table model's receipts: one batched lookup per page, suggested matches beside applied ones, and accepting or
// dismissing a suggestion (the same apply call as the Receipts page). Fake calls, made-up data only.
import { describe, expect, it, vi } from 'vitest'
import { createTxnTable, formatDate, type TableDeps } from './tableModel'
import type { ApplyResponse, ReceiptData, ReceiptLink, ReceiptSuggestion } from './receiptsClient'
import type { BudgetEditedEvent, Category, Txn, TxnQuery } from './types'
import { receiptHeadline, receiptItemsLine, singleReceiptView } from './receiptView'

const CATS: Category[] = [
  { id: 'groceries', label: 'Groceries', color: null, sort: 10, parentId: null, taxLine: null },
  { id: 'fuel', label: 'Fuel', color: null, sort: 20, parentId: null, taxLine: null },
]
const Q: TxnQuery = { from: '2026-10-01', to: '2026-10-31', person: 'all', scope: 'spending' }
const T1 = 'a'.repeat(32)
const T2 = 'b'.repeat(32)
const T3 = 'c'.repeat(32)

const txn = (id: string, over: Partial<Txn> = {}): Txn => ({
  id, accountId: 'a1', postedDate: '2026-10-05', txnDate: null, amountCents: -1234, description: 'CHAIN X 0001', merchantKey: 'chain-x',
  merchantName: 'Chain X', storeNo: null, kind: 'spend', kindSource: 'auto', categoryId: null, categorySource: 'auto', ruleId: null,
  confidence: 50, needsReview: true, reviewReason: null, pairId: null, debtAccountId: null, principalCents: null, interestCents: null,
  note: null, updatedAt: '2026-10-06T00:00:00Z', updatedBy: 'user@example.com', ...over,
})
const link = (merchant = 'Corner Shop', over: Partial<ReceiptLink> = {}): ReceiptLink => ({
  merchant, date: '2026-10-04', totalCents: 1234, taxCents: 100, currency: 'USD', orderRef: null, cardLast4: null, source: 'email',
  items: [{ description: 'Milk', quantity: 1, amountCents: 300, categoryId: 'groceries', category: 'Groceries' }], ...over,
})
const sug = (matchId: number, over: Partial<ReceiptSuggestion> = {}): ReceiptSuggestion => ({
  matchId, rule: 'exact', score: 95, proposedCategoryId: 'groceries', proposedCategory: 'Groceries', link: link(), ...over,
})

function setup(rows: Txn[], data: ReceiptData, apply?: TableDeps['applyReceipts']) {
  const fetchReceipts = vi.fn(async (_ids: string[]) => data)
  const deps: TableDeps = {
    fetchPage: vi.fn(async () => ({ rows, nextCursor: null })),
    patch: vi.fn(),
    createRule: vi.fn(),
    fetchReceipts,
    ...(apply ? { applyReceipts: apply } : {}),
  } as unknown as TableDeps
  const edited: BudgetEditedEvent[] = []
  const model = createTxnTable(deps, () => CATS, (e) => edited.push(e))
  return { model, fetchReceipts, edited }
}
const applied = (matchId: number, txnId: string, over: Partial<ApplyResponse['applied'][number]> = {}): ApplyResponse => ({
  applied: [{ matchId, txnId, categorySet: true, categoryKept: null, updatedAt: '2026-10-08T00:00:00Z', ...over }],
  rejected: [],
  skipped: [],
})

describe('one batched lookup for the page', () => {
  it('asks once for all the loaded rows (no per-row requests) and keeps applied and suggested apart', async () => {
    const { model, fetchReceipts } = setup([txn(T1), txn(T2), txn(T3)], { links: { [T1]: link('Applied Shop') }, suggestions: { [T2]: [sug(7), sug(8, { score: 60, rule: 'near' })] } })
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T2)).toHaveLength(2))
    expect(fetchReceipts).toHaveBeenCalledTimes(1)
    expect(fetchReceipts.mock.calls[0][0]).toEqual([T1, T2, T3])
    expect(model.receiptOf(T1)?.merchant).toBe('Applied Shop')
    expect(model.suggestionsOf(T1)).toEqual([])
    expect(model.receiptOf(T2)).toBeNull()
    expect(model.suggestionsOf(T2).map((s) => s.matchId)).toEqual([7, 8])
    expect(model.receiptOf(T3)).toBeNull()
    expect(model.suggestionsOf(T3)).toEqual([])
  })
  it('a row with an applied receipt shows no suggestions even if the answer carried some', async () => {
    const { model } = setup([txn(T1)], { links: { [T1]: link() }, suggestions: { [T1]: [sug(1)] } })
    await model.load(Q)
    await vi.waitFor(() => expect(model.receiptOf(T1)).not.toBeNull())
    expect(model.suggestionsOf(T1)).toEqual([])
  })
  it('malformed suggestion entries are ignored; a failed lookup leaves the table as it was', async () => {
    const { model } = setup([txn(T1), txn(T2)], { links: {}, suggestions: { [T1]: [{ nope: 1 } as never, null as never], [T2]: 'x' as never } })
    await model.load(Q)
    await vi.waitFor(() => expect(model.rows.value).toHaveLength(2))
    expect(model.suggestionsOf(T1)).toEqual([])
    expect(model.suggestionsOf(T2)).toEqual([])
    const bad = setup([txn(T1)], { links: {}, suggestions: {} })
    bad.fetchReceipts.mockRejectedValueOnce(new Error('down'))
    await bad.model.load(Q)
    await Promise.resolve()
    expect(bad.model.rows.value).toHaveLength(1)
    expect(bad.model.suggestionsOf(T1)).toEqual([])
  })
})

describe('accept a suggestion', () => {
  it('links the receipt with the row\'s version, takes the proposed category, and moves the receipt to the applied one', async () => {
    const apply = vi.fn(async (_i: unknown, _r?: number[]) => applied(7, T1))
    const { model, edited } = setup([txn(T1)], { links: {}, suggestions: { [T1]: [sug(7), sug(8, { score: 60 })] } }, apply)
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T1)).toHaveLength(2))
    await model.acceptSuggestion(T1, 7)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith([{ matchId: 7, expectedUpdatedAt: '2026-10-06T00:00:00Z' }], [])
    expect(model.receiptOf(T1)?.merchant).toBe('Corner Shop')
    expect(model.suggestionsOf(T1)).toEqual([])
    expect(model.rows.value[0]).toMatchObject({ categoryId: 'groceries', categorySource: 'manual', needsReview: false, updatedAt: '2026-10-08T00:00:00Z' })
    expect(model.rowState[T1]).toBeUndefined()
    expect(model.status.value).toBe('Receipt linked, and the category was set.')
    expect(edited).toEqual([{ txnId: T1, ruleApplied: false, reapplied: 0 }])
  })
  it('a category a person set is kept: the row keeps its category and says so', async () => {
    const apply = vi.fn(async () => applied(7, T1, { categorySet: false, categoryKept: 'manual' }))
    const { model, edited } = setup([txn(T1, { categoryId: 'fuel', categorySource: 'manual', needsReview: false })], { links: {}, suggestions: { [T1]: [sug(7)] } }, apply)
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T1)).toHaveLength(1))
    await model.acceptSuggestion(T1, 7)
    expect(model.rows.value[0]).toMatchObject({ categoryId: 'fuel', categorySource: 'manual', updatedAt: '2026-10-08T00:00:00Z' })
    expect(model.receiptOf(T1)).not.toBeNull()
    expect(model.status.value).toBe('Receipt linked; your category was kept.')
    expect(edited).toEqual([]) // no category changed, so the pies need no refresh
  })
  it('a skipped match shows the plain reason on the row and leaves the suggestion', async () => {
    const apply = vi.fn(async () => ({ applied: [], rejected: [], skipped: [{ matchId: 7, reason: 'stale' }] }) as ApplyResponse)
    const { model } = setup([txn(T1)], { links: {}, suggestions: { [T1]: [sug(7)] } }, apply)
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T1)).toHaveLength(1))
    await model.acceptSuggestion(T1, 7)
    expect(model.rowState[T1]).toEqual({ error: 'Changed since loaded, refresh and try again.' })
    expect(model.suggestionsOf(T1)).toHaveLength(1)
    expect(model.receiptOf(T1)).toBeNull()
    expect(model.rows.value[0].categoryId).toBeNull()
  })
  it('a match that is gone goes from the row', async () => {
    const apply = vi.fn(async () => ({ applied: [], rejected: [], skipped: [{ matchId: 7, reason: 'not_suggested' }] }) as ApplyResponse)
    const { model } = setup([txn(T1)], { links: {}, suggestions: { [T1]: [sug(7)] } }, apply)
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T1)).toHaveLength(1))
    await model.acceptSuggestion(T1, 7)
    expect(model.suggestionsOf(T1)).toEqual([])
    expect(model.rowState[T1]?.error).toBe('This match is no longer a suggestion.')
  })
  it('a network failure leaves everything as it was, with a message', async () => {
    const apply = vi.fn(async () => {
      throw new Error('offline')
    })
    const { model } = setup([txn(T1)], { links: {}, suggestions: { [T1]: [sug(7)] } }, apply)
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T1)).toHaveLength(1))
    await model.acceptSuggestion(T1, 7)
    expect(model.suggestionsOf(T1)).toHaveLength(1)
    expect(model.receiptOf(T1)).toBeNull()
    expect(model.rowState[T1]?.error).toMatch(/Couldn’t save/)
  })
  it('does nothing without the apply call, for an unknown match, or while the row is saving', async () => {
    const none = setup([txn(T1)], { links: {}, suggestions: { [T1]: [sug(7)] } })
    await none.model.load(Q)
    await vi.waitFor(() => expect(none.model.suggestionsOf(T1)).toHaveLength(1))
    await none.model.acceptSuggestion(T1, 7)
    expect(none.model.suggestionsOf(T1)).toHaveLength(1)
    const apply = vi.fn(async () => applied(7, T1))
    const { model } = setup([txn(T1)], { links: {}, suggestions: { [T1]: [sug(7)] } }, apply)
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T1)).toHaveLength(1))
    await model.acceptSuggestion(T1, 99)
    model.rowState[T1] = { pending: true }
    await model.acceptSuggestion(T1, 7)
    expect(apply).not.toHaveBeenCalled()
  })
})

describe('dismiss a suggestion', () => {
  it('rejects the match (the Receipts page\'s Reject) and drops just that suggestion', async () => {
    const apply = vi.fn(async (_i: unknown, _r?: number[]) => ({ applied: [], rejected: [7], skipped: [] }) as ApplyResponse)
    const { model } = setup([txn(T1)], { links: {}, suggestions: { [T1]: [sug(7), sug(8)] } }, apply)
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T1)).toHaveLength(2))
    await model.dismissSuggestion(T1, 7)
    expect(apply).toHaveBeenCalledWith([], [7])
    expect(model.suggestionsOf(T1).map((s) => s.matchId)).toEqual([8])
    expect(model.receiptOf(T1)).toBeNull()
    expect(model.rows.value[0].categoryId).toBeNull() // dismissing changes nothing on the row
    expect(model.status.value).toBe('Suggestion dismissed.')
  })
  it('a refused dismissal shows the reason and keeps the suggestion', async () => {
    const apply = vi.fn(async () => ({ applied: [], rejected: [], skipped: [{ matchId: 7, reason: 'conflict' }] }) as ApplyResponse)
    const { model } = setup([txn(T1)], { links: {}, suggestions: { [T1]: [sug(7)] } }, apply)
    await model.load(Q)
    await vi.waitFor(() => expect(model.suggestionsOf(T1)).toHaveLength(1))
    await model.dismissSuggestion(T1, 7)
    expect(model.suggestionsOf(T1)).toHaveLength(1)
    expect(model.rowState[T1]?.error).toMatch(/already linked/)
  })
})

describe('a new load starts the receipts over', () => {
  it('suggestions and links of the old query are gone', async () => {
    const { model } = setup([txn(T1)], { links: { [T1]: link() }, suggestions: { [T2]: [sug(1)] } })
    await model.load(Q)
    await vi.waitFor(() => expect(model.receiptOf(T1)).not.toBeNull())
    const p = model.load({ ...Q, person: 'x' })
    expect(model.receiptOf(T1)).toBeNull()
    expect(model.suggestionsOf(T2)).toEqual([])
    await p
  })
})

describe('the receipt cell text (untrusted: cleaned, text only)', () => {
  it('the headline is seller, total and date, and leaves out what is missing', () => {
    expect(receiptHeadline(link('Corner Shop'))).toBe(`Corner Shop · $12.34 · ${formatDate('2026-10-04')}`)
    expect(receiptHeadline(link(null as never, { totalCents: null, date: null }))).toBe('Receipt')
    expect(receiptHeadline(link('Shop', { date: 'not a date' }))).toBe('Shop · $12.34')
  })
  it('control and direction characters are stripped and long names are cut', () => {
    const h = receiptHeadline(link('Evil‮Shop\u0000\n<b>x</b>' + 'y'.repeat(100)))
    expect(h).not.toMatch(/[‮\u0000\n]/)
    expect(h.length).toBeLessThan(120)
    expect(h).toContain('<b>x</b>') // markup stays literal text; the template draws it with interpolation, never as HTML
  })
  it('the items line shows the first two and how many more', () => {
    const items = ['Milk', 'Bread', 'Eggs', 'Jam'].map((description) => ({ description, quantity: 1, amountCents: 100, categoryId: null, category: null }))
    expect(receiptItemsLine(link('S', { items }))).toBe('Milk, Bread +2 more')
    expect(receiptItemsLine(link('S', { items: items.slice(0, 2) }))).toBe('Milk, Bread')
    expect(receiptItemsLine(link('S', { items: [] }))).toBe('')
    expect(receiptItemsLine(link('S', { items: undefined as never }))).toBe('')
  })
  it('a suggested receipt opens the viewer alone', () => {
    const v = singleReceiptView(T1, link('Corner Shop'))
    expect(v.index).toBe(0)
    expect(v.items).toHaveLength(1)
    expect(v.items[0]).toMatchObject({ txnId: T1, label: 'Corner Shop · $12.34' })
  })
})
