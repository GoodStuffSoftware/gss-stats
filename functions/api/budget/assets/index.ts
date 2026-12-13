/// <reference types="@cloudflare/workers-types" />
//
// GET /api/budget/assets?person=: the Assets summary (assets by type, debts, net worth) in one D1 batch plus one separate read (the saved returns).
// `canEdit` on a linked row is true only for the Item's owner; owner_email never leaves the server.

import { budgetJson } from '../../../_lib/budgetAccess'
import { loadAssets } from '../../../_lib/assetsDb'
import { defineRoute, parsePerson } from '../../../_lib/budgetDb'

export const onRequest = defineRoute({
  GET: async (ctx) => {
    const person = parsePerson(new URL(ctx.request.url).searchParams) // regex-checks the id; loadAssets checks it exists
    return budgetJson(200, await loadAssets(ctx.env.BUDGET_DB!, ctx.data.budgetEmail!, person))
  },
})
