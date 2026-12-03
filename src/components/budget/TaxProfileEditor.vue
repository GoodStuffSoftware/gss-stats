<script setup lang="ts">
// The editor for a person's tax profile (Assets what-if), in the shared ModalPanel (a bottom sheet under 600 px). It takes a few
// boxes from last year's W-2, typed in: Box 1, and Box 16 / Box 17 for the state withholding rate. The W-2 itself is never
// uploaded (it carries a Social Security number). A joint return can name the spouse's profile; the other W-2 is optional. The
// numbers feed an estimate in the what-if panel, not tax advice (src/lib/budget/taxEstimate.ts). Same pattern as AssetEditor.vue.
// Limits mirror functions/api/budget/tax-profile.ts and the table CHECKs in migrations/gss-budget/0012_tax_profiles.sql.
//
// Props: open, people, profiles (every saved profile), now (tests only), returnTo. Emits: close, saved.
import { computed, ref, watch } from 'vue'
import { BudgetApiError, deleteTaxProfile, putTaxProfile } from '../../lib/budget/clientEdit'
import { parseMoney } from '../../lib/budget/money'
import type { FilingStatus } from '../../lib/budget/taxTables'
import type { Person, TaxProfile } from '../../lib/budget/types'
import ModalPanel from '../ui/ModalPanel.vue'

const props = withDefaults(defineProps<{
  open: boolean
  people?: Person[]
  profiles?: TaxProfile[]
  now?: Date
  returnTo?: HTMLElement | null
}>(), { people: () => [], profiles: () => [], now: undefined, returnTo: null })
const emit = defineEmits<{ close: []; saved: [] }>()

const STATUSES: Array<{ value: FilingStatus; label: string }> = [
  { value: 'single', label: 'Single' },
  { value: 'mfj', label: 'Married filing jointly' },
  { value: 'mfs', label: 'Married filing separately' },
  { value: 'hoh', label: 'Head of household' },
]
const MAX_CENTS = 10_000_000_000
const HINT = "Type only these boxes. Do not upload the W-2; it carries a Social Security number. The other person's W-2 is optional. They feed an estimate, not tax advice."

const thisYear = computed(() => (props.now ?? new Date()).getFullYear())
const person = ref('')
const yearText = ref('')
const status = ref<FilingStatus>('single')
const box1 = ref('')
const box16 = ref('')
const box17 = ref('')
const spouse = ref('') // '' = not named
const birth = ref('')
const saving = ref(false)
const error = ref('')
const confirmDelete = ref(false)

const existing = computed(() => props.profiles.find((p) => p.personId === person.value) ?? null)
const spouseChoices = computed(() => props.people.filter((p) => p.id !== person.value))
const centsText = (c: number | null) => (c === null ? '' : (c / 100).toFixed(2))

/** Fill the form from the person's saved profile, or blank (last year, single) when there is none. */
function fill() {
  const p = existing.value
  yearText.value = String(p?.w2Year ?? thisYear.value - 1)
  status.value = p?.filingStatus ?? 'single'
  box1.value = centsText(p?.wagesCents ?? null)
  box16.value = centsText(p?.stateWagesCents ?? null)
  box17.value = centsText(p?.stateTaxCents ?? null)
  spouse.value = p?.spouseId ?? ''
  birth.value = p?.birthYear === null || p?.birthYear === undefined ? '' : String(p.birthYear)
  error.value = ''
  confirmDelete.value = false
}
watch(() => props.open, (open) => {
  if (!open) return
  if (!props.people.some((p) => p.id === person.value)) person.value = props.people[0]?.id ?? ''
  fill()
}, { immediate: true })
watch(person, fill)

function errText(e: unknown): string {
  if (e instanceof BudgetApiError) {
    if (e.status === 403) return 'You do not have access to change this.'
    if (e.status === 404) return 'There is no profile saved for that person.'
    if (e.status === 409) return e.message.replace(/^budget 409: /, '')
    if (e.status === 400) return e.message.replace(/^budget 400: /, '')
  }
  return 'Could not save. Check your connection and try again.'
}

type Checked = { ok: true; body: Parameters<typeof putTaxProfile>[0] } | { ok: false; error: string }
function check(): Checked {
  const bad = (m: string): Checked => ({ ok: false, error: m })
  if (!person.value) return bad('Pick a person.')
  const year = Number(yearText.value.trim())
  if (!/^\d{4}$/.test(yearText.value.trim()) || year < 2020 || year > thisYear.value) return bad(`The W-2 year must be from 2020 to ${thisYear.value}.`)
  const wages = parseMoney(box1.value)
  if (wages === null || wages < 0 || wages > MAX_CENTS) return bad('Box 1 is required: type it as dollars, like 52,000.00.')
  const has16 = box16.value.trim() !== ''
  const has17 = box17.value.trim() !== ''
  if (has16 !== has17) return bad('Box 16 and Box 17 go together: type both or leave both empty.')
  let stateWages: number | null = null
  let stateTax: number | null = null
  if (has16 && has17) {
    stateWages = parseMoney(box16.value)
    stateTax = parseMoney(box17.value)
    if (stateWages === null || stateTax === null || stateWages < 1 || stateWages > MAX_CENTS || stateTax < 0 || stateTax > MAX_CENTS) return bad('Box 16 and Box 17 are dollar amounts, Box 16 at least $0.01.')
    if (stateTax > stateWages) return bad('Box 17 cannot be more than Box 16.')
  }
  let birthYear: number | null = null
  if (birth.value.trim() !== '') {
    birthYear = Number(birth.value.trim())
    if (!/^\d{4}$/.test(birth.value.trim()) || birthYear < 1900 || birthYear > thisYear.value) return bad(`The birth year must be from 1900 to ${thisYear.value}.`)
  }
  const spouseId = status.value === 'mfj' && spouse.value ? spouse.value : null
  return { ok: true, body: { personId: person.value, w2Year: year, filingStatus: status.value, wagesCents: wages, stateWagesCents: stateWages, stateTaxCents: stateTax, spouseId, birthYear } }
}

async function save() {
  if (saving.value) return
  error.value = ''
  const c = check()
  if (!c.ok) { error.value = c.error; return }
  saving.value = true
  try {
    await putTaxProfile(c.body)
    emit('saved')
    emit('close')
  } catch (e) {
    error.value = errText(e)
  } finally {
    saving.value = false
  }
}

async function remove() {
  if (saving.value || !existing.value) return
  error.value = ''
  saving.value = true
  try {
    await deleteTaxProfile(person.value)
    emit('saved')
    emit('close')
  } catch (e) {
    error.value = errText(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <ModalPanel :open="open" title="Tax estimate details" title-id="tp-title" :return-to="returnTo" sheet @close="emit('close')">
    <div class="tp" data-testid="tax-profile-editor">
      <form class="tp-form" novalidate data-testid="tp-form" @submit.prevent="save">
        <p class="tp-hint" data-testid="tp-hint">{{ HINT }}</p>
        <label class="tp-field">
          <span>Person</span>
          <select v-model="person" data-testid="tp-person">
            <option v-for="p in people" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
        </label>
        <label class="tp-field">
          <span>W-2 year</span>
          <input v-model="yearText" type="text" inputmode="numeric" autocomplete="off" data-testid="tp-year" />
        </label>
        <label class="tp-field">
          <span>Filing status</span>
          <select v-model="status" data-testid="tp-status">
            <option v-for="s in STATUSES" :key="s.value" :value="s.value">{{ s.label }}</option>
          </select>
        </label>
        <label class="tp-field">
          <span>Box 1 Wages, tips, other compensation ($)</span>
          <input v-model="box1" type="text" inputmode="decimal" autocomplete="off" placeholder="52,000.00" data-testid="tp-box1" />
        </label>
        <label class="tp-field">
          <span>Box 16 State wages, tips, etc. ($)</span>
          <input v-model="box16" type="text" inputmode="decimal" autocomplete="off" data-testid="tp-box16" />
        </label>
        <label class="tp-field">
          <span>Box 17 State income tax ($)</span>
          <input v-model="box17" type="text" inputmode="decimal" autocomplete="off" data-testid="tp-box17" />
        </label>
        <label v-if="status === 'mfj'" class="tp-field">
          <span>Spouse on this return</span>
          <select v-model="spouse" data-testid="tp-spouse">
            <option value="">Not named</option>
            <option v-for="p in spouseChoices" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
        </label>
        <label class="tp-field">
          <span>Birth year (optional)</span>
          <input v-model="birth" type="text" inputmode="numeric" autocomplete="off" data-testid="tp-birth" />
        </label>
        <div class="tp-row">
          <button type="submit" class="btn btn-primary tp-btn" :disabled="saving" data-testid="tp-save">{{ saving ? 'Saving…' : 'Save' }}</button>
          <button v-if="existing && !confirmDelete" type="button" class="btn tp-btn" data-testid="tp-delete" @click="confirmDelete = true">Remove…</button>
          <button type="button" class="btn tp-btn" data-testid="tp-cancel" @click="emit('close')">Cancel</button>
        </div>
        <div v-if="existing && confirmDelete" class="tp-confirm" role="group" aria-label="Confirm remove" data-testid="tp-confirm">
          <p class="tp-fixed">Remove this person's tax profile? The what-if goes back to blank tax rates.</p>
          <div class="tp-row">
            <button type="button" class="btn tp-btn tp-danger" :disabled="saving" data-testid="tp-delete-confirm" @click="remove">Remove for good</button>
            <button type="button" class="btn tp-btn" data-testid="tp-delete-cancel" @click="confirmDelete = false">Keep it</button>
          </div>
        </div>
        <p v-if="error" class="tp-error" role="alert" data-testid="tp-error">{{ error }}</p>
      </form>
    </div>
  </ModalPanel>
</template>

<style scoped>
.tp {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.tp-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.tp-field input,
.tp-field select {
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid rgb(var(--line));
  border-radius: 8px;
  background: rgb(var(--surface));
  color: rgb(var(--ink));
  font: inherit;
  font-size: 14px;
}
.tp-field input:focus-visible,
.tp-field select:focus-visible {
  outline: 2px solid rgb(var(--amber));
  outline-offset: 1px;
}
.tp-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.tp-btn {
  min-height: 44px;
}
.tp-hint,
.tp-fixed {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--ink-2));
}
.tp-error {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--g4));
}
.tp-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tp-danger {
  color: rgb(var(--g4));
}
</style>
