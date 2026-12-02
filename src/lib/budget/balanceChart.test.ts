import { describe, expect, it } from 'vitest'
import { PALETTE } from '../charts'
import { balanceLineConfig, seriesEmpty } from './balanceChart'

const HIST = [{ asOf: '2026-01-01', balanceCents: 10000 }, { asOf: '2026-02-01', balanceCents: 8000 }]

describe('balanceLineConfig single series (unchanged)', () => {
  it('draws one orange filled line with no legend', () => {
    const c = balanceLineConfig(HIST, false)
    const ds = c.data.datasets
    expect(ds).toHaveLength(1)
    expect(ds[0].data).toEqual([100, 80])
    expect(ds[0]).toMatchObject({ borderColor: '#E0722C', fill: true, pointRadius: 3 })
    expect(ds[0]).not.toHaveProperty('label')
    expect(c.options?.plugins?.legend?.display).toBe(false)
  })
})

describe('balanceLineConfig multi series', () => {
  const series = [
    { label: 'Early', points: [{ day: '2026-01-01', cents: 100 }, { day: '2026-01-02', cents: 200 }, { day: '2026-01-03', cents: 300 }] },
    { label: 'Late', points: [{ day: '2026-01-03', cents: 5000 }] },
    { label: 'Nothing', points: [] },
  ]
  const c = balanceLineConfig([], true, series)
  const ds = c.data.datasets as unknown as Array<{ label: string; data: Array<number | null>; borderColor: string; spanGaps: boolean }>

  it('labels each line, uses palette colours and shows a legend', () => {
    expect(ds.map((d) => d.label)).toEqual(['Early', 'Late', 'Nothing'])
    expect(ds.map((d) => d.borderColor)).toEqual([PALETTE[0], PALETTE[1], PALETTE[2]])
    expect(c.options?.plugins?.legend?.display).toBe(true)
  })
  it('leaves a gap (null, never zero) where a series has no point', () => {
    expect(ds[0].data).toEqual([1, 2, 3])
    expect(ds[1].data).toEqual([null, null, 50])
    expect(ds.every((d) => d.spanGaps === false)).toBe(true)
  })
  it('keeps an empty series as an all-null line', () => {
    expect(ds[2].data).toEqual([null, null, null])
  })
  it('honours an explicit colour', () => {
    const d = balanceLineConfig([], false, [{ label: 'X', color: '#123456', points: [{ day: '2026-01-01', cents: 1 }] }]).data.datasets[0]
    expect((d as { borderColor: string }).borderColor).toBe('#123456')
  })
  it('seriesEmpty is true only when no series has a point', () => {
    expect(seriesEmpty([{ label: 'a', points: [] }])).toBe(true)
    expect(seriesEmpty(series)).toBe(false)
    expect(balanceLineConfig([], false, [{ label: 'a', points: [] }]).data.labels).toEqual([])
  })
})
