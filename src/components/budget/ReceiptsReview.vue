<script setup lang="ts">
// The Receipts review list (plan section 8, item 3): each receipt the matcher found with its best bank match. A person
// applies a match (links the receipt and may set the category), rejects it, or dismisses the receipt. Nothing here
// writes a note. Built from the shared EditableTable (selectable rows, phone cards) and CategorySelect (ADR 0005/0007).
//
// One row per receipt. Its best match is the highest score; matches of the same split (same groupKey) are applied and
// rejected together; the other candidates show as "Also matches". The Gmail message id never appears as text.
// Batches: at most MAX_BATCH match ids per apply call (whole splits stay together, so a big selection goes in several calls).
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import EditableTable, { type EditableColumn, type RowStatus } from '../table/EditableTable.vue'
import ModalPanel from '../ui/ModalPanel.vue'
import SegmentedControl from '../ui/SegmentedControl.vue'
import ReceiptLightbox from './ReceiptLightbox.vue'
import CategorySelect from './CategorySelect.vue'
import { isBusinessCategory, lineLabel } from '../../lib/budget/business'
import { formatCents } from '../../lib/budget/money'
import { categoryOptions, receiptText } from '../../lib/budget/tableModel'
import { receiptLabel, type ReceiptView } from '../../lib/budget/receiptView'
import {
  applyReceipts,
  skipText,
  deleteUpload,
  dismissReceipt,
  fetchReceipts,
  receiptsMessage,
  ReceiptsApiError,
  photoUrlOf,
  type ApplyItem,
  type ReceiptLink,
  type ReceiptMatch,
  type ReceiptRow,
  type ReceiptsListStatus,
} from '../../lib/budget/receiptsClient'
import type { Category } from '../../lib/budget/types'

/** The Budget categories, passed in from BudgetSection (so one created this session shows here too). */
const props = withDefaults(defineProps<{ categories?: Category[] }>(), { categories: () => [] })

const MAX_BATCH = 50
const KEEP = '__keep__'

const TABS = [
  { value: 'suggested', label: 'Suggested', testid: 'rr-tab-suggested' },
  { value: 'unmatched', label: 'Unmatched', testid: 'rr-tab-unmatched' },
  { value: 'applied', label: 'Applied', testid: 'rr-tab-applied' },
  { value: 'photos', label: 'My photos', testid: 'rr-tab-photos' },
]

/** Plain words for a photo's state in the My photos tab. */
const STATE_TEXT: Record<string, string> = {
  pending: 'Being read', error: 'Could not be read', skipped: 'Not a receipt', no_total: 'No total found',
  dismissed: 'Dismissed', suggested: 'Match suggested', unmatched: 'No match yet', applied: 'Applied',
}

const tab = ref<ReceiptsListStatus>('suggested')
const receipts = ref<ReceiptRow[]>([])
const nextCursor = ref<string | null>(null)
/** Counts loads; an answer from an older load (a quick tab switch) is dropped. */
let loadToken = 0
const loading = ref(true)
const loadingMore = ref(false)
const failed = ref('')
const busy = ref(false)
const selected = ref<ReadonlySet<string>>(new Set())
/** The category chosen per receipt id (KEEP: leave the row's category alone). */
const chosen = ref<Record<string, string>>({})
const rowState = ref<Record<string, RowStatus>>({})
/** Plain-words outcome lines of the last action. */
const results = ref<{ text: string; tone: 'ok' | 'bad' }[]>([])

const errText = (e: unknown) => (e instanceof ReceiptsApiError ? e.message : 'Something went wrong. Please try again.')

/** The matches of a receipt, best first. */
const sorted = (r: ReceiptRow): ReceiptMatch[] => [...r.matches].sort((a, b) => b.score - a.score)
const bestOf = (r: ReceiptRow): ReceiptMatch | null => sorted(r)[0] ?? null
/** The best match plus the other parts of its split (all share a groupKey); applied and rejected together. */
function groupOf(r: ReceiptRow): ReceiptMatch[] {
  const best = bestOf(r)
  if (!best) return []
  if (best.groupKey === null) return [best]
  return sorted(r).filter((m) => m.groupKey === best.groupKey)
}
const othersOf = (r: ReceiptRow): ReceiptMatch[] => {
  const g = new Set(groupOf(r).map((m) => m.matchId))
  return sorted(r).filter((m) => !g.has(m.matchId))
}
/** Strong needs the exact rule (equal cents) and a high score; a split, refund, near (amount a little off) or declined-then-retried match is at most Likely. */
const strength = (m: ReceiptMatch) => (m.rule === 'exact' && m.score >= 90 ? 'Strong' : 'Likely')
/** The split note: charges that add up to the total say so; otherwise just the count. */
const splitText = (r: ReceiptRow): string => {
  const n = groupOf(r).length
  return amountLine(r) === 'Amount matches' ? `Split: ${n} charges add up to the total` : `${n} charges`
}
/** The amount line under the bank row: the bank amount(s) of the shown group against the receipt total, or null when the receipt has no total. */
const amountLine = (r: ReceiptRow): string | null => {
  if (r.totalCents === null || !bestOf(r)) return null
  const bank = groupOf(r).reduce((sum, m) => sum + Math.abs(m.txn.amountCents), 0)
  const diff = Math.abs(bank - Math.abs(r.totalCents))
  return diff === 0 ? 'Amount matches' : `Bank amount differs by ${formatCents(diff)}`
}

const categoryLabel = (id: string | null) => {
  const c = props.categories.find((x) => x.id === id)
  return c ? lineLabel(c.label, c.taxLine) : 'No category'
}
// A row takes only its own purpose's categories (ADR 0015): a business row lists the Schedule C lines and what is under them.
const categoryChoices = computed(() => props.categories.filter((c) => !isBusinessCategory(c.id)).sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label)).map((c) => ({ value: c.id, label: c.label })))
/** The picker's choices for an unprotected row: Keep first, then every category. */
const pickerOptions = computed(() => [{ value: KEEP, label: 'Keep current category' }, ...categoryChoices.value])
const businessOptions = computed(() => [{ value: KEEP, label: 'Keep current category' },
  ...categoryOptions(props.categories, undefined, 'business').filter((o) => isBusinessCategory(o.value))])
const optionsFor = (r: ReceiptRow) => (bestOf(r)?.txn.accountPurpose === 'business' ? businessOptions.value : pickerOptions.value)
/** Who set the bank row's category by hand ('manual' or 'person_edit'), or null when nothing a person set would be overwritten. */
const protectedOf = (r: ReceiptRow): string | null => bestOf(r)?.categoryProtectedBy ?? null
/** A person-set category is always KEEP (the server never changes it, so there is no picker); otherwise the pick, else the receipt's proposal (KEEP when it has none). */
const chosenFor = (r: ReceiptRow): string => (protectedOf(r) ? KEEP : chosen.value[r.id] ?? bestOf(r)?.proposedCategoryId ?? KEEP)
/** The two categories of a row: what the bank row has now, and what the receipt suggests (null: no suggestion, or the same one). */
const currentCat = (r: ReceiptRow) => categoryLabel(bestOf(r)?.txn.categoryId ?? null)
const proposedCat = (r: ReceiptRow): string | null => {
  const m = bestOf(r)
  return m?.proposedCategoryId && m.proposedCategoryId !== m.txn.categoryId ? categoryLabel(m.proposedCategoryId) : null
}
const agrees = (r: ReceiptRow) => {
  const m = bestOf(r)
  return !!m?.proposedCategoryId && m.proposedCategoryId === m.txn.categoryId
}

const money = (c: number | null) => (c === null ? '' : formatCents(c))
const day = (iso: string | null) => iso ?? ''
/** Every string that came from an email goes through receiptText (control and bidi characters out, length capped), as in ReceiptBlock. */
const storeName = (r: ReceiptRow) => receiptText(r.merchant, 60) || 'Unknown store'
const bankText = (m: ReceiptMatch) => `${m.txn.postedDate} ${formatCents(m.txn.amountCents)} ${receiptText(m.txn.merchantName, 60)}`.trim()
const itemNames = (r: ReceiptRow) => {
  const names = r.items.slice(0, 3).map((i) => receiptText(i.description, 60))
  return names.join(', ') + (r.items.length > 3 ? ` and ${r.items.length - 3} more` : '')
}

const editable = computed(() => tab.value === 'suggested')
// Match strength only exists for a suggestion, and a category only where a bank row was found; a column with nothing in it is left out.
const columns = computed<EditableColumn<ReceiptRow>[]>(() => {
  const cols: EditableColumn<ReceiptRow>[] = [
    { key: 'date', label: 'Date', editor: null, value: (r) => day(r.receiptDate ?? r.emailDate), minWidth: 90 },
    { key: 'store', label: 'Store', editor: null, value: (r) => storeName(r), minWidth: 120 },
    { key: 'total', label: 'Total', editor: null, align: 'end', value: (r) => money(r.totalCents), minWidth: 80 },
    { key: 'bank', label: 'Bank row', editor: null, cardLine: 1, minWidth: 190 },
  ]
  if (tab.value === 'suggested' || tab.value === 'applied') cols.push({ key: 'category', label: 'Category', editor: 'select', value: (r) => chosenFor(r), options: () => pickerOptions.value, cardLine: 2, minWidth: 230 })
  cols.push({ key: 'items', label: 'Items', editor: null, value: (r) => itemNames(r), cardLine: 2, minWidth: 140 })
  if (tab.value === 'suggested') cols.push({ key: 'strength', label: 'Match', editor: null, value: (r) => (bestOf(r) ? strength(bestOf(r)!) : ''), cardLine: 1, minWidth: 70 })
  cols.push({ key: 'actions', label: '', editor: null, cardLine: 2, minWidth: 190 })
  return cols
})

function selectDisabled(r: ReceiptRow): string | null {
  return !editable.value || !bestOf(r) ? 'No match to apply' : null
}

// The secondary actions (View photo, Dismiss, Delete) sit in their own group so a phone card shows them on one row, never one alone.
const canView = (r: ReceiptRow) => r.source === 'upload' && !!photoUrlOf(r.imageUrl)
const autoOf = (r: ReceiptRow): ReceiptMatch[] => r.matches.filter((m) => m.auto)
const canUndo = (r: ReceiptRow) => tab.value === 'applied' && autoOf(r).length > 0
const canDismiss = () => tab.value !== 'applied' && tab.value !== 'photos'
const canDelete = (r: ReceiptRow) => r.source === 'upload' && !!r.mine
const hasMore = (r: ReceiptRow) => canUndo(r) || canView(r) || canDismiss() || canDelete(r)

// The tab strip: four tabs and the Refresh icon do not fit one 320px line, so the shared SegmentedControl folds into its own
// dropdown (its `collapsed` option) when the buttons overflow, and unfolds again once the line is wide enough for them.
const barEl = ref<HTMLElement | null>(null)
const tabsEl = ref<{ $el: HTMLElement } | null>(null)
const tabsCollapsed = ref(false)
let tabsNeed = 0
let barObserver: ResizeObserver | null = null
const REFRESH_SPACE = 44 // the Refresh button (36px) and the gap before it
function fitTabs() {
  const bar = barEl.value
  if (!bar) return
  if (!tabsCollapsed.value) {
    const seg = tabsEl.value?.$el
    if (seg && seg.scrollWidth > seg.clientWidth + 1) {
      tabsNeed = seg.scrollWidth
      tabsCollapsed.value = true
    }
  } else if (bar.clientWidth - REFRESH_SPACE >= tabsNeed) {
    tabsCollapsed.value = false
  }
}
onBeforeUnmount(() => barObserver?.disconnect())

async function load(more = false) {
  // A fresh load (or a tab switch) supersedes everything still in flight: its answer is dropped when it arrives.
  const mine = more ? loadToken : ++loadToken
  if (more) loadingMore.value = true
  else loading.value = true
  failed.value = ''
  try {
    const page = await fetchReceipts({ status: tab.value, cursor: more ? nextCursor.value : null })
    if (mine !== loadToken) return
    receipts.value = more ? [...receipts.value, ...page.receipts] : page.receipts
    nextCursor.value = page.nextCursor
    if (!more) {
      selected.value = new Set()
      rowState.value = {}
    }
  } catch (e) {
    if (mine === loadToken) failed.value = errText(e)
  } finally {
    if (mine === loadToken) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

onMounted(() => {
  void load()
  if (typeof ResizeObserver !== 'undefined' && barEl.value) {
    barObserver = new ResizeObserver(() => fitTabs())
    barObserver.observe(barEl.value)
  }
})

function setTab(v: string) {
  if (v === tab.value) return
  tab.value = v as ReceiptsListStatus
  results.value = []
  receipts.value = []
  nextCursor.value = null
  void load()
}

function onEdit(key: string, field: string, value: string) {
  if (field === 'category') chosen.value = { ...chosen.value, [key]: value }
}

function removeRows(ids: Set<string>) {
  receipts.value = receipts.value.filter((r) => !ids.has(r.id))
  const next = new Set(selected.value)
  for (const id of ids) next.delete(id)
  selected.value = next
}

const nameOf = (r: ReceiptRow) => receiptText(r.merchant, 60) || 'A receipt'
function itemsFor(r: ReceiptRow): ApplyItem[] {
  const pick = chosenFor(r)
  // The server reads a missing categoryId as "use the match's own proposal", so Keep is sent as null (change nothing).
  // The pick goes on every charge of a split: each charge is planned on its own.
  return groupOf(r).map((m) => ({
    matchId: m.matchId,
    expectedUpdatedAt: m.txn.updatedAt,
    categoryId: pick === KEEP ? null : pick,
  }))
}

/** Applies the given receipts in calls of at most MAX_BATCH match ids and shows what happened in plain words. */
async function applyRows(rows: ReceiptRow[]) {
  const withMatch = rows.filter((r) => bestOf(r))
  if (!withMatch.length || busy.value) return
  busy.value = true
  results.value = []
  const out: { text: string; tone: 'ok' | 'bad' }[] = []
  const state: Record<string, RowStatus> = { ...rowState.value }
  // One apply call takes at most MAX_BATCH matches and a split is never cut in two, so a split bigger than that cannot go.
  const todo = withMatch.filter((r) => {
    if (groupOf(r).length <= MAX_BATCH) return true
    const text = skipText('too_many')
    out.push({ text: `${nameOf(r)}: ${text}`, tone: 'bad' })
    state[r.id] = { error: text }
    return false
  })
  const done = new Set<string>()
  const byMatch = new Map<number, ReceiptRow>()
  for (const r of todo) for (const m of groupOf(r)) byMatch.set(m.matchId, r)
  const batches: ReceiptRow[][] = []
  let cur: ReceiptRow[] = []
  let n = 0
  for (const r of todo) {
    const k = groupOf(r).length
    if (n + k > MAX_BATCH && cur.length) {
      batches.push(cur)
      cur = []
      n = 0
    }
    cur.push(r)
    n += k
  }
  if (cur.length) batches.push(cur)
  try {
    for (const batch of batches) {
      const res = await applyReceipts(batch.flatMap(itemsFor))
      const seen = new Set<string>()
      for (const a of res.applied) {
        const r = byMatch.get(a.matchId)
        if (!r || seen.has(r.id)) continue
        seen.add(r.id)
        done.add(r.id)
        const kept = a.categoryKept === 'manual' || a.categoryKept === 'person_edit'
        out.push({ text: `${nameOf(r)}: ${kept ? 'Linked; your category was kept.' : a.categorySet ? 'Linked, and the category was set.' : 'Linked.'}`, tone: 'ok' })
      }
      for (const s of res.skipped) {
        const r = byMatch.get(s.matchId)
        if (!r) continue
        const text = skipText(s.reason)
        out.push({ text: `${nameOf(r)}: ${text}`, tone: 'bad' })
        state[r.id] = { error: text }
      }
    }
  } catch (e) {
    out.push({ text: errText(e), tone: 'bad' })
  } finally {
    busy.value = false
  }
  rowState.value = state
  removeRows(done)
  results.value = out
}

const applySelected = () => applyRows(receipts.value.filter((r) => selected.value.has(r.id)))

async function reject(r: ReceiptRow) {
  const ids = groupOf(r).map((m) => m.matchId)
  if (!ids.length || busy.value) return
  busy.value = true
  results.value = []
  try {
    const res = await applyReceipts([], ids)
    if (res.rejected.length) {
      results.value = [{ text: `${nameOf(r)}: Match rejected.`, tone: 'ok' }]
      removeRows(new Set([r.id]))
    } else {
      const reason = res.skipped[0]?.reason
      results.value = [{ text: `${nameOf(r)}: ${reason ? skipText(reason) : 'Could not reject that match.'}`, tone: 'bad' }]
    }
  } catch (e) {
    results.value = [{ text: errText(e), tone: 'bad' }]
  } finally {
    busy.value = false
  }
}

/** Undo an automatic settle: the bank row goes back to Needs review (unless a person changed it since) and the receipt is free again. */
async function undo(r: ReceiptRow) {
  const ids = autoOf(r).map((m) => m.matchId)
  if (!ids.length || busy.value) return
  busy.value = true
  results.value = []
  try {
    const res = await applyReceipts([], [], ids)
    const done = res.undone ?? []
    if (done.length) {
      const kept = done.some((u) => !u.restored)
      results.value = [{ text: `${nameOf(r)}: ${kept ? 'Unlinked. The bank row was changed since, so it keeps its category.' : 'Undone. The bank row is back in Needs review.'}`, tone: 'ok' }]
      removeRows(new Set([r.id]))
    } else {
      const reason = res.skipped[0]?.reason
      results.value = [{ text: `${nameOf(r)}: ${reason ? skipText(reason) : 'Could not undo that.'}`, tone: 'bad' }]
    }
  } catch (e) {
    results.value = [{ text: errText(e), tone: 'bad' }]
  } finally {
    busy.value = false
  }
}

async function dismiss(r: ReceiptRow) {
  if (busy.value) return
  busy.value = true
  results.value = []
  try {
    await dismissReceipt(r.id)
    results.value = [{ text: `${nameOf(r)}: Dismissed.`, tone: 'ok' }]
    removeRows(new Set([r.id]))
  } catch (e) {
    results.value = [{ text: errText(e), tone: 'bad' }]
  } finally {
    busy.value = false
  }
}

/** Delete asks first (the shared ModalPanel, as the Disconnect dialog does): it cannot be undone. */
const confirmRow = ref<ReceiptRow | null>(null)
const confirmReturn = ref<HTMLElement | null>(null)
function askDelete(r: ReceiptRow, ev: Event) {
  confirmReturn.value = ev.currentTarget as HTMLElement
  confirmRow.value = r
}
/** The viewer (the shared receipt lightbox): one photo at a time, opened from a row's View photo; closed when `index` is -1. */
const viewing = ref<{ items: ReceiptView[]; index: number; returnTo: HTMLElement | null }>({ items: [], index: -1, returnTo: null })
function viewPhoto(r: ReceiptRow, ev: Event) {
  if (!photoUrlOf(r.imageUrl)) return
  const link: ReceiptLink = {
    merchant: r.merchant,
    date: r.receiptDate,
    totalCents: r.totalCents,
    taxCents: r.taxCents,
    currency: r.currency,
    orderRef: r.orderRef,
    cardLast4: r.cardLast4,
    items: r.items.map((it) => ({ description: it.description, quantity: it.quantity, amountCents: it.amountCents, categoryId: null, category: null })),
    source: r.source ?? 'email',
    hasImage: r.hasImage,
    imageUrl: r.imageUrl,
  }
  viewing.value = { items: [{ txnId: r.id, label: receiptLabel(link), link }], index: 0, returnTo: ev.currentTarget as HTMLElement }
}

/** Deletes the viewer's own photo receipt (and its photo) for good; the server refuses anyone else. */
async function deletePhoto(r: ReceiptRow) {
  confirmRow.value = null
  if (busy.value) return
  busy.value = true
  results.value = []
  try {
    await deleteUpload(r.id)
    results.value = [{ text: `${nameOf(r)}: Deleted.`, tone: 'ok' }]
    removeRows(new Set([r.id]))
  } catch (e) {
    results.value = [{ text: errText(e), tone: 'bad' }]
  } finally {
    busy.value = false
  }
}

const rowLabel =(r: ReceiptRow) => `${nameOf(r)} ${money(r.totalCents)}`
const emptyText = computed(() =>
  tab.value === 'suggested' ? 'No suggested matches right now.' : tab.value === 'unmatched' ? 'No unmatched receipts.' : tab.value === 'photos' ? 'No receipt photos yet.' : 'No receipts applied yet.',
)
</script>

<template>
  <section class="rr" data-testid="receipts-review">
    <div ref="barEl" class="rr-bar">
      <SegmentedControl ref="tabsEl" class="rr-tabs" :options="TABS" :model-value="tab" label="Receipts shown" size="compact" :collapsed="tabsCollapsed" @update:model-value="setTab" />
      <button type="button" class="btn rr-btn rr-refresh" :disabled="loading || busy" aria-label="Refresh" title="Refresh" data-testid="rr-refresh" @click="load()">
        <span aria-hidden="true">&#8635;</span>
      </button>
    </div>
    <!-- The bulk apply sits in its own bar, only while rows are ticked, so the tab row stays one row on a phone. -->
    <div v-if="editable && selected.size" class="rr-selbar">
      <button type="button" class="btn btn-primary rr-btn" :disabled="busy" data-testid="rr-apply-selected" @click="applySelected">Apply selected ({{ selected.size }})</button>
    </div>

    <ul v-if="results.length" class="rr-results" role="status" data-testid="rr-results">
      <li v-for="(r, i) in results" :key="i" :class="`rr-${r.tone}`">{{ r.text }}</li>
    </ul>

    <div v-if="failed" class="rr-fail" data-testid="rr-failed">
      <span>{{ failed }}</span>
      <button type="button" class="btn rr-btn" @click="load()">Retry</button>
    </div>
    <p v-else-if="loading && !receipts.length" class="rr-muted" data-testid="rr-loading">Loading…</p>
    <template v-else>
      <EditableTable
        :columns="columns"
        :rows="receipts"
        row-key="id"
        :editable="editable"
        :row-status="rowState"
        :row-label="rowLabel"
        :loading="loading"
        :selectable="editable"
        :selected="selected"
        :select-disabled="selectDisabled"
        :select-label="(r: ReceiptRow) => `Select ${rowLabel(r)}`"
        card-labels
        label="Receipts"
        @update:selected="selected = $event"
        @edit="onEdit"
      >
        <template #empty>{{ emptyText }}</template>
        <template #cell-store="{ row }">
          <span data-testid="rr-store">{{ storeName(row) }}</span>
          <span v-if="receiptText(row.paymentVia, 40)" class="rr-sub"> via {{ receiptText(row.paymentVia, 40) }}</span>
          <span class="rr-sub" data-testid="rr-source"> · {{ row.source === 'upload' ? 'Photo' : 'Email' }}</span>
          <span v-if="tab === 'applied' && autoOf(row).length" class="rr-sub" data-testid="rr-auto"> · Auto</span>
          <span v-if="tab === 'photos'" class="rr-sub" data-testid="rr-state"> · {{ STATE_TEXT[row.status] ?? row.status }}</span>
        </template>
        <template #cell-bank="{ row }">
          <div v-if="bestOf(row)" class="rr-bankcell">
            <span class="rr-bank" data-testid="rr-bank">
              <template v-for="(m, i) in groupOf(row)" :key="m.matchId">
                <span v-if="i" class="rr-sep"> + </span>
                {{ bankText(m) }}
                <span v-if="receiptText(m.txn.accountLabel, 40)" class="rr-sub">({{ receiptText(m.txn.accountLabel, 40) }})</span>
              </template>
            </span>
            <span v-if="groupOf(row).length > 1" class="rr-sub" data-testid="rr-split"> {{ splitText(row) }}</span>
            <span v-if="amountLine(row)" class="rr-sub" data-testid="rr-amount-line">{{ amountLine(row) }}</span>
            <span v-if="othersOf(row).length" class="rr-also" data-testid="rr-also">
              Also matches: {{ othersOf(row).map(bankText).join('; ') }}
            </span>
          </div>
          <span v-else class="rr-sub">No bank row found</span>
        </template>
        <template #cell-category="{ row }">
          <span v-if="bestOf(row)">{{ categoryLabel(bestOf(row)!.txn.categoryId) }}</span>
        </template>
        <!-- The Suggested rows: the bank row's current category and the receipt's suggestion side by side, then the picker. -->
        <template #editor-category="{ row, disabled, label, commit }">
          <div v-if="bestOf(row)" class="rr-cats" data-testid="rr-cats">
            <div class="rr-catpair">
              <div class="rr-cat" data-testid="rr-cat-current">
                <span class="rr-cat-lab">Current</span>
                <span class="rr-cat-val">{{ currentCat(row) }}<span v-if="protectedOf(row)" class="rr-sub" data-testid="rr-kept"> (set by you)</span></span>
                <span v-if="agrees(row)" class="rr-sub" data-testid="rr-agrees">Receipt agrees</span>
              </div>
              <div v-if="proposedCat(row)" class="rr-cat" data-testid="rr-cat-suggested">
                <span class="rr-cat-lab">Receipt suggests</span>
                <span class="rr-cat-val">{{ proposedCat(row) }}</span>
              </div>
            </div>
            <!-- The server never changes a category a person set (Apply only links the receipt), so a protected row has no picker. -->
            <span v-if="protectedOf(row)" class="rr-sub rr-kept-note" data-testid="rr-kept-note">The category stays as you set it. You can change it on the transaction.</span>
            <template v-else>
              <span class="rr-cat-lab rr-apply-lab">Category to apply</span>
              <CategorySelect :value="chosenFor(row)" :options="optionsFor(row)" :purpose="bestOf(row)!.txn.accountPurpose" color="transparent" :label="label" :disabled="disabled || busy" @change="commit" />
            </template>
          </div>
        </template>
        <template #cell-actions="{ row }">
          <span class="rr-actions">
            <span v-if="tab === 'suggested' && bestOf(row)" class="rr-act-group" data-testid="rr-act-main">
              <button type="button" class="btn btn-primary rr-btn" :disabled="busy" data-testid="rr-apply" @click="applyRows([row])">Apply</button>
              <button type="button" class="btn rr-btn" :disabled="busy" data-testid="rr-reject" @click="reject(row)">Reject</button>
            </span>
            <span v-if="hasMore(row)" class="rr-act-group" data-testid="rr-act-more">
              <button v-if="canUndo(row)" type="button" class="btn btn-ghost rr-btn" :disabled="busy" data-testid="rr-undo" @click="undo(row)">Undo</button>
              <button v-if="canView(row)" type="button" class="btn btn-ghost rr-btn" data-testid="rr-view-photo" @click="viewPhoto(row, $event)">View photo</button>
              <button v-if="canDismiss()" type="button" class="btn btn-ghost rr-btn" :disabled="busy" data-testid="rr-dismiss" @click="dismiss(row)">Dismiss</button>
              <button v-if="canDelete(row)" type="button" class="btn btn-ghost rr-btn" :disabled="busy" data-testid="rr-delete" @click="askDelete(row, $event)">Delete</button>
            </span>
          </span>
        </template>
        <template #footer>
          <div v-if="nextCursor" class="rr-more">
            <button type="button" class="btn rr-btn" :disabled="loadingMore" data-testid="rr-more" @click="load(true)">
              {{ loadingMore ? 'Loading…' : 'Load more' }}
            </button>
          </div>
        </template>
      </EditableTable>
    </template>
    <ModalPanel :open="!!confirmRow" title="Delete this photo?" title-id="rr-del-title" described-by="rr-del-desc" :return-to="confirmReturn" @close="confirmRow = null">
      <p id="rr-del-desc" class="rr-muted">Delete this photo and its receipt? This can't be undone.</p>
      <template #actions>
        <button type="button" class="btn rr-btn" data-testid="rr-delete-cancel" @click="confirmRow = null">Cancel</button>
        <button type="button" class="btn btn-primary rr-btn" :disabled="busy" data-testid="rr-delete-confirm" @click="confirmRow && deletePhoto(confirmRow)">Delete</button>
      </template>
    </ModalPanel>
    <ReceiptLightbox :items="viewing.items" :index="viewing.index" :return-to="viewing.returnTo" @close="viewing = { ...viewing, index: -1 }" />
  </section>
</template>

<style scoped>
.rr {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
/* One row on a phone: the three tabs take the room the Refresh icon leaves; the bulk apply has its own bar below. */
.rr-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.rr-tabs {
  flex: 1 1 auto;
  min-width: 0;
}
/* Each tab takes its own text's width (never less, never wrapped) and the line's spare room is shared out; when even that
   overflows, fitTabs folds the control into its dropdown. */
.rr-tabs :deep(.seg-btn) {
  flex: 1 0 auto;
  padding: 0 8px;
  white-space: nowrap;
}
.rr-btn {
  min-height: 36px;
}
.rr-refresh {
  flex: 0 0 auto;
  min-width: 36px;
  padding: 0;
}
.rr-selbar {
  position: sticky;
  bottom: 8px;
  z-index: 5;
  display: flex;
  justify-content: flex-end;
}
/* Long unbroken email text (a store name) wraps inside its card or cell instead of widening the page. */
.rr :deep(.et-part),
.rr :deep(.et-field),
.rr :deep(td) {
  min-width: 0;
  overflow-wrap: anywhere;
}
/* Card values read at one size and spacing whichever tab (the bare cells would otherwise take the 16px page size). */
.rr :deep(.et-line2) {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}
.rr :deep(.et-labelled .et-lab) {
  margin-bottom: 1px;
}
/* Tick boxes at the 36px tap size (the shared table's 18px box is for desktop); this list opts in. */
.rr :deep(.et-check) {
  width: 36px;
  height: 36px;
}
.rr :deep(.et-card-check) {
  left: 4px;
  top: 4px;
}
.rr-results {
  margin: 0;
  padding: 8px 10px 8px 24px;
  border: 1px solid rgb(var(--line-2));
  border-radius: 9px;
  font-size: 13px;
}
.rr-bad {
  color: rgb(var(--amber-hover));
}
.rr-fail {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
}
.rr-muted,
.rr-sub {
  color: rgb(var(--ink-2));
  font-size: 12px;
}
/* The two categories: side by side where there is room, stacked when the card is narrow (auto-fit, 120px each). */
.rr-cats {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.rr-catpair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 4px 12px;
}
.rr-cat {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.rr-cat-lab {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: rgb(var(--ink-3));
}
.rr-apply-lab {
  margin-top: 2px;
}
.rr-cat-val {
  font-size: 13px;
}
.rr-kept-note {
  display: block;
}
.rr-bankcell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
/* A card shows the bank row across its full width (below the date / store / total grid). */
.rr :deep(.et-labelled .et-part:has(.rr-bankcell)) {
  grid-column: 1 / -1;
}
.rr-muted {
  margin: 0;
  font-size: 13px;
}
.rr-also {
  display: block;
  color: rgb(var(--ink-2));
  font-size: 12px;
}
.rr-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
/* Each group wraps as a whole (never mid-group), so Delete never sits alone on a line: in a table row the groups wrap as
   units; in a phone card each group is its own full-width row (Apply / Reject, then View photo / Dismiss / Delete). */
.rr-act-group {
  display: flex;
  flex-wrap: nowrap;
  gap: 6px;
  white-space: nowrap;
}
.rr :deep(.et-cards) .rr-actions {
  flex-direction: column;
  flex-wrap: nowrap;
}
.rr :deep(.et-cards) .rr-act-group {
  display: flex;
  gap: 6px;
}
.rr :deep(.et-cards) .rr-act-group .rr-btn {
  flex: 1 1 auto;
  min-width: 0;
  padding-left: 6px;
  padding-right: 6px;
  white-space: nowrap;
}
.rr-more {
  display: flex;
  justify-content: center;
  padding: 8px 0;
}
</style>
