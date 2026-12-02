/// <reference types="@cloudflare/workers-types" />
//
// POST /api/budget/email/consent (no body): the signed-in person accepts the current consent wording for the Gmail
// connection they already own, with no Google round trip. One parameterised UPDATE of their own row, only while it is
// active or paused (never revoked or needing a reconnect, which go through Connect). It never lowers the version and
// is idempotent: a second call changes nothing but still answers 200. No such row: 404 `not_connected`.
// The allowlist (403) and same-origin checks run before this, in defineRoute and the scoped middleware.

import { budgetJson } from '../../../_lib/budgetAccess'
import { defineRoute } from '../../../_lib/budgetDb'
import { CONSENT_VERSION } from '../../../_lib/gmailConnect'

export const onRequest = defineRoute({
  POST: async (ctx) => {
    const db = ctx.env.BUDGET_DB!
    const now = new Date().toISOString()
    const r = await db
      .prepare(
        `UPDATE email_connections
            SET consented_at = CASE WHEN consent_version < ?1 THEN ?2 ELSE consented_at END,
                updated_at = CASE WHEN consent_version < ?1 THEN ?2 ELSE updated_at END,
                consent_version = MAX(consent_version, ?1)
          WHERE owner_email = ?3 AND status IN ('active', 'paused')`,
      )
      .bind(CONSENT_VERSION, now, ctx.data.budgetEmail!)
      .run()
    if (!r.meta.changes) return budgetJson(404, { error: 'not_connected' })
    return budgetJson(200, { ok: true, consentVersion: CONSENT_VERSION })
  },
})
