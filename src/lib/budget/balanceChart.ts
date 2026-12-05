// The balance-over-time line (orange, filled, dollars on the axis) shared by the debt detail and, if it wants
// one, the Loans list. Pure: history in, Chart.js config out.
import type { ChartConfiguration } from 'chart.js'
import { PALETTE } from '../charts'
import { formatAmount, formatDate } from './tableModel'

/** Dollars to whole cents; Math.round gives -0 for a tiny negative, which prints as -$0.00. */
export const cents = (v: unknown): number => Math.round(Number(v) * 100) || 0

/** One line of a multi-series chart. `points` may start later than the other series or be empty; a day a series has no
 * point for is a gap in its line (null), never a zero. `color` defaults to PALETTE[index]. */
export interface BalanceSeries {
  label: string
  points: ReadonlyArray<{ day: string; cents: number }>
  color?: string
}

/** True when no series has a point (the chart has nothing to draw). */
export function seriesEmpty(series: ReadonlyArray<BalanceSeries>): boolean {
  return series.every((s) => s.points.length === 0)
}

/** Several labelled lines on one shared day axis, with a legend. */
function multiSeriesConfig(series: ReadonlyArray<BalanceSeries>, ink: string, grid: string, dayLabel?: (day: string) => string): ChartConfiguration {
  const days = [...new Set(series.flatMap((s) => s.points.map((p) => p.day)))].sort()
  return {
    type: 'line',
    data: {
      labels: days.map((d) => (dayLabel ? dayLabel(d) : formatDate(d))),
      datasets: series.map((s, i) => {
        const byDay = new Map(s.points.map((p) => [p.day, p.cents]))
        const color = s.color ?? PALETTE[i % PALETTE.length]
        return {
          label: s.label,
          data: days.map((d) => (byDay.has(d) ? byDay.get(d)! / 100 : null)),
          borderColor: color,
          backgroundColor: color,
          fill: false,
          spanGaps: false,
          tension: 0.2,
          pointRadius: days.length > 60 ? 0 : 3,
        }
      }),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: true, position: 'bottom', labels: { color: ink, boxWidth: 12, usePointStyle: true } },
        tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatAmount(cents(ctx.raw))}` } },
      },
      scales: {
        x: { ticks: { color: ink, maxTicksLimit: 6 }, grid: { display: false } },
        y: { ticks: { color: ink, callback: (v) => formatAmount(cents(v)) }, grid: { color: grid } },
      },
    },
  } as ChartConfiguration
}

/** `series` (opt-in) switches to the multi-line chart; without it the single orange balance line is unchanged. `dayLabel` (opt-in, multi-line only) names an x-axis day, e.g. a synthetic day as "Year 3"; without it days print as dates. */
export function balanceLineConfig(
  history: Array<{ asOf: string; balanceCents: number }>,
  dark: boolean,
  series?: ReadonlyArray<BalanceSeries>,
  dayLabel?: (day: string) => string,
): ChartConfiguration {
  const ink = dark ? '#A89F92' : '#8A8278'
  const grid = dark ? 'rgba(255,255,255,0.08)' : '#E7E2D7'
  if (series) return multiSeriesConfig(series, ink, grid, dayLabel)
  return {
    type: 'line',
    data: {
      labels: history.map((h) => formatDate(h.asOf)),
      datasets: [
        {
          data: history.map((h) => h.balanceCents / 100),
          borderColor: '#E0722C',
          backgroundColor: 'rgba(224,114,44,0.15)',
          fill: true,
          tension: 0.2,
          pointRadius: 3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (ctx) => formatAmount(cents(ctx.raw)) } },
      },
      scales: {
        x: { ticks: { color: ink, maxTicksLimit: 6 }, grid: { display: false } },
        y: { ticks: { color: ink, callback: (v) => formatAmount(cents(v)) }, grid: { color: grid } },
      },
    },
  } as ChartConfiguration
}
