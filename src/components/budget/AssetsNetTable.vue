<script setup lang="ts">
// The Assets page's own net table, shown while no asset is picked in the Compare panel (ADR 0014): every asset's column on its own
// estimates, with its own years box (default 5, 1 to 30). Client-only: nothing is saved, sent or put in the URL. The table is NetTable.vue.
import { computed, ref } from 'vue'
import { netRows, parseYears } from '../../lib/budget/pairNet'
import { MAX_YEARS } from '../../lib/budget/whatIf'
import type { AssetRow, AssetsResponse, TaxProfile } from '../../lib/budget/types'
import NetTable from './NetTable.vue'

type DebtRow = AssetsResponse['debts'][number]

const props = withDefaults(defineProps<{ assets: AssetRow[]; debts: DebtRow[]; taxProfiles?: TaxProfile[]; now?: Date }>(), { taxProfiles: () => [], now: undefined })

const yearsText = ref('5')
const parsed = computed(() => parseYears(yearsText.value))
const hasRows = computed(() => netRows(props.debts).length > 0)
</script>

<template>
  <section v-if="hasRows" class="ant" aria-label="Net gain or loss by asset and debt" data-testid="assets-net">
    <h3 class="ant-h3">What-if: net by asset and debt</h3>
    <label class="ant-years">
      <span>Years (1 to {{ MAX_YEARS }})</span>
      <input v-model="yearsText" type="text" inputmode="numeric" autocomplete="off" data-testid="assets-net-years" />
    </label>
    <p v-if="parsed.error" class="ant-error" role="alert" data-testid="assets-net-error">{{ parsed.error }}</p>
    <NetTable v-else :assets="assets" :debts="debts" :years="parsed.years as number" :tax-profiles="taxProfiles" :now="now" show-empty testid-prefix="assets-net" />
  </section>
</template>

<style scoped>
.ant {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 1px solid rgb(var(--line));
  border-radius: 10px;
}
.ant-h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.ant-years {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 12rem;
  min-width: 0;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.ant-years input {
  min-height: 44px;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  font-size: 14px;
}
.ant-error {
  margin: 0;
  font-size: 14px;
  color: rgb(var(--ink));
}
</style>
