// The history read's partition by account purpose (ADR 0015). Made-up merchants only.
import { describe, expect, it } from 'vitest'
import { historyFromEnds, historyFromRows, type CutLookups } from './historyRead'

const evidence = (category_id: string, purpose?: string) => ({
  merchant_key: 'zebra-widgets', merchant_name: 'Zebra Widgets', category_id, category_source: 'manual', by_key: 1, n: 2, ...(purpose ? { purpose } : {}),
})
const counted = (h: ReturnType<typeof historyFromRows>) => Object.fromEntries(h.byKey.get('zebra-widgets')?.byCategory ?? [])

describe('history and the account purpose', () => {
  it('history is partitioned by purpose', () => {
    const rows = [evidence('shopping', 'personal'), evidence('bu-supplies', 'business')]
    expect(counted(historyFromRows(rows))).toEqual({ shopping: 2 })
    expect(counted(historyFromRows(rows, 'business'))).toEqual({ 'bu-supplies': 2 })
  })

  it('entries with no purpose count personal', () => {
    const rows = [evidence('shopping')]
    expect(counted(historyFromRows(rows))).toEqual({ shopping: 2 })
    expect(counted(historyFromRows(rows, 'business'))).toEqual({})
  })

  it('the statement read skips other-purpose entries and marks a cut lookup that held them', () => {
    const rows = [{ v: 'zebra-widgets', by_key: 1, merchant_name: null, lo: JSON.stringify([[1, 'bu-supplies', 'manual', 'shop-card']]), hi: JSON.stringify([[9, 'shopping', 'manual']]) }]
    const newCut = (): Required<CutLookups> => ({ byKey: new Set(), byName: new Set(), mixed: { byKey: new Set(), byName: new Set() } })
    for (const [purpose, want] of [['personal', { shopping: 1 }], ['business', { 'bu-supplies': 1 }]] as const) {
      const cut = newCut()
      expect(counted(historyFromEnds(rows, cut, purpose, new Set(['shop-card'])))).toEqual(want)
      expect([...cut.mixed.byKey]).toEqual(['zebra-widgets'])
    }
  })
})
