// Which Transactions columns show, and in what order: the "Columns" control in the toolbar edits this, and it is remembered per
// login inside the toolbar prefs block (`TxnViewPrefs.columns`, lib/budget/txnView.ts; server: functions/api/budget/prefs.ts).
// Pure logic, no Vue. A column is named by the same key the table uses for it (`EditableColumn.key`, lib/budget/tableModel.ts),
// so the saved ids are those keys and the widths the table remembers per key stay with their columns.
//
// Rules, in one place:
//   - the default order is `TXN_COLUMNS` (Date, Merchant, Note, Receipts, Account, Category, Amount, Included), nothing hidden;
//   - at least one column is always visible: the last visible one cannot be hidden;
//   - a saved value that is old, partial or wrong loads sanely (`normalizeColumns`): ids this version does not know are dropped,
//     repeats are dropped, a column the value does not mention (a column added since it was saved) is put back at its default
//     position, and a value that would show nothing shows the first column.

export interface TxnColumnDef {
  id: string
  label: string
}

/** Every column, in the default order. The id is the table's column key. */
export const TXN_COLUMNS: readonly TxnColumnDef[] = [
  { id: 'postedDate', label: 'Date' },
  { id: 'merchant', label: 'Merchant' },
  { id: 'note', label: 'Note' },
  { id: 'receipts', label: 'Receipts' },
  { id: 'account', label: 'Account' },
  { id: 'category', label: 'Category' },
  { id: 'amountCents', label: 'Amount' },
  { id: 'included', label: 'Included' },
]
export const TXN_COLUMN_IDS: readonly string[] = TXN_COLUMNS.map((c) => c.id)
export const txnColumnLabel = (id: string): string => TXN_COLUMNS.find((c) => c.id === id)?.label ?? id

export interface TxnColumnPrefs {
  /** Every column id, once each, in the order shown. */
  order: string[]
  /** Ids that are hidden (a subset of `order`, never all of it). */
  hidden: string[]
}

export function defaultColumnPrefs(): TxnColumnPrefs {
  return { order: [...TXN_COLUMN_IDS], hidden: [] }
}

export function isDefaultColumns(c: TxnColumnPrefs): boolean {
  return c.hidden.length === 0 && c.order.length === TXN_COLUMN_IDS.length && c.order.every((id, i) => id === TXN_COLUMN_IDS[i])
}

const known = new Set(TXN_COLUMN_IDS)

/** The longest id list a saved value may carry (twice the columns there are, so a future column does not break an older server). */
export const COLUMN_LIST_MAX = 24
const ID_RE = /^[A-Za-z][A-Za-z0-9]{0,23}$/

/** Any saved value as a complete, valid `TxnColumnPrefs` (see the rules above). Never throws; not an object gives the default. */
export function normalizeColumns(raw: unknown): TxnColumnPrefs {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const list = (v: unknown): string[] => {
    const out: string[] = []
    if (Array.isArray(v)) for (const id of v.slice(0, COLUMN_LIST_MAX)) if (typeof id === 'string' && known.has(id) && !out.includes(id)) out.push(id)
    return out
  }
  const order = list(o.order)
  // A column the saved order lacks goes after the column that precedes it by default (or first, when nothing before it is there).
  TXN_COLUMN_IDS.forEach((id, i) => {
    if (order.includes(id)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const p = order.indexOf(TXN_COLUMN_IDS[j])
      if (p >= 0) {
        at = p + 1
        break
      }
    }
    order.splice(at, 0, id)
  })
  let hidden = list(o.hidden)
  if (hidden.length >= order.length) hidden = hidden.filter((id) => id !== order[0])
  return { order, hidden }
}

/**
 * The strict read the server uses: the shape must be exactly right (an object with only `order` and `hidden`, each a list of short
 * id-like strings within COLUMN_LIST_MAX); ids this version does not know are then dropped like any saved value, so a newer client's
 * column does not make an older server refuse the whole block. Wrong shape = null.
 */
export function parseColumnsStrict(raw: unknown): TxnColumnPrefs | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (Object.keys(o).some((k) => k !== 'order' && k !== 'hidden')) return null
  for (const k of ['order', 'hidden']) {
    const v = o[k]
    if (!Array.isArray(v) || v.length > COLUMN_LIST_MAX || v.some((id) => typeof id !== 'string' || !ID_RE.test(id))) return null
  }
  return normalizeColumns(o)
}

/** The ids shown, in order. */
export function visibleColumnIds(c: TxnColumnPrefs): string[] {
  const hidden = new Set(c.hidden)
  return c.order.filter((id) => !hidden.has(id))
}

export function isHidden(c: TxnColumnPrefs, id: string): boolean {
  return c.hidden.includes(id)
}

/** Show or hide one column. The last visible column cannot be hidden (the value comes back unchanged). */
export function setColumnShown(c: TxnColumnPrefs, id: string, shown: boolean): TxnColumnPrefs {
  if (!c.order.includes(id)) return c
  if (shown) return c.hidden.includes(id) ? { order: c.order, hidden: c.hidden.filter((h) => h !== id) } : c
  if (c.hidden.includes(id) || visibleColumnIds(c).length <= 1) return c
  return { order: c.order, hidden: [...c.hidden, id] }
}

/** Whether this column may be hidden now (it is the only one visible when not). */
export function canHide(c: TxnColumnPrefs, id: string): boolean {
  return !c.hidden.includes(id) && visibleColumnIds(c).length > 1
}

/** One step up (-1) or down (+1) among ALL columns (a hidden one keeps its place, so showing it again puts it back where it was). */
export function moveColumn(c: TxnColumnPrefs, id: string, dir: -1 | 1): TxnColumnPrefs {
  const i = c.order.indexOf(id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= c.order.length) return c
  const order = [...c.order]
  ;[order[i], order[j]] = [order[j], order[i]]
  return { order, hidden: c.hidden }
}

/**
 * Drag-to-reorder on the header: `id` goes to where `before` is (so it lands just before that column), or to the end when `before`
 * is null. Both are ids of columns that are SHOWN; the hidden ones keep their relative places among the rest.
 */
export function moveColumnBefore(c: TxnColumnPrefs, id: string, before: string | null): TxnColumnPrefs {
  if (!c.order.includes(id) || id === before || (before !== null && !c.order.includes(before))) return c
  const rest = c.order.filter((x) => x !== id)
  const at = before === null ? rest.length : rest.indexOf(before)
  rest.splice(at, 0, id)
  return rest.every((x, i) => x === c.order[i]) ? c : { order: rest, hidden: c.hidden }
}

/**
 * The prefs with the order the table actually SHOWS: the phone Table view puts Amount right after Merchant while the saved order is the
 * default, so a drag there must start from that picture (or Amount would jump back as soon as another column is moved). `shown` is the
 * visible column keys as drawn; hidden columns keep their place after the column that precedes them in the saved order.
 */
export function withShownOrder(c: TxnColumnPrefs, shown: readonly string[]): TxnColumnPrefs {
  const vis = shown.filter((id) => c.order.includes(id) && !c.hidden.includes(id))
  const same = vis.length === visibleColumnIds(c).length && vis.every((id, i) => id === visibleColumnIds(c)[i])
  if (same) return c
  const order = [...vis]
  c.order.forEach((id, i) => {
    if (vis.includes(id)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const p = order.indexOf(c.order[j])
      if (p >= 0) {
        at = p + 1
        break
      }
    }
    order.splice(at, 0, id)
  })
  return { order, hidden: c.hidden }
}

export function sameColumns(a: TxnColumnPrefs, b: TxnColumnPrefs): boolean {
  return a.order.length === b.order.length && a.order.every((id, i) => id === b.order[i]) && a.hidden.length === b.hidden.length && a.hidden.every((id, i) => id === b.hidden[i])
}

/** Table columns (any list that has a `key`) in the saved order, hidden ones left out. A key the prefs do not know stays at the end, shown. */
export function arrangeColumns<T extends { key: string }>(cols: readonly T[], c: TxnColumnPrefs): T[] {
  const byKey = new Map(cols.map((x) => [x.key, x]))
  const hidden = new Set(c.hidden)
  const out: T[] = []
  for (const id of c.order) {
    const col = byKey.get(id)
    if (col && !hidden.has(id)) out.push(col)
    byKey.delete(id)
  }
  for (const col of byKey.values()) out.push(col)
  return out
}
