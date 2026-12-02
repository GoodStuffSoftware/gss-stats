// The email frame's document: the exact CSP, the wrapper CSS, and text that stays text.
import { describe, expect, it } from 'vitest'
import { RECEIPT_DOC_CSP, buildSrcdoc, escapeHtml } from './receiptDoc'

const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; connect-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

describe('buildSrcdoc', () => {
  it('carries the exact CSP string in a meta tag', () => {
    expect(RECEIPT_DOC_CSP).toBe(CSP)
    const doc = buildSrcdoc({ kind: 'html', body: '<p>Hi</p>' })
    expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`)
  })
  it('is a full document with charset, viewport, no-referrer and the wrapper CSS', () => {
    const doc = buildSrcdoc({ kind: 'html', body: '<p>Hi</p>' })
    expect(doc.startsWith('<!doctype html><html><head><meta charset="utf-8">')).toBe(true)
    expect(doc).toContain('<meta name="viewport" content="width=device-width,initial-scale=1">')
    expect(doc).toContain('<meta name="referrer" content="no-referrer">')
    expect(doc).toContain('html,body{margin:0;background:#fff;color:#111}')
    expect(doc).toContain('pre{white-space:pre-wrap;margin:0}')
    expect(doc.endsWith('<p>Hi</p></body></html>')).toBe(true)
  })
  it('html bodies go in as markup (the Worker cleaned them)', () => {
    expect(buildSrcdoc({ kind: 'html', body: '<b>Total</b>' })).toContain('<body><b>Total</b></body>')
  })
  it('text bodies are escaped inside a pre: <b> shows literally and nothing becomes markup', () => {
    const doc = buildSrcdoc({ kind: 'text', body: '<b>Total</b> & <script>alert("x")</script> \'q\'' })
    expect(doc).toContain('<pre>&lt;b&gt;Total&lt;/b&gt; &amp; &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &#39;q&#39;</pre>')
    expect(doc).not.toContain('<b>Total')
    expect(doc).not.toContain('<script>')
  })
  it('escapeHtml covers the five characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
  })
})
