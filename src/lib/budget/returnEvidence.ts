// What an account's what-if rate rests on, in short plain lines, beside the past returns its own statements printed (asset_returns,
// migration 0015). Words only: nothing here feeds the math. Null = no saved returns, and the page shows nothing new.
import { formatDate, formatRange } from '../smartDate'
import { returnAuto } from './compareDefaults'
import { LONG_RUN_RETURN } from './marketAverages'
import type { AssetReturn, AssetRow, ReturnMethod, ReturnPeriod } from './types'
import { RETURN_MAX, RETURN_MIN } from './whatIf'

export interface ReturnGroup { source: string; rows: Array<{ period: string; figure: string }>; note: string | null }
export interface ReturnEvidence { rate: string[]; groups: ReturnGroup[] }
export const PAST_HEADING = 'What this account returned in the past (not used in the math):'
const PERIOD: Record<Exclude<ReturnPeriod, 'range'>, string> = {
  '1y': '1 year', '3y': '3 years', '5y': '5 years', '10y': '10 years', since_inception: 'Since the start',
  month: 'Last month', quarter: 'Last quarter', ytd: 'This year so far',
}
const METHOD: Record<ReturnMethod, string> = {
  time_weighted: 'Money you put in or took out is not counted as a gain or a loss.',
  money_weighted: 'The timing of money you put in or took out affects these figures.',
  not_stated: 'The source does not say how money put in or taken out is counted.',
}

/** `typed`: undefined = the box still holds its own value; a number = typed; null or not a number = nothing usable typed. */
function rateLines(a: AssetRow, typed?: number | null): string[] {
  const used = (n: string) => `Rate used now: ${n}% a year.`
  if (typed !== undefined) {
    return typeof typed === 'number' && typed >= RETURN_MIN && typed <= RETURN_MAX
      ? [used(String(Number(typed.toFixed(4)))), 'Where it comes from: typed above for this what-if. It is not saved.'] : []
  }
  const auto = returnAuto(a)
  if (!auto) return []
  if (a.rateBp !== null) return [used(auto.text), 'Where it comes from: the rate saved for this account on the Assets page.']
  if (a.assetType !== 'investment' && a.assetType !== 'retirement') return [used(auto.text)]
  const [from, to] = LONG_RUN_RETURN.span.split('-')
  return [used(auto.text), `Where it comes from: the average yearly growth of US stocks from ${from} to ${to}, dividends included.`,
    'Why this rate: it covers good and bad decades, not just recent years. It is a past average, not a forecast.']
}

const sourceLine = (r: AssetReturn): string =>
  `Source: ${r.source}${r.asOf ? `, as of ${formatDate(r.asOf)}` : ''}, read ${formatDate(r.readOn)}.${r.period !== 'range' && !r.asOf ? ' It prints no date for these figures.' : ''}`

export function returnEvidence(a: AssetRow, typed?: number | null): ReturnEvidence | null {
  if (!a.returns?.length) return null
  const by = new Map<string, AssetReturn[]>()
  for (const r of a.returns) {
    const k = `${r.method}|${sourceLine(r)}`
    const l = by.get(k)
    if (l) l.push(r); else by.set(k, [r])
  }
  const all = [...by.values()]
  return { rate: rateLines(a, typed), groups: all.map((rows, i) => ({
    source: sourceLine(rows[0]),
    rows: rows.map((r) => ({
      period: r.period === 'range' ? formatRange(r.from!, r.to!) : PERIOD[r.period],
      figure: `${(r.bp / 100).toFixed(2)}% ${r.basis === 'per_year' ? 'a year' : 'in total'}`,
    })),
    // once, at the end of each run of neighbouring groups that share a method (compared with the next group only)
    note: all[i + 1]?.[0].method === rows[0].method ? null : METHOD[rows[0].method],
  })) }
}
