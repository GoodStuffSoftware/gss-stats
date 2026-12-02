/// <reference types="@cloudflare/workers-types" />
//
// GET /api/budget/assets/trend?person=&from=&to=: net worth, assets and debts per day, in one D1 batch. With no `from` and
// `to` the range is the last 90 days; parseRange caps any range at MAX_RANGE_DAYS and answers 400 for a bad date or from > to.

import { budgetJson } from '../../../_lib/budgetAccess'
import { loadAssetTrend } from '../../../_lib/assetsDb'
import { defineRoute, parsePerson, parseRange } from '../../../_lib/budgetDb'

/** Days in the default range (today and the 89 before it). */
export const DEFAULT_TREND_DAYS = 90
const DAY_MS = 86_400_000

export const onRequest = defineRoute({
  GET: async (ctx) => {
    const sp = new URL(ctx.request.url).searchParams
    const person = parsePerson(sp)
    let range: { from: string; to: string }
    if (!sp.has('from') && !sp.has('to')) {
      const now = Date.now()
      range = { from: new Date(now - (DEFAULT_TREND_DAYS - 1) * DAY_MS).toISOString().slice(0, 10), to: new Date(now).toISOString().slice(0, 10) }
    } else range = parseRange(sp)
    return budgetJson(200, await loadAssetTrend(ctx.env.BUDGET_DB!, ctx.data.budgetEmail!, person, range.from, range.to))
  },
})
