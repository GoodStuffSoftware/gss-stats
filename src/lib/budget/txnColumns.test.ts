// Which Transactions columns show, and in what order: defaults, reorder, hide, reset, and old or unknown saved values; how the prefs
// ride in the toolbar block (client and the server's strict read); how the table's columns follow them. Made-up data only.
import { describe, expect, it } from 'vitest'
import {
  TXN_COLUMN_IDS, arrangeColumns, canHide, defaultColumnPrefs, isDefaultColumns, moveColumn, moveColumnBefore, normalizeColumns, parseColumnsStrict, sameColumns, withShownOrder,
  setColumnShown, visibleColumnIds,
} from './txnColumns'
import { budgetColumns } from './tableModel'
import { defaultTxnViewPrefs, filtersActive, anythingActive, parseTxnViewPrefs } from './txnView'
import type { Account, Category } from './types'

const DEFAULT_ORDER = ['postedDate', 'merchant', 'note', 'receipts', 'account', 'category', 'amountCents', 'included']
const CATS: Category[] = [{ id: 'groceries', label: 'Groceries', color: null, sort: 10, parentId: null, taxLine: null }]
const ACCOUNTS: Account[] = [{ id: 'a1', label: 'Checking A', kind: 'checking', personId: null, last4: '0001', isDebt: false, inSpending: true, creditLimitCents: null, aprBp: null, purpose: 'personal' }]

describe('defaults', () => {
  it('the default order is Date, Merchant, Note, Receipts, Account, Category, Amount, Included, nothing hidden', () => {
    expect(TXN_COLUMN_IDS).toEqual(DEFAULT_ORDER)
    expect(defaultColumnPrefs()).toEqual({ order: DEFAULT_ORDER, hidden: [] })
    expect(isDefaultColumns(defaultColumnPrefs())).toBe(true)
    expect(visibleColumnIds(defaultColumnPrefs())).toEqual(DEFAULT_ORDER)
  })
  it('receipts sits right after the note', () => {
    expect(DEFAULT_ORDER.indexOf('receipts')).toBe(DEFAULT_ORDER.indexOf('note') + 1)
  })
  it('each call returns a fresh value (no shared array to mutate)', () => {
    const a = defaultColumnPrefs()
    a.order.reverse()
    expect(defaultColumnPrefs().order).toEqual(DEFAULT_ORDER)
  })
})

describe('reorder', () => {
  it('moves one step up or down, and not past either end', () => {
    const c = defaultColumnPrefs()
    expect(moveColumn(c, 'receipts', -1).order.slice(0, 5)).toEqual(['postedDate', 'merchant', 'receipts', 'note', 'account'])
    expect(moveColumn(c, 'merchant', 1).order.slice(0, 3)).toEqual(['postedDate', 'note', 'merchant'])
    expect(moveColumn(c, 'postedDate', -1)).toBe(c)
    expect(moveColumn(c, 'included', 1)).toBe(c)
    expect(moveColumn(c, 'nope', 1)).toBe(c)
  })
  it('a move does not touch what is hidden, and a hidden column keeps its place', () => {
    const c = setColumnShown(defaultColumnPrefs(), 'note', false)
    const m = moveColumn(c, 'note', 1)
    expect(m.hidden).toEqual(['note'])
    expect(m.order.indexOf('note')).toBe(3)
    expect(isDefaultColumns(m)).toBe(false)
  })
  it('a drop puts the column just before another, or at the end', () => {
    const c = defaultColumnPrefs()
    expect(moveColumnBefore(c, 'amountCents', 'merchant').order).toEqual(['postedDate', 'amountCents', 'merchant', 'note', 'receipts', 'account', 'category', 'included'])
    expect(moveColumnBefore(c, 'postedDate', null).order.at(-1)).toBe('postedDate')
    expect(moveColumnBefore(c, 'note', 'receipts')).toBe(c) // already just before it: no change, same value
    expect(moveColumnBefore(c, 'note', 'note')).toBe(c)
    expect(moveColumnBefore(c, 'note', 'nope')).toBe(c)
  })
})

describe('a drag starts from the order as drawn', () => {
  // The phone Table view draws Amount right after Merchant while the saved order is the default.
  const phoneShown = ['postedDate', 'merchant', 'amountCents', 'note', 'receipts', 'account', 'category', 'included']
  it('a drawn order equal to the saved one changes nothing (the same value)', () => {
    const c = defaultColumnPrefs()
    expect(withShownOrder(c, c.order)).toBe(c)
  })
  it('takes the drawn order, so Amount stays second when another column is then dragged', () => {
    const base = withShownOrder(defaultColumnPrefs(), phoneShown)
    expect(base.order).toEqual(phoneShown)
    const moved = moveColumnBefore(base, 'receipts', 'note')
    expect(moved.order).toEqual(['postedDate', 'merchant', 'amountCents', 'receipts', 'note', 'account', 'category', 'included'])
  })
  it('hidden columns stay after the column that preceded them', () => {
    const c = setColumnShown(defaultColumnPrefs(), 'account', false)
    const shown = phoneShown.filter((id) => id !== 'account')
    const base = withShownOrder(c, shown)
    expect(base.hidden).toEqual(['account'])
    expect(base.order.indexOf('account')).toBe(base.order.indexOf('receipts') + 1)
    expect(visibleColumnIds(base)).toEqual(shown)
  })
  it('sameColumns compares order and hidden', () => {
    const a = defaultColumnPrefs()
    expect(sameColumns(a, defaultColumnPrefs())).toBe(true)
    expect(sameColumns(a, moveColumn(a, 'note', 1))).toBe(false)
    expect(sameColumns(a, setColumnShown(a, 'note', false))).toBe(false)
  })
})

describe('hide and show', () => {
  it('hides and shows a column', () => {
    const hidden = setColumnShown(defaultColumnPrefs(), 'receipts', false)
    expect(hidden.hidden).toEqual(['receipts'])
    expect(visibleColumnIds(hidden)).not.toContain('receipts')
    const back = setColumnShown(hidden, 'receipts', true)
    expect(back.hidden).toEqual([])
    expect(isDefaultColumns(back)).toBe(true)
  })
  it('at least one column stays visible: the last one cannot be hidden', () => {
    let c = defaultColumnPrefs()
    for (const id of DEFAULT_ORDER.slice(1)) c = setColumnShown(c, id, false)
    expect(visibleColumnIds(c)).toEqual(['postedDate'])
    expect(canHide(c, 'postedDate')).toBe(false)
    expect(setColumnShown(c, 'postedDate', false)).toBe(c)
    expect(canHide(defaultColumnPrefs(), 'postedDate')).toBe(true)
  })
  it('hiding twice or showing a shown column changes nothing', () => {
    const c = setColumnShown(defaultColumnPrefs(), 'note', false)
    expect(setColumnShown(c, 'note', false)).toBe(c)
    expect(setColumnShown(defaultColumnPrefs(), 'note', true).hidden).toEqual([])
  })
})

describe('reset', () => {
  it('reset to default is the default value, whatever was changed', () => {
    let c = moveColumn(setColumnShown(defaultColumnPrefs(), 'account', false), 'amountCents', -1)
    expect(isDefaultColumns(c)).toBe(false)
    c = defaultColumnPrefs()
    expect(isDefaultColumns(c)).toBe(true)
  })
})

describe('old, partial and unknown saved values', () => {
  it('nothing, junk and non-objects give the default', () => {
    for (const raw of [undefined, null, 5, 'x', [], [1, 2], {}, { order: 'a', hidden: 3 }]) expect(normalizeColumns(raw)).toEqual(defaultColumnPrefs())
  })
  it('unknown ids and repeats are dropped; a bad entry does not spoil the rest', () => {
    const c = normalizeColumns({ order: ['category', 'bogus', 7, 'category', 'postedDate', null], hidden: ['bogus', 'note', 'note', 3] })
    // The saved ones keep their order; each missing column goes after the one that precedes it by default.
    expect(c.order).toEqual(['category', 'amountCents', 'included', 'postedDate', 'merchant', 'note', 'receipts', 'account'])
    expect(c.order).not.toContain('bogus')
    expect([...c.order].sort()).toEqual([...DEFAULT_ORDER].sort())
    expect(c.hidden).toEqual(['note'])
  })
  it('a column the saved order lacks (added since) is put back at its default position', () => {
    // An order saved before Receipts existed: it returns right after Note.
    const old = normalizeColumns({ order: ['postedDate', 'merchant', 'note', 'account', 'category', 'amountCents', 'included'], hidden: [] })
    expect(old.order).toEqual(DEFAULT_ORDER)
    // The person's own order is kept, and the missing column follows its default predecessor wherever that went.
    const own = normalizeColumns({ order: ['amountCents', 'note', 'postedDate', 'merchant', 'account', 'category', 'included'], hidden: [] })
    expect(own.order).toEqual(['amountCents', 'note', 'receipts', 'postedDate', 'merchant', 'account', 'category', 'included'])
    // Nothing before it is there: first.
    expect(normalizeColumns({ order: ['merchant'] }).order[0]).toBe('postedDate')
  })
  it('a value that would hide everything shows the first column', () => {
    const c = normalizeColumns({ order: DEFAULT_ORDER, hidden: DEFAULT_ORDER })
    expect(visibleColumnIds(c)).toEqual(['postedDate'])
  })
  it('the longest lists are cut, not trusted', () => {
    const many = Array.from({ length: 500 }, () => 'note')
    expect(normalizeColumns({ order: many }).order).toHaveLength(8)
  })
})

describe('the strict read (server)', () => {
  it('accepts the shape and drops ids it does not know', () => {
    expect(parseColumnsStrict({ order: DEFAULT_ORDER, hidden: ['note'] })).toEqual({ order: DEFAULT_ORDER, hidden: ['note'] })
    const future = parseColumnsStrict({ order: [...DEFAULT_ORDER, 'newcol'], hidden: ['newcol'] })
    expect(future).toEqual(defaultColumnPrefs())
  })
  it('refuses a wrong shape', () => {
    for (const raw of [null, 3, 'x', [], { order: DEFAULT_ORDER }, { hidden: [] }, { order: DEFAULT_ORDER, hidden: [], extra: 1 }, { order: 'a', hidden: [] }, { order: [1], hidden: [] },
      { order: ['has space'], hidden: [] }, { order: Array.from({ length: 25 }, () => 'note'), hidden: [] }, { order: ['x'.repeat(40)], hidden: [] }]) {
      expect(parseColumnsStrict(raw), JSON.stringify(raw)).toBeNull()
    }
  })
})

describe('inside the toolbar prefs', () => {
  it('the default prefs carry the default columns', () => {
    expect(defaultTxnViewPrefs().columns).toEqual(defaultColumnPrefs())
  })
  it('columns are not a filter and not a sort: they never make the toolbar look active', () => {
    const p = { ...defaultTxnViewPrefs(), columns: setColumnShown(defaultColumnPrefs(), 'note', false) }
    expect(filtersActive(p)).toBe(false)
    expect(anythingActive(p)).toBe(false)
  })
  it('an old saved blob without columns reads as the default, strictly or not', () => {
    const { columns: _c, ...old } = defaultTxnViewPrefs()
    expect(parseTxnViewPrefs(old)?.columns).toEqual(defaultColumnPrefs())
    expect(parseTxnViewPrefs(old, true)?.columns).toEqual(defaultColumnPrefs())
  })
  it('a saved blob with odd columns loads sanely (lenient) and a malformed one is refused (strict)', () => {
    const odd = { ...defaultTxnViewPrefs(), columns: { order: ['bogus', 'category'], hidden: ['bogus'] } }
    const lenient = parseTxnViewPrefs(odd)!
    expect(lenient.columns.order).toEqual(DEFAULT_ORDER)
    expect(lenient.columns.order).not.toContain('bogus')
    expect(parseTxnViewPrefs({ ...defaultTxnViewPrefs(), columns: 'nope' })?.columns).toEqual(defaultColumnPrefs())
    expect(parseTxnViewPrefs({ ...defaultTxnViewPrefs(), columns: 'nope' }, true)).toBeNull()
    expect(parseTxnViewPrefs({ ...defaultTxnViewPrefs(), columns: { order: [3], hidden: [] } }, true)).toBeNull()
  })
  it('a changed order round-trips through JSON', () => {
    const p = { ...defaultTxnViewPrefs(), columns: moveColumn(setColumnShown(defaultColumnPrefs(), 'account', false), 'receipts', -1) }
    expect(parseTxnViewPrefs(JSON.parse(JSON.stringify(p)), true)).toEqual(p)
  })
})

describe('the table follows the prefs', () => {
  const keys = (o?: Parameters<typeof budgetColumns>[2]) => budgetColumns(CATS, ACCOUNTS, o).map((c) => c.key)
  it('default: every column in the default order', () => {
    expect(keys()).toEqual(DEFAULT_ORDER)
    expect(keys({ columns: defaultColumnPrefs() })).toEqual(DEFAULT_ORDER)
  })
  it('hidden columns are left out and the order is the saved one', () => {
    const c = moveColumn(setColumnShown(defaultColumnPrefs(), 'account', false), 'receipts', -1)
    expect(keys({ columns: c })).toEqual(['postedDate', 'merchant', 'receipts', 'note', 'category', 'amountCents', 'included'])
  })
  it('the Receipts column is a plain read-only column on the card\'s second line', () => {
    const r = budgetColumns(CATS, ACCOUNTS).find((c) => c.key === 'receipts')!
    expect(r.label).toBe('Receipts')
    expect(r.editor).toBeNull()
    expect(r.cardLine).toBe(2)
  })
  it('phone Table: the default order still puts Amount after Merchant; hidden columns are respected; an order of the person\'s own is kept as it is', () => {
    expect(keys({ phoneTable: true }).slice(0, 3)).toEqual(['postedDate', 'merchant', 'amountCents'])
    const hide = setColumnShown(defaultColumnPrefs(), 'postedDate', false)
    expect(keys({ phoneTable: true, columns: hide }).slice(0, 2)).toEqual(['merchant', 'amountCents'])
    const noMerchant = setColumnShown(defaultColumnPrefs(), 'merchant', false)
    expect(keys({ phoneTable: true, columns: noMerchant }).slice(0, 2)).toEqual(['postedDate', 'amountCents'])
    const own = moveColumn(defaultColumnPrefs(), 'receipts', -1) // an order of their own
    expect(keys({ phoneTable: true, columns: own })).toEqual(['postedDate', 'merchant', 'receipts', 'note', 'account', 'category', 'amountCents', 'included'])
    expect(keys({ phoneTable: true, columns: setColumnShown(own, 'account', false) })).not.toContain('account')
  })
  it('arrangeColumns keeps a column the prefs do not know at the end, shown', () => {
    const out = arrangeColumns([{ key: 'a' }, { key: 'note' }, { key: 'postedDate' }], defaultColumnPrefs())
    expect(out.map((c) => c.key)).toEqual(['postedDate', 'note', 'a'])
  })
})
