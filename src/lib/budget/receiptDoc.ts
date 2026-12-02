// The document a stored receipt email is drawn in (plan section 4). The email HTML was cleaned by the receipts Worker at
// ingest and is still treated as hostile here: it goes into an `<iframe sandbox="" srcdoc>` (an empty sandbox gives the frame
// an opaque origin and no scripts, forms, popups or navigation) and this meta CSP blocks every fetch except `data:` images.
// A text original is HTML-escaped into a `<pre>`; nothing the email says becomes markup.

/** The exact CSP the frame gets (a `<meta>` CSP ignores `sandbox` and `frame-ancestors`, which is why the iframe attribute carries the sandbox). */
export const RECEIPT_DOC_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; connect-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

const WRAPPER_CSS =
  'html,body{margin:0;background:#fff;color:#111}' +
  'body{padding:12px;font:14px/1.45 system-ui,sans-serif;overflow-wrap:anywhere}' +
  'img{max-width:100%;height:auto}' +
  'table{max-width:100%}' +
  'pre{white-space:pre-wrap;margin:0}'

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
/** Text as inert markup: `<b>` shows as the characters `<b>`. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c])
}

export interface ReceiptDocInput {
  kind: 'html' | 'text'
  body: string
}

/** The full `srcdoc` for a stored original. Only `kind: 'html'` bodies go in as markup (they were cleaned by the Worker); anything else is escaped text. */
export function buildSrcdoc({ kind, body }: ReceiptDocInput): string {
  const inner = kind === 'html' ? body : `<pre>${escapeHtml(body)}</pre>`
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${RECEIPT_DOC_CSP}">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer">' +
    `<style>${WRAPPER_CSS}</style></head><body>${inner}</body></html>`
  )
}
