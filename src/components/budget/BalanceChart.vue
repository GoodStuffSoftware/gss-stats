<script setup lang="ts">
// One debt's balance over time as a line: the chart on the debt's page (DebtDetail "Balance over time") and the
// one a slice of the debt pie opens in place (DebtPanel). With no balance history it says so instead of drawing
// an empty chart.
// Props: history (the rows of GET /api/budget/debts/:id, any order), dark (site theme), label (names the debt, for
// the chart's accessible name).
// Opt-in multi-line mode: pass `series` (BalanceSeries[]: label, points {day, cents}, optional color) and the chart draws
// one legend-labelled line per series on a shared day axis; `history` is then ignored. A series that starts later leaves a
// gap before its first point, never a zero. `emptyText` replaces the "no history" line when no series has a point. `dayLabel` (opt-in) renames an x-axis day (a synthetic day as "Year 3").
import { computed } from 'vue'
import { balanceLineConfig, seriesEmpty, type BalanceSeries } from '../../lib/budget/balanceChart'
import BaseChart from '../charts/BaseChart.vue'

const props = defineProps<{
  history?: ReadonlyArray<{ asOf: string; balanceCents: number }>
  series?: ReadonlyArray<BalanceSeries>
  dark: boolean
  label: string
  emptyText?: string
  dayLabel?: (day: string) => string
}>()

const sorted = computed(() => [...(props.history ?? [])].sort((a, b) => a.asOf.localeCompare(b.asOf)))
const hasData = computed(() => (props.series ? !seriesEmpty(props.series) : sorted.value.length > 0))
const config = computed(() => balanceLineConfig(sorted.value, props.dark, props.series, props.dayLabel))
</script>

<template>
  <div v-if="hasData" class="dd-chart" role="img" :aria-label="`Balance history of ${label}`" data-testid="debt-chart">
    <BaseChart :config="config" :drill-open="false" />
  </div>
  <p v-else class="dd-chart-none" data-testid="debt-chart-none">{{ emptyText ?? 'No balance history yet.' }}</p>
</template>

<style scoped>
.dd-chart {
  position: relative;
  height: 220px;
}
.dd-chart-none {
  margin: 0;
  font-size: 14px;
  color: rgb(var(--ink-2));
}
</style>
