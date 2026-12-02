/// <reference types="@cloudflare/workers-types" />
//
// GET /api/budget/email/receipts/<id>/original: the kept, sanitized copy of a receipt email, as JSON for the lightbox to render
// in a sandboxed frame (plan: receipts-lightbox section 2). Who may: the mailbox owner, or (RECEIPTS_SHARE not `none`,
// RECEIPTS_ORIGINAL_SHARE `both`, off by default: the copy is the owner's mail) another listed person once the receipt is applied
// (`mayViewOriginal`). The photo var RECEIPTS_IMAGE_SHARE does not apply. A bad id, a
// missing receipt and a receipt the caller may not see are the same 404. A caller off the allowlist is 403 (the budget middleware
// and `defineRoute`). The answer is JSON with `nosniff`, so it never renders as a page if opened directly.
//
// Worker contract (the receipts Worker, `GET /original?id=<rid>`, over the service binding; it carries the same X-Budget-Email
// identity header and allowlist re-check as /upload and /image):
//   200 {kind: 'html' | 'text', body: string}
//   404 {code: 'pending' | 'expired' | 'gone' | 'too_large' | 'not_found'}
// Both pass through (rebuilt from those fields only). Anything else, or a failed call, is 502 {code: 'unavailable'}.

import { defineRoute } from '../../../../../_lib/budgetDb'
import { RECEIPT_ID_RE, mayViewOriginal } from '../../../../../_lib/receiptsDb'
import { callWorker, originalShareBoth, readCapped, type UploadsEnv } from '../../../../../_lib/receiptUploads'
import { shareMode } from '../../links'

export const ORIGINAL_HEADERS = {
  'Content-Type': 'application/json',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'private, no-store',
} as const

/** The Worker keeps at most ~600 KB of HTML (plus inline images); anything past this cap is not a good answer. */
const MAX_WORKER_BODY_BYTES = 3_000_000
const KINDS = new Set(['html', 'text'])
const MISSING_CODES = new Set(['pending', 'expired', 'gone', 'too_large', 'not_found'])

const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: ORIGINAL_HEADERS })
const notFoundReply = (): Response => reply(404, { code: 'not_found' })
const unavailable = (): Response => reply(502, { code: 'unavailable' })

export const onRequest = defineRoute({
  GET: async (ctx) => {
    const env = ctx.env as UploadsEnv
    const id = String((ctx.params as Record<string, unknown>).id ?? '')
    if (!RECEIPT_ID_RE.test(id)) return notFoundReply()
    const email = ctx.data.budgetEmail!
    if (!(await mayViewOriginal(env.BUDGET_DB!, id, email, shareMode(env.RECEIPTS_SHARE) !== 'none', originalShareBoth(env.RECEIPTS_ORIGINAL_SHARE)))) return notFoundReply()
    try {
      const res = await callWorker(env, `/original?id=${id}`, { method: 'GET' }, email)
      if (res.status === 200 || res.status === 404) {
        const bytes = await readCapped(res.body, MAX_WORKER_BODY_BYTES)
        const data = bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>) : null
        if (data && res.status === 200 && typeof data.kind === 'string' && KINDS.has(data.kind) && typeof data.body === 'string') return reply(200, { kind: data.kind, body: data.body })
        if (data && res.status === 404) return typeof data.code === 'string' && MISSING_CODES.has(data.code) ? reply(404, { code: data.code }) : notFoundReply()
      }
    } catch {
      // a binding failure, a timeout or an unreadable answer: unavailable, below
    }
    return unavailable()
  },
})
