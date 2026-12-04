// Geometry and rules for moving a table column by dragging its header (EditableTable's opt-in `reorderable`). Pure functions, no
// DOM: the table measures its headers, asks here where a drop would land, and emits `reorder(key, before)`. The same meaning of
// `before` is used by the parent (lib/budget/txnColumns.ts `moveColumnBefore`): the dragged column goes just before that column, or to
// the end when `before` is null. Hidden columns are not in these lists (the parent keeps them in their places).

/** How long a finger must rest on a header before the column is picked up (ms). Short enough to feel instant, long enough that a
 *  scroll or a tap never lifts a column. */
export const LONG_PRESS_MS = 450
/** A finger that moves this far (px) before the press time is up is scrolling the table, not lifting a column. */
export const PRESS_SLOP = 10
/** A mouse button held on a header lifts the column once the pointer has moved this far (px); a plain click moves less. */
export const MOUSE_SLOP = 4
/** Within this many px of the table's left or right edge a drag scrolls the table sideways. */
export const EDGE_ZONE = 56
/** Fastest edge scroll (px per frame). */
export const EDGE_MAX_SPEED = 16

export interface ColumnBox {
  key: string
  left: number
  right: number
}

/** The column the dragged one would land just before at pointer x (null = at the end): the first column whose middle is right of x. */
export function dropBefore(boxes: readonly ColumnBox[], x: number): string | null {
  for (const b of boxes) if (x < (b.left + b.right) / 2) return b.key
  return null
}

/** Whether dropping `key` before `before` leaves the order as it is (onto itself, or just before the column that follows it). */
export function isNoopDrop(keys: readonly string[], key: string, before: string | null): boolean {
  const i = keys.indexOf(key)
  if (i < 0) return true
  return before === key || before === (keys[i + 1] ?? null)
}

/** The `before` for moving `key` one place left (-1) or right (+1) among `keys`; undefined when it is already at that end. */
export function stepTarget(keys: readonly string[], key: string, dir: -1 | 1): string | null | undefined {
  const i = keys.indexOf(key)
  if (i < 0) return undefined
  if (dir < 0) return i === 0 ? undefined : keys[i - 1]
  return i >= keys.length - 1 ? undefined : (keys[i + 2] ?? null)
}

/** 1-based place `key` takes among `keys` once moved before `before` (for announcements). */
export function landingPlace(keys: readonly string[], key: string, before: string | null): number {
  const rest = keys.filter((k) => k !== key)
  const at = before === null ? rest.length : rest.indexOf(before)
  return (at < 0 ? rest.length : at) + 1
}

/** Sideways scroll per frame for a pointer at x over a scroll box spanning left..right: negative near the left edge, positive near the
 *  right edge (faster the closer to it), 0 elsewhere. A box too narrow to have a middle ground does not scroll. */
export function edgeScrollSpeed(x: number, left: number, right: number, zone = EDGE_ZONE, max = EDGE_MAX_SPEED): number {
  if (right - left < zone * 2) return 0
  if (x < left + zone) return -Math.ceil(max * Math.min(1, (left + zone - x) / zone))
  if (x > right - zone) return Math.ceil(max * Math.min(1, (x - (right - zone)) / zone))
  return 0
}
