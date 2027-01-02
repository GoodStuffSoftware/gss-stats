<script setup lang="ts">
// The Business page's year (ADR 0015): totals by Schedule C line, then owner draws and contributions, from one GET
// /api/budget/business per year and person (and again after an edit of a row in that year, `edited`). Built from EditableTable,
// SegmentedControl and a facts `dl`: no new widget type. The year is this page's own; the date range above never narrows it.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { fetchBusinessYear } from '../../lib/budget/clientRead'
import { formatAmount, formatDate } from '../../lib/budget/tableModel'
import type { Account, BusinessMoveType, BusinessYearResponse, IsoDate, PersonFilter } from '../../lib/budget/types'
import { todayIso } from '../../lib/budget/viewState'
import EditableTable, { type EditableColumn } from '../table/EditableTable.vue'
import SegmentedControl from '../ui/SegmentedControl.vue'

const props = defineProps<{ person: PersonFilter; accounts: Account[]; firstDate: IsoDate | null; today?: IsoDate }>()

const thisYear = computed(() => Number((props.today ?? todayIso()).slice(0, 4)))
const year = ref(thisYear.value)
/** From the year of the first row to this one; the route refuses anything before 2000. */
const years = computed(() => {
  const first = Math.max(2000, Math.min(Number(props.firstDate?.slice(0, 4) ?? thisYear.value), thisYear.value))
  return Array.from({ length: thisYear.value - first + 1 }, (_, i) => ({ value: String(first + i), label: String(first + i), testid: `year-${first + i}` }))
})

const data = ref<BusinessYearResponse | null>(null)
const failed = ref(false)
let seq = 0
async function load() {
  const mine = ++seq
  failed.value = false
  try {
    const r = await fetchBusinessYear(year.value, props.person)
    if (mine === seq) data.value = r
  } catch {
    if (mine !== seq) return
    data.value = null
    failed.value = true
  }
}
// Another year or person is another question: the old figures go at once. An edit keeps them until the new ones land.
watch(
  () => `${year.value}|${props.person}`,
  () => {
    data.value = null
    void load()
  },
  { immediate: true },
)
// A load reads the whole year, so edits made close together share one. `date` is the edited row's (absent: several rows).
const EDIT_SETTLE_MS = 1000
let timer: ReturnType<typeof setTimeout> | undefined
function edited(date?: IsoDate) {
  if (date && Number(date.slice(0, 4)) !== year.value) return
  clearTimeout(timer)
  timer = setTimeout(() => void load(), EDIT_SETTLE_MS)
}
onBeforeUnmount(() => clearTimeout(timer))
defineExpose({ edited })

// A line with no rows and $0 is left off; Gross receipts and Total expenses always show.
const shownLines = computed(() => (data.value?.lines ?? []).filter((l) => l.count !== 0 || l.netCents !== 0))
const someHidden = computed(() => shownLines.value.length < (data.value?.lines.length ?? 0))

interface LineRow { key: string; line: string; category: string; amount: string; count: string; strong: boolean }
const lineRows = computed<LineRow[]>(() => {
  const d = data.value
  if (!d) return []
  const row = (key: string, line: string, category: string, cents: number, count: number | null, strong = false): LineRow =>
    ({ key, line, category, amount: formatAmount(cents), count: count === null ? '' : String(count), strong })
  return [
    row('receipts', '1', 'Gross receipts', d.grossReceiptsCents, null, true),
    ...shownLines.value.map((l) => row(l.id, l.taxLine ?? '', l.label, l.netCents, l.count)),
    row('total', '', 'Total expenses', d.totalCents, d.lines.reduce((s, l) => s + l.count, 0), true),
  ]
})
const LINE_COLUMNS: EditableColumn<LineRow>[] = [
  { key: 'line', label: 'Line', editor: null, width: 70 },
  { key: 'category', label: 'Category', editor: null },
  { key: 'amount', label: 'Amount', editor: null, align: 'end' },
  { key: 'count', label: 'Count', editor: null, align: 'end', width: 80 },
]

const TYPE_LABELS: Record<BusinessMoveType, string> = { draw: 'Owner draw', contribution: 'Contribution', between_business: 'Between business accounts' }
interface MoveRow { id: string; date: string; account: string; description: string; type: string; amount: string }
const moveRows = computed<MoveRow[]>(() => {
  const names = new Map(props.accounts.map((a) => [a.id, a.label]))
  return (data.value?.moves ?? []).map((m) => ({
    id: m.id, date: formatDate(m.date, thisYear.value), account: names.get(m.accountId) ?? m.accountId,
    description: m.label,
    type: m.returned ? `${TYPE_LABELS[m.type]} returned` : m.unlinked ? `${TYPE_LABELS[m.type]}, ${m.amountCents < 0 ? 'to' : 'from'} an account not linked` : TYPE_LABELS[m.type], amount: formatAmount(m.amountCents),
  }))
})
const MOVE_COLUMNS: EditableColumn<MoveRow>[] = [
  { key: 'date', label: 'Date', editor: null },
  { key: 'account', label: 'Account', editor: null },
  { key: 'description', label: 'Description', editor: null },
  { key: 'type', label: 'Type', editor: null },
  { key: 'amount', label: 'Amount', editor: null, align: 'end' },
]
</script>

<template>
  <div class="by" data-testid="business-year">
    <div class="by-head">
      <h2 class="by-h2">Year to date by Schedule C line</h2>
      <SegmentedControl
        :options="years"
        :model-value="String(year)"
        label="Year"
        :collapsed="years.length > 4"
        @update:model-value="(v) => (year = Number(v))"
      />
    </div>
    <div v-if="failed" class="by-note" role="alert">
      <span>Couldn't load the year.</span>
      <button type="button" class="btn" data-testid="year-retry" @click="load">Retry</button>
    </div>
    <p v-else-if="!data" class="by-note" role="status">Loading the year…</p>
    <div v-else class="by-cols">
      <section class="by-col" aria-label="Year to date by Schedule C line" data-testid="year-lines">
        <p class="by-cap" data-testid="year-note">{{ data.note }}</p>
        <p v-if="someHidden" class="by-cap" data-testid="year-hidden">Lines with no spending are hidden.</p>
        <EditableTable :columns="LINE_COLUMNS" :rows="lineRows" row-key="key" label="Year to date by Schedule C line" card-labels>
          <template #cell-category="{ row }"><strong v-if="row.strong">{{ row.category }}</strong><template v-else>{{ row.category }}</template></template>
          <template #cell-amount="{ row }"><strong v-if="row.strong">{{ row.amount }}</strong><template v-else>{{ row.amount }}</template></template>
        </EditableTable>
      </section>
      <section class="by-col" aria-labelledby="by-moves-h" data-testid="year-moves">
        <h2 id="by-moves-h" class="by-h2">Owner draws and contributions</h2>
        <dl class="by-facts">
          <div>
            <dt>Owner draws</dt>
            <dd data-testid="fact-draws">{{ formatAmount(data.drawsCents) }}</dd>
          </div>
          <div>
            <dt>Contributions</dt>
            <dd data-testid="fact-contributions">{{ formatAmount(data.contributionsCents) }}</dd>
          </div>
        </dl>
        <p v-if="data.movesCount > data.moves.length" class="by-cap" data-testid="year-capped">
          The newest {{ data.moves.length }} of {{ data.movesCount }} are listed. The totals cover all of them.
        </p>
        <EditableTable :columns="MOVE_COLUMNS" :rows="moveRows" row-key="id" label="Owner draws and contributions" card-labels>
          <template #empty>No owner draws or contributions in {{ data.year }}.</template>
        </EditableTable>
      </section>
    </div>
  </div>
</template>

<style scoped>
.by {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.by-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
}
.by-h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.by-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 14px;
  color: rgb(var(--ink-2));
}
/* Side by side once each column can still hold a table (EditableTable draws cards under 600px). */
.by-cols {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 600px), 1fr));
  align-items: start;
  gap: 16px;
}
.by-col {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.by-cap {
  margin: 0;
  font-size: 12px;
  color: rgb(var(--ink-3));
}
.by-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 28px;
  margin: 0;
}
.by-facts dt {
  font-size: 12px;
  color: rgb(var(--ink-3));
}
.by-facts dd {
  margin: 0;
  font-size: 20px;
  font-variant-numeric: tabular-nums;
}
</style>
