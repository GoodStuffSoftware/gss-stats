<script setup lang="ts">
// The what-if net table (ADR 0014): assets are the columns, debts the rows, each cell the estimated net gain or loss of covering that
// debt now from that asset. The one table used by the Compare panel (with a picked asset's typed values) and by the Assets page on its
// own (no pick, every column on its own estimates). All the cell math is pairNet.netGrid; this component only lays it out.
// Nothing is saved or sent. `showEmpty` adds a one-line note when there are debts but no asset to compare.
import { computed } from 'vue'
import { netGrid, netLabel, netRows, noWithdrawAssets, businessAssets, type Cell, type PairTyped } from '../../lib/budget/pairNet'
import { formatApr } from '../../lib/budget/pieModel'
import { formatAmount } from '../../lib/budget/tableModel'
import type { AssetRow, AssetsResponse, TaxProfile } from '../../lib/budget/types'

type DebtRow = AssetsResponse['debts'][number]

const props = withDefaults(defineProps<{
  assets: AssetRow[]
  debts: DebtRow[]
  years: number
  taxProfiles?: TaxProfile[]
  now?: Date
  /** The picked asset's key and its typed values (the panel); null on the page's own table. */
  pickedKey?: string | null
  typed?: PairTyped
  payments?: Record<string, number | null>
  showEmpty?: boolean
  testidPrefix?: string
}>(), { taxProfiles: () => [], now: undefined, pickedKey: null, typed: () => ({}), payments: () => ({}), showEmpty: false, testidPrefix: 'compare-net' })

const money = (c: number) => formatAmount(c)
const keyOf = (a: AssetRow) => `${a.ref.kind}:${a.ref.id}`
const assetName = (a: AssetRow) => (a.mask ? `${a.label} ••${a.mask}` : a.label)
const debtName = (d: DebtRow) => (d.last4 ? `${d.label} ••${d.last4}` : d.label)
const yearsWord = computed(() => `${props.years} ${props.years === 1 ? 'year' : 'years'}`)
const picked = computed(() => (props.pickedKey ? props.assets.find((a) => keyOf(a) === props.pickedKey) ?? null : null))

const full = computed(() => netGrid({ assets: props.assets, debts: props.debts, profiles: props.taxProfiles, now: props.now ?? new Date(), years: props.years, pickedKey: props.pickedKey, typed: props.typed, payments: props.payments }))
const grid = computed(() => (full.value.columns.length && full.value.rows.length ? full.value : null))
const noRows = computed(() => netRows(props.debts).length === 0)
const noWithdraw = computed(() => noWithdrawAssets(props.assets))
const business = computed(() => businessAssets(props.assets))
const leftOut = computed(() => props.debts.some((d) => d.cosigned || d.aprBp === null || d.balanceCents === null || d.balanceCents <= 0))

type CellView = { kind: 'net'; text: string; cls: string; sub: string | null } | { kind: 'wait'; names: string } | { kind: 'none'; why: string }
/** What a cell shows: the net with its sign and word (and "covers X of Y" when the asset covers only part), or what it waits for, or why there is none. */
function view(c: Cell): CellView {
  if (c.kind === 'wait') return { kind: 'wait', names: c.needs.join(' and ') }
  if (c.kind === 'none') return { kind: 'none', why: c.why }
  const l = netLabel(c.parts.netCents)
  return { kind: 'net', text: l.text, cls: l.tone === 'gain' ? 'nt-gain' : l.tone === 'loss' ? 'nt-loss' : '', sub: c.parts.coveredCents < c.parts.debtCents ? `covers ${money(c.parts.coveredCents)} of ${money(c.parts.debtCents)}` : null }
}
const views = computed(() => (grid.value ? grid.value.rows.map((r) => ({ debt: r.debt, cells: r.cells.map(view) })) : []))
const id = (s: string) => `${props.testidPrefix}-${s}`
</script>

<template>
  <section v-if="grid" class="nt" :data-testid="`${testidPrefix}-table-block`">
    <h4 class="nt-h4">Net gain or loss by asset and debt, at the end of {{ yearsWord }}</h4>
    <p class="nt-sub">Each cell covers that one debt now from that one asset, against leaving the asset and paying the debt on its schedule. A gain has + and is green; a loss has − and is red.</p>
    <p v-if="picked" class="nt-sub">The {{ assetName(picked) }} column uses the rates above; every other column uses its own estimates. Payments: the one typed above for a ticked debt, else the one on file; none on file means interest only.</p>
    <p v-else class="nt-sub">Each column uses that asset’s own estimates. Payments: the one on file; none on file means interest only. An estimate, not tax advice.</p>
    <div class="nt-scroll" :data-testid="id('scroll')">
      <table class="nt-table nt-net" :data-testid="id('table')">
        <thead>
          <tr><th scope="col">Debt</th><th v-for="a in grid.columns" :key="keyOf(a)" scope="col" class="nt-num">{{ assetName(a) }}</th></tr>
        </thead>
        <tbody>
          <tr v-for="r in views" :key="r.debt.accountId" :data-testid="id('row')">
            <th scope="row">{{ debtName(r.debt) }} <span class="nt-meta"><span class="nt-nw">{{ money(r.debt.balanceCents ?? 0) }}</span> <span class="nt-nw">at {{ formatApr(r.debt.aprBp ?? 0) }}</span></span></th>
            <td v-for="(c, i) in r.cells" :key="keyOf(grid.columns[i])" class="nt-num" :data-label="assetName(grid.columns[i])" :data-testid="id('cell')">
              <span class="nt-cell">
                <template v-if="c.kind === 'net'"><span class="nt-cell-val" :class="c.cls">{{ c.text }}</span><span v-if="c.sub" class="nt-cell-sub">{{ c.sub }}</span></template>
                <template v-else-if="c.kind === 'wait'"><span class="nt-cell-sub">needs a {{ c.names }}</span></template>
                <template v-else><span class="nt-cell-sub">{{ c.why }}</span></template>
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="noWithdraw.length" class="nt-sub" :data-testid="id('nowithdraw')">Left out, can’t be withdrawn: {{ noWithdraw.map(assetName).join(', ') }}.</p>
    <p v-if="business.length" class="nt-sub" :data-testid="id('business')">Left out, business account: {{ business.map(assetName).join(', ') }}.</p>
    <p v-if="leftOut" class="nt-sub" :data-testid="id('leftout')">Cosigned debts and debts without a rate or balance are left out.</p>
  </section>
  <p v-else-if="showEmpty && !noRows" class="nt-sub" :data-testid="id('no-assets')">No asset can be compared: none is counted, withdrawable and above $0.</p>
</template>

<style scoped>
.nt {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.nt-h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.nt-sub {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--ink-3));
}
.nt-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
.nt-table th,
.nt-table td {
  padding: 6px 8px;
  text-align: start;
  border-bottom: 1px solid rgb(var(--line));
  font-weight: 400;
}
.nt-table thead th {
  font-size: 12px;
  color: rgb(var(--ink-3));
}
.nt-table .nt-num {
  text-align: end;
  font-variant-numeric: tabular-nums;
}
/* Net gain or loss: colour only with a sign and a word beside it (ADR 0014). */
.nt-gain {
  color: rgb(var(--gain));
  white-space: nowrap;
}
.nt-loss {
  color: rgb(var(--loss));
  white-space: nowrap;
}
.nt-meta {
  font-size: 12px;
  color: rgb(var(--ink-3));
}
.nt-scroll {
  max-width: 100%;
  overflow-x: auto;
}
.nt-net th[scope='row'] {
  overflow-wrap: anywhere;
}
.nt-net .nt-nw {
  white-space: nowrap;
}
@media (min-width: 640px) {
  .nt-net th[scope='row'] {
    min-width: 11rem;
    overflow-wrap: normal;
  }
}
.nt-net td .nt-cell {
  display: inline-block;
}
.nt-net td .nt-cell-val {
  white-space: nowrap;
}
.nt-net td .nt-cell-sub {
  display: block;
  font-size: 12px;
  color: rgb(var(--ink-3));
}
@media (max-width: 639px) {
  .nt-net thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .nt-net,
  .nt-net tbody,
  .nt-net tr,
  .nt-net th,
  .nt-net td {
    display: block;
  }
  .nt-net tr {
    border: 1px solid rgb(var(--line));
    border-radius: 8px;
    margin-bottom: 8px;
    padding: 4px 0;
  }
  .nt-net td {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 0;
  }
  .nt-net td::before {
    content: attr(data-label);
    color: rgb(var(--ink-2));
    text-align: start;
    overflow-wrap: break-word;
  }
  .nt-net td .nt-cell {
    text-align: end;
  }
}
</style>
