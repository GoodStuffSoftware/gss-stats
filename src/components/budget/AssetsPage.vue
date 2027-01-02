<script setup lang="ts">
// The Budget section's Assets page (docs: assets plan, leg 9): net worth, a donut of the assets, and the lists of
// assets and debts. It makes the page's one /api/budget/assets call (per person; again when the person changes) and
// draws what comes back. Every list and the donut are built from the response's arrays, so a new linked or typed
// asset appears with no code change. Facts only: no advice, no pairing of an asset with a debt. Edit controls and the
// trend card come in later legs.
//
// Props: `person` (a person id, or null for everyone), `people` (id -> name for the Person column), `dark`.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { fetchAssets } from '../../lib/budget/clientRead'
import { BudgetApiError, fetchArchivedAssets, fetchTaxProfiles, mergeDebt, setDebtType } from '../../lib/budget/clientEdit'
import { paletteSlot } from '../../lib/budget/colors'
import { DEBT_TYPES, DEBT_TYPE_LABEL, type DebtType } from '../../lib/budget/debtType'
import { debtInterestSummary, monthlyInterestCents, yearlyInterestCents } from '../../lib/budget/loanMath'
import { formatApr, interestAriaLabel, interestBarConfig } from '../../lib/budget/pieModel'
import { NO_WITHDRAW_TEXT, noWithdrawWhy } from '../../lib/budget/assets'
import { searchWithSection } from '../../lib/budget/sectionLink'
import { formatAmount, formatDate } from '../../lib/budget/tableModel'
import type { AssetRow, AssetsResponse, AssetType, Person, TaxProfile } from '../../lib/budget/types'
import BaseChart from '../charts/BaseChart.vue'
import DrillPie, { type PieSlice } from '../charts/DrillPie.vue'
import AssetEditor from './AssetEditor.vue'
import AssetTrendCard from './AssetTrendCard.vue'
import AssetsNetTable from './AssetsNetTable.vue'
import ComparePanel from './ComparePanel.vue'
import TaxProfileEditor from './TaxProfileEditor.vue'
import Crumbs from '../nav/Crumbs.vue'
import ModalPanel from '../ui/ModalPanel.vue'
import SegmentedControl, { type SegOption } from '../ui/SegmentedControl.vue'

const props = withDefaults(defineProps<{ person: string | null; people?: Person[]; dark?: boolean; canEdit?: boolean }>(), { people: () => [], dark: false, canEdit: false })
// `open-loan`: the Add balance link on a debt with no rate; the parent opens the Loans page on that loan (the same hop as DebtPanel's `open`).
const emit = defineEmits<{ 'open-loan': [accountId: string] }>()

type Group = 'type' | 'tax'
type TaxGroup = 'taxable' | 'retirement' | 'property'
type DebtSort = 'balance' | 'rate' | 'interest'
type AprSource = AssetsResponse['debts'][number]['aprSource']

const GROUP_OPTIONS: SegOption[] = [
  { value: 'type', label: 'Type', testid: 'assets-group-type' },
  { value: 'tax', label: 'Tax group', testid: 'assets-group-tax' },
]
const SORT_OPTIONS: SegOption[] = [
  { value: 'balance', label: 'Balance', testid: 'debts-sort-balance' },
  { value: 'rate', label: 'Rate', testid: 'debts-sort-rate' },
  { value: 'interest', label: 'Interest', testid: 'debts-sort-interest' },
]
const TYPE_LABEL: Record<AssetType, string> = {
  cash: 'Cash', savings: 'Savings', investment: 'Investments', retirement: 'Retirement', property: 'Property',
}
const TYPE_CHIP: Record<AssetType, string> = {
  cash: 'Cash', savings: 'Savings', investment: 'Investment', retirement: 'Retirement', property: 'Property',
}
// Names the tax treatment, never the asset type (the Type chip already says Retirement or Property).
const TAX_LABEL: Record<TaxGroup, string> = { taxable: 'Taxable', retirement: 'Tax-advantaged', property: 'Property' }
const TAX_CHIP: Record<TaxGroup, string> = { taxable: 'Taxable', retirement: 'Tax-advantaged', property: 'No tax group' }
const APR_SOURCE: Record<NonNullable<AprSource>, string> = {
  statement: 'from statement', bank: 'from bank', typed: 'entered', account: 'from account',
}
const TOP_LABEL = 'All assets'

// ── Editor (typed-in assets) ──────────────────────────────────────────────────────────────────────────────
// The summary hides archived assets, so they come from GET /assets/manual?archived=1 (on load, and again when the toggle opens).
const editorOpen = ref(false)
const editing = ref<AssetRow | null>(null)
const editingArchived = ref(false)
const editorReturn = ref<HTMLElement | null>(null)
const archivedLocal = ref<AssetRow[]>([])
const showArchived = ref(false)
async function loadArchived() {
  const person = props.person ?? 'all'
  try {
    const r = await fetchArchivedAssets(person)
    if (person === (props.person ?? 'all')) archivedLocal.value = r.assets
  } catch { /* the toggle just keeps what it has */ }
}
function toggleArchived() {
  showArchived.value = !showArchived.value
  if (showArchived.value) void loadArchived()
}
function openEditor(row: AssetRow | null, archived: boolean, ev?: Event) {
  editing.value = row
  editingArchived.value = archived
  editorReturn.value = (ev?.currentTarget as HTMLElement | null) ?? null
  editorOpen.value = true
}
function onArchiveChange(r: { asset: AssetRow; archived: boolean }) {
  const rest = archivedLocal.value.filter((a) => a.ref.id !== r.asset.ref.id)
  archivedLocal.value = r.archived ? [...rest, r.asset] : rest
  if (!archivedLocal.value.length) showArchived.value = false
}
// ── Tax profile (the what-if's federal and state estimate; typed-in W-2 boxes) ────────────────────────────────
// Loaded with the summary, in the people order (the first profile is the shared-asset default). A failed read leaves the what-if
// with blank tax rates, as before.
const taxProfiles = ref<TaxProfile[]>([])
const taxOpen = ref(false)
const taxReturn = ref<HTMLElement | null>(null)
async function loadTaxProfiles() {
  try {
    const r = await fetchTaxProfiles('all')
    const rank = (id: string) => { const i = props.people.findIndex((p) => p.id === id); return i < 0 ? props.people.length : i }
    taxProfiles.value = [...(r.profiles ?? [])].sort((a, b) => rank(a.personId) - rank(b.personId) || a.personId.localeCompare(b.personId))
  } catch { taxProfiles.value = [] }
}
function openTax(ev: Event) {
  taxReturn.value = (ev.currentTarget as HTMLElement | null) ?? null
  taxOpen.value = true
}
const banksHref = () => `${globalThis.location?.pathname ?? '/'}${searchWithSection(globalThis.location?.search ?? '', true, 'banks')}`

// Below 1024 px every row collapses to two lines (no sideways scroll); from 1024 px the full columns stay.
const NARROW_QUERY = '(max-width: 1023.98px)'
const narrowMql = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_QUERY) : null
const narrow = ref(narrowMql?.matches ?? false)
const onNarrow = () => { narrow.value = narrowMql?.matches ?? false }
narrowMql?.addEventListener?.('change', onNarrow)
onBeforeUnmount(() => narrowMql?.removeEventListener?.('change', onNarrow))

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
    if (props.canEdit) void loadArchived()
  } catch {
    if (mine !== seq) return
    data.value = null
    failed.value = true
  } finally {
    if (mine === seq) loading.value = false
  }
}
watch(() => props.person, load, { immediate: true })
void loadTaxProfiles() // once: profiles are not per person (the what-if picks the asset person's household)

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
    return d.byType.map((t, i) => ({ key: t.type, label: t.type === 'business' ? 'Business' : (TYPE_LABEL[t.type] ?? t.type), value: t.cents, color: paletteSlot(i),
      detail: `${t.count} ${t.count === 1 ? 'account' : 'accounts'}` }))
  }
  return (Object.keys(d.byTax) as TaxGroup[]).map((k, i) => ({ key: k, label: TAX_LABEL[k] ?? k, value: d.byTax[k], color: paletteSlot(i) }))
})
const accountSlices = computed<PieSlice[]>(() => {
  const open = opened.value
  if (open === null) return []
  const rows = (data.value?.assets ?? []).filter((a) => a.counted && (group.value === 'tax' ? taxGroupOf(a) === open : open === 'business' ? a.business : !a.business && a.assetType === open))
  return rows.map((a, i) => ({ key: keyOf(a), label: a.label, value: a.balanceCents ?? 0, color: paletteSlot(i), detail: mask(a) ? `••${mask(a)}` : undefined }))
})
const slices = computed(() => (opened.value === null ? topSlices.value : accountSlices.value))
const openedLabel = computed(() => {
  const o = opened.value
  if (o === null) return TOP_LABEL
  return group.value === 'type' ? (o === 'business' ? 'Business' : (TYPE_LABEL[o as AssetType] ?? o)) : (TAX_LABEL[o as TaxGroup] ?? o)
})
const crumbItems = computed(() => (opened.value === null ? [{ key: '', label: TOP_LABEL }] : [{ key: '', label: TOP_LABEL }, { key: opened.value, label: openedLabel.value }]))
function onSelect(key: string) {
  if (opened.value === null) opened.value = key // an account slice has nothing further to open
}
const pieLabel = computed(() => `Assets in ${openedLabel.value}`)

// ── Lists ────────────────────────────────────────────────────────────────────────────────────────────────
const sortedAssets = computed(() => (data.value?.assets ?? []).filter((a) => !archivedLocal.value.some((x) => x.ref.id === a.ref.id)).sort((a, b) => (b.balanceCents ?? 0) - (a.balanceCents ?? 0)))
// Business accounts list last, under their own heading, inside the Assets group (the total counts them; ADR 0015).
const assetRows = computed(() => [...sortedAssets.value.filter((a) => !a.business), ...sortedAssets.value.filter((a) => a.business)])
const firstBusinessKey = computed(() => { const a = assetRows.value.find((x) => x.business); return a ? keyOf(a) : null })
const debtSort = ref<DebtSort>('balance')
type DebtRow = AssetsResponse['debts'][number]
// A plain sort inside the group, largest first; a debt with no figure for the sort key goes last.
const sortDebts = (rows: DebtRow[]) => [...rows].sort((a, b) => {
  if (debtSort.value !== 'balance') {
    const key = (d: DebtRow) => (debtSort.value === 'rate' ? d.aprBp : yearlyInterestCents(d.balanceCents, d.aprBp))
    const ka = key(a), kb = key(b)
    if (ka === null && kb === null) return 0
    if (ka === null) return 1
    if (kb === null) return -1
    if (kb !== ka) return kb - ka
  }
  return (b.balanceCents ?? 0) - (a.balanceCents ?? 0)
})
const ownDebts = computed(() => sortDebts((data.value?.debts ?? []).filter((d) => !d.cosigned)))
const cosignedDebts = computed(() => sortDebts((data.value?.debts ?? []).filter((d) => d.cosigned)))
interface Col<T> { key: string; label: string; num?: boolean; chip?: boolean; testid?: string; pre?: string; post?: string; cell: (row: T) => string }
const ASSET_COLUMNS: Col<AssetRow>[] = [
  { key: 'label', label: 'Account', cell: (a) => (mask(a) ? `${a.label} ••${mask(a)}` : a.label) },
  { key: 'type', label: 'Type', chip: true, testid: 'chip-type', cell: (a) => TYPE_CHIP[a.assetType] ?? a.assetType },
  { key: 'balance', label: 'Balance', num: true, cell: (a) => (a.balanceCents === null ? 'No balance yet' : formatAmount(a.balanceCents)) },
  { key: 'tax', label: 'Tax group', chip: true, testid: 'chip-tax', cell: (a) => TAX_CHIP[taxGroupOf(a)] },
  { key: 'person', label: 'Person', cell: (a) => personName(a.personId) },
  { key: 'asOf', label: 'As of', cell: (a) => asOfText(a.asOf) },
  { key: 'source', label: 'Source', cell: (a) => (a.ref.kind === 'bank' ? 'from bank' : 'entered') + (a.counted ? '' : ' (not counted)') + (a.canWithdraw || a.assetType === 'property' ? '' : ' (can’t withdraw)') },
  { key: 'compare', label: 'Compare', cell: () => '' },
]
const DEBT_COLUMNS: Col<DebtRow>[] = [
  { key: 'label', label: 'Debt', cell: (d) => (d.last4 ? `${d.label} ••${d.last4}` : d.label) },
  { key: 'kind', label: 'Type', cell: (d) => DEBT_TYPE_LABEL[d.debtType] },
  { key: 'balance', label: 'Balance', num: true, cell: (d) => debtBalance(d) },
  { key: 'rate', label: 'Rate', testid: 'debt-rate', cell: (d) => rateText(d) },
  { key: 'rateSource', label: 'Rate source', cell: (d) => (d.aprBp !== null && d.aprSource ? APR_SOURCE[d.aprSource] : '') },
  { key: 'asOf', label: 'As of', cell: (d) => asOfText(d.asOf) },
  { key: 'intMonth', label: 'Interest / month (about)', num: true, testid: 'debt-int-month', pre: 'About ', post: ' / mo', cell: (d) => interestText(monthlyInterestCents(d.balanceCents, d.aprBp), true, d) },
  { key: 'intYear', label: 'Interest / year (about)', num: true, testid: 'debt-int-year', pre: 'About ', post: ' / yr', cell: (d) => interestText(yearlyInterestCents(d.balanceCents, d.aprBp), false, d) },
]
// The table is as wide as its widest group: the asset rows add an Edit column when editing is allowed (9), the debt rows have 8.
const COLS = computed(() => Math.max(DEBT_COLUMNS.length, ASSET_COLUMNS.length + (props.canEdit ? 1 : 0)))
const DEBT_COLS = DEBT_COLUMNS.length
// No rate (or a rate with no balance): "Rate not known" / "Balance not known" once (in the monthly cell), the yearly cell left empty, and no "About" around either.
// On a phone the Rate cell sits on the same row and already says it, so the monthly cell stays empty there (each fact once).
const interestText = (c: number | null, first: boolean, d: DebtRow) =>
  c === null ? (first && !(narrow.value && d.aprBp === null) ? (d.aprBp === null ? 'Rate not known' : 'Balance not known') : '') : formatAmount(c)
const affix = (v: string | undefined, d: DebtRow) => (d.aprBp === null || yearlyInterestCents(d.balanceCents, d.aprBp) === null ? undefined : v)
const rateText = (d: DebtRow) => (d.aprBp === null ? 'Rate not known' : formatApr(d.aprBp))
// ── Interest ─────────────────────────────────────────────────────────────────────────────────────────────
const interest = computed(() => debtInterestSummary((data.value?.debts ?? []).map((d) => ({ ...d, cosigned: !!d.cosigned }))))
const interestBars = computed(() => interest.value.byKind.map((b) => ({ label: DEBT_TYPE_LABEL[b.kind], cents: b.cents, parts: b.parts })))
const interestConfig = computed(() => interestBarConfig(interestBars.value, props.dark))
const interestAria = computed(() => interestAriaLabel(interestBars.value))

// ── Debt type (a person's choice; the picker follows the AssetEditor dialog pattern) ──────────────────────
const TYPE_FROM: Record<DebtRow['debtTypeFrom'], string> = { person: 'chosen', bank: 'from bank', account: 'from account', name: 'from name', unknown: '' }
const typeOpen = ref(false)
const typeDebt = ref<DebtRow | null>(null)
const typeChoice = ref<DebtType | ''>('') // '' = back to the type derived from the bank, the account or the name
const typeSaving = ref(false)
const typeError = ref('')
const typeReturn = ref<HTMLElement | null>(null)
function openTypePicker(d: DebtRow, ev?: Event) {
  typeDebt.value = d
  typeChoice.value = d.debtTypeFrom === 'person' ? d.debtType : ''
  typeError.value = ''
  typeReturn.value = (ev?.currentTarget as HTMLElement | null) ?? null
  typeOpen.value = true
}
async function saveType() {
  const d = typeDebt.value
  if (!d || typeSaving.value) return
  typeSaving.value = true
  typeError.value = ''
  try {
    await setDebtType(d.accountId, typeChoice.value === '' ? null : typeChoice.value)
    typeOpen.value = false
    void load()
  } catch (e) {
    typeError.value = e instanceof BudgetApiError && e.status === 403 ? 'You do not have access to change this.'
      : e instanceof BudgetApiError && e.status === 404 ? 'That debt no longer exists.'
        : 'Could not save. Check your connection and try again.'
  } finally {
    typeSaving.value = false
  }
}

// ── Same account counted twice ───────────────────────────────────────────────────────────────────────────
// Server pairs (possibleDuplicates) show as a note until the owner joins them or says they are different. "Different" is kept
// in this browser only (two account ids, no personal data).
const DISMISS_KEY = 'gss-stats-budget-dupdismiss'
const pairKey = (p: { keepId: string; copyId: string }) => `${p.keepId}|${p.copyId}`
function readDismissed(): string[] {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(DISMISS_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}
const dismissed = ref<string[]>(readDismissed())
function dismissPair(p: { keepId: string; copyId: string }) {
  dismissed.value = [...dismissed.value, pairKey(p)]
  try { globalThis.localStorage?.setItem(DISMISS_KEY, JSON.stringify(dismissed.value)) } catch { /* the note just returns next visit */ }
}
const debtName = (id: string) => {
  const d = (data.value?.debts ?? []).find((x) => x.accountId === id)
  return d ? (d.last4 ? `${d.label} ••${d.last4}` : d.label) : id
}
const dupNotes = computed(() => (data.value?.possibleDuplicates ?? [])
  .filter((p) => !dismissed.value.includes(pairKey(p)) && (data.value?.debts ?? []).some((d) => d.accountId === p.copyId) && (data.value?.debts ?? []).some((d) => d.accountId === p.keepId)))
const mergeBusy = ref(false)
const mergeError = ref('')
async function joinPair(p: { keepId: string; copyId: string }) {
  if (mergeBusy.value) return
  mergeBusy.value = true
  mergeError.value = ''
  try {
    await mergeDebt(p.copyId, p.keepId)
    await load()
  } catch (e) {
    mergeError.value = e instanceof BudgetApiError && e.status === 403 ? 'Only the owner of the bank link can join these.' : 'Could not join them. Check your connection and try again.'
  } finally {
    mergeBusy.value = false
  }
}
// ── Compare ──────────────────────────────────────────────────────────────────────────────────────────────
// The row's Compare control picks that asset in the panel below and brings the panel into view. Nothing is saved.
const compareKey = ref<string | null>(null)
const compareEl = ref<HTMLElement | null>(null)
function openCompare(a: AssetRow) {
  compareKey.value = keyOf(a)
  void nextTick(() => compareEl.value?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }))
}
/** Why Compare is off for this row, or null when it works; read by phones and screen readers through the row's hidden text. */
function compareWhy(a: AssetRow): string | null {
  if (a.business) return 'Business account: left out of Compare'
  if (a.assetType === 'property') return 'Property can’t be withdrawn'
  if (!a.canWithdraw) return `Can’t be withdrawn: ${NO_WITHDRAW_TEXT[noWithdrawWhy(a)!]}`
  if (!(a.balanceCents && a.balanceCents > 0)) return 'No balance to compare'
  return null
}
const whyId = (a: AssetRow) => `ap-why-${keyOf(a).replace(/[^A-Za-z0-9_-]/g, '_')}`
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
        <div v-if="canEdit || archivedLocal.length" class="ap-tools" data-testid="asset-tools">
          <button v-if="canEdit" type="button" class="btn" data-testid="asset-add" @click="openEditor(null, false, $event)">Add asset</button>
          <button v-if="canEdit" type="button" class="btn" data-testid="tax-profile-open" @click="openTax($event)">Tax estimate details</button>
          <button v-if="archivedLocal.length" type="button" class="btn" :aria-expanded="showArchived" data-testid="archived-toggle" @click="toggleArchived">
            {{ showArchived ? 'Hide' : 'Show' }} archived ({{ archivedLocal.length }})
          </button>
        </div>
        <ul v-if="showArchived && archivedLocal.length" class="ap-archived" data-testid="archived-list">
          <li v-for="a in archivedLocal" :key="a.ref.id" class="ap-arch" data-testid="archived-row">
            <span>{{ a.label }}</span>
            <button v-if="canEdit" type="button" class="btn" :data-testid="`archived-edit-${a.ref.id}`" @click="openEditor(a, true, $event)">Edit</button>
          </li>
        </ul>
        <div class="ap-scroll">
          <table class="ap-table" :class="{ 'ap-stack': narrow }" data-testid="holdings-table">
            <tbody data-testid="group-assets">
              <tr class="ap-group"><th :colspan="COLS" scope="colgroup"><h3 class="ap-h3">Assets</h3></th></tr>
              <tr class="ap-cols">
                <th v-for="c in ASSET_COLUMNS" :key="c.key" scope="col" :class="c.num ? 'ap-num' : ''">{{ c.label }}</th>
                <th v-if="canEdit" scope="col"><span class="ap-sr">Edit</span></th>
              </tr>
              <tr v-if="!sortedAssets.length"><td :colspan="COLS" class="ap-note" data-testid="assets-empty">No assets yet.</td></tr>
              <template v-for="a in assetRows" :key="keyOf(a)">
              <tr v-if="keyOf(a) === firstBusinessKey" class="ap-group" data-testid="group-business"><th :colspan="COLS" scope="colgroup"><h3 class="ap-h3">Business</h3></th></tr>
              <tr class="ap-row" :class="`ap-r-${a.ref.kind}`" data-testid="asset-row" :data-key="keyOf(a)">
                <td v-for="c in ASSET_COLUMNS" :key="c.key" :class="[c.num ? 'ap-num' : '', `ap-c-${c.key}`]" :data-testid="c.testid">
                  <template v-if="c.chip"><span class="ap-chip">{{ c.cell(a) }}</span></template>
                  <template v-else-if="c.key === 'compare'">
                    <button
                      type="button"
                      class="btn ap-compare-btn"
                      :disabled="compareWhy(a) !== null"
                      :title="compareWhy(a) ?? undefined"
                      :aria-label="`Compare ${a.label}`"
                      :aria-describedby="compareWhy(a) !== null ? whyId(a) : undefined"
                      data-testid="asset-compare"
                      @click="openCompare(a)"
                    >Compare</button>
                    <span v-if="compareWhy(a) !== null" :id="whyId(a)" class="ap-sr" data-testid="asset-compare-why">{{ compareWhy(a) }}</span>
                  </template>
                  <template v-else>{{ c.cell(a) }}</template>
                </td>
                <td v-if="canEdit" class="ap-c-edit">
                  <button v-if="a.ref.kind === 'manual' || a.canEdit" type="button" class="btn" data-testid="asset-edit" :aria-label="`Edit ${a.label}`" @click="openEditor(a, false, $event)">Edit</button>
                </td>
              </tr>
              </template>
              <tr class="ap-sum" data-testid="assets-subtotal">
                <th colspan="2" scope="row">Total assets</th>
                <td class="ap-num ap-c-balance">{{ formatAmount(data.assetsCents) }}</td>
                <td :colspan="COLS - 3" />
              </tr>
            </tbody>

            <tbody data-testid="group-debts">
              <tr class="ap-group">
                <th :colspan="COLS" scope="colgroup">
                  <div class="ap-list-head">
                    <h3 class="ap-h3">Debts</h3>
                    <SegmentedControl :options="SORT_OPTIONS" :model-value="debtSort" label="Sort debts" size="compact" @update:model-value="(s) => (debtSort = s as DebtSort)" />
                  </div>
                </th>
              </tr>
              <tr v-for="p in dupNotes" :key="pairKey(p)" class="ap-dup" data-testid="debt-dup">
                <td :colspan="COLS" class="ap-note">
                  <span data-testid="debt-dup-text">{{ debtName(p.copyId) }} looks like the same account as {{ debtName(p.keepId) }}. {{ p.canMerge ? 'It is counted twice until you join them.' : "It is counted twice. The bank link's owner can join them." }}</span>
                  <button v-if="p.canMerge" type="button" class="btn" :disabled="mergeBusy" :data-testid="`debt-dup-join-${p.copyId}`" @click="joinPair(p)">Same account, count once</button>
                  <button type="button" class="btn" :data-testid="`debt-dup-dismiss-${p.copyId}`" @click="dismissPair(p)">They are different</button>
                </td>
              </tr>
              <tr v-if="mergeError"><td :colspan="COLS" class="ap-note" role="alert" data-testid="debt-dup-error">{{ mergeError }}</td></tr>
              <tr class="ap-cols">
                <th v-for="c in DEBT_COLUMNS" :key="c.key" scope="col" :class="c.num ? 'ap-num' : ''">{{ c.label }}</th>
              </tr>
              <tr v-if="!ownDebts.length"><td :colspan="COLS" class="ap-note" data-testid="debts-empty">No debts.</td></tr>
              <tr v-for="d in ownDebts" :key="d.accountId" class="ap-row" data-testid="debt-row">
                <td v-for="c in DEBT_COLUMNS" :key="c.key" :class="[c.num ? 'ap-num' : '', `ap-c-${c.key}`, c.cell(d) === '' && !(c.key === 'rate' && d.aprBp === null && canEdit) ? 'ap-c-none' : '']" :data-testid="c.testid" :data-pre="affix(c.pre, d)" :data-post="affix(c.post, d)">
                  <template v-if="c.key === 'kind' && canEdit">
                    <button type="button" class="btn ap-type-btn" :data-testid="`debt-type-${d.accountId}`" @click="openTypePicker(d, $event)">{{ d.debtTypeFrom === 'unknown' ? 'Set type' : DEBT_TYPE_LABEL[d.debtType] }}</button>
                    <span v-if="TYPE_FROM[d.debtTypeFrom]" class="ap-from" data-testid="debt-type-from">{{ TYPE_FROM[d.debtTypeFrom] }}</span>
                  </template>
                  <template v-else>
                    {{ c.cell(d) }}
                    <span v-if="c.key === 'kind' && TYPE_FROM[d.debtTypeFrom]" class="ap-from" data-testid="debt-type-from">{{ TYPE_FROM[d.debtTypeFrom] }}</span>
                  </template>
                  <button
                    v-if="c.key === 'rate' && d.aprBp === null && canEdit"
                    type="button"
                    class="btn ap-add"
                    :data-testid="`debt-add-${d.accountId}`"
                    @click="emit('open-loan', d.accountId)"
                  >Add balance</button>
                </td>
              </tr>
              <tr class="ap-sum" data-testid="debts-subtotal">
                <th colspan="2" scope="row">Total debts</th>
                <td class="ap-num ap-c-balance">{{ formatAmount(data.debtsCents) }}</td>
                <td :colspan="DEBT_COLS - 4" />
                <td class="ap-num ap-c-intYear" data-testid="debts-interest-year" data-pre="About " data-post=" / yr">{{ formatAmount(interest.yearlyCents) }}</td>
                <td v-if="COLS > DEBT_COLS" :colspan="COLS - DEBT_COLS" />
              </tr>
              <tr v-if="interest.withoutRate > 0" class="ap-miss">
                <td :colspan="COLS" class="ap-note" data-testid="debts-no-rate">
                  {{ interest.withoutRate }} without a rate or balance, left out of the interest total
                </td>
              </tr>
            </tbody>

            <tbody v-if="cosignedDebts.length" data-testid="group-cosigned">
              <tr class="ap-group"><th :colspan="COLS" scope="colgroup"><h3 class="ap-h3">Cosigned debts (not in the totals)</h3></th></tr>
              <tr v-for="d in cosignedDebts" :key="d.accountId" class="ap-row" data-testid="cosigned-row">
                <td v-for="c in DEBT_COLUMNS" :key="c.key" :class="[c.num ? 'ap-num' : '', `ap-c-${c.key}`]" :data-pre="affix(c.pre, d)" :data-post="affix(c.post, d)">
                  <template v-if="c.key === 'kind' && canEdit">
                    <button type="button" class="btn ap-type-btn" :data-testid="`debt-type-${d.accountId}`" @click="openTypePicker(d, $event)">{{ d.debtTypeFrom === 'unknown' ? 'Set type' : DEBT_TYPE_LABEL[d.debtType] }}</button>
                    <span v-if="TYPE_FROM[d.debtTypeFrom]" class="ap-from">{{ TYPE_FROM[d.debtTypeFrom] }}</span>
                  </template>
                  <template v-else>
                    {{ c.cell(d) }}
                    <span v-if="c.key === 'kind' && TYPE_FROM[d.debtTypeFrom]" class="ap-from">{{ TYPE_FROM[d.debtTypeFrom] }}</span>
                  </template>
                </td>
              </tr>
            </tbody>

            <tfoot data-testid="group-networth">
              <tr class="ap-sum ap-net" data-testid="networth-row">
                <th colspan="2" scope="row">Net worth</th>
                <td class="ap-num ap-c-balance">{{ formatAmount(data.netWorthCents) }}</td>
                <td :colspan="COLS - 3" />
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <section v-if="interestBars.length" class="ap-card" aria-label="Yearly interest by type" data-testid="interest-chart">
        <h3 class="ap-h3">Yearly interest by type</h3>
        <p class="ap-sub">About, from each balance and rate. Each bar is split by debt; tap a segment to see which. Debts with no rate are not in it.</p>
        <div class="ap-chart" role="img" :aria-label="interestAria" data-testid="interest-aria">
          <BaseChart :config="interestConfig" :drill-open="false" />
        </div>
      </section>

      <div ref="compareEl" class="ap-compare" data-testid="compare-slot">
        <slot name="compare"><ComparePanel v-model:asset-key="compareKey" :assets="data.assets" :debts="ownDebts" :tax-profiles="taxProfiles" :dark="dark" /></slot>
      </div>
      <!-- One net table at a time: the panel's own while an asset is picked in it, this one otherwise. -->
      <AssetsNetTable v-if="!compareKey" :assets="data.assets" :debts="ownDebts" :tax-profiles="taxProfiles" />

      <AssetTrendCard :person="person ?? 'all'" :dark="dark" />

      <p class="ap-foot" data-testid="assets-footnote">Facts only. This page does not give financial advice.</p>
    </template>
    <ModalPanel :open="typeOpen" :title="`Type of ${typeDebt?.label ?? 'debt'}`" title-id="ap-type-title" :return-to="typeReturn" :open-key="typeDebt?.accountId ?? ''" sheet @close="typeOpen = false">
      <form class="ap-type-form" novalidate data-testid="debt-type-form" @submit.prevent="saveType">
        <label class="ap-type-field">
          <span>Type</span>
          <select v-model="typeChoice" data-testid="debt-type-select" aria-describedby="ap-type-hint">
            <option value="">Automatic</option>
            <option v-for="t in DEBT_TYPES" :key="t" :value="t">{{ DEBT_TYPE_LABEL[t] }}</option>
          </select>
        </label>
        <p id="ap-type-hint" class="ap-type-hint" data-testid="debt-type-hint">Automatic takes the type from the bank, the account or its name.</p>
        <div class="ap-type-row">
          <button type="submit" class="btn btn-primary" :disabled="typeSaving" data-testid="debt-type-save">{{ typeSaving ? 'Saving…' : 'Save' }}</button>
          <button type="button" class="btn" data-testid="debt-type-cancel" @click="typeOpen = false">Cancel</button>
        </div>
        <p v-if="typeError" class="ap-type-error" role="alert" data-testid="debt-type-error">{{ typeError }}</p>
      </form>
    </ModalPanel>
    <AssetEditor
      :open="editorOpen"
      :asset="editing"
      :archived="editingArchived"
      :people="people"
      :return-to="editorReturn"
      :banks-href="banksHref()"
      @close="editorOpen = false"
      @saved="load"
      @archive-change="onArchiveChange"
    />
    <TaxProfileEditor :open="taxOpen" :people="people" :profiles="taxProfiles" :return-to="taxReturn" @close="taxOpen = false" @saved="loadTaxProfiles" />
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
.ap-chart {
  position: relative;
  height: 220px;
  margin-top: 8px;
}
.ap-add {
  margin-inline-start: 6px;
}
.ap-type-btn {
  min-height: 36px;
}
.ap-from {
  margin-inline-start: 6px;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.ap-type-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ap-type-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.ap-type-field select {
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid rgb(var(--line));
  border-radius: 8px;
  background: rgb(var(--surface));
  color: rgb(var(--ink));
  font: inherit;
  font-size: 14px;
}
.ap-type-hint {
  margin: -8px 0 0;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.ap-type-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.ap-type-row .btn {
  min-height: 44px;
}
.ap-type-error {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--g4));
}
.ap-compare-btn {
  min-height: 36px;
}
.ap-compare-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ap-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.ap-stack td.ap-c-compare {
  margin-inline-start: auto;
}
.ap-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.ap-archived {
  margin: 0 0 8px;
  padding: 0;
  list-style: none;
  font-size: 14px;
}
.ap-arch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 0;
  border-bottom: 1px solid rgb(var(--line));
}
.ap-link {
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.ap-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
/* Phone and tablet (below 1024 px): each row is two lines, label and balance on top, the rest beneath. */
.ap-table.ap-stack {
  min-width: 0;
}
.ap-stack,
.ap-stack tbody,
.ap-stack tfoot,
.ap-stack tr,
.ap-stack th,
.ap-stack td {
  display: block;
}
.ap-stack .ap-cols {
  display: none;
}
.ap-stack .ap-group th {
  padding: 14px 0 4px;
}
.ap-stack .ap-row,
.ap-stack .ap-sum {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  padding: 8px 0;
}
.ap-stack .ap-row {
  border-bottom: 1px solid rgb(var(--line));
}
.ap-stack .ap-row td,
.ap-stack .ap-sum th,
.ap-stack .ap-sum td {
  padding: 0;
  border: 0;
}
.ap-stack td:empty,
.ap-stack td.ap-c-none {
  display: none;
}
.ap-stack .ap-row td {
  order: 2;
  flex: 0 0 auto;
  margin-inline-end: 10px;
  padding-top: 2px;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.ap-stack .ap-row td.ap-c-label {
  order: 0;
  flex: 1 1 calc(100% - 8.5rem);
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
  font-weight: 500;
  color: rgb(var(--ink));
}
.ap-stack .ap-row td.ap-c-balance {
  order: 1;
  flex: 0 0 8.5rem;
  margin: 0;
  font-size: 14px;
  color: rgb(var(--ink));
}
/* Debt rows: type, rate, source, date and interest each once, with wider gaps so wrapped lines never start with a rule. */
.ap-stack .ap-row td.ap-c-kind ~ td:not(.ap-c-balance) {
  margin-inline-end: 16px;
}
.ap-stack .ap-sum th {
  flex: 1 1 0;
}
.ap-stack .ap-sum td {
  flex: 0 0 auto;
  margin-inline-start: 10px;
}
.ap-stack td[data-pre]::before {
  content: attr(data-pre);
}
.ap-stack td[data-post]::after {
  content: attr(data-post);
}
.ap-stack .ap-miss td {
  padding: 6px 0 0;
}
@media (min-width: 1024px) {
  .ap-top {
    grid-template-columns: minmax(220px, 1fr) minmax(0, 2fr);
    align-items: start;
  }
}
</style>
