<script setup lang="ts">
// Net worth over time: three lines (Net worth, Assets, Debts) from GET /api/budget/assets/trend, on BalanceChart's
// multi-series mode. The trend loads only once the card scrolls into view (so the summary call on the page isn't
// slowed) and again when the person changes or a range chip is picked. No number goes in the URL: only the person and
// two dates.
// Props: person (PersonFilter), dark (site theme).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchAssetTrend } from '../../lib/budget/clientRead'
import type { BalanceSeries } from '../../lib/budget/balanceChart'
import { addDays } from '../../lib/budget/dates'
import type { AssetTrendResponse, PersonFilter } from '../../lib/budget/types'
import { MAX_RANGE_DAYS, todayIso } from '../../lib/budget/viewState'
import BalanceChart from './BalanceChart.vue'

const props = defineProps<{ person: PersonFilter; dark: boolean }>()

/** The chips. `days` is the inclusive window ending today; Max is the server's cap. */
const RANGES = [
  { id: '90d', label: '90 days', days: 90 },
  { id: '1y', label: '1 year', days: 365 },
  { id: 'max', label: 'Max', days: MAX_RANGE_DAYS },
] as const
type RangeId = (typeof RANGES)[number]['id']

const range = ref<RangeId>('90d')
const seen = ref(false)
const trend = ref<AssetTrendResponse | null>(null)
const loading = ref(false)
const failed = ref(false)
const root = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
let seq = 0

async function load() {
  const mine = ++seq
  loading.value = true
  failed.value = false
  const to = todayIso()
  const days = RANGES.find((r) => r.id === range.value)!.days
  try {
    const t = await fetchAssetTrend(props.person, addDays(to, -(days - 1)), to)
    if (mine !== seq) return
    trend.value = t
  } catch {
    if (mine !== seq) return
    trend.value = null
    failed.value = true
  } finally {
    if (mine === seq) loading.value = false
  }
}

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined' || !root.value) {
    seen.value = true
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      seen.value = true
      observer?.disconnect()
      observer = null
    }
  })
  observer.observe(root.value)
})
onBeforeUnmount(() => { observer?.disconnect(); seq++ })

// Nothing is fetched until the card has been seen; after that a new person or range refetches.
watch(seen, (v) => { if (v) void load() })
watch([() => props.person, range], () => { if (seen.value) void load() })

const series = computed<BalanceSeries[]>(() => {
  const pts = trend.value?.points ?? []
  return [
    { label: 'Net worth', points: pts.map((p) => ({ day: p.day, cents: p.netWorthCents })) },
    { label: 'Assets', points: pts.map((p) => ({ day: p.day, cents: p.assetsCents })) },
    { label: 'Debts', points: pts.map((p) => ({ day: p.day, cents: p.debtsCents })) },
  ]
})
</script>

<template>
  <section ref="root" class="atc" aria-label="Net worth over time" data-testid="asset-trend">
    <div class="atc-head">
      <h3 class="atc-title">Net worth over time</h3>
      <div class="atc-chips" role="group" aria-label="Range">
        <button
          v-for="r in RANGES"
          :key="r.id"
          type="button"
          class="btn atc-chip"
          :class="{ 'atc-chip-on': range === r.id }"
          :aria-pressed="range === r.id"
          :data-testid="`trend-range-${r.id}`"
          @click="range = r.id"
        >{{ r.label }}</button>
      </div>
    </div>

    <div v-if="failed" class="atc-note" role="alert" data-testid="trend-error">
      <span>Couldn’t load the trend.</span>
      <button type="button" class="btn" data-testid="trend-retry" @click="load">Retry</button>
    </div>
    <div v-else-if="!seen || (loading && !trend)" class="atc-skeleton" aria-busy="true" aria-label="Loading trend" data-testid="trend-loading" />
    <BalanceChart
      v-else
      :series="series"
      :dark="dark"
      label="Net worth, assets and debts"
      empty-text="No balance history yet. The trend starts with the first balance saved."
    />
  </section>
</template>

<style scoped>
.atc {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.atc-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.atc-title {
  margin: 0;
  font-size: 15px;
}
.atc-chips {
  display: flex;
  gap: 6px;
}
.atc-chip-on {
  font-weight: 600;
  border-color: rgb(var(--ink-2));
}
.atc-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  color: rgb(var(--ink-2));
}
.atc-skeleton {
  height: 220px;
  border-radius: 8px;
  background: rgb(var(--sunken));
}
</style>
