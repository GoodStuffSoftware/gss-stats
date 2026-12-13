<script setup lang="ts">
// The editor for assets (assets plan leg 11), in the shared ModalPanel (a bottom sheet under 600 px).
// Add mode (`asset` null): label, type, kind (property only), tax type (money types only), person, can withdraw and a saved yearly
// rate (money types only), first value and its date.
// Edit mode: rename, kind or tax type, person, archive / unarchive, delete with a confirm step, and the dated value history
// (add or replace a value, delete one; the last value cannot be deleted, so that error shows as fixed text). The asset type
// itself never changes after it is created (the server refuses it), so it is shown as text. Every save emits `saved` so
// the page refetches its summary. Limits mirror functions/_lib/assetsValidate.ts and the table CHECKs.
// A linked (bank) asset opens a short form: only the can-withdraw choice and the saved rate (its name, type, tax group and counted
// are on Banks, which the form links to). A saved rate or can't-withdraw choice is never overwritten by a re-sync.
//
// Props: open, asset (the row being edited, or null to add), archived (the asset is archived), people, today (tests only), returnTo,
// banksHref (the Banks page link shown in a linked asset's form).
// Emits: close, saved, archive-change ({ asset, archived }) so the page can keep its archived list.
import { computed, ref, watch } from 'vue'
import { BudgetApiError, createManualAsset, deleteManualAsset, deleteManualAssetValue, fetchManualAssetValues, patchLinkedAsset, patchManualAsset, putManualAssetValue, type ManualAssetValue } from '../../lib/budget/clientEdit'
import { NO_WITHDRAW_TEXT, noWithdrawDefault } from '../../lib/budget/assets'
import { returnAuto } from '../../lib/budget/compareDefaults'
import { RETURN_MAX, RETURN_MIN } from '../../lib/budget/whatIf'
import { PAST_HEADING, returnEvidence } from '../../lib/budget/returnEvidence'
import { formatCents, parseMoney } from '../../lib/budget/money'
import { formatDate, localToday } from '../../lib/smartDate'
import type { AssetRow, AssetType, Person, TaxType } from '../../lib/budget/types'
import ModalPanel from '../ui/ModalPanel.vue'
import SmartDateRange from '../ui/SmartDateRange.vue'

const props = withDefaults(defineProps<{
  open: boolean
  asset: AssetRow | null
  archived?: boolean
  people?: Person[]
  today?: string
  returnTo?: HTMLElement | null
  banksHref?: string
}>(), { archived: false, people: () => [], today: undefined, returnTo: null, banksHref: '' })
const emit = defineEmits<{ close: []; saved: []; 'archive-change': [r: { asset: AssetRow; archived: boolean }] }>()

type Kind = 'home' | 'vehicle' | 'other'
const TYPES: Array<{ value: AssetType; label: string }> = [
  { value: 'cash', label: 'Cash' }, { value: 'savings', label: 'Savings' }, { value: 'investment', label: 'Investments' },
  { value: 'retirement', label: 'Retirement' }, { value: 'property', label: 'Property' },
]
const KINDS: Array<{ value: Kind; label: string }> = [{ value: 'home', label: 'Home' }, { value: 'vehicle', label: 'Vehicle' }, { value: 'other', label: 'Other' }]
const TAXES: Array<{ value: TaxType; label: string }> = [{ value: 'taxable', label: 'Taxable' }, { value: 'retirement', label: 'Retirement' }]
const MAX_CENTS = 10_000_000_000
const LAST_VALUE_TEXT = 'This is the only value on record, so it cannot be removed. Archive the asset instead.'

const adding = computed(() => props.asset === null)
const todayStr = computed(() => props.today ?? localToday())
const id = computed(() => props.asset?.ref.id ?? '')

const label = ref('')
const assetType = ref<AssetType>('property')
const kind = ref<Kind>('home')
const tax = ref<TaxType>('taxable')
const taxTouched = ref(false) // add mode: the tax type follows the type until the person picks it by hand
const person = ref<string>('') // '' = shared
const valueText = ref('')
const asOf = ref('')
const saving = ref(false)
const detailError = ref('')
const valueError = ref('')
const valueNote = ref('')
const values = ref<ManualAssetValue[]>([])
const valuesState = ref<'idle' | 'loading' | 'failed'>('idle')
const confirmDelete = ref(false)
const isProperty = computed(() => assetType.value === 'property')
const linked = computed(() => props.asset?.ref.kind === 'bank')
const withdrawChoice = ref<'' | 'yes' | 'no'>('')
const rateText = ref('')
/** What the field falls back to when empty: the asset's own estimate (its saved rate left out), or the type's for a new asset. */
const autoReturn = computed(() => {
  const a = props.asset
  if (a) return returnAuto({ ...a, rateBp: null })
  if (isProperty.value) return null
  return returnAuto({ assetType: assetType.value, taxType: tax.value, rateBp: null, apyBp: null } as AssetRow)
})
/** No typed value: the block describes the rate in force until Save. */
const evidence = computed(() => (props.asset ? returnEvidence(props.asset) : null))
/** The hint's fallback text; the label may already carry the number, so it is not said twice. */
const autoReturnText = computed(() => {
  const r = autoReturn.value
  if (!r) return 'no rate'
  return r.label.includes(`${r.text}%`) ? r.label : `${r.text}%: ${r.label}`
})
const autoWithdrawText = computed(() => {
  const why = props.asset ? props.asset.withdrawAutoWhy : noWithdrawDefault(null, [label.value])
  return why ? `can’t withdraw: ${NO_WITHDRAW_TEXT[why]}` : 'can withdraw'
})
let seq = 0

watch(assetType, (t) => {
  if (adding.value && !taxTouched.value) tax.value = t === 'retirement' ? 'retirement' : 'taxable'
})

function reset() {
  const a = props.asset
  label.value = a?.label ?? ''
  assetType.value = a?.assetType ?? 'property'
  kind.value = a?.propertyKind ?? 'home'
  tax.value = a?.taxType ?? 'taxable'
  taxTouched.value = false
  person.value = a?.personId ?? ''
  withdrawChoice.value = a?.withdrawSet == null ? '' : a.withdrawSet ? 'yes' : 'no'
  rateText.value = a?.rateBp == null ? '' : String(a.rateBp / 100)
  valueText.value = ''
  asOf.value = todayStr.value
  detailError.value = valueError.value = valueNote.value = ''
  confirmDelete.value = false
  values.value = []
  valuesState.value = 'idle'
}

async function loadValues() {
  if (adding.value || linked.value) return
  const mine = ++seq
  valuesState.value = 'loading'
  try {
    const r = await fetchManualAssetValues(id.value)
    if (mine !== seq) return
    values.value = r.values
    valuesState.value = 'idle'
  } catch {
    if (mine !== seq) return
    valuesState.value = 'failed'
  }
}
watch(() => [props.open, props.asset?.ref.id] as const, ([open]) => {
  if (!open) return
  reset()
  void loadValues()
}, { immediate: true })

function errText(e: unknown): string {
  if (e instanceof BudgetApiError) {
    if (e.status === 403) return 'You do not have access to change this.'
    if (e.status === 404) return 'That asset no longer exists.'
    if (e.status === 400) return e.message.replace(/^budget 400: /, '')
  }
  return 'Could not save. Check your connection and try again.'
}

function checkLabel(): string | null {
  const n = label.value.trim().length
  if (n < 1 || n > 40) return 'The name needs 1 to 40 characters.'
  return null
}
function checkValue(): { cents: number } | { error: string } {
  const cents = parseMoney(valueText.value)
  if (cents === null) return { error: 'Type the value as dollars, like 250,000.00.' }
  if (cents < 0 || cents > MAX_CENTS) return { error: 'The value must be from $0 to $100,000,000.' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf.value)) return { error: 'Pick a date.' }
  return { cents }
}

/** The yearly rate box: empty = none saved (null); else a percent from RETURN_MIN to RETURN_MAX with at most 2 decimals, as basis points. */
function checkRate(): { bp: number | null } | { error: string } {
  const t = rateText.value.trim()
  if (t === '') return { bp: null }
  const n = Number(t.replace(/%$/, ''))
  if (!Number.isFinite(n) || n < RETURN_MIN || n > RETURN_MAX || Math.abs(n * 100 - Math.round(n * 100)) >= 1e-9) return { error: `Type a yearly rate from ${RETURN_MIN} to ${RETURN_MAX}, like 4.25.` }
  return { bp: Math.round(n * 100) }
}
const withdrawValue = (): boolean | null => (withdrawChoice.value === '' ? null : withdrawChoice.value === 'yes')

async function saveLinked() {
  if (saving.value) return
  detailError.value = ''
  const r = checkRate()
  if ('error' in r) { detailError.value = r.error; return }
  saving.value = true
  try {
    await patchLinkedAsset(id.value, { withdrawable: withdrawValue(), rateBp: r.bp })
    emit('saved')
    emit('close')
  } catch (e) {
    detailError.value = errText(e)
  } finally {
    saving.value = false
  }
}

async function saveDetails() {
  if (saving.value) return
  detailError.value = valueError.value = ''
  const bad = checkLabel()
  if (bad) { detailError.value = bad; return }
  const rate = isProperty.value ? { bp: null } : checkRate()
  if ('error' in rate) { detailError.value = rate.error; return }
  const rates = isProperty.value ? {} : { withdrawable: withdrawValue(), rateBp: rate.bp }
  saving.value = true
  try {
    if (adding.value) {
      const v = checkValue()
      if ('error' in v) { detailError.value = v.error; return }
      await createManualAsset({
        label: label.value.trim(), assetType: assetType.value, personId: person.value || null, valueCents: v.cents, asOf: asOf.value,
        ...(isProperty.value ? { propertyKind: kind.value } : { taxType: tax.value }),
        ...rates,
      })
    } else {
      await patchManualAsset(id.value, {
        label: label.value.trim(), personId: person.value || null,
        ...(isProperty.value ? { propertyKind: kind.value } : { taxType: tax.value }),
        ...rates,
      })
    }
    emit('saved')
    emit('close')
  } catch (e) {
    detailError.value = errText(e)
  } finally {
    saving.value = false
  }
}

async function saveValue() {
  if (saving.value || adding.value) return
  valueError.value = valueNote.value = ''
  const v = checkValue()
  if ('error' in v) { valueError.value = v.error; return }
  saving.value = true
  try {
    await putManualAssetValue(id.value, { asOf: asOf.value, valueCents: v.cents })
    valueText.value = ''
    valueNote.value = `Saved the value for ${formatDate(asOf.value)}.`
    emit('saved')
    await loadValues()
  } catch (e) {
    valueError.value = errText(e)
  } finally {
    saving.value = false
  }
}

async function removeValue(v: ManualAssetValue) {
  if (saving.value) return
  valueError.value = valueNote.value = ''
  saving.value = true
  try {
    await deleteManualAssetValue(id.value, v.asOf)
    emit('saved')
    await loadValues()
  } catch (e) {
    valueError.value = e instanceof BudgetApiError && e.status === 409 && e.code === ('last_value' as never) ? LAST_VALUE_TEXT : errText(e)
  } finally {
    saving.value = false
  }
}

async function setArchived(next: boolean) {
  if (saving.value || !props.asset) return
  detailError.value = ''
  saving.value = true
  try {
    await patchManualAsset(id.value, { archived: next })
    emit('archive-change', { asset: props.asset, archived: next })
    emit('saved')
    emit('close')
  } catch (e) {
    detailError.value = errText(e)
  } finally {
    saving.value = false
  }
}

async function doDelete() {
  if (saving.value || !props.asset) return
  detailError.value = ''
  saving.value = true
  try {
    await deleteManualAsset(id.value)
    emit('archive-change', { asset: props.asset, archived: false })
    emit('saved')
    emit('close')
  } catch (e) {
    detailError.value = errText(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <ModalPanel
    :open="open"
    :title="adding ? 'Add an asset' : `Edit ${asset?.label ?? 'asset'}`"
    title-id="ae-title"
    :return-to="returnTo"
    :open-key="id"
    sheet
    @close="emit('close')"
  >
    <div class="ae" data-testid="asset-editor">
      <form v-if="linked" class="ae-form" novalidate data-testid="ae-linked-form" @submit.prevent="saveLinked">
        <label class="ae-field">
          <span>Can withdraw</span>
          <select v-model="withdrawChoice" data-testid="ae-withdraw">
            <option value="">Automatic ({{ autoWithdrawText }})</option>
            <option value="yes">Can withdraw</option>
            <option value="no">Can’t withdraw</option>
          </select>
        </label>
        <label class="ae-field">
          <span>Yearly return or interest (%)</span>
          <input v-model="rateText" type="text" inputmode="decimal" autocomplete="off" placeholder="4.25" data-testid="ae-rate" />
        </label>
        <p class="ae-hint" data-testid="ae-rate-hint">Empty uses {{ autoReturnText }}. The what-if uses this rate for this account.</p>
        <div v-if="evidence" class="ae-sec" data-testid="ae-evidence">
          <p v-for="l in evidence.rate" :key="l" class="ae-hint" data-testid="ae-evidence-rate">{{ l }}</p>
          <p class="ae-hint" data-testid="ae-evidence-heading">{{ PAST_HEADING }}</p>
          <template v-for="(g, i) in evidence.groups" :key="i">
            <p class="ae-hint" data-testid="ae-evidence-source">{{ g.source }}</p>
            <ul class="ae-list">
              <li v-for="(r, j) in g.rows" :key="j" class="ae-val" data-testid="ae-evidence-row"><span class="ae-val-date">{{ r.period }}</span><span class="ae-val-amt">{{ r.figure }}</span></li>
            </ul>
            <p v-if="g.note" class="ae-hint" data-testid="ae-evidence-note">{{ g.note }}</p>
          </template>
        </div>
        <div class="ae-row">
          <button type="submit" class="btn btn-primary ae-btn" :disabled="saving" data-testid="ae-save">{{ saving ? 'Saving…' : 'Save changes' }}</button>
          <button type="button" class="btn ae-btn" data-testid="ae-cancel" @click="emit('close')">Cancel</button>
        </div>
        <p v-if="detailError" class="ae-error" role="alert" data-testid="ae-error">{{ detailError }}</p>
        <a v-if="banksHref" class="ae-link" :href="banksHref" data-testid="ae-banks-link">Change the type, tax group or counted on Banks</a>
      </form>
      <form v-else class="ae-form" novalidate data-testid="ae-form" @submit.prevent="saveDetails">
        <label class="ae-field">
          <span>Name</span>
          <input v-model="label" type="text" maxlength="40" autocomplete="off" data-testid="ae-label" />
        </label>
        <label v-if="adding" class="ae-field">
          <span>Type</span>
          <select v-model="assetType" data-testid="ae-type">
            <option v-for="t in TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
        </label>
        <p v-else class="ae-fixed" data-testid="ae-type-fixed">Type: {{ TYPES.find((t) => t.value === assetType)?.label }}</p>
        <p v-if="asset" class="ae-hint" data-testid="ae-type-hint">To change the type, archive this asset and add a new one.</p>
        <label v-if="isProperty" class="ae-field">
          <span>Kind</span>
          <select v-model="kind" data-testid="ae-kind">
            <option v-for="k in KINDS" :key="k.value" :value="k.value">{{ k.label }}</option>
          </select>
        </label>
        <label v-else class="ae-field">
          <span>Tax type</span>
          <select v-model="tax" data-testid="ae-tax" @change="taxTouched = true">
            <option v-for="t in TAXES" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
        </label>
        <label class="ae-field">
          <span>Person</span>
          <select v-model="person" data-testid="ae-person">
            <option value="">Shared</option>
            <option v-for="p in people" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
        </label>
        <template v-if="!isProperty">
        <label class="ae-field">
          <span>Can withdraw</span>
          <select v-model="withdrawChoice" data-testid="ae-withdraw">
            <option value="">Automatic ({{ autoWithdrawText }})</option>
            <option value="yes">Can withdraw</option>
            <option value="no">Can’t withdraw</option>
          </select>
        </label>
        <label class="ae-field">
          <span>Yearly return or interest (%)</span>
          <input v-model="rateText" type="text" inputmode="decimal" autocomplete="off" placeholder="4.25" data-testid="ae-rate" />
        </label>
        <p class="ae-hint" data-testid="ae-rate-hint">Empty uses {{ autoReturnText }}. The what-if uses this rate for this account.</p>
        </template>
        <template v-if="adding">
          <div class="ae-field">
            <span>As of</span>
            <SmartDateRange :from="asOf" :to="asOf" :today="todayStr" :max="todayStr" :max-days="1" label="As of" testid="ae-date" @change="(r) => (asOf = r.from)" />
          </div>
          <label class="ae-field">
            <span>Value ($)</span>
            <input v-model="valueText" type="text" inputmode="decimal" autocomplete="off" placeholder="250,000.00" data-testid="ae-value" />
          </label>
        </template>
        <div class="ae-row">
          <button type="submit" class="btn btn-primary ae-btn" :disabled="saving" data-testid="ae-save">{{ saving ? 'Saving…' : adding ? 'Add asset' : 'Save changes' }}</button>
          <button type="button" class="btn ae-btn" data-testid="ae-cancel" @click="emit('close')">Cancel</button>
        </div>
        <p v-if="detailError" class="ae-error" role="alert" data-testid="ae-error">{{ detailError }}</p>
      </form>

      <template v-if="!adding && !linked">
        <section class="ae-sec" aria-label="Values" data-testid="ae-values">
          <h3 class="ae-h3">Value history</h3>
          <p v-if="valuesState === 'loading'" class="ae-fixed" aria-busy="true">Loading values…</p>
          <p v-else-if="valuesState === 'failed'" class="ae-error" role="alert" data-testid="ae-values-failed">
            Could not load the values.
            <button type="button" class="btn" @click="loadValues">Retry</button>
          </p>
          <ul v-else class="ae-list">
            <li v-for="v in values" :key="v.asOf" class="ae-val" data-testid="ae-val">
              <span class="ae-val-date">{{ formatDate(v.asOf) }}</span>
              <span class="ae-val-amt">{{ formatCents(v.valueCents) }}</span>
              <button type="button" class="btn ae-btn" :disabled="saving" :data-testid="`ae-val-del-${v.asOf}`" @click="removeValue(v)">Delete</button>
            </li>
          </ul>
          <div class="ae-vform" data-testid="ae-vform">
            <div class="ae-field">
              <span>As of</span>
              <SmartDateRange :from="asOf" :to="asOf" :today="todayStr" :max="todayStr" :max-days="1" label="Value date" testid="ae-vdate" @change="(r) => (asOf = r.from)" />
            </div>
            <label class="ae-field">
              <span>Value ($)</span>
              <input v-model="valueText" type="text" inputmode="decimal" autocomplete="off" placeholder="250,000.00" data-testid="ae-value" @keydown.enter.prevent="saveValue" />
            </label>
            <button type="button" class="btn ae-btn" :disabled="saving" data-testid="ae-value-save" @click="saveValue">Add or replace value</button>
          </div>
          <p v-if="valueError" class="ae-error" role="alert" data-testid="ae-value-error">{{ valueError }}</p>
          <p v-if="valueNote" class="ae-fixed" role="status" data-testid="ae-value-note">{{ valueNote }}</p>
        </section>

        <section class="ae-sec" aria-label="Archive or delete">
          <div class="ae-row">
            <button v-if="archived" type="button" class="btn ae-btn" :disabled="saving" data-testid="ae-unarchive" @click="setArchived(false)">Unarchive</button>
            <button v-else type="button" class="btn ae-btn" :disabled="saving" data-testid="ae-archive" @click="setArchived(true)">Archive</button>
            <button v-if="!confirmDelete" type="button" class="btn ae-btn" data-testid="ae-delete" @click="confirmDelete = true">Delete…</button>
          </div>
          <div v-if="confirmDelete" class="ae-confirm" role="group" aria-label="Confirm delete" data-testid="ae-confirm">
            <p class="ae-fixed">Delete this asset and all its values? This cannot be undone. Archive keeps the history.</p>
            <div class="ae-row">
              <button type="button" class="btn ae-btn ae-danger" :disabled="saving" data-testid="ae-delete-confirm" @click="doDelete">Delete for good</button>
              <button type="button" class="btn ae-btn" data-testid="ae-delete-cancel" @click="confirmDelete = false">Keep it</button>
            </div>
          </div>
        </section>
      </template>
    </div>
  </ModalPanel>
</template>

<style scoped>
.ae {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.ae-form,
.ae-vform {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ae-sec {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid rgb(var(--line));
}
.ae-h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.ae-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.ae-field input,
.ae-field select {
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid rgb(var(--line));
  border-radius: 8px;
  background: rgb(var(--surface));
  color: rgb(var(--ink));
  font: inherit;
  font-size: 14px;
}
.ae-field input:focus-visible,
.ae-field select:focus-visible {
  outline: 2px solid rgb(var(--amber));
  outline-offset: 1px;
}
.ae-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.ae-btn {
  min-height: 44px;
}
.ae-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ae-val {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  padding: 4px 0;
  border-bottom: 1px solid rgb(var(--line));
  font-size: 14px;
}
.ae-val-date {
  flex: 1 1 8rem;
}
.ae-val-amt {
  font-variant-numeric: tabular-nums;
}
.ae-hint {
  margin: 0;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.ae-link {
  font-size: 13px;
  color: rgb(var(--amber));
}
.ae-fixed {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--ink-2));
}
.ae-error {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--g4));
}
.ae-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ae-danger {
  color: rgb(var(--g4));
}
</style>
