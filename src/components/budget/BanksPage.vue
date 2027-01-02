<script setup lang="ts">
// The Budget section's Banks page (bank-links plan section 6; ADR 0005 and 0007: a code-defined page built from the shared
// pieces only: `.card`, `.btn`, ModalPanel, SegmentedControl, EditableTable). One GET status on mount and after every
// action (lib/budget/banksClient.ts); Plaid Link comes from lib/budget/plaidLink.ts and its script loads only when a link
// is started. Everything the page shows about a bank is a name, a last 4, a type and a balance: no Plaid id, token or
// cursor ever reaches it. Owner-only buttons (Reconnect, Unlink, Share new accounts, the account switches) are shown to
// the owner only; the server enforces the same rule.
//
// States: loading / failed (Retry) / not configured (one calm line) / the page: slot counter, consent card (until this
// person has linked a bank of their own), Link a bank, one card per bank with its accounts table, and the rows the bank removed.
import { computed, onMounted, reactive, ref } from 'vue'
import {
  banksMessage,
  BanksApiError,
  createLinkToken,
  exchangeLink,
  fetchBanksStatus,
  markReconnected,
  refreshAccounts,
  requestSync,
  resolveDropped,
  setBankAccount,
  unlinkItem,
  type LinkResult,
} from '../../lib/budget/banksClient'
import { openLink, readLink, resumeLink, takeOAuthReturn } from '../../lib/budget/plaidLink'
import { formatCents } from '../../lib/budget/money'
import { patchLinkedAsset, type LinkedAssetPatch } from '../../lib/budget/clientEdit'
import { fetchAssets } from '../../lib/budget/clientRead'
import { assetDefaults } from '../../lib/budget/assets'
import { searchWithSection } from '../../lib/budget/sectionLink'
import { BANK_TYPE_FITS, accountOptionLabel } from '../../lib/budget/bankAutomatch'
import type { Account, AccountKind, AccountPurpose, AssetRow, AssetType, BankAccountView, BankDroppedRow, BankItemView, BanksStatus, Person, TaxType } from '../../lib/budget/types'
import ModalPanel from '../ui/ModalPanel.vue'
import SegmentedControl from '../ui/SegmentedControl.vue'
import EditableTable, { type EditableColumn, type RowStatus, type SelectOption } from '../table/EditableTable.vue'

const props = withDefaults(defineProps<{ accounts?: Account[]; people?: Person[] }>(), { accounts: () => [], people: () => [] })
const emit = defineEmits<{ 'account-added': [account: Account] }>()

const status = ref<BanksStatus | null>(null)
const loading = ref(true)
const failed = ref(false)
const agreed = ref(false)
const busy = ref(false)
const notice = ref<{ text: string; tone: 'ok' | 'bad' } | null>(null)
const linkModal = ref(false)
const unlinkTarget = ref<BankItemView | null>(null)
const linkBtn = ref<HTMLElement | null>(null)
/** The Budget account picked for a bank account that is not syncing yet ('__new' = make one). */
const choice = reactive<Record<string, string>>({})
const rowState = reactive<Record<string, { pending?: boolean; error?: string }>>({})
const droppedBusy = reactive<Record<string, boolean>>({})

const NEW_ACCOUNT = '__new'
/** The purpose picked for a row that is not mapped to it yet (ADR 0015). */
const purposeChoice = reactive<Record<string, AccountPurpose>>({})
const PURPOSE_OPTIONS = [{ value: 'personal', label: 'Personal', testid: 'banks-purpose-personal' }, { value: 'business', label: 'Business', testid: 'banks-purpose-business' }]
const LIVE = ['active', 'needs_reconnect', 'pending_disconnect']
const STATUS_WORDS: Record<string, string> = {
  active: 'Connected',
  needs_reconnect: 'Needs reconnect',
  pending_disconnect: 'Disconnecting soon',
  revoked: 'Access revoked',
}
/** Budget account kinds a bank account type may feed (the server's rule, so the picker only offers what it accepts). */
const FITS = BANK_TYPE_FITS

async function load() {
  failed.value = false
  try {
    status.value = await fetchBanksStatus()
  } catch {
    status.value = null
    failed.value = true
  } finally {
    loading.value = false
  }
}

function errText(e: unknown): string {
  if (e instanceof BanksApiError) return e.message
  if (e instanceof Error && e.message === 'link_unavailable') return 'Plaid Link could not load. Check your connection or content blocker, then try again.'
  return 'Something went wrong. Please try again.'
}
const fail = (e: unknown) => {
  notice.value = { text: errText(e), tone: 'bad' }
}

// ── Link ──────────────────────────────────────────────────────────────────────────────────────────────────────
const left = computed(() => status.value?.slots.left ?? 0)
const limit = computed(() => status.value?.slots.limit ?? 10)
const used = computed(() => status.value?.slots.used ?? 0)
const items = computed(() => status.value?.items ?? [])
/** The consent card shows to each person until they have a bank of their own, so each person's consent time is real. */
const noLinksYet = computed(() => !items.value.some((i) => i.mine))
const warn = computed(() => left.value <= 3)
const slotsLine = computed(() => `${used.value} of ${limit.value} bank links used`)
const slotsExtra = computed(() => (left.value === 0 ? `All ${limit.value} are used. More need a paid Plaid plan.` : warn.value ? `Only ${left.value} left.` : ''))
const canLink = computed(() => !!status.value?.linkEnabled && !busy.value && (!noLinksYet.value || agreed.value))

/** A new Link finished: hand the public token to the server, then show the new bank. */
async function onNewLinked(r: LinkResult | null) {
  try {
    if (!r) throw new BanksApiError(400, 'bad_request')
    await exchangeLink(r)
    notice.value = { text: 'Bank linked. Choose which Budget account each bank account feeds below.', tone: 'ok' }
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
    await load()
  }
}
/** An update-mode Link finished (Reconnect, or Share new accounts): in that order, once each, then refresh. */
async function onUpdated(itemId: string, shareAccounts: boolean) {
  try {
    await markReconnected(itemId)
    if (shareAccounts) await refreshAccounts(itemId)
    notice.value = { text: shareAccounts ? 'New accounts added below.' : 'Reconnected.', tone: 'ok' }
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
    await load()
  }
}
const onExit = () => {
  busy.value = false
}

function askLink() {
  if (!canLink.value) return
  linkModal.value = true
}
async function startLink() {
  linkModal.value = false
  if (busy.value) return
  busy.value = true
  notice.value = null
  try {
    const { linkToken } = await createLinkToken()
    await openLink({ token: linkToken, onSuccess: (r) => onNewLinked(r), onExit })
  } catch (e) {
    fail(e)
    busy.value = false
  }
}
async function startUpdate(item: BankItemView, shareAccounts: boolean) {
  if (busy.value) return
  busy.value = true
  notice.value = null
  try {
    const { linkToken } = await createLinkToken(shareAccounts ? { itemId: item.id, accountSelection: true } : { itemId: item.id })
    await openLink({ token: linkToken, itemId: item.id, share: shareAccounts, onSuccess: () => onUpdated(item.id, shareAccounts), onExit })
  } catch (e) {
    fail(e)
    busy.value = false
  }
}

// ── Items ─────────────────────────────────────────────────────────────────────────────────────────────────────
function ago(iso: string | null): string {
  if (!iso) return 'not yet'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return 'not yet'
  const min = Math.max(0, Math.round((Date.now() - t) / 60_000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`
  const h = Math.round(min / 60)
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`
  return `${Math.round(h / 24)} days ago`
}
const isLive = (i: BankItemView) => LIVE.includes(i.status)
const canReconnect = (i: BankItemView) => i.mine && (i.status === 'needs_reconnect' || i.status === 'pending_disconnect')
const bankName = (i: BankItemView) => i.institutionName || 'Bank'

async function syncNow(item: BankItemView) {
  if (busy.value) return
  busy.value = true
  notice.value = null
  try {
    await requestSync(item.id)
    notice.value = { text: 'Queued. It starts within 10 minutes.', tone: 'ok' }
    await load()
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
  }
}
async function unlink() {
  const item = unlinkTarget.value
  if (!item || busy.value) return
  busy.value = true
  try {
    await unlinkItem(item.id)
    unlinkTarget.value = null
    notice.value = { text: `${bankName(item)} unlinked. Rows already in Budget stay.`, tone: 'ok' }
    await load()
  } catch (e) {
    unlinkTarget.value = null
    fail(e)
  } finally {
    busy.value = false
  }
}

// ── Accounts table ────────────────────────────────────────────────────────────────────────────────────────────
const taken = computed(() => new Set(items.value.flatMap((i) => i.accounts).filter((a) => a.sync === 'on' && a.accountId).map((a) => a.accountId as string)))
function accountOptions(row: BankAccountView): SelectOption[] {
  const kinds = FITS[row.type] ?? []
  const own = props.accounts.filter((a) => kinds.includes(a.kind)).map((a) => ({
    value: a.id,
    label: taken.value.has(a.id) && a.id !== row.accountId ? `${accountOptionLabel(a)} (already syncing)` : accountOptionLabel(a),
    disabled: taken.value.has(a.id) && a.id !== row.accountId,
  }))
  return [{ value: '', label: 'Choose an account', disabled: true }, ...own, { value: NEW_ACCOUNT, label: 'New account' }]
}
/** The read-only Budget account cell (not the link's owner, or the link is not live): the account's name, or a dash. */
function readAccount(a: BankAccountView, value: string): string {
  const found = props.accounts.find((x) => x.id === value)
  return found ? accountOptionLabel(found) : a.accountId ? 'Budget account' : '—'
}
const COLUMNS: EditableColumn<BankAccountView>[] = [
  { key: 'name', label: 'Account', editor: null, cardLine: 1, minWidth: 160 },
  { key: 'mask', label: 'Last 4', editor: null, cardLine: 1, value: (r) => (r.mask ? `ending ${r.mask}` : '—'), minWidth: 90 },
  { key: 'type', label: 'Type', editor: null, cardLine: 1, value: (r) => r.subtype ?? r.type, minWidth: 100 },
  { key: 'balance', label: 'Balance', editor: null, cardLine: 1, align: 'end', value: (r) => (r.balanceCents === null ? '—' : formatCents(r.balanceCents)), minWidth: 100 },
  {
    key: 'budgetAccount',
    label: 'Budget account',
    editor: 'select',
    cardLine: 2,
    minWidth: 190,
    value: (r) => choice[r.id] ?? r.accountId ?? '',
    options: (r) => (r.sync === 'on' ? props.accounts.map((a) => ({ value: a.id, label: accountOptionLabel(a) })) : accountOptions(r)),
  },
  { key: 'sync', label: 'Sync', editor: 'select', cardLine: 2, minWidth: 130, value: (r) => (r.sync === 'on' ? 'on' : 'off'), options: [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }] },
]
const fmtDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return Number.isFinite(y) ? new Date(y, m - 1, d).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : iso
}
function rowStatus(item: BankItemView): Record<string, RowStatus> {
  const out: Record<string, RowStatus> = {}
  for (const a of item.accounts) {
    const st = rowState[a.id]
    const s: RowStatus = {}
    if (st?.pending) s.pending = true
    if (st?.error) s.error = st.error
    else if (a.sync === 'unmapped' && a.accountId && !choice[a.id] && item.mine) s.message = 'Matched by last 4.'
    else if (a.sync === 'on' && item.mine) {
      s.message = a.syncFrom
        ? `Bank rows from ${fmtDate(a.syncFrom)} on. Statement rows from that day on will be skipped for this account.`
        : 'Bank rows for every date. Statement rows for this account will be skipped.'
    }
    if (s.pending || s.error || s.message) out[a.id] = s
  }
  return out
}
const defaultKind = (a: BankAccountView): string =>
  a.type === 'credit' ? ((a.subtype ?? '').includes('line') ? 'line_of_credit' : 'card') : a.type === 'loan' ? 'loan' : a.subtype === 'savings' ? 'savings' : 'checking'

const picked = (a: BankAccountView) => choice[a.id] ?? a.accountId ?? ''
/** What the row's Budget account is (or will be once it is synced): the pick here, else the account's own. */
function purposeOf(a: BankAccountView): AccountPurpose {
  const chosen = picked(a)
  if (purposeChoice[a.id]) return purposeChoice[a.id]
  if (chosen === a.accountId && a.purpose) return a.purpose
  return props.accounts.find((x) => x.id === chosen)?.purpose ?? 'personal'
}
/** A debt stays personal (the server's rule), so no control there. */
function isDebtRow(a: BankAccountView): boolean {
  const chosen = picked(a)
  if (chosen === NEW_ACCOUNT) return ['card', 'line_of_credit', 'loan'].includes(defaultKind(a))
  return !!props.accounts.find((x) => x.id === chosen)?.isDebt
}
async function setPurpose(a: BankAccountView, value: string) {
  const p = value as AccountPurpose
  if (rowState[a.id]?.pending || p === purposeOf(a)) return
  // Not yet mapped to the picked account, or only matched by last 4 and not confirmed: the purpose rides with the Sync switch.
  if (picked(a) !== a.accountId || !a.accountId || a.sync === 'unmapped') {
    purposeChoice[a.id] = p
    return
  }
  rowState[a.id] = { pending: true }
  try {
    await setBankAccount(a.id, { purpose: p })
    delete rowState[a.id]
    await load()
  } catch (e) {
    rowState[a.id] = { error: errText(e) }
  }
}
function pick(a: BankAccountView, value: string) {
  choice[a.id] = value
  delete purposeChoice[a.id]
  delete rowState[a.id]
}
async function setSync(a: BankAccountView, value: string) {
  if (rowState[a.id]?.pending) return
  const on = value === 'on'
  if (on === (a.sync === 'on')) return
  const chosen = choice[a.id] ?? a.accountId ?? ''
  if (on && !chosen) {
    rowState[a.id] = { error: 'Choose a Budget account first.' }
    return
  }
  rowState[a.id] = { pending: true }
  try {
    const body = !on
      ? { sync: 'off' as const }
      : chosen === NEW_ACCOUNT
        ? { sync: 'on' as const, newAccount: { name: a.name.trim().slice(0, 40) || 'Bank account', kind: defaultKind(a), personId: null, ...(purposeChoice[a.id] ? { purpose: purposeChoice[a.id] } : {}) } }
        : { sync: 'on' as const, accountId: chosen, ...(purposeChoice[a.id] ? { purpose: purposeChoice[a.id] } : {}) }
    const r = await setBankAccount(a.id, body)
    const made = 'newAccount' in body ? body.newAccount : undefined
    if (r.created && r.accountId && made) {
      const kind = made.kind as AccountKind
      const debt = kind === 'card' || kind === 'line_of_credit' || kind === 'loan'
      emit('account-added', { id: r.accountId, label: made.name, kind, personId: null, last4: a.mask, isDebt: debt, inSpending: kind === 'checking' || kind === 'savings' || kind === 'card', creditLimitCents: null, aprBp: null, purpose: made.purpose ?? 'personal' })
    }
    delete choice[a.id]
    delete purposeChoice[a.id]
    delete rowState[a.id]
    await load()
  } catch (e) {
    rowState[a.id] = { error: errText(e) }
  }
}
function onEdit(item: BankItemView, rowKey: string, field: string, value: string) {
  const a = item.accounts.find((x) => x.id === rowKey)
  if (!a || !item.mine) return
  if (field === 'budgetAccount') pick(a, value)
  else if (field === 'sync') void setSync(a, value)
}

// ── Assets rows (investment accounts, and savings or checking not synced to Spending) ────────────────────────
// Net worth reads a bank account's balance whether or not it feeds Spending. The page shows what Assets will count (balance,
// as-of, type and tax chips) with a link to Assets. The Item's owner can change the classification here (type, tax type,
// person when the account has no Budget account, "Count in net worth"); each choice has "Use default" (sends null).
const ASSET_TYPE_OPTIONS: Array<{ value: AssetType; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'savings', label: 'Savings' },
  { value: 'investment', label: 'Investments' },
  { value: 'retirement', label: 'Retirement' },
]
const TAX_LABEL: Record<TaxType, string> = { taxable: 'Taxable', retirement: 'Retirement' }
const typeLabel = (t: AssetType) => ASSET_TYPE_OPTIONS.find((o) => o.value === t)?.label ?? t
const assetRows = ref<Record<string, AssetRow>>({})
const assetBusy = reactive<Record<string, boolean>>({})
const assetErr = reactive<Record<string, string>>({})
/** What Assets says about each linked account (effective type, tax type, person, counted, stale). Not needed to show the page: a failure leaves the defaults. */
async function loadAssets() {
  try {
    const r = await fetchAssets('all')
    const m: Record<string, AssetRow> = {}
    for (const a of r.assets) if (a.ref.kind === 'bank') m[a.ref.id] = a
    assetRows.value = m
  } catch {
    // keep what was there
  }
}
const defaultsOf = (a: BankAccountView) => assetDefaults(a.type, a.subtype, null)
/** Investment accounts are never synced to Spending, so they live here only; savings and checking join once they are not syncing. */
const isInvestmentRow = (a: BankAccountView) => a.type === 'investment' && defaultsOf(a) !== null
const isAssetRow = (a: BankAccountView) => defaultsOf(a) !== null && (a.type === 'investment' || a.sync !== 'on')
const tableRows = (item: BankItemView) => item.accounts.filter((a) => !isInvestmentRow(a))
const assetAccounts = (item: BankItemView) => item.accounts.filter(isAssetRow)
const effective = (a: BankAccountView) => {
  const d = defaultsOf(a)!
  const r = assetRows.value[a.id]
  return { type: r?.assetType ?? d.assetType, tax: r?.taxType ?? d.taxType, counted: r?.counted ?? true, person: r?.personId ?? null }
}
function assetStale(item: BankItemView, a: BankAccountView): boolean {
  const r = assetRows.value[a.id]
  if (r) return r.stale
  if (item.status === 'needs_reconnect') return true
  const t = a.balanceAsOf ? new Date(a.balanceAsOf).getTime() : NaN
  return Number.isNaN(t) || Date.now() - t > 3 * 86_400_000
}
const asOfText = (a: BankAccountView) => (a.balanceAsOf ? fmtDate(a.balanceAsOf.slice(0, 10)) : 'not yet')
/** The Assets page link, built as the section's other deep links are (sectionLink.ts keeps every other param). */
const assetsHref = () => `${globalThis.location?.pathname ?? '/'}${searchWithSection(globalThis.location?.search ?? '', true, 'assets')}`
function assetErrText(e: unknown): string {
  const code = (e as { code?: string | null })?.code
  const status = (e as { status?: number })?.status
  if (code === 'not_owner' || status === 403) return banksMessage('not_owner')
  if (status === 404) return banksMessage('not_found')
  if (status === 400) return 'That choice could not be saved for this account. Check it and try again.'
  return 'Something went wrong. Please try again.'
}
async function setAsset(a: BankAccountView, patch: LinkedAssetPatch) {
  if (assetBusy[a.id]) return
  assetBusy[a.id] = true
  delete assetErr[a.id]
  try {
    await patchLinkedAsset(a.id, patch)
    await Promise.all([load(), loadAssets()])
  } catch (e) {
    assetErr[a.id] = assetErrText(e)
  } finally {
    delete assetBusy[a.id]
  }
}
const typeValue = (a: BankAccountView) => (effective(a).type === defaultsOf(a)!.assetType ? '' : effective(a).type)
const taxValue = (a: BankAccountView) => (effective(a).tax === defaultsOf(a)!.taxType ? '' : effective(a).tax)
const countedValue = (a: BankAccountView) => (effective(a).counted ? '' : 'no')
const onType = (a: BankAccountView, v: string) => setAsset(a, { assetType: v === '' ? null : (v as AssetType) })
const onTax = (a: BankAccountView, v: string) => setAsset(a, { taxType: v === '' ? null : (v as TaxType) })
const onPerson = (a: BankAccountView, v: string) => setAsset(a, { personId: v === '' ? null : v })
const onCounted = (a: BankAccountView, v: string) => setAsset(a, { counted: v === '' ? null : v === 'yes' })

// ── Rows the bank removed ─────────────────────────────────────────────────────────────────────────────────────
const DROPPED_COLUMNS: EditableColumn<BankDroppedRow>[] = [
  { key: 'postedDate', label: 'Date', editor: null, cardLine: 1, value: (r) => fmtDate(r.postedDate), minWidth: 110 },
  { key: 'accountId', label: 'Account', editor: null, cardLine: 1, value: (r) => props.accounts.find((a) => a.id === r.accountId)?.label ?? '—', minWidth: 140 },
  { key: 'description', label: 'Description', editor: null, cardLine: 1, minWidth: 200 },
  { key: 'amountCents', label: 'Amount', editor: null, cardLine: 1, align: 'end', value: (r) => formatCents(r.amountCents), minWidth: 100 },
  { key: 'actions', label: 'Choose', editor: null, cardLine: 2, minWidth: 170 },
]
async function settle(r: BankDroppedRow, action: 'delete' | 'keep') {
  if (droppedBusy[r.txnId]) return
  droppedBusy[r.txnId] = true
  notice.value = null
  try {
    await resolveDropped(r.txnId, action)
    await load()
  } catch (e) {
    fail(e)
  } finally {
    delete droppedBusy[r.txnId]
  }
}

onMounted(async () => {
  const href = takeOAuthReturn()
  await load()
  void loadAssets()
  // A bank's OAuth page sent the browser back: reopen Link with the token saved before it left.
  if (href && readLink() && status.value?.linkEnabled !== undefined) {
    // What the person started (Reconnect, Share new accounts, or a new link) was saved with the token: finish the same way.
    const saved = readLink()
    const itemId = saved?.itemId
    const share = !!saved?.share
    busy.value = true
    try {
      const r = await resumeLink(href, {
        onSuccess: (res) => (itemId ? onUpdated(itemId, share) : onNewLinked(res)),
        onExit,
      })
      if (!r) busy.value = false
    } catch (e) {
      fail(e)
      busy.value = false
    }
  }
})
</script>

<template>
  <div class="banks-page" data-testid="banks-page">
    <h2 class="bp-h2">Banks</h2>
    <p v-if="notice" class="bp-notice" :class="`bp-${notice.tone}`" role="status" data-testid="banks-notice">{{ notice.text }}</p>

    <p v-if="loading && !status" class="bp-muted" data-testid="banks-loading">Loading…</p>
    <div v-else-if="failed" class="bp-row" data-testid="banks-failed">
      <span class="bp-muted">Banks could not be loaded.</span>
      <button type="button" class="btn bp-btn" data-testid="banks-retry" @click="load">Retry</button>
    </div>
    <p v-else-if="status && !status.configured" class="bp-muted" data-testid="banks-not-configured">Bank links are not set up here.</p>

    <template v-else-if="status">
      <section class="card bp-card" :class="{ 'bp-warn': warn }" data-testid="banks-slots">
        <p class="bp-lead" data-testid="banks-slots-count">{{ slotsLine }}</p>
        <p v-if="slotsExtra" class="bp-warn-text" data-testid="banks-slots-extra">{{ slotsExtra }}</p>
        <p class="bp-muted">Plaid's free plan allows 10 bank links for life. Unlinking a bank does not give its link back.</p>
      </section>

      <section v-if="noLinksYet" class="card bp-card" data-testid="banks-consent">
        <p class="bp-lead">Link a bank so transactions arrive without statement files.</p>
        <p>
          Budget reads, through Plaid, up to 2 years of transactions, each account's balances, and for cards and loans the payment details
          (rate, minimum, due date). Bank usernames and passwords go to Plaid, never to this site.
        </p>
        <p>It is kept in this site's private database, and only the two people allowed into Budget can see it.</p>
        <p>The person who links a bank can unlink it here at any time. Rows already in Budget stay.</p>
        <p><a href="/privacy" target="_blank" rel="noopener">Privacy policy</a></p>
        <label class="bp-agree"><input v-model="agreed" type="checkbox" data-testid="banks-agree" /> I agree</label>
      </section>

      <div class="bp-row">
        <button ref="linkBtn" type="button" class="btn btn-primary bp-btn" :disabled="!canLink" data-testid="banks-link" @click="askLink">
          {{ busy ? 'Working…' : 'Link a bank' }}
        </button>
      </div>

      <section v-for="item in items" :key="item.id" class="card bp-card" :data-item-id="item.id" data-testid="banks-item">
        <p class="bp-lead">
          <span class="bp-dot" :class="{ off: item.status !== 'active' }" aria-hidden="true"></span>{{ bankName(item) }}
          <span class="bp-status" data-testid="banks-item-status">{{ STATUS_WORDS[item.status] ?? item.status }}</span>
        </p>
        <p class="bp-muted" data-testid="banks-item-synced">Last good sync {{ ago(item.lastOkAt) }}.<template v-if="item.syncRequested && item.status !== 'needs_reconnect'"> A sync is queued.</template></p>
        <p v-if="item.status === 'needs_reconnect'" class="bp-warn-text" data-testid="banks-item-error">{{ item.mine ? 'The bank login has to be redone. Use Reconnect; nothing syncs until you do.' : 'The person who linked this bank has to reconnect it. Nothing syncs until they do.' }}</p>
        <p v-else-if="item.lastError" class="bp-warn-text" data-testid="banks-item-error">{{ banksMessage(item.lastError) }}</p>
        <p v-if="!item.mine" class="bp-muted" data-testid="banks-other-owner">Linked by the other person.</p>
        <p v-if="item.mine && item.newAccounts" class="bp-muted" data-testid="banks-new-accounts-line">This bank has accounts you have not shared yet.</p>
        <div class="bp-row">
          <button type="button" class="btn bp-btn" :disabled="busy || item.status !== 'active'" data-testid="banks-sync-now" @click="syncNow(item)">Sync now</button>
          <button v-if="canReconnect(item)" type="button" class="btn btn-primary bp-btn" :disabled="busy" data-testid="banks-reconnect" @click="startUpdate(item, false)">Reconnect</button>
          <button v-if="item.mine && item.newAccounts && isLive(item)" type="button" class="btn bp-btn" :disabled="busy" data-testid="banks-new-accounts" @click="startUpdate(item, true)">Share new accounts</button>
          <button v-if="item.mine" type="button" class="btn btn-ghost bp-btn" :disabled="busy" data-testid="banks-unlink" @click="unlinkTarget = item">Unlink</button>
        </div>
        <EditableTable
          v-if="tableRows(item).length"
          :columns="COLUMNS"
          :rows="tableRows(item)"
          row-key="id"
          :editable="item.mine && isLive(item)"
          :row-status="rowStatus(item)"
          :row-label="(r: BankAccountView) => `${r.name}${r.mask ? ' ending ' + r.mask : ''}`"
          card-labels
          :label="`${bankName(item)} accounts`"
          @edit="(k: string, f: string, v: string) => onEdit(item, k, f, v)"
        >
          <template #editor-budgetAccount="{ row, disabled, label, cardLayout }">
            <div class="bp-account" :class="{ 'bp-account-card': cardLayout }">
            <span v-if="row.sync === 'on'" class="bp-static">{{ accounts.find((a) => a.id === row.accountId)?.label ?? 'Budget account' }}</span>
            <select
              v-else
              class="bp-select"
              :class="{ 'bp-select-card': cardLayout }"
              :value="choice[row.id] ?? row.accountId ?? ''"
              :disabled="disabled"
              :aria-label="label"
              data-testid="banks-account-select"
              @change="pick(row, ($event.target as HTMLSelectElement).value)"
            >
              <option v-for="o in accountOptions(row)" :key="o.value" :value="o.value" :disabled="o.disabled">{{ o.label }}</option>
            </select>
            <template v-if="picked(row) && !isDebtRow(row)">
              <SegmentedControl
                :model-value="purposeOf(row)"
                :options="PURPOSE_OPTIONS"
                :label="`Purpose of ${row.name}`"
                :size="cardLayout ? 'default' : 'compact'"
                data-testid="banks-purpose"
                @update:model-value="(v: string) => setPurpose(row, v)"
              />
              <span v-if="purposeOf(row) === 'business'" class="bp-muted" data-testid="banks-purpose-help">Business accounts are left out of household spending.</span>
            </template>
            </div>
          </template>
          <template #cell-budgetAccount="{ row, value }">
            <div class="bp-account">
              <span class="bp-static">{{ readAccount(row, value) }}</span>
              <span v-if="row.purpose === 'business'" class="bp-muted" data-testid="banks-purpose-text">Business</span>
            </div>
          </template>
          <template #editor-sync="{ row, disabled, cardLayout }">
            <SegmentedControl
              :model-value="row.sync === 'on' ? 'on' : 'off'"
              :options="[{ value: 'on', label: 'On', testid: 'banks-sync-on' }, { value: 'off', label: 'Off', testid: 'banks-sync-off' }]"
              :label="`Sync ${row.name}`"
              :size="cardLayout ? 'default' : 'compact'"
              :class="{ 'bp-disabled': disabled }"
              @update:model-value="(v: string) => !disabled && setSync(row, v)"
            />
          </template>
        </EditableTable>
        <div v-if="assetAccounts(item).length" class="bp-assets" data-testid="banks-assets">
          <p class="bp-lead">In Assets</p>
          <div v-for="a in assetAccounts(item)" :key="a.id" class="bp-asset" data-testid="banks-asset-row" :data-account-id="a.id">
            <p class="bp-asset-main">
              <span class="bp-asset-name">{{ a.name }}{{ a.mask ? ` ending ${a.mask}` : '' }}</span>
              <span class="bp-asset-bal" data-testid="banks-asset-balance">{{ a.balanceCents === null ? '—' : formatCents(a.balanceCents) }}</span>
            </p>
            <p class="bp-muted" data-testid="banks-asset-asof">
              As of {{ asOfText(a) }}<template v-if="assetStale(item, a)"> · more than 3 days old</template>
            </p>
            <p class="bp-chips">
              <span class="bp-chip" data-testid="banks-asset-type">In Assets as {{ typeLabel(effective(a).type) }}</span>
              <span class="bp-chip" data-testid="banks-asset-tax">{{ TAX_LABEL[effective(a).tax] }}</span>
              <span v-if="!effective(a).counted" class="bp-chip" data-testid="banks-asset-uncounted">Not counted</span>
              <a class="bp-link" :href="assetsHref()" data-testid="banks-see-assets">See in Assets</a>
            </p>
            <div v-if="item.mine" class="bp-controls" data-testid="banks-asset-controls">
              <label class="bp-field">Type
                <select class="bp-select" :value="typeValue(a)" :disabled="assetBusy[a.id]" data-testid="banks-asset-type-select" @change="onType(a, ($event.target as HTMLSelectElement).value)">
                  <option value="">Use default ({{ typeLabel(defaultsOf(a)!.assetType) }})</option>
                  <option v-for="o in ASSET_TYPE_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
                </select>
              </label>
              <label class="bp-field">Tax type
                <select class="bp-select" :value="taxValue(a)" :disabled="assetBusy[a.id]" data-testid="banks-asset-tax-select" @change="onTax(a, ($event.target as HTMLSelectElement).value)">
                  <option value="">Use default ({{ TAX_LABEL[defaultsOf(a)!.taxType] }})</option>
                  <option value="taxable">Taxable</option>
                  <option value="retirement">Retirement</option>
                </select>
              </label>
              <label v-if="!a.accountId" class="bp-field">Person
                <select class="bp-select" :value="effective(a).person ?? ''" :disabled="assetBusy[a.id]" data-testid="banks-asset-person-select" @change="onPerson(a, ($event.target as HTMLSelectElement).value)">
                  <option value="">Use default (Shared)</option>
                  <option v-for="p in people" :key="p.id" :value="p.id">{{ p.label }}</option>
                </select>
              </label>
              <label class="bp-field">Count in net worth
                <select class="bp-select" :value="countedValue(a)" :disabled="assetBusy[a.id]" data-testid="banks-asset-counted-select" @change="onCounted(a, ($event.target as HTMLSelectElement).value)">
                  <option value="">Use default (Counted)</option>
                  <option value="yes">Counted</option>
                  <option value="no">Not counted</option>
                </select>
              </label>
            </div>
            <p v-if="assetErr[a.id]" class="bp-warn-text" role="alert" data-testid="banks-asset-error">{{ assetErr[a.id] }}</p>
          </div>
        </div>
      </section>

      <section v-if="status.dropped.length" class="card bp-card" data-testid="banks-dropped">
        <p class="bp-lead">Removed by the bank</p>
        <p class="bp-muted">The bank removed these rows, which you had edited.</p>
        <EditableTable :columns="DROPPED_COLUMNS" :rows="status.dropped" row-key="txnId" card-labels label="Rows removed by the bank">
          <template #cell-actions="{ row, cardLayout }">
            <span class="bp-actions" :class="{ 'bp-actions-card': cardLayout }">
              <button type="button" class="btn bp-btn" :disabled="droppedBusy[row.txnId]" data-testid="banks-dropped-delete" @click="settle(row, 'delete')">Delete</button>
              <button type="button" class="btn bp-btn" :disabled="droppedBusy[row.txnId]" data-testid="banks-dropped-keep" @click="settle(row, 'keep')">Keep</button>
            </span>
          </template>
        </EditableTable>
      </section>
    </template>

    <ModalPanel :open="linkModal" :title="`Use 1 of your ${left} remaining bank links?`" title-id="bp-link-title" described-by="bp-link-desc" :return-to="linkBtn" @close="linkModal = false">
      <p id="bp-link-desc" class="bp-muted" data-testid="banks-link-modal-text">
        Linking the same bank login twice uses another one. If a linked bank stopped working, use Reconnect on it instead.
      </p>
      <template #actions>
        <button type="button" class="btn bp-btn" @click="linkModal = false">Cancel</button>
        <button type="button" class="btn btn-primary bp-btn" data-testid="banks-link-confirm" @click="startLink">Link a bank</button>
      </template>
    </ModalPanel>

    <ModalPanel :open="!!unlinkTarget" :title="`Unlink ${unlinkTarget ? bankName(unlinkTarget) : ''}?`" title-id="bp-unlink-title" described-by="bp-unlink-desc" @close="unlinkTarget = null">
      <p id="bp-unlink-desc" class="bp-muted" data-testid="banks-unlink-text">Rows already in Budget stay. This does not give back the bank link.</p>
      <template #actions>
        <button type="button" class="btn bp-btn" @click="unlinkTarget = null">Cancel</button>
        <button type="button" class="btn btn-primary bp-btn" :disabled="busy" data-testid="banks-unlink-confirm" @click="unlink">Unlink</button>
      </template>
    </ModalPanel>
  </div>
</template>

<style scoped>
.banks-page {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.bp-h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.bp-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  font-size: 13px;
  min-width: 0;
}
.bp-card p {
  margin: 0;
}
.bp-warn {
  border-color: rgb(var(--amber));
}
.bp-warn-text {
  color: rgb(var(--amber-hover));
  font-weight: 500;
}
.bp-lead {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bp-status {
  margin-left: 8px;
  font-weight: 500;
  color: rgb(var(--ink-2));
}
.bp-muted {
  margin: 0;
  color: rgb(var(--ink-2));
  font-size: 13px;
}
.bp-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.bp-btn {
  min-height: 36px;
}
@media (max-width: 599px) {
  .bp-btn {
    min-height: 44px;
  }
}
.bp-agree {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
}
.bp-agree input {
  flex: 0 0 auto;
  width: 24px;
  height: 24px;
  margin: 6px;
  accent-color: rgb(var(--amber));
}
.bp-notice {
  margin: 0;
  padding: 8px 10px;
  border-radius: 9px;
  font-size: 13px;
  border: 1px solid rgb(var(--line-2));
}
.bp-bad {
  border-color: rgb(var(--amber));
}
.bp-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 6px;
  background: rgb(var(--amber));
}
.bp-dot.off {
  background: rgb(var(--ink-2));
}
.bp-select {
  min-height: 36px;
  max-width: 100%;
  font: inherit;
}
.bp-select-card {
  min-height: 44px;
  width: 100%;
  box-sizing: border-box;
  font-size: 15px;
}
.bp-static {
  overflow-wrap: anywhere;
}
.bp-account {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
}
/* In a card, the next field's label would otherwise sit flush under this one: the card grid's row gap. */
.bp-account-card {
  padding-bottom: 6px;
}
.bp-account > .bp-select-card {
  align-self: stretch;
}
.bp-assets {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 6px;
}
.bp-asset {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid rgb(var(--line-2));
}
.bp-asset-main {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.bp-asset-name {
  overflow-wrap: anywhere;
}
.bp-asset-bal {
  font-weight: 600;
  white-space: nowrap;
}
.bp-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.bp-chip {
  padding: 2px 8px;
  border: 1px solid rgb(var(--line-2));
  border-radius: 999px;
  font-size: 12px;
}
.bp-link {
  min-height: 36px;
  display: inline-flex;
  align-items: center;
}
.bp-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.bp-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: rgb(var(--ink-2));
  min-width: 0;
}
@media (max-width: 599px) {
  .bp-link {
    min-height: 44px;
  }
  .bp-field {
    width: 100%;
  }
  .bp-field .bp-select {
    min-height: 44px;
    width: 100%;
    font-size: 15px;
  }
}
.bp-disabled {
  opacity: 0.6;
  pointer-events: none;
}
.bp-actions {
  display: inline-flex;
  gap: 8px;
}
.bp-actions-card {
  width: 100%;
}
.bp-actions-card .btn {
  flex: 1 1 0;
}
</style>
