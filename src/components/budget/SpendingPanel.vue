<script setup lang="ts">
// The spending pie: DrillPie of the current /summary answer, the crumbs back up, the total, the "Needs review
// (n)" toggle and, once inside a category, a switch for what the next level groups by. BudgetSection owns the
// state and the fetching (and the loading / error / empty-range screens); this panel only draws and reports
// clicks. A slice on the pie opens with one mouse click, or on touch and pen with a double-tap or a press held for
// half a second (a tap only shows its tooltip; a hint under the pie says which); at the purchase level a click
// picks, as there is nothing to open. The list rows under the pie and the crumbs open with one click. Browser
// Back and Forward over the levels are the view state's (lib/budget/drillHistory.ts).
//
// Props
//   summary:    SummaryResponse   the answer for the CURRENT state; never null, never empty at the top level.
//                                 `summary.level` says what the slices are: 'category' (path empty), 'merchant'
//                                 (one step, or accounts when groupBy is 'account') or 'purchase' (two steps;
//                                 not drillable).
//   categories: Category[]        from /meta: the colours (the same ones the table's dots use).
//   path:       DrillStep[]       the crumbs (0-2 steps; step i has level 'category' | 'merchant').
//   groupBy:    'merchant' | 'account'   how the second level groups.
//   reviewOnly: boolean           the "Needs review" toggle state.
//   dark:       boolean           site theme.
//   refreshing: boolean           a newer answer is loading; keep the old pie on screen, dimmed.
// Emits
//   drill(step)            a slice was picked: push it (the next level; never emitted at 'purchase').
//   crumb(depth)           a crumb was picked: pop back to `depth` steps (0 = the top).
//   group-by(g)            the second-level grouping switch.
//   review-only(on)        the "Needs review (n)" toggle.
//   select-purchase(id)    a purchase slice was picked: the table scrolls to and highlights that row.
//   jump-to-list           the "Transactions ↓" link under the Total (shown while `jump` is on).
import { computed, ref, watch } from 'vue'
import { isLineId } from '../../lib/budget/business'
import { donutSizeKey, readLegendSide, writeLegendSide, type LegendSide } from '../../lib/budget/panelVisibility'
import { OTHER_KEY, spendingSlices } from '../../lib/budget/pieModel'
import { formatAmount } from '../../lib/budget/tableModel'
import type { Category, SummaryResponse } from '../../lib/budget/types'
import { FOLD_STEP_KEY, realSteps, type DrillStep, type GroupBy } from '../../lib/budget/viewState'
import DrillPie, { type PieTransition } from '../charts/DrillPie.vue'
import Crumbs from '../nav/Crumbs.vue'
import SegmentedControl, { type SegOption } from '../ui/SegmentedControl.vue'

const props = defineProps<{
  /** One chart has the whole width: the donut is bigger, beside its legend. */
  solo?: boolean
  /** Shown in the Both tab: the two donuts share one size (lib/budget/panelVisibility.ts donutSizeKey). */
  both?: boolean
  summary: SummaryResponse
  categories: Category[]
  path: DrillStep[]
  groupBy: GroupBy
  reviewOnly: boolean
  dark: boolean
  refreshing: boolean
  /** The list starts below the first screen: offer a jump to it under the Total. */
  jump?: boolean
}>()
const emit = defineEmits<{
  drill: [step: DrillStep]
  crumb: [depth: number]
  'group-by': [g: GroupBy]
  'review-only': [on: boolean]
  'select-purchase': [txnId: string]
  'jump-to-list': []
}>()

// Which side of the donut the legend takes in the wide layout: remembered on this device.
const legendSide = ref<LegendSide>(readLegendSide('spending'))
function onLegendSide(side: LegendSide) {
  legendSide.value = side
  writeLegendSide('spending', side)
}

// Under a Schedule C line (the Business page) the next level is its categories, not stores.
const GROUP_OPTIONS = computed<SegOption[]>(() => [
  { value: 'merchant', label: props.path[0] && isLineId(props.path[0].key) ? 'Categories' : 'Stores', testid: 'group-merchant' },
  { value: 'account', label: 'Accounts', testid: 'group-account' },
])

const TOP_LABEL = 'All spending'
// "Filed on the line itself" has its line's key, so a repeated key is told apart for the crumb list.
const crumbItems = computed(() => [
  { key: '', label: TOP_LABEL },
  ...props.path.map((s, i) => ({ key: props.path.findIndex((x) => x.key === s.key) < i ? `${s.key}#${i}` : s.key, label: s.label })),
])
// Inside a folded bucket (the last step is the bucket's own): the pie is the slices the bucket holds, each of them
// drillable like any other. The answer is the parent level's, so nothing is fetched for it.
const inFold = computed(() => props.path[props.path.length - 1]?.key === FOLD_STEP_KEY)
const slices = computed(() => {
  const all = spendingSlices(props.summary, props.categories, realSteps(props.path), undefined, props.groupBy)
  if (!inFold.value) return all
  return all.find((s) => s.key === OTHER_KEY)?.members ?? all
})
const where = computed(() => (props.path.length ? props.path[props.path.length - 1].label : TOP_LABEL))
const NEXT_LEVEL: Record<string, DrillStep['level'] | undefined> = { category: 'category', merchant: 'merchant' }

function onSelect(key: string) {
  const level = props.summary.level
  if (level === 'purchase') {
    if (key !== OTHER_KEY) emit('select-purchase', key) // the folded bucket holds purchases: its arrow lists them
    return
  }
  const stepLevel = NEXT_LEVEL[level]
  if (!stepLevel) return
  // the folded bucket opens its own pie of the slices it holds
  const label = key === OTHER_KEY ? (slices.value.find((s) => s.key === key)?.label ?? key) : (props.summary.slices.find((s) => s.key === key)?.label ?? key)
  emit('drill', { level: stepLevel, key, label })
}

const pieLabel = computed(() => `Spending in ${where.value}`)

// How the next pie relates to the one on screen, from the path alone: one step deeper means the slice just
// picked (the last step's key) opened; one step up means the pie grows around the slice just left (the step
// that was dropped). Set before the pie re-renders (the watcher runs ahead of the render), so the pie reads
// it together with its new slices. The pie stays mounted across levels: the old one stays until the new one's
// slices arrive, and there is no skeleton in between.
const transition = ref<PieTransition | undefined>(undefined)
watch(
  () => props.path.map((s) => s.key),
  (now, before) => {
    const same = now.length === before.length && now.every((k, i) => k === before[i])
    if (same) return
    if (now.length > before.length && before.every((k, i) => k === now[i])) transition.value = { key: now[before.length], dir: 'in' }
    else if (now.length < before.length && now.every((k, i) => k === before[i])) transition.value = { key: before[now.length], dir: 'out' }
    else transition.value = undefined
  },
)
</script>

<template>
  <div class="spending-panel" data-testid="spending-panel" :class="{ refreshing }" :aria-busy="refreshing">
    <div class="sp-top">
      <div class="sp-head">
        <Crumbs :items="crumbItems" label="Spending path" @go="(i) => emit('crumb', i)" />
        <div class="sp-controls">
          <SegmentedControl
            v-if="realSteps(path).length >= 1"
            :options="GROUP_OPTIONS"
            :model-value="groupBy"
            label="Group by"
            @update:model-value="(g) => emit('group-by', g as GroupBy)"
          />
          <button
            v-if="summary.reviewCount > 0 || reviewOnly"
            type="button"
            class="sp-review"
            :class="{ on: reviewOnly }"
            :aria-pressed="reviewOnly"
            data-testid="review-toggle"
            @click="emit('review-only', !reviewOnly)"
          >Needs review ({{ summary.reviewCount }})</button>
        </div>
      </div>

      <p class="sp-total" data-testid="spending-total">
        <span class="sp-total-label">Total</span>
        <strong class="sp-total-value">{{ formatAmount(summary.totalCents) }}</strong>
        <button v-if="jump" type="button" class="sp-jump" data-testid="jump-to-list" @click="emit('jump-to-list')">Transactions ↓</button>
      </p>
    </div>

    <div class="sp-body">
      <DrillPie
        :slices="slices"
        :dark="dark"
        :transition="transition"
        :deliberate="summary.level !== 'purchase'"
        :single-tap="summary.level !== 'purchase'"
        :format="formatAmount"
        :label="pieLabel"
        resizable
        :wide="solo"
        :size-key="donutSizeKey('spending', !!both)"
        :legend-side="legendSide"
        :legend-picker="!both"
        @update:legend-side="onLegendSide"
        @select="onSelect"
      />
      <p v-if="slices.length === 0" class="sp-none" data-testid="spending-none">Nothing above zero here: refunds cover the spending.</p>
    </div>
  </div>
</template>

<style scoped>
.spending-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  transition: opacity 150ms ease-out;
}
.spending-panel.refreshing {
  opacity: 0.6;
}
/* The header stack (crumbs, controls, total): ONE grid row of the section's panel layout (BudgetSection.vue), so
 * the debt panel's header sits in the same row whatever height this one has. */
.sp-top {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.sp-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.sp-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.sp-review {
  min-height: 44px;
  padding: 0 14px;
  border: 0;
  background: transparent;
  color: rgb(var(--ink-2));
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.sp-review {
  border: 1px solid rgb(var(--line));
  border-radius: 8px;
}
.sp-review.on {
  border-color: rgb(var(--amber));
  color: rgb(var(--ink));
  font-weight: 600;
}
.sp-review:focus-visible {
  outline: 2px solid rgb(var(--amber));
  outline-offset: -2px;
}
.sp-total {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
}
.sp-total-label {
  font-size: 14px;
  color: rgb(var(--ink-2));
}
.sp-total-value {
  font-size: 22px;
  font-variant-numeric: tabular-nums;
}
.sp-jump {
  flex-basis: 100%;
  text-align: left;
  min-height: 44px;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: rgb(var(--ink-2));
  font: inherit;
  font-size: 14px;
  text-decoration: underline;
  cursor: pointer;
}
.sp-jump:focus-visible {
  outline: 2px solid rgb(var(--amber));
  outline-offset: -2px;
}
.sp-body {
  min-width: 0;
}
.sp-none {
  margin: 8px 0 0;
  font-size: 14px;
  color: rgb(var(--ink-2));
}
@media (prefers-reduced-motion: reduce) {
  .spending-panel {
    transition: none;
  }
}
</style>
