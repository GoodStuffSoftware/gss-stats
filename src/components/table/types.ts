// Types of the generic table. Kept in a plain .ts file so scripts-only tsc runs can import them; EditableTable.vue re-exports them.
export interface SelectOption {
  value: string
  label: string
  /** The name without the decoration `label` carries (a business category's line number or line name). */
  name?: string
  /** Options sharing a group render under one <optgroup>. Ungrouped options come first. */
  group?: string
  disabled?: boolean
}

export interface EditableColumn<R> {
  /** Field name: what `edit` reports, and the key of the `cell-<key>` / `editor-<key>` slots. */
  key: string
  label: string
  /** `select` and `text` cells are editable (when the table is); null cells are plain text. */
  editor: 'select' | 'text' | null
  align?: 'start' | 'end'
  /** Text shown for the cell, and the editor's current value. Default: String(row[key] ?? ''). */
  value?: (row: R) => string
  /** Choices of a `select` editor. */
  options?: SelectOption[] | ((row: R) => SelectOption[])
  /** Card layout: 1 = first line (default), 2 = second line (default for editor columns), 0 = left out. */
  cardLine?: 0 | 1 | 2
  /**
   * How a `text` cell starts editing. `click` (default): a click or tap. `hold`: press and hold (HOLD_MS; moving or scrolling
   * cancels), or Enter / F2 on the focused cell. A plain click then emits `peek` (the parent shows the full text in a tip)
   * and focusing it by keyboard emits `peek` too; a click on an EMPTY cell opens the editor, since there is nothing to peek at.
   */
  editGesture?: 'click' | 'hold'
  /** Opt-in: the cell shows its text as simple markdown (bold, lists, http(s) links), flattened for a clamped line. The value stays plain text. */
  markdown?: boolean
  /** Opt-in, `text` editor: edit in a textarea (Enter adds a line; Ctrl/Cmd+Enter or leaving the field saves; Esc cancels), with a live preview when `markdown`. */
  multiline?: boolean
  /** `text` editor: the longest text the field takes (the server's limit), so a paste can't run past it. */
  maxLength?: number
  /** Opt-in, `editGesture: 'hold'`: a click on an EMPTY cell also peeks (instead of editing) when this says the row has something to show. */
  hasPeek?: (row: R) => boolean
  /** Table layout: the narrowest this column is drawn (px); also the width a reset column returns to in a resized table. */
  minWidth?: number
  /** Table layout, columns not resized by hand: the width this column asks for (px), so the others share the slack of a wide table. */
  width?: number
}

/** What a row shows besides its cells. All parts are optional; a row with none shows nothing extra. */
export interface RowStatus {
  /** A change is in flight: the row's editors are disabled. */
  pending?: boolean
  /** Inline error under the row. */
  error?: string
  /** Inline note under the row. */
  message?: string
  /** Row is drawn dimmed (still readable). */
  dimmed?: boolean
  /** A button under the row; clicking it emits `action(rowKey, id)`. */
  action?: { id: string; label: string; busy?: boolean }
}
