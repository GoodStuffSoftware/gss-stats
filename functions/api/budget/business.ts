/// <reference types="@cloudflare/workers-types" />
//
// GET /api/budget/business?year=YYYY&person= (docs/adr/0015-business-accounts.md): the Business page's year to date, over
// business accounts only. Spending per Schedule C line (every line, zero when none, then Uncategorized), money received
// (line 1), and owner draws and contributions: a transfer on a business account, paired to a household account or to nothing.
// A move between two business accounts is listed and counted in neither total. Every tax figure is an estimate, not tax
// advice (`note`).

import { budgetJson } from '../../_lib/budgetAccess'
import { defineRoute, parseBusinessQuery, runBusinessYear } from '../../_lib/budgetDb'

export const onRequest = defineRoute({
  GET: async (ctx) => {
    const today = new Date().toISOString().slice(0, 10)
    const q = parseBusinessQuery(new URL(ctx.request.url).searchParams, today)
    return budgetJson(200, await runBusinessYear(ctx.env.BUDGET_DB!, q, today))
  },
})
