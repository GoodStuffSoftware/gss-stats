// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetRow, AssetsResponse, TaxProfile } from '../../lib/budget/types'
import ComparePanel from './ComparePanel.vue'

type DebtRow = AssetsResponse['debts'][number]
const asset = (o: Partial<AssetRow> & { id: string }): AssetRow => ({
  ref: { kind: 'bank', id: o.id }, label: o.id, mask: null, assetType: 'investment', taxType: 'taxable', propertyKind: null, personId: 'p1',
  balanceCents: 0, asOf: '2026-12-01', stale: false, counted: true, canEdit: false, overridden: false, canWithdraw: true, withdrawSet: null, withdrawAutoWhy: null, rateBp: null, apyBp: null, business: false, ...o,
})
const debt = (o: Partial<DebtRow> & { accountId: string }): DebtRow => ({
  label: o.accountId, kind: 'card', last4: null, personId: 'p1', balanceCents: 0, asOf: '2026-12-01', source: 'statement',
  aprBp: null, creditLimitCents: null, aprSource: null, debtType: o.kind === 'loan' ? 'loan' : o.kind === 'external_debt' ? 'other' : 'card', debtTypeFrom: 'account', ...o,
})
const ASSETS = [
  asset({ id: 'brk', label: 'Brokerage A', balanceCents: 1_000_000 }),
  asset({ id: 'ira', label: 'Old IRA', assetType: 'retirement', taxType: 'retirement', balanceCents: 500_000 }),
  asset({ id: 'zero', label: 'Empty account', balanceCents: 0 }),
]
// Card A: $1,000 at 12%; Car loan has no rate.
const DEBTS = [
  debt({ accountId: 'd1', label: 'Card A', balanceCents: 100_000, aprBp: 1200, aprSource: 'statement' }),
  debt({ accountId: 'd2', label: 'Car loan', kind: 'loan', balanceCents: 200_000, aprBp: null }),
]
const mounted: VueWrapper[] = []
function mountPanel(o: { assetKey?: string | null; debts?: DebtRow[]; assets?: AssetRow[]; taxProfiles?: TaxProfile[]; now?: Date } = {}) {
  const w = mount(ComparePanel, {
    props: { assets: o.assets ?? ASSETS, debts: o.debts ?? DEBTS, assetKey: o.assetKey === undefined ? 'bank:brk' : o.assetKey, dark: false, taxProfiles: o.taxProfiles ?? [], now: o.now ?? new Date(2026, 11, 2) },
    attachTo: document.body, global: { stubs: { BalanceChart: true } },
  })
  mounted.push(w)
  return w
}
const type = async (w: VueWrapper, id: string, v: string) => { await w.get(`[data-testid=${id}]`).setValue(v) }
async function fill(w: VueWrapper, v: Record<string, string>) { for (const [k, x] of Object.entries(v)) await type(w, k, x) }
const FULL = { 'compare-penalty': '10', 'compare-federal': '20', 'compare-state': '5', 'compare-return': '10', 'compare-taxlater': '20', 'compare-withdraw': '2,000', 'compare-pay-d1': '100' }

beforeEach(() => { document.body.innerHTML = '' })
afterEach(() => { mounted.splice(0).forEach((w) => w.unmount()); vi.unstubAllGlobals() })

describe('ComparePanel', () => {
  it('picks an asset from its own picker, listing only assets with a balance, and emits the choice', async () => {
    const w = mountPanel({ assetKey: null })
    expect(w.find('[data-testid=compare-hint]').exists()).toBe(true)
    const opts = w.findAll('[data-testid=compare-asset] option').map((o) => o.text())
    expect(opts).toEqual(['Pick an asset', 'Brokerage A ($10,000.00)', 'Old IRA ($5,000.00)'])
    await w.get('[data-testid=compare-asset]').setValue('bank:ira')
    expect(w.emitted('update:assetKey')![0]).toEqual(['bank:ira'])
  })

  it('a debt with no rate cannot be ticked and says "Rate not known"', async () => {
    const w = mountPanel()
    const noRate = w.get('[data-testid=compare-tick-d2]')
    expect((noRate.element as HTMLInputElement).disabled).toBe(true)
    expect(w.get('[data-testid=compare-norate-d2]').text()).toBe('Rate not known')
    await noRate.trigger('change')
    expect(w.find('[data-testid=compare-pay-d2]').exists()).toBe(false)
    expect((w.get('[data-testid=compare-tick-d1]').element as HTMLInputElement).disabled).toBe(false)
  })

  it('starts with no debt ticked and the penalty, federal and state at 0 for a taxable asset (today’s balance is the cost basis); the amount waits with its own words', async () => {
    const w = mountPanel()
    expect((w.get('[data-testid=compare-tick-d1]').element as HTMLInputElement).checked).toBe(false)
    expect((w.get('[data-testid=compare-penalty]').element as HTMLInputElement).value).toBe('0')
    for (const id of ['compare-federal', 'compare-state']) expect((w.get(`[data-testid=${id}]`).element as HTMLInputElement).value).toBe('0')
    expect(w.get('[data-testid=compare-tick-hint]').text()).toContain('Tick a debt')
    expect(w.get('[data-testid=compare-s2-wait]').text()).toBe('Type your amount to withdraw to see this')
    expect((w.get('[data-testid=compare-return]').element as HTMLInputElement).value).toBe('10.02') // the long-run market figure on an investment account
    expect(w.get('[data-testid=compare-s3-wait]').text()).toBe('Type your amount to withdraw to see this')
  })

  it('tax later starts at the 15% gains rate for a taxable investment and empty for a retirement asset with no rates yet', async () => {
    const w = mountPanel()
    expect((w.get('[data-testid=compare-taxlater]').element as HTMLInputElement).value).toBe('15')
    await w.setProps({ assetKey: 'bank:ira' })
    expect((w.get('[data-testid=compare-taxlater]').element as HTMLInputElement).value).toBe('')
  })

  it('the penalty defaults to 10 only for a retirement tax type, with its source, and re-defaults on every new pick (a typed value does not carry over)', async () => {
    const w = mountPanel()
    const pen = () => (w.get('[data-testid=compare-penalty]').element as HTMLInputElement).value
    expect(pen()).toBe('0')
    expect(w.find('[data-testid=compare-penalty-note]').exists()).toBe(false)
    await w.setProps({ assetKey: 'bank:ira' })
    expect(pen()).toBe('10')
    expect(w.get('[data-testid=compare-penalty-note]').text()).toContain('Penalty exceptions exist')
    expect(w.get('[data-testid=compare-penalty-source]').text()).toBe('retirement account: 10% early-withdrawal penalty')
    await w.setProps({ assetKey: 'bank:brk' })
    expect(pen()).toBe('0')
    expect(w.get('[data-testid=compare-penalty-source]').text()).toBe('no penalty on a taxable account')
    await type(w, 'compare-penalty', '7')
    expect(w.find('[data-testid=compare-penalty-source]').exists()).toBe(false)
    // Changed with the autofill: a typed penalty used to survive a new pick; now a pick resets it.
    await w.setProps({ assetKey: 'bank:ira' })
    expect(pen()).toBe('10')
    expect(w.get('[data-testid=compare-penalty-source]').text()).toBe('retirement account: 10% early-withdrawal penalty')
  })

  it('ticking a debt prefills its payment from the data the server picked, editable, with its source note; no source leaves it empty', async () => {
    const debts = [
      debt({ accountId: 'd1', label: 'Card A', balanceCents: 100_000, aprBp: 1200, minPaymentCents: 3500, minPaymentSource: 'bank_min' }),
      debt({ accountId: 'd3', label: 'Loan B', kind: 'loan', balanceCents: 300_000, aprBp: 650, minPaymentCents: 25_000, minPaymentSource: 'terms' }),
      debt({ accountId: 'd4', label: 'Card C', balanceCents: 50_000, aprBp: 2000 }),
      debt({ accountId: 'd5', label: 'Card D', balanceCents: 50_000, aprBp: 2000, minPaymentCents: 18_000, minPaymentSource: 'payments' }),
      debt({ accountId: 'd6', label: 'Card E', balanceCents: 50_000, aprBp: 2000, minPaymentCents: 6500, minPaymentSource: 'statement' }),
      debt({ accountId: 'd7', label: 'Card F', balanceCents: 50_000, aprBp: 2000, minPaymentCents: 4200, minPaymentSource: 'bank_last' }),
      debt({ accountId: 'd8', label: 'Loan G', kind: 'loan', balanceCents: 50_000, aprBp: 2000, minPaymentCents: 16_000, minPaymentSource: 'bank_monthly' }),
    ]
    const w = mountPanel({ debts })
    const val = (id: string) => (w.get(`[data-testid=compare-pay-${id}]`).element as HTMLInputElement).value
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await w.get('[data-testid=compare-tick-d3]').setValue(true)
    await w.get('[data-testid=compare-tick-d4]').setValue(true)
    for (const id of ['d5', 'd6', 'd7', 'd8']) await w.get(`[data-testid=compare-tick-${id}]`).setValue(true)
    expect(val('d1')).toBe('35.00')
    expect(w.get('[data-testid=compare-pay-source-d1]').text()).toBe('minimum payment from the bank')
    expect(val('d5')).toBe('180.00')
    expect(w.get('[data-testid=compare-pay-source-d5]').text()).toBe('from your last 3 months of payments')
    expect(w.get('[data-testid=compare-pay-source-d6]').text()).toBe('minimum due on your last statement')
    expect(w.get('[data-testid=compare-pay-source-d7]').text()).toBe('your last payment, from the bank')
    expect(w.get('[data-testid=compare-pay-source-d8]').text()).toBe('monthly payment from the bank')
    expect(val('d3')).toBe('250.00')
    expect(w.get('[data-testid=compare-pay-source-d3]').text()).toBe('from loan terms')
    expect(val('d4')).toBe('')
    expect(w.find('[data-testid=compare-pay-source-d4]').exists()).toBe(false)
    expect(w.find('[data-testid=compare-pay-empty-d1]').exists()).toBe(false)
    expect(w.get('[data-testid=compare-pay-empty-d4]').text()).toContain('the balance stays the same')
    await type(w, 'compare-pay-d1', '80')
    expect(w.find('[data-testid=compare-pay-source-d1]').exists()).toBe(false)
    await type(w, 'compare-pay-d1', '')
    expect(w.get('[data-testid=compare-pay-empty-d1]').text()).toContain('the balance stays the same')
  })

  it('shows the four sentences with hand-worked figures, all marked about', async () => {
    const w = mountPanel()
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, FULL)
    // Same numbers as whatIf.test.ts: $1,000 at 12%, $100 a month, 1 year is not used here: Y = 5.
    // Sentence 1: the card is gone in month 11, so the 5-year interest is the same $58.98.
    expect(w.get('[data-testid=compare-interest-line]').text().replace(/\s+/g, ' ')).toBe('Over the next 5 years, Card A costs about $58.98 in interest. Its balance reaches $0 in month 11.')
    // 2: $2,000 -> $400 + $100 + $200 = $700; $1,300 in hand.
    expect(w.get('[data-testid=compare-s2-text]').text()).toBe('Withdrawing $2,000.00: about $400.00 federal tax, about $100.00 state tax, about $200.00 penalty; about $1,300.00 in hand.')
    // 3: 2000 x 1.1^5 = 3221.02; a taxable investment is taxed on the growth only: 2000 + 1221.02 x 0.8 = 2976.82.
    expect(w.get('[data-testid=compare-s3-text]').text()).toBe('Left in Brokerage A, $2,000.00 would grow to about $3,221.02 in 5 years at 10% (about $2,976.82 after 20% tax later on the growth).')
    // 4: $1,300 in hand but only the $1,000 debt takes any: $1,000 goes to it, $300 stays in hand; the plan's S4 reads from and to: $58.98 to $0.00.
    expect(w.get('[data-testid=compare-s4-text]').text().replace(/\s+/g, ' ')).toBe('Putting about $1,000.00 toward the ticked debts (about $300.00 of the cash in hand stays in hand) brings them to $0 now. Their interest over 5 years goes from about $58.98 to $0.00, about $58.98 less.')
    expect(w.find('[data-testid=compare-chart]').exists()).toBe(true)
    expect(w.findAll('[data-testid=compare-table-row]').map((r) => r.get('th').text())).toEqual(['1', '5'])
    expect(w.get('[data-testid=compare-crossing]').text()).toContain('do not cross')
    expect(w.get('[data-testid=compare-breakeven]').text()).toContain('No yearly return')
  })

  it('an empty payment is labelled "the balance stays the same"', async () => {
    const w = mountPanel()
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    expect(w.get('[data-testid=compare-pay-empty-d1]').text()).toContain('the balance stays the same')
    await type(w, 'compare-pay-d1', '100')
    expect(w.find('[data-testid=compare-pay-empty-d1]').exists()).toBe(false)
    await type(w, 'compare-pay-d1', '')
    // $1,000 at 1% a month, interest only: 12 x $10.00 a year, 5 years = $600.00.
    expect(w.get('[data-testid=compare-interest-line]').text()).toContain('costs about $600.00 in interest')
  })

  it('years 1 and 30', async () => {
    const w = mountPanel()
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, FULL)
    await type(w, 'compare-years', '1')
    expect(w.get('[data-testid=compare-s1]').text()).toContain('Over the next 1 year,')
    expect(w.findAll('[data-testid=compare-table-row]')).toHaveLength(1)
    await type(w, 'compare-years', '30')
    expect(w.findAll('[data-testid=compare-table-row]').map((r) => r.get('th').text())).toEqual(['1', '5', '10', '30'])
    await type(w, 'compare-years', '31')
    expect(w.get('[data-testid=compare-error]').text()).toContain('1 to 30')
    expect(w.find('[data-testid=compare-s1]').exists()).toBe(false)
  })

  it('an amount of 0 shows a prompt, not a crossing or a break-even', async () => {
    const w = mountPanel()
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, { ...FULL, 'compare-withdraw': '0' })
    expect(w.get('[data-testid=compare-zero]').text()).toContain('above $0')
    expect(w.find('[data-testid=compare-crossing]').exists()).toBe(false)
    expect(w.find('[data-testid=compare-breakeven]').exists()).toBe(false)
    // the prompt is the first thing in the output, above any rate-wait line
    expect(w.get('[data-testid=compare-output]').element.firstElementChild?.getAttribute('data-testid')).toBe('compare-zero')
  })

  it('the amount defaults to what covers the ticked debts after tax and penalty', async () => {
    const w = mountPanel()
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, { 'compare-penalty': '10', 'compare-federal': '20', 'compare-state': '5', 'compare-return': '0', 'compare-taxlater': '0' })
    // the smallest W that leaves $1,000 in hand at 20 / 5 / 10: $1,538.46.
    expect((w.get('[data-testid=compare-withdraw]').element as HTMLInputElement).value).toBe('1,538.46')
    expect(w.get('[data-testid=compare-withdraw-default]').text()).toBe('covers the ticked debts after tax and penalty, up to the balance')
    expect(w.get('[data-testid=compare-s2-text]').text()).toContain('Withdrawing $1,538.46')
  })

  it('the auto amount follows ticks while untouched, stays once typed, and returns to auto on a new asset', async () => {
    const w = mountPanel({ debts: [...DEBTS, debt({ accountId: 'd9', label: 'Card Z', balanceCents: 50_000, aprBp: 1500 })] })
    const box = () => (w.get('[data-testid=compare-withdraw]').element as HTMLInputElement).value
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, { 'compare-penalty': '10', 'compare-federal': '20', 'compare-state': '5' })
    expect(box()).toBe('1,538.46')
    await w.get('[data-testid=compare-tick-d9]').setValue(true)
    expect(box()).toBe('2,307.69') // the smallest that leaves $1,500.00
    await type(w, 'compare-withdraw', '2,000')
    expect(w.find('[data-testid=compare-withdraw-default]').exists()).toBe(false)
    await w.get('[data-testid=compare-tick-d9]').setValue(false)
    expect(box()).toBe('2,000')
    await w.setProps({ assetKey: 'bank:ira' })
    await fill(w, { 'compare-federal': '20', 'compare-state': '5' })
    expect(box()).toBe('1,538.46')
    expect(w.find('[data-testid=compare-withdraw-default]').exists()).toBe(true)
  })

  it('a cash or savings asset starts with 0 tax and penalty, each with its source, and fills the amount from the ticked debts', async () => {
    const sav = asset({ id: 'sav', label: 'Sample Savings', assetType: 'savings', taxType: 'taxable', balanceCents: 400_000 })
    const w = mount(ComparePanel, { props: { assets: [sav], debts: [debt({ accountId: 'd1', label: 'Card A', balanceCents: 100_000, aprBp: 1200 })], assetKey: 'bank:sav', dark: false },
      attachTo: document.body, global: { stubs: { BalanceChart: true } } })
    mounted.push(w)
    const v = (id: string) => (w.get(`[data-testid=${id}]`).element as HTMLInputElement).value
    for (const f of ['federal', 'state', 'penalty', 'taxlater']) expect(v(`compare-${f}`)).toBe('0')
    expect(w.get('[data-testid=compare-federal-source]').text()).toBe('cash or savings: no income tax to take it out')
    expect(w.get('[data-testid=compare-state-source]').text()).toBe('cash or savings: no income tax to take it out')
    expect(w.get('[data-testid=compare-penalty-source]').text()).toBe('no penalty on cash or savings')
    expect(w.get('[data-testid=compare-taxlater-source]').text()).toBe('cash or savings: no tax later')
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await type(w, 'compare-pay-d1', '100')
    expect(v('compare-withdraw')).toBe('1,000.00')
    expect(w.find('[data-testid=compare-withdraw-default]').exists()).toBe(true)
    expect(w.get('[data-testid=compare-s2-text]').text().replace(/\s+/g, ' ')).toBe('Withdrawing $1,000.00: about $0.00 federal tax, about $0.00 state tax, about $0.00 penalty; about $1,000.00 in hand.')
    expect(w.text()).not.toMatch(/should|recommend|pay off|paid off|consider|better|makes sense|worth it|winner/i)
  })

  it('a wrong input shows a message instead of numbers', async () => {
    const w = mountPanel()
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, { ...FULL, 'compare-return': '-100' })
    expect(w.get('[data-testid=compare-error]').text()).toContain('-100%')
    await fill(w, { 'compare-return': '10', 'compare-withdraw': '20,000' })
    expect(w.get('[data-testid=compare-error]').text()).toContain('more than the balance')
  })

  it('never names a winner and uses none of the advice words, in any state', async () => {
    const GUARD = /should|recommend|pay off|paid off|consider|better|makes sense|worth it|winner/i
    const w = mountPanel()
    expect(w.text()).not.toMatch(GUARD)
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, FULL)
    expect(w.text()).not.toMatch(GUARD)
    // The debt grows (payment under the interest) and the lines cross: still no verdict words.
    await fill(w, { 'compare-pay-d1': '5', 'compare-federal': '0', 'compare-state': '0', 'compare-penalty': '5', 'compare-withdraw': '1,000' })
    expect(w.text()).toContain("The payment doesn't cover the interest; the debt grows")
    expect(w.text()).not.toMatch(GUARD)
    expect(w.get('[data-testid=compare-note]').text()).toContain('This is not financial advice.')
    // No row or column is marked as the leader.
    expect(w.html()).not.toMatch(/highlight|winner|best/i)
  })

  it('writes nothing to the URL or to storage, and makes no network call', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const url = window.location.href
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const w = mountPanel()
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, FULL)
    await flushPromises()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(window.location.href).toBe(url)
    expect(window.location.hash).toBe('')
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })
})

// Made-up W-2 figures only. p1 owns the IRA; single, Box 1 $60,000, state Box 16 $60,000 and Box 17 $2,400 (4%), born 1970.
const PROFILE: TaxProfile = { personId: 'p1', w2Year: 2025, filingStatus: 'single', wagesCents: 6_000_000, stateWagesCents: 6_000_000, stateTaxCents: 240_000, spouseId: null, birthYear: 1970, updatedAt: 'x' }
describe('ComparePanel: tax estimate and long-run return', () => {
  const GUARD = /should|recommend|pay off|paid off|consider|better|makes sense|worth it|winner/i
  const v = (w: VueWrapper, id: string) => (w.get(`[data-testid=${id}]`).element as HTMLInputElement).value
  const note = (w: VueWrapper, id: string) => w.find(`[data-testid=${id}]`).text()

  it('a retirement account with a single profile fills federal, state and penalty, each with its estimate label', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [PROFILE] })
    // No debt ticked: the federal estimate is worked out at $100 (all inside the 12% band above the standard deduction).
    expect(v(w, 'compare-federal')).toBe('12')
    expect(v(w, 'compare-state')).toBe('4')
    expect(v(w, 'compare-penalty')).toBe('10')
    expect(note(w, 'compare-federal-source')).toBe('federal estimate from your 2025 W-2 and 2026 brackets, single, standard deduction, withdrawal counted as income; an estimate, not tax advice')
    expect(note(w, 'compare-state-source')).toBe('state estimate from W-2 withholding (Box 17 / Box 16), 2025; an average rate, not your bracket; an estimate, not tax advice')
    expect(note(w, 'compare-penalty-source')).toBe('10% early-withdrawal penalty: under 59½, from your birth year; an estimate, not tax advice')
    expect(note(w, 'compare-return-source')).toBe('long-run US stock average 1928-2025 (Damodaran, NYU Stern), compounded; not your account and not a forecast')
    expect(w.find('[data-testid=compare-taxprofile-hint]').exists()).toBe(false)
    expect(note(w, 'compare-penalty-note')).toBe('Penalty exceptions exist (for example age 55 separation), and a plan may hold back 20%.')
  })

  it('ticking a debt fills the amount from the federal estimate; the box and the breakdown agree', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [PROFILE] })
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await type(w, 'compare-pay-d1', '100')
    expect(v(w, 'compare-federal')).toBe('12')
    // $1,000 at 12 / 4 / 10: at $1,351.34 the parts 162.16 + 54.05 + 135.13 leave exactly $1,000.00 (the same amount the federal rate is worked out at).
    expect(v(w, 'compare-withdraw')).toBe('1,351.34')
    expect(w.get('[data-testid=compare-s2-text]').text().replace(/\s+/g, ' ')).toContain('Withdrawing $1,351.34: about $162.16 federal tax, about $54.05 state tax, about $135.13 penalty; about $1,000.00 in hand.')
    expect(w.text()).not.toMatch(GUARD)
  })

  it('a joint return with no spouse row says only one W-2 is counted', async () => {
    const mfj: TaxProfile = { ...PROFILE, filingStatus: 'mfj', spouseId: 'p2' }
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [mfj] })
    expect(note(w, 'compare-federal-source')).toBe('federal estimate from your 2025 W-2 and 2026 brackets, married filing jointly, standard deduction, withdrawal counted as income; an estimate, not tax advice; only one W-2 counted')
    const both = mountPanel({ assetKey: 'bank:ira', taxProfiles: [mfj, { ...PROFILE, personId: 'p2', filingStatus: 'mfj', spouseId: 'p1', wagesCents: 4_000_000 }] })
    expect(note(both, 'compare-federal-source')).not.toContain('only one W-2')
  })

  it('names the table year used when the current year has none loaded', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [PROFILE], now: new Date(2028, 5, 1) })
    expect(note(w, 'compare-federal-source')).toBe('federal estimate from your 2025 W-2 and 2027 brackets, single, standard deduction, withdrawal counted as income; an estimate, not tax advice; 2028 brackets not loaded, 2027 used')
  })

  it('a typed federal rate stays until a new asset is picked, then the estimate returns', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [PROFILE] })
    await type(w, 'compare-federal', '15')
    expect(w.find('[data-testid=compare-federal-source]').exists()).toBe(false)
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    expect(v(w, 'compare-federal')).toBe('15')
    await w.setProps({ assetKey: 'bank:brk' })
    await w.setProps({ assetKey: 'bank:ira' })
    expect(v(w, 'compare-federal')).toBe('12')
    expect(w.find('[data-testid=compare-federal-source]').exists()).toBe(true)
  })

  it('a typed amount sets the withdrawal the federal estimate is worked out at', async () => {
    // $60,000 of wages: $43,900 taxable after the standard deduction; the first $6,500 of the withdrawal stays in the 12% band, the rest reaches the 22% band.
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [{ ...PROFILE, wagesCents: 6_000_000 }], assets: [...ASSETS.slice(0, 1), { ...ASSETS[1], balanceCents: 5_000_000 }, ASSETS[2]] })
    await type(w, 'compare-withdraw', '30,000')
    // tax on 73,900 minus tax on 43,900 = 12% of 6,500 + 22% of 23,500 = 780 + 5,170 = $5,950 of $30,000 = 19.83%
    expect(v(w, 'compare-federal')).toBe('19.83')
  })

  it('a retirement account with no profile leaves federal and state blank and says where to add one', async () => {
    const w = mountPanel({ assetKey: 'bank:ira' })
    expect(v(w, 'compare-federal')).toBe('')
    expect(v(w, 'compare-state')).toBe('')
    expect(v(w, 'compare-penalty')).toBe('10')
    expect(note(w, 'compare-taxprofile-hint')).toBe('Add W-2 boxes under Tax estimate details to fill these in.')
    expect(w.find('[data-testid=compare-federal-source]').exists()).toBe(false)
    // A taxable investment account keeps its blank federal rate, with no profile hint.
    await w.setProps({ assetKey: 'bank:brk' })
    expect(w.find('[data-testid=compare-taxprofile-hint]').exists()).toBe(false)
  })

  it('a profile with no state boxes leaves the state rate blank', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [{ ...PROFILE, stateWagesCents: null, stateTaxCents: null }] })
    expect(v(w, 'compare-federal')).toBe('12')
    expect(v(w, 'compare-state')).toBe('')
  })

  it('without a birth year the penalty stays at 10 for a retirement account, with the earlier label', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [{ ...PROFILE, birthYear: null }] })
    expect(v(w, 'compare-penalty')).toBe('10')
    expect(note(w, 'compare-penalty-source')).toBe('retirement account: 10% early-withdrawal penalty')
  })

  it('past the 59½ year the penalty is 0', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [{ ...PROFILE, birthYear: 1960 }] })
    expect(v(w, 'compare-penalty')).toBe('0')
    expect(note(w, 'compare-penalty-source')).toBe('0% early-withdrawal penalty: over 59½, from your birth year; an estimate, not tax advice')
  })

  it('the expected return is the long-run figure on an investment or retirement asset and 0 on savings', async () => {
    const sav = asset({ id: 'sav', label: 'Sample Savings', assetType: 'savings', taxType: 'taxable', balanceCents: 400_000 })
    const w = mountPanel({ assets: [...ASSETS, sav], assetKey: 'bank:brk' })
    expect(v(w, 'compare-return')).toBe('10.02')
    expect(note(w, 'compare-return-source')).toContain('long-run US stock average 1928-2025')
    await type(w, 'compare-return', '7')
    expect(w.find('[data-testid=compare-return-source]').exists()).toBe(false)
    await w.setProps({ assetKey: 'bank:sav' })
    expect(v(w, 'compare-return')).toBe('0')
    await w.setProps({ assetKey: 'bank:ira' })
    expect(v(w, 'compare-return')).toBe('10.02')
  })

  it('the return box starts at the saved rate with its label; a typed value still wins; a bank APY fills a savings pick', async () => {
    const saved = asset({ id: 'fund', label: 'Example Fund', balanceCents: 300_000, rateBp: 500 })
    const sav = asset({ id: 'sav', label: 'Graham Savings', assetType: 'savings', taxType: 'taxable', balanceCents: 400_000, apyBp: 425 })
    const hsa = asset({ id: 'hsa', label: 'Sample HSA', assetType: 'savings', taxType: 'taxable', balanceCents: 100_000, apyBp: 425, rateBp: -250 })
    const w = mountPanel({ assets: [...ASSETS, saved, sav, hsa], assetKey: 'bank:fund' })
    expect(v(w, 'compare-return')).toBe('5')
    expect(note(w, 'compare-return-source')).toBe('5% saved for this account on the Assets page')
    await type(w, 'compare-return', '7')
    expect(v(w, 'compare-return')).toBe('7')
    expect(w.find('[data-testid=compare-return-source]').exists()).toBe(false)
    await w.setProps({ assetKey: 'bank:sav' })
    expect(v(w, 'compare-return')).toBe('4.25')
    expect(note(w, 'compare-return-source')).toBe('4.25% APY from the bank')
    await w.setProps({ assetKey: 'bank:hsa' })
    expect(v(w, 'compare-return')).toBe('-2.5')
    expect(note(w, 'compare-return-source')).toContain('saved for this account')
    await w.setProps({ assetKey: 'bank:brk' })
    expect(v(w, 'compare-return')).toBe('10.02') // no saved rate: the long-run figure as before
    expect(note(w, 'compare-return-source')).toContain('long-run US stock average')
  })

  it('clears its pick when the picked asset stops being pickable (can\'t withdraw, zero balance, gone)', async () => {
    const w = mountPanel()
    expect(w.emitted('update:assetKey')).toBeUndefined()
    const brk = ASSETS.find((a) => a.ref.id === 'brk')!
    for (const next of [[{ ...brk, canWithdraw: false }], [{ ...brk, balanceCents: 0 }], []]) {
      const x = mountPanel({ assets: next })
      expect(x.emitted('update:assetKey')![0]).toEqual([null])
      await x.setProps({ assets: ASSETS })
    }
    await w.setProps({ assets: [{ ...brk, canWithdraw: false }] })
    expect(w.emitted('update:assetKey')![0]).toEqual([null])
  })

  it('shows "Pick an asset" in the select after its pick is cleared, even while the parent still holds the old key', async () => {
    const brk = ASSETS.find((a) => a.ref.id === 'brk')!
    const w = mountPanel({ assets: [{ ...brk, canWithdraw: false }], assetKey: 'bank:brk' })
    expect(w.emitted('update:assetKey')![0]).toEqual([null])
    const sel = w.get('[data-testid=compare-asset]').element as unknown as HTMLSelectElement
    expect(sel.selectedOptions[0].textContent).toBe('Pick an asset')
    await w.setProps({ assetKey: null })
    expect(sel.selectedOptions[0].textContent).toBe('Pick an asset')
  })

  it('a savings pick with no APY and no saved rate starts at 0 and says where to save one', async () => {
    const sav = asset({ id: 'sav', label: 'Graham Savings', assetType: 'savings', taxType: 'taxable', balanceCents: 400_000 })
    const w = mountPanel({ assets: [sav], assetKey: 'bank:sav' })
    expect(v(w, 'compare-return')).toBe('0')
    expect(note(w, 'compare-return-source')).toContain('no rate from the bank')
    expect(note(w, 'compare-return-source')).not.toMatch(GUARD)
  })

  it('every label in the tax-filled panel stays clear of the advice words, and each tax label says it is not tax advice', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [PROFILE] })
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await type(w, 'compare-pay-d1', '100')
    expect(w.text()).not.toMatch(GUARD)
    for (const id of ['compare-federal-source', 'compare-state-source', 'compare-penalty-source']) expect(note(w, id)).toContain('not tax advice')
  })
})


describe('ComparePanel: health savings account, payment source, emptied boxes', () => {
  const v = (w: VueWrapper, id: string) => (w.get(`[data-testid=${id}]`).element as HTMLInputElement).value
  const has = (w: VueWrapper, id: string) => w.find(`[data-testid=${id}]`).exists()
  const hsa = asset({ id: 'hsa', label: 'Sample HSA', assetType: 'savings', taxType: 'retirement', balanceCents: 300_000 })
  // VTU's setValue fires input and then change (a box typed into and left); `typing` fires input only (still being typed).
  const leave = type
  const typing = async (w: VueWrapper, id: string, text: string) => { const el = w.get(`[data-testid=${id}]`); (el.element as HTMLInputElement).value = text; await el.trigger('input') }

  it('an HSA gets a 20% penalty with its own note and label', async () => {
    const w = mountPanel({ assets: [...ASSETS, hsa], assetKey: 'bank:hsa' })
    expect(v(w, 'compare-penalty')).toBe('20')
    expect(w.get('[data-testid=compare-penalty-source]').text()).toBe('health savings account: 20% penalty on a non-medical withdrawal before 65; an estimate, not tax advice')
    expect(w.get('[data-testid=compare-penalty-note]').text()).toBe('A withdrawal for qualified medical expenses has no penalty.')
  })

  it('the payment note names the source used when the value was filled, not the debt\'s current source after a reload', async () => {
    const d = (src: 'bank_min' | 'terms') => [debt({ accountId: 'd1', label: 'Card A', balanceCents: 100_000, aprBp: 1200, minPaymentCents: 3500, minPaymentSource: src })]
    const w = mountPanel({ debts: d('bank_min') })
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    expect(w.get('[data-testid=compare-pay-source-d1]').text()).toBe('minimum payment from the bank')
    await w.setProps({ debts: d('terms') })
    expect(v(w, 'compare-pay-d1')).toBe('35.00')
    expect(w.get('[data-testid=compare-pay-source-d1]').text()).toBe('minimum payment from the bank')
    await type(w, 'compare-pay-d1', '40')
    expect(has(w, 'compare-pay-source-d1')).toBe(false)
  })

  it('emptying an auto-filled box and leaving it returns the auto value and its note; the box stays empty while it is being typed', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [PROFILE] })
    for (const [id, auto] of [['federal', '12'], ['state', '4'], ['penalty', '10'], ['return', '10.02']]) {
      await type(w, `compare-${id}`, '7')
      expect(has(w, `compare-${id}-source`)).toBe(false)
      await typing(w, `compare-${id}`, '')
      expect(v(w, `compare-${id}`)).toBe('')
      expect(has(w, `compare-${id}-source`)).toBe(false)
      await w.get(`[data-testid=compare-${id}]`).trigger('change')
      expect(v(w, `compare-${id}`)).toBe(auto)
      expect(has(w, `compare-${id}-source`)).toBe(true)
    }
    // A typed value that is not empty stays on leaving the box.
    await leave(w, 'compare-state', '6')
    expect(v(w, 'compare-state')).toBe('6')
    expect(has(w, 'compare-state-source')).toBe(false)
  })

  it('emptying tax rate later (taxable investment) and the amount to withdraw returns each to its auto value', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [PROFILE] })
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    const auto = v(w, 'compare-withdraw')
    expect(auto).not.toBe('')
    await typing(w, 'compare-withdraw', '')
    expect(has(w, 'compare-withdraw-default')).toBe(false)
    expect(has(w, 'compare-s2-wait')).toBe(true)
    await w.get('[data-testid=compare-withdraw]').trigger('change')
    expect(v(w, 'compare-withdraw')).toBe(auto)
    expect(has(w, 'compare-withdraw-default')).toBe(true)
    const t = mountPanel({ assetKey: 'bank:brk' })
    await leave(t, 'compare-taxlater', '15')
    expect(v(t, 'compare-taxlater')).toBe('15')
    await leave(t, 'compare-taxlater', '')
    expect(v(t, 'compare-taxlater')).toBe('15')
    expect(t.get('[data-testid=compare-taxlater-source]').text()).toContain('on the growth only')
  })

  it('a box with no auto value stays empty when it is emptied', async () => {
    const w = mountPanel({ assetKey: 'bank:ira' })
    expect(v(w, 'compare-federal')).toBe('')
    await leave(w, 'compare-federal', '9')
    await leave(w, 'compare-federal', '')
    expect(v(w, 'compare-federal')).toBe('')
    expect(has(w, 'compare-federal-source')).toBe(false)
  })
})

// Net gain or loss (ADR 0014): the row line, the table, the later defaults. All figures are made up.
describe('ComparePanel: net gain or loss and the pair table', () => {
  const v = (w: VueWrapper, id: string) => (w.get(`[data-testid=${id}]`).element as HTMLInputElement).value
  const NET = /[+−]?\$[\d,]+\.\d\d (gain|loss|even)/
  const RATES = { 'compare-federal': '20', 'compare-state': '5', 'compare-penalty': '10', 'compare-return': '10', 'compare-taxlater': '25', 'compare-penaltylater': '10', 'compare-years': '1', 'compare-pay-d1': '' }
  const GUARD = /\b(should|better|recommend|pay off|paid off|consider|makes sense|worth it|winner|best|highlight)\b/i
  const cellsOf = (w: VueWrapper, row: number) => w.findAll('[data-testid=compare-net-row]')[row].findAll('[data-testid=compare-net-cell]')
  const cents = (s: string) => { const m = s.match(/([+−])?\$([\d,]+)\.(\d\d)/)!; return (m[1] === '−' ? -1 : 1) * Number(m[2].replace(/,/g, '') + m[3]) }

  async function ready(o: Parameters<typeof mountPanel>[0] = {}) {
    const w = mountPanel({ assetKey: 'bank:ira', ...o })
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, RATES)
    return w
  }

  it('T-V1: the row’s net is the same string as its table cell, both rendered', async () => {
    const w = await ready()
    const line = w.get('[data-testid=compare-net-d1]').text()
    const cell = cellsOf(w, 0).find((c) => c.attributes('data-label') === 'Old IRA')!.text()
    expect(line.match(NET)![0]).toBe(cell.match(NET)![0])
    expect(line).toMatch(/^Net if Old IRA covers it now: about .* at the end of 1 year/)
  })

  it('the row header keeps a space between the debt name and its balance', async () => {
    const w = await ready()
    const th = w.get('[data-testid=compare-net-row] th').text()
    expect(th).toMatch(/\S \$[\d,]+\.\d\d at /)
  })

  it('T-V2: the tax rate later is never asked for when it can be filled', async () => {
    const w = mountPanel({ assetKey: 'bank:ira' })
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    expect(w.html()).not.toMatch(/tax rate later to see|Type your tax rate later/i)
    await fill(w, RATES)
    expect(w.html()).not.toMatch(/tax rate later to see|Type your tax rate later/i)
  })

  it('T-V3: the tax rate later follows the federal and state boxes, says so, and a typed value changes the net', async () => {
    const w = mountPanel({ assetKey: 'bank:ira' })
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    const { 'compare-taxlater': _typed, ...withoutTaxLater } = RATES
    await fill(w, withoutTaxLater)
    expect(v(w, 'compare-taxlater')).toBe('25')
    expect(w.get('[data-testid=compare-taxlater-source]').text()).toBe('federal + state rate now, as typed above; an estimate, not tax advice')
    const before = w.get('[data-testid=compare-net-total]').text()
    await type(w, 'compare-taxlater', '30')
    expect(w.get('[data-testid=compare-net-total]').text()).not.toBe(before)
  })

  it('the tax rate later note names the current tax estimate while no rate is typed over it', async () => {
    const w = mountPanel({ assetKey: 'bank:ira', taxProfiles: [PROFILE] })
    expect(v(w, 'compare-taxlater')).toBe(String(Number(v(w, 'compare-federal')) + Number(v(w, 'compare-state'))))
    expect(w.get('[data-testid=compare-taxlater-source]').text()).toBe('federal + state rate now, taken from your current tax estimate; an estimate, not tax advice')
    expect(w.get('[data-testid=compare-penaltylater-source]').text()).toContain('penalty later')
  })

  it('T-V4: the interest sentence reads from and to, for a full and a partial cover', async () => {
    const w = mountPanel()
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, { 'compare-penalty': '0', 'compare-federal': '0', 'compare-state': '0', 'compare-years': '1', 'compare-pay-d1': '', 'compare-withdraw': '1,000' })
    expect(w.get('[data-testid=compare-s4-text]').text()).toBe('Putting about $1,000.00 toward the ticked debts brings them to $0 now. Their interest over 1 year goes from about $120.00 to $0.00, about $120.00 less.')
    await type(w, 'compare-withdraw', '500')
    expect(w.get('[data-testid=compare-s4-text]').text()).toBe('Putting about $500.00 toward the ticked debts lowers their interest over 1 year from about $120.00 to about $60.00, about $60.00 less.')
  })

  it('T-V5: a gain is green with + and "gain"; a loss is red with − and "loss"', async () => {
    const w = await ready()
    const gain = cellsOf(w, 0).find((c) => c.attributes('data-label') === 'Old IRA')!.get('.nt-cell-val')
    expect(gain.classes()).toContain('nt-gain')
    expect(gain.text()).toMatch(/^\+\$[\d,.]+ gain$/)
    const low = [debt({ accountId: 'd1', label: 'Card A', balanceCents: 100_000, aprBp: 600, aprSource: 'statement' })]
    const w2 = await ready({ debts: low })
    await type(w2, 'compare-penaltylater', '0')
    const loss = cellsOf(w2, 0).find((c) => c.attributes('data-label') === 'Old IRA')!.get('.nt-cell-val')
    expect(loss.classes()).toContain('nt-loss')
    expect(loss.text()).toMatch(/^−\$[\d,.]+ loss$/)
  })

  it('T-V6: no advice or winner words anywhere; the estimate and not-advice notes are present', async () => {
    const w = await ready()
    expect(w.html()).not.toMatch(GUARD)
    expect(w.get('[data-testid=compare-assumptions]').text()).toContain('monthly compounding')
    expect(w.get('[data-testid=compare-note]').text()).toContain('Every tax figure is an estimate, not tax advice. This is not financial advice.')
  })

  it('T-V7: a cosigned debt is not a table row, and a property is neither a column nor in the picker', async () => {
    const debts = [...DEBTS, debt({ accountId: 'd3', label: 'Cosigned note', balanceCents: 300_000, aprBp: 900, cosigned: true })]
    const assets = [...ASSETS, asset({ id: 'home', label: 'Lake cabin', assetType: 'property', taxType: null, propertyKind: 'home', balanceCents: 9_000_000 })]
    const w = await ready({ debts, assets })
    expect(w.get('[data-testid=compare-net-table]').text()).not.toContain('Cosigned note')
    expect(w.get('[data-testid=compare-net-table]').text()).not.toContain('Lake cabin')
    expect(w.findAll('[data-testid=compare-asset] option').map((o) => o.text()).join('|')).not.toContain('Lake cabin')
    expect(w.get('[data-testid=compare-net-leftout]').text()).toBe('Cosigned debts and debts without a rate or balance are left out.')
  })

  it('an asset that can\'t be withdrawn is not in the picker or the table; one line names what is left out', async () => {
    const rha = asset({ id: 'rha', label: 'Example RHA', assetType: 'savings', taxType: 'taxable', balanceCents: 123_456, canWithdraw: false, withdrawAutoWhy: 'health' })
    const fund = asset({ id: 'fund', label: 'Maple Giving Fund', mask: '4321', assetType: 'savings', taxType: 'taxable', balanceCents: 50_000, canWithdraw: false, withdrawAutoWhy: 'giving' })
    const off = asset({ id: 'off', label: 'Uncounted RHA', assetType: 'savings', balanceCents: 10_000, counted: false, canWithdraw: false, withdrawAutoWhy: 'health' })
    const w = await ready({ assets: [...ASSETS, rha, fund, off] })
    const opts = w.findAll('[data-testid=compare-asset] option').map((o) => o.text()).join('|')
    expect(opts).not.toContain('Example RHA')
    expect(opts).not.toContain('Maple Giving Fund')
    const table = w.get('[data-testid=compare-net-table]').text()
    expect(table).not.toContain('Example RHA')
    expect(table).not.toContain('Maple Giving Fund')
    expect(w.get('[data-testid=compare-net-nowithdraw]').text()).toBe('Left out, can’t be withdrawn: Example RHA, Maple Giving Fund ••4321.')
    expect(w.get('[data-testid=compare-net-nowithdraw]').text()).not.toContain('Uncounted')
    expect(w.get('[data-testid=compare-net-nowithdraw]').text()).not.toMatch(GUARD)
  })

  it('business assets are not pickable and are named as left out', async () => {
    const biz = asset({ id: 'biz', label: 'Example Business Savings', mask: '0006', assetType: 'savings', balanceCents: 75_000, business: true })
    const held = asset({ id: 'bizh', label: 'Example Business HSA', assetType: 'savings', balanceCents: 10_000, business: true, canWithdraw: false, withdrawAutoWhy: 'health' })
    const w = await ready({ assets: [...ASSETS, biz, held] })
    expect(w.findAll('[data-testid=compare-asset] option').map((o) => o.text()).join('|')).not.toContain('Example Business')
    expect(w.get('[data-testid=compare-net-table]').text()).not.toContain('Example Business')
    expect(w.get('[data-testid=compare-net-business]').text()).toBe('Left out, business account: Example Business Savings ••0006, Example Business HSA.')
    expect(w.get('[data-testid=compare-net-business]').text()).not.toMatch(GUARD)
    expect(w.find('[data-testid=compare-net-nowithdraw]').exists()).toBe(false)
  })

  it('no left-out line when every asset can be withdrawn', async () => {
    const w = await ready()
    expect(w.find('[data-testid=compare-net-nowithdraw]').exists()).toBe(false)
  })

  it('a non-picked column uses its own saved rate: the Brokerage A cell changes with it', async () => {
    const cell = async (rateBp: number | null) => {
      const brk = asset({ id: 'brk', label: 'Brokerage A', balanceCents: 1_000_000, rateBp })
      const w = await ready({ assets: [brk, ASSETS[1]] })
      return cellsOf(w, 0).find((c) => c.attributes('data-label') === 'Brokerage A')!.text()
    }
    const none = await cell(null)
    const five = await cell(500)
    expect(none).toMatch(NET)
    expect(five).toMatch(NET)
    expect(five).not.toBe(none)
  })

  it('T-V8: a column header shows only the last four of an account number', async () => {
    const assets = [asset({ id: 'roth', label: 'Roth', mask: '1234', assetType: 'retirement', taxType: 'retirement', balanceCents: 500_000 })]
    const w = await ready({ assets, assetKey: 'bank:roth' })
    const heads = w.findAll('[data-testid=compare-net-table] thead th').map((t) => t.text())
    expect(heads).toEqual(['Debt', 'Roth ••1234'])
  })

  it('T-V9: the five parts add up to the net shown', async () => {
    const w = await ready()
    const val = (id: string) => cents(w.get(`[data-testid=compare-net-part-${id}]`).findAll('span')[1].text())
    const sum = ['interest', 'freed', 'tax-now', 'growth', 'later'].reduce((a, id) => a + val(id), 0)
    expect(sum).toBe(cents(w.get('[data-testid=compare-net-total]').text()))
    expect(val('net')).toBe(sum)
  })

  it('a partial cover says how much of the debt it covers, and a column with no rates says what it needs', async () => {
    const small = [asset({ id: 'ira', label: 'Old IRA', assetType: 'retirement', taxType: 'retirement', balanceCents: 30_000 }), asset({ id: 'ira2', label: 'Other IRA', assetType: 'retirement', taxType: 'retirement', balanceCents: 500_000 })]
    const w = await ready({ assets: small })
    expect(w.get('[data-testid=compare-net-d1]').text()).toMatch(/\(covers \$[\d,.]+ of \$1,000\.00\)\.$/)
    const other = cellsOf(w, 0).find((c) => c.attributes('data-label') === 'Other IRA')!
    expect(other.text()).toBe('needs a federal rate and state rate')
  })
  it('T-V9b: at a typed -5% return the five parts still add up to the net, for a retirement asset and a taxable one', async () => {
    const val = (w: VueWrapper, id: string) => cents(w.get(`[data-testid=compare-net-part-${id}]`).findAll('span')[1].text())
    const parts = ['interest', 'freed', 'tax-now', 'growth', 'later']
    const w = await ready()
    await type(w, 'compare-return', '-5')
    expect(val(w, 'growth')).toBeGreaterThan(0) // a fall: giving up the growth is a plus
    expect(parts.reduce((a, id) => a + val(w, id), 0)).toBe(cents(w.get('[data-testid=compare-net-total]').text()))
    const inv = [asset({ id: 'inv', label: 'Index fund', balanceCents: 2_000_000 })]
    const t = mountPanel({ assetKey: 'bank:inv', assets: inv })
    await t.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(t, { ...RATES, 'compare-return': '-5', 'compare-taxlater': '15', 'compare-penaltylater': '0' })
    expect(parts.reduce((a, id) => a + val(t, id), 0)).toBe(cents(t.get('[data-testid=compare-net-total]').text()))
    expect(val(t, 'later')).toBe(0) // no gains-tax credit on a fall
  })

  it('T-V1b: a picked asset left out of totals still has its own column, matching the row net', async () => {
    const off = [asset({ id: 'ira', label: 'Old IRA', assetType: 'retirement', taxType: 'retirement', balanceCents: 500_000, counted: false }), asset({ id: 'brk', label: 'Brokerage A', balanceCents: 1_000_000 })]
    const w = await ready({ assets: off })
    const heads = w.findAll('[data-testid=compare-net-table] thead th').map((t) => t.text())
    expect(heads).toEqual(['Debt', 'Old IRA', 'Brokerage A'])
    const line = w.get('[data-testid=compare-net-d1]').text()
    const cell = cellsOf(w, 0).find((c) => c.attributes('data-label') === 'Old IRA')!.text()
    expect(line.match(NET)![0]).toBe(cell.match(NET)![0])
  })

  it('T-V10: an invalid typed later rate shows the panel error once, with no row net and no doubled period', async () => {
    const w = await ready()
    await fill(w, { 'compare-taxlater': '95', 'compare-penaltylater': '10' })
    expect(w.get('[data-testid=compare-error]').text()).toMatch(/later cannot add up to more than 100%/)
    expect(w.html()).not.toContain('..')
    expect(w.find('[data-testid=compare-net-d1]').exists()).toBe(false)
  })

  it('the net table scrolls inside its own wrapper instead of running off the card', async () => {
    const w = await ready()
    expect(w.get('[data-testid=compare-net-scroll]').find('[data-testid=compare-net-table]').exists()).toBe(true)
  })
})

// Saved past returns (migration 0015): shown beside the rate, never read by the math. All figures are made up.
describe('ComparePanel: saved past returns', () => {
  const RETS: AssetRow['returns'] = [
    { bp: 1234, basis: 'per_year', period: '1y', from: null, to: null, asOf: null, method: 'time_weighted', source: 'Example performance page', readOn: '2026-12-12' },
    { bp: 1150, basis: 'total', period: 'range', from: '2024-01-01', to: '2024-12-31', asOf: null, method: 'time_weighted', source: 'Example statement', readOn: '2026-12-12' },
  ]
  const withReturns = (o: Partial<AssetRow> = {}) => [asset({ id: 'brk', label: 'Brokerage A', balanceCents: 1_000_000, ...o, returns: RETS })]
  const without = (o: Partial<AssetRow> = {}) => [asset({ id: 'brk', label: 'Brokerage A', balanceCents: 1_000_000, ...o })]
  const GUARD = /\b(should|better|recommend|pay off|paid off|consider|makes sense|worth it|winner)\b/i
  const rate = (w: VueWrapper) => w.findAll('[data-testid=compare-evidence-rate]').map((p) => p.text())
  const values = (w: VueWrapper) => w.findAll('input').map((i) => (i.element as HTMLInputElement).value)
  async function state(assets: AssetRow[], typed: boolean) {
    const w = mountPanel({ assets, assetKey: 'bank:brk' })
    await w.get('[data-testid=compare-tick-d1]').setValue(true)
    await fill(w, { 'compare-penalty': '0', 'compare-federal': '20', 'compare-state': '5', 'compare-withdraw': '2,000', 'compare-pay-d1': '100' })
    if (typed) await w.get('[data-testid=compare-return]').setValue('6.25')
    await flushPromises()
    return w
  }

  it.each([['default', {}, false], ['saved', { rateBp: 750 }, false], ['typed', {}, true]] as const)('%s rate: the output and every input are the same with and without returns', async (_n, o, typed) => {
    const a = await state(without(o), typed)
    const b = await state(withReturns(o), typed)
    expect(b.get('[data-testid=compare-output]').text()).toBe(a.get('[data-testid=compare-output]').text())
    expect(values(b)).toEqual(values(a))
    expect(a.find('[data-testid=compare-evidence]').exists()).toBe(false)
    expect(b.find('[data-testid=compare-evidence]').exists()).toBe(true)
  })

  it('shows the heading, each source with its rows, and the method line once', async () => {
    const w = mountPanel({ assets: withReturns(), assetKey: 'bank:brk' })
    const block = w.get('[data-testid=compare-evidence]')
    expect(block.text()).toContain('What this account returned in the past (not used in the math):')
    expect(w.findAll('[data-testid=compare-evidence-source]').map((p) => p.text())).toEqual([
      'Source: Example performance page, read Dec 12, 2026. It prints no date for these figures.',
      'Source: Example statement, read Dec 12, 2026.',
    ])
    expect(w.findAll('[data-testid=compare-evidence-row]').map((p) => p.text())).toEqual(['1 year12.34% a year', 'Jan 1 – Dec 31, 202411.50% in total'])
    expect(w.findAll('[data-testid=compare-evidence-note]').map((p) => p.text())).toEqual(['Money you put in or took out is not counted as a gain or a loss.'])
    expect(block.text()).not.toMatch(GUARD)
  })

  it('typing changes the rate lines, and clearing restores them', async () => {
    const w = mountPanel({ assets: withReturns(), assetKey: 'bank:brk' })
    const start = rate(w)
    expect(start[0]).toBe('Rate used now: 10.02% a year.')
    await w.get('[data-testid=compare-return]').setValue('6.25')
    expect(rate(w)).toEqual(['Rate used now: 6.25% a year.', 'Where it comes from: typed above for this what-if. It is not saved.'])
    const box = w.get('[data-testid=compare-return]')
    ;(box.element as HTMLInputElement).value = ''
    await box.trigger('input')
    expect(rate(w)).toEqual([]) // nothing usable typed: no rate lines, the past returns stay
    expect(w.find('[data-testid=compare-evidence-row]').exists()).toBe(true)
    await box.trigger('change') // leaving it empty puts the filled value back
    expect(rate(w)).toEqual(start)
  })
})
