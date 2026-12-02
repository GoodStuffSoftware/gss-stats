<script setup lang="ts">
// Budget filters: ONE range control, the smart date field (type words such as "last 30 days" or "Oct 1 to Nov 15", or open its
// calendar and pick one date or a range; components/ui/SmartDateRange.vue), then a person segmented control (All + the people
// from GET /api/budget/meta). There is no Range dropdown: a stored preset id in an old link or saved view is just a from/to pair.
// Props: from, to (YYYY-MM-DD), person ('all' or a person id), people (from /meta), today (tests only).
// Emits: `range` ({from, to}; only ever a range the server accepts) and `person` (id or 'all').
// Phone: the smart date field takes the full first row, the person control the last.
import { computed } from 'vue'
import type { IsoDate, Person, PersonFilter } from '../../lib/budget/types'
import { MAX_RANGE_DAYS, rangeMonths, todayIso } from '../../lib/budget/viewState'
import SmartDateRange from '../ui/SmartDateRange.vue'

const props = defineProps<{ from: IsoDate; to: IsoDate; person: PersonFilter; people: Person[]; today?: IsoDate; rangeHidden?: boolean }>()
const emit = defineEmits<{ range: [r: { from: IsoDate; to: IsoDate }]; person: [p: PersonFilter] }>()

const todayStr = computed(() => props.today ?? todayIso())
// The months the picked range covers, from the same range the queries use (props.from / props.to).
const covers = computed(() => rangeMonths(props.from, props.to, todayStr.value))

/** Dates typed or picked in the smart field (it has already checked the length). */
function onSmart(r: { from: IsoDate; to: IsoDate }) {
  if (r.from !== props.from || r.to !== props.to) emit('range', r)
}
</script>

<template>
  <div class="budget-filters" role="group" aria-label="Budget filters">
    <div v-if="!rangeHidden" class="bf-range">
      <SmartDateRange class="bf-smart" :from="from" :to="to" :today="today" :max-days="MAX_RANGE_DAYS" label="Dates" testid="budget-date" @change="onSmart" />
      <span v-if="covers" class="bf-covers" data-testid="budget-range-months">Covers {{ covers }}</span>
    </div>
    <div class="bf-person" role="radiogroup" aria-label="Person">
      <button
        type="button"
        role="radio"
        class="bf-seg"
        :class="{ on: person === 'all' }"
        :aria-checked="person === 'all'"
        data-testid="budget-person-all"
        @click="emit('person', 'all')"
      >All</button>
      <button
        v-for="p in people"
        :key="p.id"
        type="button"
        role="radio"
        class="bf-seg"
        :class="{ on: person === p.id }"
        :aria-checked="person === p.id"
        :data-testid="`budget-person-${p.id}`"
        @click="emit('person', p.id)"
      >{{ p.label }}</button>
    </div>
  </div>
</template>

<style scoped>
.budget-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
}
.bf-range {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bf-person {
  display: inline-flex;
  border: 1px solid rgb(var(--line-2));
  border-radius: 9px;
  overflow: hidden;
}
.bf-seg {
  min-height: 36px;
  padding: 4px 14px;
  border: 0;
  border-left: 1px solid rgb(var(--line-2));
  background: rgb(var(--surface));
  color: rgb(var(--ink));
  font-size: 13px;
}
.bf-seg:first-child {
  border-left: 0;
}
.bf-seg.on {
  background: rgb(var(--amber));
  color: #fff;
}
.bf-seg:focus-visible {
  outline: 2px solid rgb(var(--amber));
  outline-offset: 1px;
}
.bf-covers {
  font-size: 12px;
  opacity: 0.75;
  overflow-wrap: anywhere;
}
@media (max-width: 700px) {
  .bf-covers {
    flex-basis: 100%;
  }
  .bf-range {
    flex-basis: 100%;
    min-width: 0;
  }
  .bf-smart {
    flex: 1 1 100%;
  }
  .bf-person {
    flex-basis: 100%;
  }
  .bf-seg {
    flex: 1 1 0;
    min-height: 44px;
  }
}
</style>
