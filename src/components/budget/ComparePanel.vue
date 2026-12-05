<script setup lang="ts">
// The Assets page's Compare panel (docs: assets plan 9.1 and 9.2): over the next Y years, what the ticked debts cost in
// interest and what taking money out of the picked asset costs (tax, penalty, growth given up). Plain sentences in a fixed
// template, a two-line chart (Keep both / Use the asset), a years table, the crossing year and the break-even return.
// Facts only: never a winner or a highlight; colour only on a net gain or loss, always with a sign and a word (ADR 0014).
// Client-only: no network call, nothing saved, no number in the URL or the view state. The math is src/lib/budget/whatIf.ts;
// every net (the line under each debt, the Two paths total's parts, the asset-by-debt table) comes from pairNet.ts / whatIf.netParts.
//
// Props: `assets` (the response's asset rows), `debts` (the debt rows in the table's current order: they are paid in that
// order), `assetKey` (the picked asset, "kind:id", or null), `dark`. Emits `update:assetKey` when the panel's own picker changes.
// Ticking a debt prefills its payment from the summary (the server's pick, named in `minPaymentSource`: recent payments, the bank,
// the last statement, loan terms); the amount to withdraw, the penalty and the tax rates start filled from the asset and the ticked
// debts (compareDefaults.ts); with a tax profile (typed W-2 boxes, `taxProfiles`) a retirement withdrawal also gets a federal and
// state estimate and the penalty from the birth year, and an investment or retirement asset gets the long-run market return.
// The tax rate later follows the federal and state boxes (a retirement asset) and the penalty later follows the age rule at the end
// of the years; both can be typed over. A property can't be withdrawn, so it is not offered. `now` is for tests. Each fill has a note saying where it came from. Every field stays editable, a typed value stays
// until another asset is picked, and an empty payment = "the balance stays the same".
import { computed, ref, watch } from 'vue'
import { formatCents, parseMoney } from '../../lib/budget/money'
import { PALETTE } from '../../lib/charts'
import { federalAuto, federalBasisCents, isHsa, laterBaseFor, PAY_LABEL, penaltyAuto, penaltyLaterAuto, returnAuto, stateAuto, TAX_PROFILE_HINT, taxLaterAuto, withdrawAutoLabel } from '../../lib/budget/compareDefaults'
import { cellFor, netGrid, netLabel, type Cell, type PairTyped } from '../../lib/budget/pairNet'
import { householdFor } from '../../lib/budget/taxEstimate'
import { formatApr } from '../../lib/budget/pieModel'
import { formatAmount } from '../../lib/budget/tableModel'
import type { BalanceSeries } from '../../lib/budget/balanceChart'
import { defaultWithdrawCents, MAX_YEARS, RETURN_MAX, RETURN_MIN, runWhatIf, validateInput, type CompareInput } from '../../lib/budget/whatIf'
import type { AssetRow, AssetsResponse, MinPaymentSource, TaxProfile } from '../../lib/budget/types'
import BalanceChart from './BalanceChart.vue'

type DebtRow = AssetsResponse['debts'][number]

const props = withDefaults(defineProps<{ assets: AssetRow[]; debts: DebtRow[]; assetKey: string | null; dark?: boolean; taxProfiles?: TaxProfile[]; now?: Date }>(), { dark: false, taxProfiles: () => [], now: undefined })
const emit = defineEmits<{ 'update:assetKey': [key: string | null] }>()

const NOTE = 'A projection from the numbers you typed. Returns and tax rates are guesses, and small changes can flip which line ends higher or turn a gain into a loss. Every tax figure is an estimate, not tax advice. This is not financial advice. A fee-only fiduciary planner or CPA can check it with you.'
const ASSUMPTIONS = [
  'the smallest withdrawal whose cash in hand after tax and penalty covers the debt, up to the balance',
  'a payment no longer needed goes to savings that grow at the asset’s return',
  'interest no longer owed on an interest-only debt is kept as cash',
  'tax and penalty later are charged on the asset at the end of the years, as if it were taken out then',
  'a taxable account’s cost basis is today’s balance, so only its growth is taxed later (a fall earns no tax credit)',
  'cash and savings earn 0% unless a rate is typed',
  'no tax on the savings growth',
  'a fixed rate on each debt and a fixed return',
  'monthly compounding',
  'no new borrowing',
]

const keyOf = (a: AssetRow) => `${a.ref.kind}:${a.ref.id}`
// A property can't be withdrawn, so it is not offered.
const pickable = computed(() => props.assets.filter((a) => a.assetType !== 'property' && a.balanceCents !== null && a.balanceCents > 0))
const asset = computed(() => pickable.value.find((a) => keyOf(a) === props.assetKey) ?? null)
const assetName = (a: AssetRow) => (a.mask ? `${a.label} ••${a.mask}` : a.label)
const debtName = (d: DebtRow) => (d.last4 ? `${d.label} ••${d.last4}` : d.label)
const canTick = (d: DebtRow) => d.aprBp !== null && d.balanceCents !== null && d.balanceCents > 0

// Form state: text, as typed. Nothing leaves this component.
const withdrawText = ref('')
const federalText = ref('')
const stateText = ref('')
const penaltyText = ref('0')
const returnText = ref('')
const taxLaterText = ref('')
const penaltyLaterText = ref('0')
const yearsText = ref('5')
const ticked = ref<string[]>([])
const payText = ref<Record<string, string>>({})
/** Each prefilled payment's text and the source it came from when it was filled, kept so the note shows only while the box still holds it and names that source (a reload can change the debt's current source). */
const payPrefill = ref<Record<string, { text: string; source: MinPaymentSource | null }>>({})

const isRetirement = (a: AssetRow | null) => a !== null && a.taxType === 'retirement'

// One auto/touched mechanism for the seven filled fields: a field is "touched" once typed into, and then stays as typed (empty
// included) until another asset is picked. Untouched, it holds its auto value and the note under it says where that came from.
const federalTouched = ref(false)
const stateTouched = ref(false)
const penaltyTouched = ref(false)
const taxLaterTouched = ref(false)
const penaltyLaterTouched = ref(false)
const returnTouched = ref(false)
const withdrawTouched = ref(false)
const nowDate = computed(() => props.now ?? new Date())
const household = computed(() => (asset.value ? householdFor(asset.value.personId, props.taxProfiles) : null))
const stateDefault = computed(() => (asset.value ? stateAuto(asset.value, household.value) : null))
const penaltyDefault = computed(() => (asset.value ? penaltyAuto(asset.value, household.value, nowDate.value) : null))
/** The tax rate later follows the federal and state boxes (typed or auto); the note says which. A blank or non-numeric box counts as unknown. */
const taxLaterDefault = computed(() => {
  const a = asset.value
  if (!a) return null
  const known = (n: number | null) => (n === null || Number.isNaN(n) ? null : n)
  const auto = taxLaterAuto(a, { federalPct: known(federal.value), statePct: known(state.value), hh: household.value })
  if (auto && isRetirement(a) && (federalTouched.value || stateTouched.value)) return { ...auto, label: 'federal + state rate now, as typed above; an estimate, not tax advice' }
  return auto
})
/** The age rule at the end of the years; the years box can be unusable while typing, so it falls back to 5 for the default only. */
const penaltyLaterDefault = computed(() => {
  const y = years.value
  return asset.value ? penaltyLaterAuto(asset.value, household.value, nowDate.value, y !== null && Number.isInteger(y) && y >= 1 && y <= MAX_YEARS ? y : 5) : null
})
const returnDefault = computed(() => (asset.value ? returnAuto(asset.value) : null))
const noteIf = (touched: boolean, text: string, auto: { text: string; label: string } | null) => (!touched && auto !== null && text === auto.text ? auto.label : null)
const federalNote = computed(() => noteIf(federalTouched.value, federalText.value, federalDefault.value))
const stateNote = computed(() => noteIf(stateTouched.value, stateText.value, stateDefault.value))
const penaltyNote = computed(() => noteIf(penaltyTouched.value, penaltyText.value, penaltyDefault.value))
const taxLaterNote = computed(() => noteIf(taxLaterTouched.value, taxLaterText.value, taxLaterDefault.value))
const penaltyLaterNote = computed(() => noteIf(penaltyLaterTouched.value, penaltyLaterText.value, penaltyLaterDefault.value))
const returnNote = computed(() => noteIf(returnTouched.value, returnText.value, returnDefault.value))
/** A retirement asset with no tax profile: the federal and state rates stay blank, and this says how to fill them. */
const showProfileHint = computed(() => isRetirement(asset.value) && household.value === null)

// A reload can drop a debt: untick what is gone or no longer has a rate.
watch(() => props.debts, (rows) => { ticked.value = ticked.value.filter((id) => rows.some((d) => d.accountId === id && canTick(d))) })

const tickedDebts = computed(() => props.debts.filter((d) => ticked.value.includes(d.accountId) && canTick(d)))
function toggle(d: DebtRow) {
  if (!canTick(d)) return
  if (ticked.value.includes(d.accountId)) { ticked.value = ticked.value.filter((x) => x !== d.accountId); return }
  ticked.value = [...ticked.value, d.accountId]
  const min = d.minPaymentCents
  if (min != null && min > 0 && (payText.value[d.accountId] ?? '').trim() === '') {
    const text = (min / 100).toFixed(2)
    payText.value[d.accountId] = text
    payPrefill.value[d.accountId] = { text, source: d.minPaymentSource ?? null }
  }
}
const prefillNote = (d: DebtRow) => {
  const p = payPrefill.value[d.accountId]
  return p !== undefined && (payText.value[d.accountId] ?? '').trim() === p.text && p.source ? PAY_LABEL[p.source] : null
}

/** Typed percent -> number; '' -> null (waiting); junk -> NaN. */
const NUM = /^-?\d+(\.\d+)?$/
function pct(t: string): number | null {
  const s = t.trim().replace(/%$/, '').trim()
  if (s === '') return null
  return NUM.test(s) ? Number(s) : Number.NaN
}
const federal = computed(() => pct(federalText.value))
const state = computed(() => pct(stateText.value))
const penalty = computed(() => pct(penaltyText.value))
const returnPct = computed(() => pct(returnText.value))
const taxLater = computed(() => pct(taxLaterText.value))
const penaltyLater = computed(() => pct(penaltyLaterText.value))
const years = computed(() => pct(yearsText.value))
const isBad = (n: number | null) => n !== null && Number.isNaN(n)
const withdrawTyped = computed(() => (withdrawText.value.trim() === '' ? null : parseMoney(withdrawText.value)))
const withdrawBad = computed(() => withdrawTouched.value && withdrawText.value.trim() !== '' && withdrawTyped.value === null)
const payment = (d: DebtRow): number | null | undefined => {
  const t = (payText.value[d.accountId] ?? '').trim()
  return t === '' ? null : (parseMoney(t) ?? undefined)
}
const paymentBad = (d: DebtRow) => payment(d) === undefined

const debtTotal = computed(() => tickedDebts.value.reduce((a, d) => a + (d.balanceCents ?? 0), 0))
// The federal estimate follows the withdrawal it is worked out at: the typed amount; else what covers the ticked debts (a solve);
// else a small default. One computed chain (the federal rate does not read the amount box), no watch loop.
const federalDefault = computed(() => {
  const a = asset.value
  if (!a) return null
  const w = federalBasisCents(a, household.value, nowDate.value, {
    typedCents: withdrawTouched.value ? withdrawTyped.value : undefined, debtCents: debtTotal.value, statePct: state.value, penaltyPct: penalty.value,
  })
  return federalAuto(a, household.value, w, nowDate.value)
})
const defaultWithdraw = computed(() => {
  const a = asset.value
  if (!a || !tickedDebts.value.length || federal.value === null || state.value === null || penalty.value === null) return null
  if ([federal.value, state.value, penalty.value].some(Number.isNaN)) return null
  return defaultWithdrawCents(debtTotal.value, a.balanceCents ?? 0, federal.value, state.value, penalty.value)
})
// Untouched, the amount is the auto one (the box text only shows it); once typed into, the box decides, empty included.
const withdraw = computed(() => (withdrawTouched.value ? withdrawTyped.value : defaultWithdraw.value))

/** The amount-to-withdraw box text for an amount: grouped digits, no currency sign. */
const withdrawBoxText = (cents: number | null) => (cents === null ? '' : formatCents(cents).replace('$', ''))

// A different asset starts fresh: every field untouched and filled from the asset (a typed value does not carry over).
watch(() => (asset.value ? keyOf(asset.value) : null), () => {
  federalTouched.value = stateTouched.value = penaltyTouched.value = taxLaterTouched.value = penaltyLaterTouched.value = returnTouched.value = withdrawTouched.value = false
  // State and penalty first: the federal estimate reads them; the tax rate later reads the federal and state boxes.
  stateText.value = stateDefault.value?.text ?? ''
  penaltyText.value = penaltyDefault.value?.text ?? '0'
  returnText.value = returnDefault.value?.text ?? ''
  federalText.value = federalDefault.value?.text ?? ''
  taxLaterText.value = taxLaterDefault.value?.text ?? ''
  penaltyLaterText.value = penaltyLaterDefault.value?.text ?? '0'
  withdrawText.value = withdrawBoxText(defaultWithdraw.value)
}, { immediate: true })
// Emptying an auto-filled box (and leaving it) returns it to its auto value and note, as the amount box did in 0.96.0. Typing
// still keeps whatever is typed; only an empty box on leaving it goes back.
function restoreIfEmpty(field: 'withdraw' | 'federal' | 'state' | 'penalty' | 'taxLater' | 'penaltyLater' | 'return') {
  const t = { withdraw: withdrawText, federal: federalText, state: stateText, penalty: penaltyText, taxLater: taxLaterText, penaltyLater: penaltyLaterText, return: returnText }[field]
  if (t.value.trim() !== '') return
  const touched = { withdraw: withdrawTouched, federal: federalTouched, state: stateTouched, penalty: penaltyTouched, taxLater: taxLaterTouched, penaltyLater: penaltyLaterTouched, return: returnTouched }[field]
  touched.value = false
  t.value = field === 'withdraw' ? withdrawBoxText(defaultWithdraw.value) : ({ federal: federalDefault, state: stateDefault, penalty: penaltyDefault, taxLater: taxLaterDefault, penaltyLater: penaltyLaterDefault, return: returnDefault }[field].value?.text ?? '')
}
// An untouched field follows its auto value (the asset's type or tax type can change on a reload, a profile can be saved, ticks move the withdrawal).
watch([federalDefault, stateDefault, penaltyDefault, taxLaterDefault, penaltyLaterDefault, returnDefault], () => {
  if (!stateTouched.value) stateText.value = stateDefault.value?.text ?? ''
  if (!penaltyTouched.value) penaltyText.value = penaltyDefault.value?.text ?? '0'
  if (!taxLaterTouched.value) taxLaterText.value = taxLaterDefault.value?.text ?? ''
  if (!penaltyLaterTouched.value) penaltyLaterText.value = penaltyLaterDefault.value?.text ?? '0'
  if (!returnTouched.value) returnText.value = returnDefault.value?.text ?? ''
  if (!federalTouched.value) federalText.value = federalDefault.value?.text ?? ''
})
// The auto amount is a real value in the box: it follows ticks, unticks, the asset and the rates until the box is typed into.
watch(() => defaultWithdraw.value, (v) => { if (!withdrawTouched.value) withdrawText.value = withdrawBoxText(v) })

const missing = (names: Array<[string, unknown]>) => names.filter(([, v]) => v === null).map(([n]) => n)
const waitText = (names: string[]) => (names.length ? `Type your ${names.join(' and ')} to see this` : '')

const inputError = computed<string | null>(() => {
  if (isBad(years.value) || (years.value !== null && !Number.isInteger(years.value))) return `Years must be a whole number from 1 to ${MAX_YEARS}.`
  if (years.value === null) return `Type the years, from 1 to ${MAX_YEARS}.`
  if (withdrawBad.value) return 'The amount to withdraw is not a dollar amount.'
  if ([federal.value, state.value, penalty.value, returnPct.value, taxLater.value, penaltyLater.value].some(isBad)) return 'A rate is not a number.'
  if (tickedDebts.value.some(paymentBad)) return 'A payment is not a dollar amount.'
  const m = model(true)
  return m ? validateInput(m) : null
})

/** The model input with a missing rate counted as 0 (the parts that need it wait; see the gates below). */
function model(zeroFill: boolean): CompareInput | null {
  const a = asset.value
  if (!a || (years.value === null && !zeroFill)) return null
  return {
    assetBalanceCents: a.balanceCents ?? 0,
    withdrawCents: withdraw.value ?? 0,
    federalPct: federal.value ?? 0,
    statePct: state.value ?? 0,
    penaltyPct: penalty.value ?? 0,
    returnPct: returnPct.value ?? 0,
    taxLaterPct: taxLater.value ?? 0,
    penaltyLaterPct: penaltyLater.value ?? 0,
    laterBase: laterBaseFor(a),
    years: years.value ?? 5,
    debts: tickedDebts.value.map((d) => ({ label: debtName(d), balanceCents: d.balanceCents ?? 0, aprBp: d.aprBp ?? 0, paymentCents: payment(d) ?? null })),
  }
}

const result = computed(() => {
  const m = model(false)
  if (!m || inputError.value) return null
  return runWhatIf(m)
})

/** What actually goes to the ticked debts from the cash in hand: capped at their total; any rest stays in hand. */
const toDebtsCents = computed(() => (result.value ? Math.min(result.value.breakdown.inHandCents, debtTotal.value) : 0))
const leftInHandCents = computed(() => (result.value ? result.value.breakdown.inHandCents - toDebtsCents.value : 0))
const hasDebts = computed(() => tickedDebts.value.length > 0)
const waitWithdraw = computed(() => (withdraw.value === null ? ['amount to withdraw'] : []))
const waitTax = computed(() => missing([['federal rate', federal.value], ['state rate', state.value], ['penalty', penalty.value]]))
const w2 = computed(() => [...waitWithdraw.value, ...waitTax.value])
const w3 = computed(() => [...waitWithdraw.value, ...missing([['expected return', returnPct.value]])])
const wChart = computed(() => [...waitWithdraw.value, ...waitTax.value, ...missing([['expected return', returnPct.value]])])

const yearsWord = computed(() => `${years.value} ${years.value === 1 ? 'year' : 'years'}`)
const money = (c: number) => formatAmount(c)
const num = (n: number) => String(Number(n.toFixed(4)))

const interestLines = computed(() => {
  const r = result.value
  if (!r) return []
  return tickedDebts.value.map((d, k) => ({
    id: d.accountId,
    text: `Over the next ${yearsWord.value}, ${debtName(d)} costs about ${money(r.keepInterestCents[k])} in interest.`,
    zero: r.keepZeroMonth[k],
    growing: r.growing[k],
    stays: payment(d) === null,
  }))
})

/** S3's tail: what the left-in-asset amount is worth after tax and penalty later (a taxable investment: tax on the growth only). */
const s3Later = computed(() => {
  const r = result.value
  const a = asset.value
  if (!r || !a) return '.'
  const t = taxLater.value ?? 0
  const p = penaltyLater.value ?? 0
  const after = money(r.grownAfterTaxCents)
  if (laterBaseFor(a) === 'growth' && t > 0) return ` (about ${after} after ${num(t)}% tax later on the growth).`
  if (p > 0) return ` (about ${after} after ${num(t)}% tax and ${num(p)}% penalty later).`
  if (t > 0) return ` (about ${after} after ${num(t)}% tax later).`
  return '.'
})
/** S4: what the cash does to the ticked debts' interest, from and to. */
const s4Text = computed(() => {
  const r = result.value
  if (!r) return ''
  const inHand = leftInHandCents.value > 0 ? ` (about ${money(leftInHandCents.value)} of the cash in hand stays in hand)` : ''
  const lead = `Putting about ${money(toDebtsCents.value)} toward the ticked debts${inHand}`
  const keep = r.keepInterestTotalCents
  const use = r.useInterestTotalCents
  if (toDebtsCents.value >= debtTotal.value) return `${lead} brings them to $0 now. Their interest over ${yearsWord.value} goes from about ${money(keep)} to $0.00, about ${money(keep)} less.`
  return `${lead} lowers their interest over ${yearsWord.value} from about ${money(keep)} to about ${money(use)}, about ${money(keep - use)} less.`
})

// ── Net gain or loss (ADR 0014). One source: pairNet.cellFor, for the line under each debt and for the table's cells. ──
const toneClass = (tone: 'gain' | 'loss' | 'even') => (tone === 'gain' ? 'cp-gain' : tone === 'loss' ? 'cp-loss' : '')
const typedNum = (n: number | null) => (n === null || Number.isNaN(n) ? undefined : n)
const pairTyped = computed<PairTyped>(() => ({
  federalPct: typedNum(federal.value), statePct: typedNum(state.value), penaltyPct: typedNum(penalty.value), returnPct: typedNum(returnPct.value),
  taxLaterPct: typedNum(taxLater.value), penaltyLaterPct: typedNum(penaltyLater.value),
}))
const yearsOk = computed(() => years.value !== null && Number.isInteger(years.value) && years.value >= 1 && years.value <= MAX_YEARS)
/** The typed payment of each ticked debt (null = typed empty = interest only); a debt not here uses its payment on file. */
const pairPayments = computed(() => {
  const o: Record<string, number | null> = {}
  for (const d of tickedDebts.value) { const p = payment(d); if (p !== undefined) o[d.accountId] = p }
  return o
})
const paymentFor = (d: DebtRow): number | null => (d.accountId in pairPayments.value ? pairPayments.value[d.accountId] : d.minPaymentCents != null && d.minPaymentCents > 0 ? d.minPaymentCents : null)
/** Null while the years or a rate is unusable (the panel shows its error instead). */
const netUsable = computed(() => asset.value !== null && yearsOk.value && inputError.value === null && ![federal.value, state.value, penalty.value, returnPct.value, taxLater.value, penaltyLater.value].some(isBad))
const rowCell = (d: DebtRow): Cell | null => {
  const a = asset.value
  if (!a || !netUsable.value || !canTick(d) || d.cosigned) return null
  return cellFor({ asset: a, debt: d, hh: household.value, now: nowDate.value, years: years.value as number, paymentCents: paymentFor(d), typed: pairTyped.value })
}
const rowCells = computed(() => {
  const m = new Map<string, Cell>()
  for (const d of props.debts) { const c = rowCell(d); if (c) m.set(d.accountId, c) }
  return m
})
const grid = computed(() => {
  const a = asset.value
  if (!a || !netUsable.value) return null
  const g = netGrid({ assets: props.assets, debts: props.debts, profiles: props.taxProfiles, now: nowDate.value, years: years.value as number, pickedKey: keyOf(a), typed: pairTyped.value, payments: pairPayments.value })
  return g.columns.length && g.rows.length ? g : null
})
const leftOut = computed(() => props.debts.some((d) => d.cosigned || d.aprBp === null || d.balanceCents === null || d.balanceCents <= 0))
type CellView = { kind: 'net'; text: string; cls: string; sub: string | null } | { kind: 'wait'; names: string } | { kind: 'none'; why: string }
/** What a cell shows: the net with its sign and word (and "covers X of Y" when the asset covers only part), or what it waits for, or why there is none. */
function view(c: Cell): CellView {
  if (c.kind === 'wait') return { kind: 'wait', names: c.needs.join(' and ') }
  if (c.kind === 'none') return { kind: 'none', why: c.why }
  const l = netLabel(c.parts.netCents)
  return { kind: 'net', text: l.text, cls: toneClass(l.tone), sub: c.parts.coveredCents < c.parts.debtCents ? `covers ${money(c.parts.coveredCents)} of ${money(c.parts.debtCents)}` : null }
}
const rowViews = computed(() => new Map([...rowCells.value].map(([id, c]) => [id, view(c)])))
const gridViews = computed(() => (grid.value ? grid.value.rows.map((r) => ({ debt: r.debt, cells: r.cells.map(view) })) : []))
/** A part's contribution to the net, signed by its own value (a negative return flips growth given up and the later gains tax). */
const signed = (cents: number) => (cents === 0 ? money(0) : `${cents < 0 ? '−' : '+'}${money(Math.abs(cents))}`)
const netTotal = computed(() => (result.value ? netLabel(result.value.net.netCents) : null))
const netParts = computed(() => {
  const n = result.value?.net
  const a = asset.value
  if (!n || !a) return []
  return [
    { id: 'interest', label: 'Interest saved', value: signed(n.interestSavedCents) },
    { id: 'freed', label: 'Growth on freed-up payments', value: signed(n.freedGrowthCents) },
    { id: 'tax-now', label: 'Tax and penalty now', value: signed(-n.taxNowCents) },
    { id: 'growth', label: `Growth given up in ${assetName(a)}`, value: signed(-n.growthGivenCents) },
    { id: 'later', label: 'Tax and penalty later avoided', value: signed(n.laterAvoidedCents) },
  ]
})

// Two neutral, distinct palette colors (not the brand amber): neither line reads as the favoured one.
const PATH_COLORS = [PALETTE[1], PALETTE[5]]
const series = computed<BalanceSeries[]>(() => {
  const r = result.value
  if (!r) return []
  const pts = (v: number[]) => v.map((cents, y) => ({ day: `${2000 + y}-01-01`, cents }))
  return [{ label: 'Keep both', points: pts(r.keepByYear), color: PATH_COLORS[0] }, { label: 'Use the asset', points: pts(r.useByYear), color: PATH_COLORS[1] }]
})
const dayLabel = (d: string) => `Year ${Number(d.slice(0, 4)) - 2000}`

const root = ref<HTMLElement | null>(null)
defineExpose({ root })
</script>

<template>
  <section ref="root" class="cp" aria-label="Compare" data-testid="compare-panel">
    <h3 class="cp-h3">What-if: use an asset toward a debt</h3>
    <label class="cp-field cp-pick">
      <span>Asset</span>
      <select :value="assetKey ?? ''" data-testid="compare-asset" @change="emit('update:assetKey', ($event.target as HTMLSelectElement).value || null)">
        <option value="">Pick an asset</option>
        <option v-for="a in pickable" :key="keyOf(a)" :value="keyOf(a)">{{ assetName(a) }} ({{ money(a.balanceCents ?? 0) }})</option>
      </select>
    </label>

    <p v-if="!asset" class="cp-note" data-testid="compare-hint">Pick an asset, or use Compare on a row, to start.</p>

    <template v-else>
      <fieldset class="cp-debts" data-testid="compare-debts">
        <legend>Debts to cover</legend>
        <p v-if="!debts.length" class="cp-note" data-testid="compare-no-debts">No debts.</p>
        <div v-for="d in debts" :key="d.accountId" class="cp-debt" data-testid="compare-debt">
          <label class="cp-check">
            <input type="checkbox" :checked="ticked.includes(d.accountId)" :disabled="!canTick(d)" :data-testid="`compare-tick-${d.accountId}`" @change="toggle(d)" />
            <span class="cp-debt-name">{{ debtName(d) }}</span>
            <span class="cp-debt-meta">{{ d.balanceCents === null ? 'No balance yet' : formatAmount(Math.max(0, d.balanceCents)) }}<template v-if="d.aprBp !== null"> at {{ formatApr(d.aprBp) }}</template></span>
          </label>
          <span v-if="d.aprBp === null" class="cp-note" :data-testid="`compare-norate-${d.accountId}`">Rate not known</span>
          <label v-if="ticked.includes(d.accountId) && canTick(d)" class="cp-field cp-pay">
            <span>Payment per month</span>
            <input v-model="payText[d.accountId]" type="text" inputmode="decimal" autocomplete="off" placeholder="Empty: balance stays the same" :data-testid="`compare-pay-${d.accountId}`" />
          </label>
          <span v-if="ticked.includes(d.accountId) && canTick(d) && prefillNote(d)" class="cp-note" :data-testid="`compare-pay-source-${d.accountId}`">{{ prefillNote(d) }}</span>
          <span v-if="ticked.includes(d.accountId) && canTick(d) && payment(d) === null" class="cp-note" :data-testid="`compare-pay-empty-${d.accountId}`">Payment left empty: the balance stays the same (interest only).</span>
          <template v-for="v in [rowViews.get(d.accountId)]" :key="d.accountId">
            <span v-if="v" class="cp-note" :data-testid="`compare-net-${d.accountId}`">
              <template v-if="v.kind === 'net'">Net if {{ assetName(asset) }} covers it now: about <span :class="v.cls">{{ v.text }}</span> at the end of {{ yearsWord }}<template v-if="v.sub"> ({{ v.sub }})</template>.</template>
              <template v-else-if="v.kind === 'wait'">Net: type your {{ v.names }} to see this.</template>
              <template v-else>Net: {{ v.why }}.</template>
            </span>
          </template>
        </div>
      </fieldset>

      <div class="cp-form">
        <label class="cp-field">
          <span>Amount to withdraw</span>
          <input v-model="withdrawText" type="text" inputmode="decimal" autocomplete="off" placeholder="1,000.00" data-testid="compare-withdraw" @input="withdrawTouched = true" @change="restoreIfEmpty('withdraw')" />
          <span v-if="!withdrawTouched && defaultWithdraw !== null && withdrawText === withdrawBoxText(defaultWithdraw)" class="cp-note" data-testid="compare-withdraw-default">{{ withdrawAutoLabel() }}</span>
        </label>
        <label class="cp-field">
          <span>Federal tax %</span>
          <input v-model="federalText" type="text" inputmode="decimal" autocomplete="off" data-testid="compare-federal" @input="federalTouched = true" @change="restoreIfEmpty('federal')" />
          <span v-if="federalNote" class="cp-note" data-testid="compare-federal-source">{{ federalNote }}</span>
        </label>
        <label class="cp-field">
          <span>State tax %</span>
          <input v-model="stateText" type="text" inputmode="decimal" autocomplete="off" data-testid="compare-state" @input="stateTouched = true" @change="restoreIfEmpty('state')" />
          <span v-if="stateNote" class="cp-note" data-testid="compare-state-source">{{ stateNote }}</span>
        </label>
        <label class="cp-field">
          <span>Penalty %</span>
          <input v-model="penaltyText" type="text" inputmode="decimal" autocomplete="off" data-testid="compare-penalty" @input="penaltyTouched = true" @change="restoreIfEmpty('penalty')" />
          <span v-if="penaltyNote" class="cp-note" data-testid="compare-penalty-source">{{ penaltyNote }}</span>
        </label>
        <label class="cp-field">
          <span>Expected yearly return %</span>
          <input v-model="returnText" type="text" inputmode="decimal" autocomplete="off" data-testid="compare-return" @input="returnTouched = true" @change="restoreIfEmpty('return')" />
          <span v-if="returnNote" class="cp-note" data-testid="compare-return-source">{{ returnNote }}</span>
        </label>
        <label class="cp-field">
          <span>Tax rate later %</span>
          <input v-model="taxLaterText" type="text" inputmode="decimal" autocomplete="off" data-testid="compare-taxlater" @input="taxLaterTouched = true" @change="restoreIfEmpty('taxLater')" />
          <span v-if="taxLaterNote" class="cp-note" data-testid="compare-taxlater-source">{{ taxLaterNote }}</span>
        </label>
        <label class="cp-field">
          <span>Penalty later %</span>
          <input v-model="penaltyLaterText" type="text" inputmode="decimal" autocomplete="off" data-testid="compare-penaltylater" @input="penaltyLaterTouched = true" @change="restoreIfEmpty('penaltyLater')" />
          <span v-if="penaltyLaterNote" class="cp-note" data-testid="compare-penaltylater-source">{{ penaltyLaterNote }}</span>
        </label>
        <label class="cp-field">
          <span>Years (1 to {{ MAX_YEARS }})</span>
          <input v-model="yearsText" type="text" inputmode="numeric" autocomplete="off" data-testid="compare-years" />
        </label>
      </div>
      <p v-if="isHsa(asset)" class="cp-note" data-testid="compare-penalty-note">A withdrawal for qualified medical expenses has no penalty.</p>
      <p v-else-if="isRetirement(asset)" class="cp-note" data-testid="compare-penalty-note">Penalty exceptions exist (for example age 55 separation), and a plan may hold back 20%.</p>
      <p v-if="showProfileHint" class="cp-note" data-testid="compare-taxprofile-hint">{{ TAX_PROFILE_HINT }}</p>

      <p v-if="inputError" class="cp-error" role="alert" data-testid="compare-error">{{ inputError }}</p>

      <div v-else class="cp-out" data-testid="compare-output">
        <p v-if="!hasDebts" class="cp-note" data-testid="compare-tick-hint">Tick a debt to see what it costs.</p>
        <p v-else-if="withdraw === 0" class="cp-note" data-testid="compare-zero">Type an amount above $0 to compare the two paths.</p>
        <section v-if="hasDebts && result" class="cp-block" data-testid="compare-s1">
          <p v-for="l in interestLines" :key="l.id" class="cp-line" data-testid="compare-interest-line">
            {{ l.text }}
            <template v-if="l.zero !== null && l.zero > 0"> Its balance reaches $0 in month {{ l.zero }}.</template>
            <template v-if="l.growing"> The payment doesn't cover the interest; the debt grows.</template>
          </p>
          <p v-if="interestLines.length > 1" class="cp-line" data-testid="compare-interest-total">Together, about {{ money(result.keepInterestTotalCents) }} in interest.</p>
        </section>

        <section class="cp-block" data-testid="compare-s2">
          <p v-if="w2.length" class="cp-wait" data-testid="compare-s2-wait">{{ waitText(w2) }}</p>
          <p v-else-if="result && withdraw !== null" class="cp-line" data-testid="compare-s2-text">
            Withdrawing {{ money(withdraw) }}: about {{ money(result.breakdown.federalCents) }} federal tax, about {{ money(result.breakdown.stateCents) }} state tax,
            about {{ money(result.breakdown.penaltyCents) }} penalty; about {{ money(result.breakdown.inHandCents) }} in hand.
          </p>
        </section>

        <section class="cp-block" data-testid="compare-s3">
          <p v-if="w3.length" class="cp-wait" data-testid="compare-s3-wait">{{ waitText(w3) }}</p>
          <p v-else-if="result && withdraw !== null" class="cp-line" data-testid="compare-s3-text">
            Left in {{ assetName(asset) }}, {{ money(withdraw) }} would grow to about {{ money(result.grownCents) }} in {{ yearsWord }} at {{ num(returnPct ?? 0) }}%{{ s3Later }}
          </p>
        </section>

        <section v-if="hasDebts" class="cp-block" data-testid="compare-s4">
          <p v-if="[...waitWithdraw, ...waitTax].length" class="cp-wait" data-testid="compare-s4-wait">{{ waitText([...waitWithdraw, ...waitTax]) }}</p>
          <p v-else-if="result" class="cp-line" data-testid="compare-s4-text">{{ s4Text }}</p>
        </section>

        <section v-if="hasDebts" class="cp-block" data-testid="compare-projection">
          <h4 class="cp-h4">Two paths over {{ years }} {{ years === 1 ? 'year' : 'years' }}</h4>
          <p v-if="wChart.length" class="cp-wait" data-testid="compare-chart-wait">{{ waitText(wChart) }}</p>
          <template v-else-if="result && withdraw !== 0">
            <p v-if="netTotal" class="cp-line" data-testid="compare-net-total">Covering the ticked debts from {{ assetName(asset) }} now, against leaving it: about <span :class="toneClass(netTotal.tone)">{{ netTotal.text }}</span> at the end of {{ yearsWord }}.</p>
            <ul class="cp-parts" data-testid="compare-net-parts">
              <li v-for="p in netParts" :key="p.id" :data-testid="`compare-net-part-${p.id}`"><span>{{ p.label }}</span><span class="cp-num">{{ p.value }}</span></li>
              <li v-if="netTotal" class="cp-parts-net" data-testid="compare-net-part-net"><span>Net</span><span class="cp-num" :class="toneClass(netTotal.tone)">{{ netTotal.text }}</span></li>
            </ul>
            <p class="cp-sub">Value of each path: the asset after tax and penalty later, plus savings, minus what is still owed.</p>
            <div class="cp-chart" data-testid="compare-chart">
              <BalanceChart :series="series" :dark="dark" label="projected value, Keep both and Use the asset" :day-label="dayLabel" />
            </div>
            <table class="cp-table" data-testid="compare-table">
              <thead><tr><th scope="col">Year</th><th scope="col" class="cp-num">Keep both</th><th scope="col" class="cp-num">Use the asset</th></tr></thead>
              <tbody>
                <tr v-for="r in result.table" :key="r.year" data-testid="compare-table-row">
                  <th scope="row">{{ r.year }}</th><td class="cp-num">{{ money(r.keepCents) }}</td><td class="cp-num">{{ money(r.useCents) }}</td>
                </tr>
              </tbody>
            </table>
            <p class="cp-line" data-testid="compare-crossing">
              <template v-if="result.crossing">The two lines cross during year {{ result.crossing.year }} (month {{ result.crossing.month }}).</template>
              <template v-else>The two lines do not cross in {{ years }} {{ years === 1 ? 'year' : 'years' }}.</template>
            </p>
            <p class="cp-line" data-testid="compare-breakeven">
              <template v-if="result.breakEvenPct !== null">The two paths end equal at a yearly return of about {{ num(result.breakEvenPct) }}%.</template>
              <template v-else>No yearly return from {{ RETURN_MIN }}% to {{ RETURN_MAX }}% makes the two paths end equal.</template>
            </p>
            <p class="cp-sub" data-testid="compare-assumptions">Assumes {{ ASSUMPTIONS.join('; ') }}.</p>
          </template>
        </section>

        <section v-if="grid" class="cp-block" data-testid="compare-net-table-block">
          <h4 class="cp-h4">Net gain or loss by asset and debt, at the end of {{ yearsWord }}</h4>
          <p class="cp-sub">Each cell covers that one debt now from that one asset, against leaving the asset and paying the debt on its schedule. A gain has + and is green; a loss has − and is red.</p>
          <p class="cp-sub">The {{ assetName(asset) }} column uses the rates above; every other column uses its own estimates. Payments: the one typed above for a ticked debt, else the one on file; none on file means interest only.</p>
          <div class="cp-scroll" data-testid="compare-net-scroll">
          <table class="cp-table cp-net" data-testid="compare-net-table">
            <thead>
              <tr><th scope="col">Debt</th><th v-for="a in grid.columns" :key="keyOf(a)" scope="col" class="cp-num">{{ assetName(a) }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="r in gridViews" :key="r.debt.accountId" data-testid="compare-net-row">
                <th scope="row">{{ debtName(r.debt) }} <span class="cp-debt-meta"><span class="cp-nw">{{ money(r.debt.balanceCents ?? 0) }}</span> <span class="cp-nw">at {{ formatApr(r.debt.aprBp ?? 0) }}</span></span></th>
                <td v-for="(c, i) in r.cells" :key="keyOf(grid.columns[i])" class="cp-num" :data-label="assetName(grid.columns[i])" data-testid="compare-net-cell">
                  <span class="cp-cell">
                    <template v-if="c.kind === 'net'"><span class="cp-cell-val" :class="c.cls">{{ c.text }}</span><span v-if="c.sub" class="cp-cell-sub">{{ c.sub }}</span></template>
                    <template v-else-if="c.kind === 'wait'"><span class="cp-cell-sub">needs a {{ c.names }}</span></template>
                    <template v-else><span class="cp-cell-sub">{{ c.why }}</span></template>
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
          </div>
          <p v-if="leftOut" class="cp-sub" data-testid="compare-net-leftout">Cosigned debts and debts without a rate or balance are left out.</p>
        </section>

        <p class="cp-sub" data-testid="compare-note">{{ NOTE }}</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.cp {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 1px solid rgb(var(--line));
  border-radius: 10px;
}
.cp-h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.cp-h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.cp-note,
.cp-sub,
.cp-wait {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--ink-3));
}
.cp-wait {
  color: rgb(var(--ink-2));
  font-style: italic;
}
.cp-error {
  margin: 0;
  font-size: 14px;
  color: rgb(var(--ink));
}
.cp-line {
  margin: 0;
  font-size: 14px;
  color: rgb(var(--ink));
  overflow-wrap: anywhere;
}
.cp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.cp-field input,
.cp-field select {
  min-height: 44px;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  font-size: 14px;
}
.cp-pick {
  max-width: 28rem;
}
.cp-debts {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 8px 10px;
  border: 1px solid rgb(var(--line));
  border-radius: 8px;
}
.cp-debts legend {
  padding: 0 4px;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.cp-debt {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.cp-check {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-height: 44px;
  font-size: 14px;
  color: rgb(var(--ink));
}
.cp-check input {
  width: 20px;
  height: 20px;
}
.cp-debt-name {
  overflow-wrap: anywhere;
}
.cp-debt-meta {
  font-size: 12px;
  color: rgb(var(--ink-3));
}
.cp-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}
.cp-out,
.cp-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.cp-chart {
  position: relative;
  min-width: 0;
}
.cp-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
.cp-table th,
.cp-table td {
  padding: 6px 8px;
  text-align: start;
  border-bottom: 1px solid rgb(var(--line));
  font-weight: 400;
}
.cp-table thead th {
  font-size: 12px;
  color: rgb(var(--ink-3));
}
.cp-table .cp-num {
  text-align: end;
  font-variant-numeric: tabular-nums;
}
/* Net gain or loss: colour only with a sign and a word beside it (ADR 0014). */
.cp-gain {
  color: rgb(var(--gain));
  white-space: nowrap;
}
.cp-loss {
  color: rgb(var(--loss));
  white-space: nowrap;
}
.cp-parts {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
  max-width: 28rem;
  font-size: 14px;
}
.cp-parts li {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.cp-parts .cp-num {
  font-variant-numeric: tabular-nums;
  text-align: end;
  white-space: nowrap;
}
.cp-parts-net {
  margin-top: 2px;
  padding-top: 4px;
  border-top: 1px solid rgb(var(--line));
  font-weight: 600;
}
.cp-scroll {
  max-width: 100%;
  overflow-x: auto;
}
.cp-net th[scope='row'] {
  overflow-wrap: anywhere;
}
.cp-net .cp-nw {
  white-space: nowrap;
}
@media (min-width: 640px) {
  .cp-net th[scope='row'] {
    min-width: 11rem;
    overflow-wrap: normal;
  }
}
.cp-net td .cp-cell {
  display: inline-block;
}
.cp-net td .cp-cell-val {
  white-space: nowrap;
}
.cp-net td .cp-cell-sub {
  display: block;
  font-size: 12px;
  color: rgb(var(--ink-3));
}
@media (max-width: 639px) {
  .cp-net thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .cp-net,
  .cp-net tbody,
  .cp-net tr,
  .cp-net th,
  .cp-net td {
    display: block;
  }
  .cp-net tr {
    border: 1px solid rgb(var(--line));
    border-radius: 8px;
    margin-bottom: 8px;
    padding: 4px 0;
  }
  .cp-net td {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 0;
  }
  .cp-net td::before {
    content: attr(data-label);
    color: rgb(var(--ink-2));
    text-align: start;
    overflow-wrap: break-word;
  }
  .cp-net td .cp-cell {
    text-align: end;
  }
}
@media (min-width: 1024px) {
  .cp-form {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
