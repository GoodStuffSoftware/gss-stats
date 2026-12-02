<script setup lang="ts">
// The Budget section's Assets page (docs: assets plan, leg 9): net worth, a donut of the assets, and the lists of
// assets and debts. It makes the page's one /api/budget/assets call (per person; again when the person changes) and
// draws what comes back. Every list and the donut are built from the response's arrays, so a new linked or typed
// asset appears with no code change. Facts only: no advice, no pairing of an asset with a debt. Edit controls and the
// trend card come in later legs.
//
// Props: `person` (a person id, or null for everyone), `people` (id -> name for the Person column), `dark`.
import { computed, ref, watch } from 'vue'
import { fetchAssets } from '../../lib/budget/clientRead'
import { paletteSlot } from '../../lib/budget/colors'
import { formatApr } from '../../lib/budget/pieModel'
import { formatAmount, formatDate } from '../../lib/budget/tableModel'
import type { AssetRow, AssetsResponse, AssetType, Person } from '../../lib/budget/types'
import DrillPie, { type PieSlice } from '../charts/DrillPie.vue'
import AssetTrendCard from './AssetTrendCard.vue'
import Crumbs from '../nav/Crumbs.vue'
import SegmentedControl, { type SegOption } from '../ui/SegmentedControl.vue'

const props = withDefaults(defineProps<{ person: string | null; people?: Person[]; dark?: boolean }>(), { people: () => [], dark: false })

type Group = 'type' | 'tax'
type TaxGroup = 'taxable' | 'retirement' | 'property'
type DebtSort = 'balance' | 'rate'
type AprSource = AssetsResponse['debts'][number]['aprSource']

const GROUP_OPTIONS: SegOption[] = [
  { value: 'type', label: 'Type', testid: 'assets-group-type' },
  { value: 'tax', label: 'Tax group', testid: 'assets-group-tax' },
]
const SORT_OPTIONS: SegOption[] = [
  { value: 'balance', label: 'Balance', testid: 'debts-sort-balance' },
  { value: 'rate', label: 'Rate', testid: 'debts-sort-rate' },
]
const TYPE_LABEL: Record<AssetType, string> = {
  cash: 'Cash', savings: 'Savings', investment: 'Investments', retirement: 'Retirement', property: 'Property',
}
const TYPE_CHIP: Record<AssetType, string> = {
  cash: 'Cash', savings: 'Savings', investment: 'Investment', retirement: 'Retirement', property: 'Property',
}
const TAX_LABEL: Record<TaxGroup, string> = { taxable: 'Taxable', retirement: 'Retirement', property: 'Property' }
const APR_SOURCE: Record<NonNullable<AprSource>, string> = {
  statement: 'from statement', bank: 'from bank', typed: 'entered', account: 'from account',
}
const KIND_LABEL: Record<string, string> = { card: 'Card', loan: 'Loan', line_of_credit: 'Line of credit' }
const TOP_LABEL = 'All assets'

const data = ref<AssetsResponse | null>(null)
const loading = ref(true)
const failed = ref(false)
let seq = 0
async function load() {
  const mine = ++seq
  loading.value = true
  failed.value = false
  try {
    const r = await fetchAssets(props.person ?? 'all')
    if (mine !== seq) return
    data.value = r
  } catch {
    if (mine !== seq) return
    data.value = null
    failed.value = true
  } finally {
    if (mine === seq) loading.value = false
  }
}
watch(() => props.person, load, { immediate: true })

const group = ref<Group>('type')
/** The slice opened (a type or a tax group); null at the top. */
const opened = ref<string | null>(null)
watch(group, () => { opened.value = null })

const taxGroupOf = (a: AssetRow): TaxGroup => (a.assetType === 'property' ? 'property' : (a.taxType ?? 'taxable'))
const keyOf = (a: AssetRow) => `${a.ref.kind}:${a.ref.id}`
const personName = (id: string | null) => (id === null ? 'Shared' : (props.people.find((p) => p.id === id)?.label ?? id))
const asOfText = (iso: string | null) => (iso ? formatDate(iso) : 'no date')
const mask = (a: AssetRow) => a.mask

// ── Net worth card ───────────────────────────────────────────────────────────────────────────────────────
const staleCount = computed(() => (data.value?.assets ?? []).filter((a) => a.ref.kind === 'bank' && a.stale).length)
const latestAsOf = computed(() => {
  const dates = [...(data.value?.assets ?? []).map((a) => a.asOf), ...(data.value?.debts ?? []).map((d) => d.asOf)].filter((d): d is string => !!d)
  return dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null
})

// ── Donut ────────────────────────────────────────────────────────────────────────────────────────────────
const topSlices = computed<PieSlice[]>(() => {
  const d = data.value
  if (!d) return []
  if (group.value === 'type') {
    return d.byType.map((t, i) => ({ key: t.type, label: TYPE_LABEL[t.type] ?? t.type, value: t.cents, color: paletteSlot(i),
      detail: `${t.count} ${t.count === 1 ? 'account' : 'accounts'}` }))
  }
  return (Object.keys(d.byTax) as TaxGroup[]).map((k, i) => ({ key: k, label: TAX_LABEL[k] ?? k, value: d.byTax[k], color: paletteSlot(i) }))
})
const accountSlices = computed<PieSlice[]>(() => {
  const open = opened.value
  if (open === null) return []
  const rows = (data.value?.assets ?? []).filter((a) => a.counted && (group.value === 'type' ? a.assetType === open : taxGroupOf(a) === open))
  return rows.map((a, i) => ({ key: keyOf(a), label: a.label, value: a.balanceCents ?? 0, color: paletteSlot(i), detail: mask(a) ? `••${mask(a)}` : undefined }))
})
const slices = computed(() => (opened.value === null ? topSlices.value : accountSlices.value))
const openedLabel = computed(() => {
  const o = opened.value
  if (o === null) return TOP_LABEL
  return group.value === 'type' ? (TYPE_LABEL[o as AssetType] ?? o) : (TAX_LABEL[o as TaxGroup] ?? o)
})
const crumbItems = computed(() => (opened.value === null ? [{ key: '', label: TOP_LABEL }] : [{ key: '', label: TOP_LABEL }, { key: opened.value, label: openedLabel.value }]))
function onSelect(key: string) {
  if (opened.value === null) opened.value = key // an account slice has nothing further to open
}
const pieLabel = computed(() => `Assets in ${openedLabel.value}`)

// ── Lists ────────────────────────────────────────────────────────────────────────────────────────────────
const sortedAssets = computed(() => [...(data.value?.assets ?? [])].sort((a, b) => (b.balanceCents ?? 0) - (a.balanceCents ?? 0)))
const debtSort = ref<DebtSort>('balance')
type DebtRow = AssetsResponse['debts'][number]
const sortDebts = (rows: DebtRow[]) => [...rows].sort((a, b) => {
  if (debtSort.value === 'rate') {
    if (a.aprBp === null && b.aprBp === null) return 0
    if (a.aprBp === null) return 1
    if (b.aprBp === null) return -1
    return b.aprBp - a.aprBp
  }
  return (b.balanceCents ?? 0) - (a.balanceCents ?? 0)
})
const ownDebts = computed(() => sortDebts((data.value?.debts ?? []).filter((d) => !d.cosigned)))
const cosignedDebts = computed(() => sortDebts((data.value?.debts ?? []).filter((d) => d.cosigned)))
interface Col<T> { key: string; label: string; num?: boolean; chip?: boolean; testid?: string; cell: (row: T) => string }
const ASSET_COLUMNS: Col<AssetRow>[] = [
  { key: 'label', label: 'Account', cell: (a) => (mask(a) ? `${a.label} ••${mask(a)}` : a.label) },
  { key: 'type', label: 'Type', chip: true, testid: 'chip-type', cell: (a) => TYPE_CHIP[a.assetType] ?? a.assetType },
  { key: 'balance', label: 'Balance', num: true, cell: (a) => (a.balanceCents === null ? 'No balance yet' : formatAmount(a.balanceCents)) },
  { key: 'tax', label: 'Tax group', chip: true, testid: 'chip-tax', cell: (a) => TAX_LABEL[taxGroupOf(a)] },
  { key: 'person', label: 'Person', cell: (a) => personName(a.personId) },
  { key: 'asOf', label: 'As of', cell: (a) => asOfText(a.asOf) },
  { key: 'source', label: 'Source', cell: (a) => (a.ref.kind === 'bank' ? 'from bank' : 'entered') + (a.counted ? '' : ' (not counted)') },
]
// A later leg adds "Interest / month" and "Interest / year" here: one more entry per column, nothing else changes.
const DEBT_COLUMNS: Col<DebtRow>[] = [
  { key: 'label', label: 'Debt', cell: (d) => (d.last4 ? `${d.label} ••${d.last4}` : d.label) },
  { key: 'kind', label: 'Type', cell: (d) => KIND_LABEL[d.kind] ?? d.kind },
  { key: 'balance', label: 'Balance', num: true, cell: (d) => debtBalance(d) },
  { key: 'rate', label: 'Rate', testid: 'debt-rate', cell: (d) => rateText(d) },
  { key: 'rateSource', label: 'Rate source', cell: (d) => (d.aprBp !== null && d.aprSource ? APR_SOURCE[d.aprSource] : '') },
  { key: 'asOf', label: 'As of', cell: (d) => asOfText(d.asOf) },
]
const rateText = (d: DebtRow) => (d.aprBp === null ? 'Rate not known' : formatApr(d.aprBp))
const debtBalance = (d: DebtRow) => (d.balanceCents === null ? 'No balance yet' : formatAmount(Math.max(0, d.balanceCents)))
</script>

<template>
  <section class="assets-page" data-testid="assets-page" :data-person="person ?? 'all'" aria-label="Assets">
    <h2 class="ap-h2">Assets</h2>
    <div v-if="failed" class="ap-note" role="alert" data-testid="assets-failed">
      Could not load the assets.
      <button type="button" class="btn" data-testid="assets-retry" @click="load">Retry</button>
    </div>
    <div v-else-if="loading && !data" class="ap-note" aria-busy="true" data-testid="assets-loading">Loading assets…</div>
    <template v-else-if="data">
      <div class="ap-top">
        <section class="ap-card ap-networth" aria-label="Net worth" data-testid="networth-card">
          <p class="ap-label">Net worth</p>
          <p class="ap-figure" data-testid="networth">{{ formatAmount(data.netWorthCents) }}</p>
          <p class="ap-sub" data-testid="networth-parts">Assets {{ formatAmount(data.assetsCents) }} − Debts {{ formatAmount(data.debtsCents) }}</p>
          <p v-if="latestAsOf" class="ap-sub" data-testid="networth-asof">As of {{ formatDate(latestAsOf) }}</p>
          <p v-if="data.cosignedCents > 0" class="ap-sub" data-testid="networth-cosigned">Not counted: {{ formatAmount(data.cosignedCents) }} cosigned</p>
          <p v-if="staleCount > 0" class="ap-sub ap-stale" data-testid="networth-stale">
            {{ staleCount }} linked {{ staleCount === 1 ? 'balance is' : 'balances are' }} more than 3 days old.
          </p>
        </section>

        <section class="ap-card ap-donut" aria-label="Assets by group" data-testid="assets-donut">
          <div class="ap-donut-head">
            <Crumbs :items="crumbItems" label="Assets path" @go="opened = null" />
            <SegmentedControl :options="GROUP_OPTIONS" :model-value="group" label="Group by" @update:model-value="(g) => (group = g as Group)" />
          </div>
          <DrillPie
            v-if="slices.some((s) => s.value > 0)"
            :slices="slices"
            :dark="dark"
            :format="formatAmount"
            :label="pieLabel"
            :single-tap="opened === null"
            @select="onSelect"
          />
          <p v-else class="ap-note" data-testid="assets-none">No asset balances above zero yet.</p>
        </section>
      </div>

      <section class="ap-card ap-holdings" aria-label="Holdings" data-testid="holdings">
        <div class="ap-scroll">
          <table class="ap-table" data-testid="holdings-table">
            <tbody data-testid="group-assets">
              <tr class="ap-group"><th colspan="8" scope="colgroup"><h3 class="ap-h3">Assets</h3></th></tr>
              <tr class="ap-cols">
                <th v-for="c in ASSET_COLUMNS" :key="c.key" scope="col" :class="c.num ? 'ap-num' : ''">{{ c.label }}</th>
              </tr>
              <tr v-if="!sortedAssets.length"><td colspan="8" class="ap-note" data-testid="assets-empty">No assets yet.</td></tr>
              <tr v-for="a in sortedAssets" :key="keyOf(a)" class="ap-row" data-testid="asset-row" :data-key="keyOf(a)">
                <td v-for="c in ASSET_COLUMNS" :key="c.key" :class="c.num ? 'ap-num' : ''" :data-testid="c.testid">
                  <template v-if="c.chip"><span class="ap-chip">{{ c.cell(a) }}</span></template>
                  <template v-else>{{ c.cell(a) }}</template>
                </td>
              </tr>
              <tr class="ap-sum" data-testid="assets-subtotal">
                <th colspan="2" scope="row">Total assets</th>
                <td class="ap-num">{{ formatAmount(data.assetsCents) }}</td>
                <td colspan="5" />
              </tr>
            </tbody>

            <tbody data-testid="group-debts">
              <tr class="ap-group">
                <th colspan="8" scope="colgroup">
                  <div class="ap-list-head">
                    <h3 class="ap-h3">Debts</h3>
                    <SegmentedControl :options="SORT_OPTIONS" :model-value="debtSort" label="Sort debts" size="compact" @update:model-value="(s) => (debtSort = s as DebtSort)" />
                  </div>
                </th>
              </tr>
              <tr class="ap-cols">
                <th v-for="c in DEBT_COLUMNS" :key="c.key" scope="col" :class="c.num ? 'ap-num' : ''">{{ c.label }}</th>
                <th :colspan="8 - DEBT_COLUMNS.length" />
              </tr>
              <tr v-if="!ownDebts.length"><td colspan="8" class="ap-note" data-testid="debts-empty">No debts.</td></tr>
              <tr v-for="d in ownDebts" :key="d.accountId" class="ap-row" data-testid="debt-row">
                <td v-for="c in DEBT_COLUMNS" :key="c.key" :class="c.num ? 'ap-num' : ''" :data-testid="c.testid">{{ c.cell(d) }}</td>
                <td :colspan="8 - DEBT_COLUMNS.length" />
              </tr>
              <tr class="ap-sum" data-testid="debts-subtotal">
                <th colspan="2" scope="row">Total debts</th>
                <td class="ap-num">{{ formatAmount(data.debtsCents) }}</td>
                <td colspan="5" />
              </tr>
            </tbody>

            <tbody v-if="cosignedDebts.length" data-testid="group-cosigned">
              <tr class="ap-group"><th colspan="8" scope="colgroup"><h3 class="ap-h3">Cosigned debts (not in the totals)</h3></th></tr>
              <tr v-for="d in cosignedDebts" :key="d.accountId" class="ap-row" data-testid="cosigned-row">
                <td v-for="c in DEBT_COLUMNS" :key="c.key" :class="c.num ? 'ap-num' : ''">{{ c.cell(d) }}</td>
                <td :colspan="8 - DEBT_COLUMNS.length" />
              </tr>
            </tbody>

            <tfoot data-testid="group-networth">
              <tr class="ap-sum ap-net" data-testid="networth-row">
                <th colspan="2" scope="row">Net worth</th>
                <td class="ap-num">{{ formatAmount(data.netWorthCents) }}</td>
                <td colspan="5" />
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <div class="ap-compare" data-testid="compare-slot"><slot name="compare" /></div>

      <AssetTrendCard :person="person ?? 'all'" :dark="dark" />

      <p class="ap-foot" data-testid="assets-footnote">Facts only. This page does not give financial advice.</p>
    </template>
  </section>
</template>

<style scoped>
.assets-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.ap-h2 {
  margin: 0;
  font-size: 18px;
}
.ap-h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.ap-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 14px;
  color: rgb(var(--ink-2));
}
.ap-top {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}
.ap-card {
  min-width: 0;
  padding: 12px;
  border: 1px solid rgb(var(--line));
  border-radius: 10px;
}
.ap-label,
.ap-sub {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--ink-3));
}
.ap-sub {
  margin-top: 4px;
}
.ap-stale {
  color: rgb(var(--ink));
}
.ap-figure {
  margin: 2px 0 0;
  font-size: 28px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.ap-donut {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ap-donut-head,
.ap-list-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ap-scroll {
  overflow-x: auto;
}
.ap-table {
  width: 100%;
  min-width: 620px;
  border-collapse: collapse;
  font-size: 14px;
}
.ap-table th,
.ap-table td {
  padding: 6px 8px;
  text-align: start;
  vertical-align: top;
}
.ap-table .ap-num {
  text-align: end;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ap-group th {
  padding-top: 14px;
}
.ap-cols th {
  font-size: 12px;
  font-weight: 400;
  color: rgb(var(--ink-3));
  border-bottom: 1px solid rgb(var(--line));
}
.ap-row td {
  border-bottom: 1px solid rgb(var(--line));
}
.ap-sum th,
.ap-sum td {
  font-weight: 600;
}
.ap-net th,
.ap-net td {
  border-top: 2px solid rgb(var(--line));
  font-size: 16px;
}
.ap-chip {
  padding: 0 8px;
  border: 1px solid rgb(var(--line));
  border-radius: 999px;
  color: rgb(var(--ink-2));
}
.ap-foot {
  margin: 0;
  font-size: 12px;
  color: rgb(var(--ink-3));
}
@media (min-width: 1024px) {
  .ap-top {
    grid-template-columns: minmax(220px, 1fr) minmax(0, 2fr);
    align-items: start;
  }
}
</style>
