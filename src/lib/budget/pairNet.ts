// The Assets what-if's net gain or loss for one (asset, debt) pair, and the grid of them (ADR 0014). Pure, no I/O, integer cents.
//
// The only place the Compare panel's row lines and its net table get a net from, so a row and its table cell can never disagree.
// A cell takes one debt alone, finds the withdrawal that covers it (defaultWithdrawCents), and runs whatIf.netParts. The picked
// asset's column uses the panel's typed values; every other column uses its own estimates (compareDefaults.ts).

import { federalAuto, federalBasisCents, laterBaseFor, penaltyAuto, penaltyLaterAuto, returnAuto, stateAuto, taxLaterAuto } from './compareDefaults'
import { householdFor, type Household, type TaxProfile } from './taxEstimate'
import { formatAmount } from './tableModel'
import type { AssetRow, AssetsResponse } from './types'
import { defaultWithdrawCents, MAX_YEARS, netParts, type NetParts } from './whatIf'

export type DebtRow = AssetsResponse['debts'][number]
export type AssetClass = 'cash' | 'taxable' | 'retirement' | 'property'

/** Cash or savings (taxable) -> cash; a taxable investment -> taxable; a retirement tax type (incl. an HSA) -> retirement; property -> property. */
export function assetClass(a: AssetRow): AssetClass {
  if (a.assetType === 'property') return 'property'
  if (a.taxType === 'retirement') return 'retirement'
  if (a.assetType === 'cash' || a.assetType === 'savings') return 'cash'
  return 'taxable'
}

/** The assets that get a column: counted in totals (or the picked one), can be withdrawn, not property, with a balance; in the given order. */
export const netColumns = (assets: AssetRow[], alsoKey: string | null = null): AssetRow[] =>
  assets.filter((a) => (a.counted || `${a.ref.kind}:${a.ref.id}` === alsoKey) && a.canWithdraw && !a.business && a.assetType !== 'property' && a.balanceCents !== null && a.balanceCents > 0)

/** The assets the table leaves out because they can't be withdrawn: counted, not property, with a balance. */
export const noWithdrawAssets = (assets: AssetRow[]): AssetRow[] =>
  assets.filter((a) => a.counted && !a.business && !a.canWithdraw && a.assetType !== 'property' && a.balanceCents !== null && a.balanceCents > 0)

/** Business accounts the table and the Compare picker leave out: counted, with a balance (ADR 0015). */
export const businessAssets = (assets: AssetRow[]): AssetRow[] =>
  assets.filter((a) => a.counted && a.business && a.balanceCents !== null && a.balanceCents > 0)

/** The debts that get a row: not cosigned, with a balance and a rate; in the given order. */
export const netRows = (debts: DebtRow[]): DebtRow[] => debts.filter((d) => !d.cosigned && d.balanceCents !== null && d.balanceCents > 0 && d.aprBp !== null)

/** Values the panel's boxes hold for the picked asset (percent); a missing one means "use the estimate". */
export interface PairTyped { federalPct?: number; statePct?: number; penaltyPct?: number; returnPct?: number; taxLaterPct?: number; penaltyLaterPct?: number }

export interface PairInput {
  asset: AssetRow
  debt: DebtRow
  hh: Household | null
  now: Date
  years: number
  /** The payment each month; null = interest only. */
  paymentCents: number | null
  /** The panel's typed values when the asset is the picked one, else {}. */
  typed: PairTyped
}

export type Cell =
  | { kind: 'net'; parts: NetParts; withdrawCents: number }
  | { kind: 'wait'; needs: string[] }
  | { kind: 'none'; why: string }

const num = (t: string | undefined): number | null => (t === undefined ? null : Number(t))
const have = (n: number | null | undefined): n is number => n !== null && n !== undefined && !Number.isNaN(n)

/** One pair's net, or what it is waiting for, or why there is none. */
export function cellFor(p: PairInput): Cell {
  const { asset: a, debt: d, hh, now, years, typed: t } = p
  const balance = a.balanceCents ?? 0
  const debtBal = d.balanceCents ?? 0
  const statePct = t.statePct ?? num(stateAuto(a, hh)?.text)
  const penaltyPct = t.penaltyPct ?? Number(penaltyAuto(a, hh, now).text)
  const federalPct = t.federalPct ?? num(federalAuto(a, hh, federalBasisCents(a, hh, now, { debtCents: debtBal, statePct, penaltyPct }), now)?.text)
  const returnPct = t.returnPct ?? num(returnAuto(a)?.text)
  const needs: string[] = []
  if (!have(federalPct)) needs.push('federal rate')
  if (!have(statePct)) needs.push('state rate')
  if (!have(returnPct)) needs.push('expected return')
  if (!have(federalPct) || !have(statePct) || !have(returnPct)) return { kind: 'wait', needs }
  const w = defaultWithdrawCents(debtBal, balance, federalPct, statePct, penaltyPct)
  if (w === null) return { kind: 'none', why: 'tax and penalty take it all' }
  const taxLaterPct = t.taxLaterPct ?? num(taxLaterAuto(a, { federalPct, statePct, hh })?.text) ?? 0
  const penaltyLaterPct = t.penaltyLaterPct ?? Number(penaltyLaterAuto(a, hh, now, years).text)
  try {
    const parts = netParts({
      assetBalanceCents: balance,
      withdrawCents: w,
      federalPct,
      statePct,
      penaltyPct,
      returnPct,
      taxLaterPct,
      penaltyLaterPct,
      laterBase: laterBaseFor(a),
      years,
      debts: [{ label: d.label, balanceCents: debtBal, aprBp: d.aprBp ?? 0, paymentCents: p.paymentCents }],
    })
    return { kind: 'net', parts, withdrawCents: w }
  } catch (e) {
    return { kind: 'none', why: e instanceof Error ? e.message : 'no estimate' }
  }
}

const keyOf = (a: AssetRow) => `${a.ref.kind}:${a.ref.id}`

/** Every (debt, asset) cell: one row per debt, one column per asset. `payments[accountId]` is the panel's typed payment for a ticked debt
 * (null = typed empty = interest only); a debt not in it uses its payment on file, else interest only. */
export function netGrid(o: {
  assets: AssetRow[]
  debts: DebtRow[]
  profiles: TaxProfile[]
  now: Date
  years: number
  pickedKey: string | null
  typed: PairTyped
  payments: Record<string, number | null>
}): { columns: AssetRow[]; rows: Array<{ debt: DebtRow; cells: Cell[] }> } {
  const columns = netColumns(o.assets, o.pickedKey) // the picked asset always has a column, even when it is left out of totals
  const hhOf = new Map(columns.map((a) => [keyOf(a), householdFor(a.personId, o.profiles)]))
  const rows = netRows(o.debts).map((debt) => {
    const min = debt.minPaymentCents
    const paymentCents = debt.accountId in o.payments ? o.payments[debt.accountId] : min != null && min > 0 ? min : null
    const cells = columns.map((asset) => cellFor({
      asset,
      debt,
      hh: hhOf.get(keyOf(asset)) ?? null,
      now: o.now,
      years: o.years,
      paymentCents,
      typed: keyOf(asset) === o.pickedKey ? o.typed : {},
    }))
    return { debt, cells }
  })
  return { columns, rows }
}

/** "+$200.00 gain", "−$79.35 loss" (U+2212), "$0.00 even". The sign and the word carry the meaning; the tone only picks the colour. */
export function netLabel(cents: number): { text: string; tone: 'gain' | 'loss' | 'even' } {
  if (cents > 0) return { text: `+${formatAmount(cents)} gain`, tone: 'gain' }
  if (cents < 0) return { text: `−${formatAmount(-cents)} loss`, tone: 'loss' }
  return { text: `${formatAmount(0)} even`, tone: 'even' }
}

/** The years box: a whole number from 1 to 30. `error` is the message to show when it is empty or unusable (the Compare panel and the page's own table both use it). */
export function parseYears(text: string): { years: number | null; error: string | null } {
  const s = text.trim().replace(/%$/, '').trim()
  if (s === '') return { years: null, error: `Type the years, from 1 to ${MAX_YEARS}.` }
  const n = /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : Number.NaN
  if (!Number.isInteger(n) || n < 1 || n > MAX_YEARS) return { years: null, error: `Years must be a whole number from 1 to ${MAX_YEARS}.` }
  return { years: n, error: null }
}
