import { describe, expect, it, vi } from 'vitest'
import type { GmailPart } from '../src/bodyText'
import {
  HTML_MAX_BYTES,
  IMAGE_MAX_BYTES,
  buildOriginal,
  normalizeCid,
  sanitizeOriginalHtml,
} from '../src/originalHtml'

// Fixtures are made up: example.test, fake merchants, fake amounts, fake image bytes with real magic numbers.
const b64url = (s: string | Uint8Array) =>
  Buffer.from(typeof s === 'string' ? Buffer.from(s, 'utf8') : s).toString('base64url')
const plain = (text: string, extra: Partial<GmailPart> = {}): GmailPart => ({ mimeType: 'text/plain', body: { data: b64url(text) }, ...extra })
const html = (h: string, extra: Partial<GmailPart> = {}): GmailPart => ({ mimeType: 'text/html', body: { data: b64url(h) }, ...extra })
const hdr = (name: string, value: string) => ({ name, value })

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46])
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

function bytesOf(n: number, head: Uint8Array = PNG): Uint8Array {
  const b = new Uint8Array(n)
  b.set(head)
  return b
}
function imagePart(cid: string, bytes: Uint8Array, mimeType = 'image/png', extra: Partial<GmailPart> = {}): GmailPart {
  return {
    mimeType,
    filename: cid + '.png',
    headers: [hdr('Content-ID', `<${cid}>`), hdr('Content-Disposition', 'inline')],
    body: { size: bytes.length, data: b64url(bytes) },
    ...extra,
  }
}
function related(htmlBody: string, ...images: GmailPart[]): GmailPart {
  return { mimeType: 'multipart/related', parts: [html(htmlBody), ...images] }
}

async function htmlOf(htmlBody: string, ...images: GmailPart[]): Promise<string> {
  const r = await buildOriginal(images.length ? related(htmlBody, ...images) : html(htmlBody))
  expect(r?.kind).toBe('html')
  return r!.body!
}

describe('dangerous markup is gone', () => {
  it('drops script, event handlers, iframe, form, link, meta, base, svg and style, keeping the visible text', async () => {
    const out = await htmlOf(
      '<html><head><title>Receipt title</title><meta http-equiv="refresh" content="0;url=http://evil.example.test">' +
        '<link rel="stylesheet" href="http://evil.example.test/x.css"><base href="http://evil.example.test/">' +
        '<style>body{background:url(http://evil.example.test/bg)}</style><script>alert(1)</script></head>' +
        '<body onload="steal()"><p onclick="steal()">Total <b>$9.99</b></p>' +
        '<iframe src="http://evil.example.test/frame">frame fallback</iframe>' +
        '<form action="http://evil.example.test/post"><input name="q" value="x"><button>Send</button></form>' +
        '<svg><circle onload="steal()"/><script>alert(2)</script><text>svg text</text></svg>' +
        '<object data="http://evil.example.test/o"></object><embed src="http://evil.example.test/e"></body></html>',
    )
    for (const bad of ['<script', '<iframe', '<form', '<input', '<button', '<link', '<meta', '<base', '<svg', '<style', '<object', '<embed', '<title', 'onload', 'onclick', 'evil.example.test', 'alert(']) {
      expect(out.toLowerCase()).not.toContain(bad.toLowerCase())
    }
    expect(out).toContain('Total')
    expect(out).toContain('<b>$9.99</b>')
    expect(out).not.toContain('Receipt title')
    expect(out).not.toContain('svg text')
  })

  it('leaves entity-encoded markup as escaped text, never as a tag', async () => {
    const out = await htmlOf('<p>&lt;script&gt;alert(1)&lt;/script&gt; and <noscript><img src="x"><script>boom()</script></noscript></p>')
    expect(out).not.toMatch(/<script/i)
    expect(out).toContain('&lt;script&gt;')
    expect(out).not.toContain('boom')
  })

  it('removes attributes outside the allowlist (class, id, srcset, background, javascript: values)', async () => {
    const out = await htmlOf('<table background="http://evil.example.test/bg.png" class="x" id="y" bgcolor="#fff"><tr><td align="right" data-x="1" onmouseover="steal()">$5.00</td></tr></table>')
    expect(out).toContain('bgcolor="#fff"')
    expect(out).toContain('align="right"')
    for (const bad of ['background=', 'class=', 'id=', 'data-x', 'onmouseover', 'evil.example.test']) expect(out).not.toContain(bad)
  })

  it('keeps font attributes and plain layout tags', async () => {
    const out = await htmlOf('<center><font color="#cc0000" size="2" face="Arial">Sale</font><hr><blockquote>Quoted</blockquote></center>')
    expect(out).toContain('<font color="#cc0000" size="2" face="Arial">Sale</font>')
    expect(out).toContain('<hr />')
    expect(out).toContain('<blockquote>Quoted</blockquote>')
  })
})

describe('links are inert', () => {
  it('turns <a href> into a span with the text and no href', async () => {
    const out = await htmlOf('<p>See <a href="http://track.example.test/r?u=1" target="_blank" onclick="x()" style="color:blue">your order</a> or <a href="javascript:alert(1)">this</a> or <a href="mailto:a@example.test">mail</a></p>')
    expect(out).not.toContain('<a')
    expect(out).not.toContain('href')
    expect(out).not.toContain('track.example.test')
    expect(out).not.toContain('javascript')
    expect(out).not.toContain('target')
    expect(out).toMatch(/<span[^>]*>your order<\/span>/)
    expect(out).toContain('>this</span>')
    expect(out).toContain('>mail</span>')
  })
})

describe('remote images', () => {
  it('removes an http(s) image and keeps its alt text', async () => {
    const out = await htmlOf('<p>Hello <img src="https://cdn.example.test/logo.png" alt="Fake Store logo" width="120"> world <img src="http://cdn.example.test/b.gif" alt="">!</p>')
    expect(out).not.toContain('<img')
    expect(out).not.toContain('example.test')
    expect(out).toContain('Fake Store logo')
  })

  it('keeps the text that follows a dropped image in the same parent', async () => {
    const a = await htmlOf('<p>Hello <img src="https://cdn.example.test/l.png" alt="Logo"> world <img alt="">!</p>')
    expect(a).toContain('Hello')
    expect(a).toContain('Logo')
    expect(a).toContain('world')
    expect(a).toContain('!')
    const b = await htmlOf('<table><tr><td><img src="https://cdn.example.test/l.png" alt="L"><b>Total</b> $5 Order #1234</td></tr></table>')
    expect(b).toContain('<b>Total</b>')
    expect(b).toContain('$5 Order #1234')
  })

  it('removes a 1x1 tracking pixel (attribute size and style size), remote or inline', async () => {
    const out = await htmlOf(
      '<p>Body<img src="https://track.example.test/p.gif" width="1" height="1" alt="">' +
        '<img src="https://track.example.test/q.gif" style="width:1px;height:1px">' +
        '<img src="cid:pixel@example.test" width="1" height="1" alt="px"></p>',
      imagePart('pixel@example.test', PNG),
    )
    expect(out).not.toContain('<img')
    expect(out).not.toContain('track.example.test')
    expect(out).not.toContain('data:')
    expect(out).toContain('Body')
  })

  it('drops relative, protocol-relative and data: images that are not cid parts, even an SVG data: URI', async () => {
    const out = await htmlOf(
      '<p>x<img src="images/a.png" alt="rel"><img src="//cdn.example.test/a.png" alt="proto"><img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" alt="svgdata"><img src="data:image/png;base64,AAAA" alt="pngdata"></p>',
    )
    expect(out).not.toContain('<img')
    expect(out).not.toContain('data:')
    for (const alt of ['rel', 'proto', 'svgdata', 'pngdata']) expect(out).toContain(alt)
  })
})

describe('cid images', () => {
  it('turns a cid image into a data:image/png URL from the fixture part', async () => {
    const out = await htmlOf('<p><img src="cid:logo@example.test" alt="Fake Store" width="120"></p>', imagePart('logo@example.test', PNG))
    expect(out).toContain(`src="data:image/png;base64,${Buffer.from(PNG).toString('base64')}"`)
    expect(out).toContain('alt="Fake Store"')
    expect(out).toContain('width="120"')
  })

  it('matches cid case-insensitively and URL-encoded, and sniffs jpeg by its bytes', async () => {
    const out = await htmlOf('<img src="CID:Logo%40Example.test" alt="a">', imagePart('<logo@example.test>'.slice(1, -1), JPEG, 'image/jpeg'))
    expect(out).toContain('data:image/jpeg;base64,')
    expect(normalizeCid(' <A@B.test> ')).toBe('a@b.test')
  })

  it('drops an SVG cid part (declared svg, or svg bytes under an image/png label)', async () => {
    const out = await htmlOf(
      '<p><img src="cid:a@example.test" alt="decl"><img src="cid:b@example.test" alt="lie"></p>',
      imagePart('a@example.test', SVG, 'image/svg+xml'),
      imagePart('b@example.test', SVG, 'image/png'),
    )
    expect(out).not.toContain('<img')
    expect(out).not.toContain('data:')
    expect(out).not.toContain('<svg')
    expect(out).toContain('decl')
    expect(out).toContain('lie')
  })

  it('drops a cid with no matching part', async () => {
    const out = await htmlOf('<p>t<img src="cid:ghost@example.test" alt="ghost"></p>', imagePart('other@example.test', PNG))
    expect(out).not.toContain('<img')
    expect(out).toContain('ghost')
  })

  it('fetches an attachmentId part through the resolver, only when the HTML references it', async () => {
    const resolve = vi.fn(async () => PNG)
    const part = (cid: string): GmailPart => ({
      mimeType: 'image/png',
      headers: [hdr('Content-ID', `<${cid}>`)],
      body: { size: 16, attachmentId: 'ATT_' + cid },
    })
    const payload = related('<img src="cid:used@example.test" alt="u">', part('used@example.test'), part('unused@example.test'))
    const r = await buildOriginal(payload, resolve)
    expect(r?.body).toContain('data:image/png;base64,')
    expect(resolve).toHaveBeenCalledTimes(1)
    expect((resolve.mock.calls[0] as unknown as [GmailPart])[0].body?.attachmentId).toBe('ATT_used@example.test')
  })

  it('drops the image when the resolver returns nothing or throws, and still returns the html', async () => {
    const part: GmailPart = { mimeType: 'image/png', headers: [hdr('Content-ID', '<x@example.test>')], body: { size: 16, attachmentId: 'A' } }
    const payload = related('<p>Total $1.00 <img src="cid:x@example.test" alt="pic"></p>', part)
    for (const resolve of [async () => null, async (): Promise<Uint8Array> => { throw new Error('boom') }, undefined]) {
      const r = await buildOriginal(payload, resolve)
      expect(r?.kind).toBe('html')
      expect(r?.body).not.toContain('<img')
      expect(r?.body).toContain('Total $1.00')
    }
  })

  it('enforces the per-image cap on the real bytes when the declared size is missing or small', async () => {
    const big = bytesOf(300 * 1024)
    const inline: GmailPart = { mimeType: 'image/png', headers: [hdr('Content-ID', '<a@example.test>')], body: { size: 10, data: b64url(big) } }
    const viaResolver: GmailPart = { mimeType: 'image/png', headers: [hdr('Content-ID', '<b@example.test>')], body: { attachmentId: 'A' } }
    const r = await buildOriginal(related('<p>t<img src="cid:a@example.test"><img src="cid:b@example.test"></p>', inline, viaResolver), async () => big)
    expect(r?.kind).toBe('html')
    expect(r?.body).not.toContain('<img')
  })

  it('does not call the resolver for a part declared larger than the per-image cap', async () => {
    const resolve = vi.fn(async () => PNG)
    const part: GmailPart = { mimeType: 'image/png', headers: [hdr('Content-ID', '<big@example.test>')], body: { size: IMAGE_MAX_BYTES + 1, attachmentId: 'A' } }
    const r = await buildOriginal(related('<p>x<img src="cid:big@example.test"></p>', part), resolve)
    expect(resolve).not.toHaveBeenCalled()
    expect(r?.body).not.toContain('<img')
  })
})

describe('inline styles', () => {
  it('strips url(), expression( and other non-allowlisted declarations', async () => {
    const out = await htmlOf(
      '<div style="background:url(http://evil.example.test/x);color:red">a</div>' +
        '<div style="width:expression(alert(1));font-size:14px">b</div>' +
        '<div style="background-color:#fff;background-image:url(//e.example.test/y)">c</div>' +
        '<div style="color:u\\72l(http://evil.example.test);text-align:center">d</div>' +
        '<div style="position:fixed;top:0;left:0;color:@import;font-family:&quot;Helvetica Neue&quot;, Arial">e</div>' +
        '<div style="margin:0 auto;padding:4px 8px;border:1px solid #ccc;display:block">f</div>' +
        '<div style="display:flex;behavior:url(x.htc);-moz-binding:url(x)">g</div>',
    )
    for (const bad of ['url(', 'expression', 'evil.example.test', 'e.example.test', 'position', 'top:', 'flex', 'behavior', 'binding', '@import', '\\']) {
      expect(out).not.toContain(bad)
    }
    expect(out).toContain('style="color:red"')
    expect(out).toContain('font-size:14px')
    expect(out).toContain('background-color:#fff')
    expect(out).toContain('text-align:center')
    expect(out).toContain('margin:0 auto;padding:4px 8px;border:1px solid #ccc;display:block')
    expect(out).toContain('Helvetica Neue')
  })

  it('keeps a lone safe value and drops a value with a comment, a colon or markup characters', () => {
    const run = (style: string) => sanitizeOriginalHtml(`<p style="${style}">t</p>`, new Map())
    expect(run('color:rgb(1,2,3)')).toContain('color:rgb(1,2,3)')
    expect(run('color:red/* x */')).not.toContain('/*') // postcss drops the comment; nothing of it is emitted
    expect(run('color:re/**/d')).not.toContain('/*')
    expect(run('width:calc(1px:2px)')).not.toContain('style')
    expect(run('font-family:a<b')).not.toContain('style')
  })
})

describe('caps', () => {
  const imgTags = (n: number) => Array.from({ length: n }, (_, i) => `<img src="cid:i${i}@example.test" alt="alt${i}">`).join('')

  it('keeps 8 inline images and drops the 9th, keeping its alt text', async () => {
    const parts = Array.from({ length: 9 }, (_, i) => imagePart(`i${i}@example.test`, bytesOf(100 + i)))
    const out = await htmlOf(`<p>${imgTags(9)}</p>`, ...parts)
    expect(out.match(/<img /g)).toHaveLength(8)
    expect(out).toContain('alt7')
    expect(out).toContain('alt8')
    expect(out).not.toMatch(/<img [^>]*alt="alt8"/)
  })

  it('drops an image over 200 KB and stops adding images past 1 MB in all', async () => {
    const big = imagePart('big@example.test', bytesOf(IMAGE_MAX_BYTES + 1))
    const out1 = await htmlOf('<p>a<img src="cid:big@example.test" alt="big"></p>', big)
    expect(out1).not.toContain('<img')

    const sizes = Array.from({ length: 6 }, () => 190 * 1024) // 1.14 MB: the 6th goes over the 1 MB total
    const parts = sizes.map((n, i) => imagePart(`i${i}@example.test`, bytesOf(n)))
    const out2 = await htmlOf(`<p>${imgTags(6)}</p>`, ...parts)
    expect(out2.match(/<img /g)).toHaveLength(5)
  })

  it('falls from a 600 KB html to the text/plain part', async () => {
    const huge = '<p>' + 'x'.repeat(600 * 1024) + '</p>'
    expect(Buffer.byteLength(huge)).toBeGreaterThan(HTML_MAX_BYTES)
    const r = await buildOriginal({ mimeType: 'multipart/alternative', parts: [plain('Order total $42.17 ref 8841-2290'), html(huge)] })
    expect(r).toEqual({ kind: 'text', body: 'Order total $42.17 ref 8841-2290' })
  })

  it('gives too_large for an oversize html with no text part, and for one past the decode limit', async () => {
    expect(await buildOriginal(html('<p>' + 'y'.repeat(600 * 1024) + '</p>'))).toEqual({ kind: 'too_large' })
    expect(await buildOriginal(html('<p>' + 'y'.repeat(2_000_000) + '</p>'))).toEqual({ kind: 'too_large' })
  })

  it('drops the images when the output would pass 1.5 MB, keeping the html', async () => {
    const filler = '<p>' + 'z'.repeat(400 * 1024) + '</p>'
    const parts = Array.from({ length: 6 }, (_, i) => imagePart(`i${i}@example.test`, bytesOf(180 * 1024)))
    const r = await buildOriginal(related(filler + imgTags(6), ...parts))
    expect(r?.kind).toBe('html')
    expect(r?.body).not.toContain('<img')
    expect(r?.body).not.toContain('data:')
    expect(Buffer.byteLength(r!.body!)).toBeLessThan(1_500_000)
    expect(r!.body).toContain('alt5')
  })

  it('caps the text kind at 100k characters', async () => {
    const r = await buildOriginal(plain('a'.repeat(150_000)))
    expect(r?.kind).toBe('text')
    expect(r?.body?.length).toBe(100_000)
  })
})

describe('text kind', () => {
  it('returns plain-text-only mail as kind text with digits, amounts and urls intact', async () => {
    const body = 'Fake Store order 4412-9087\nCard ending 4242\nTotal: $1,234.56\nTrack: https://track.example.test/o/123456\n'
    const r = await buildOriginal(plain(body))
    expect(r).toEqual({ kind: 'text', body: body.trim() })
  })

  it('returns null when the html holds nothing visible once sanitized and there is no plain part', async () => {
    const r = await buildOriginal(html('<script>1</script><img src="https://t.example.test/p.gif">'))
    expect(r).toBeNull()
  })

  it('strips invisible and bidi control characters from text and html', async () => {
    const rlo = '‮'
    const t = await buildOriginal(plain(`Total ${rlo}$9.99​ done`))
    expect(t?.body).toBe('Total $9.99 done')
    const h = await buildOriginal(html(`<p>Total ${rlo}$9.99​</p>`))
    expect(h?.body).toBe('<p>Total $9.99</p>')
  })

  it('prefers text/html over text/plain in multipart/alternative', async () => {
    const r = await buildOriginal({ mimeType: 'multipart/alternative', parts: [plain('plain version'), html('<p>html version</p>')] })
    expect(r).toEqual({ kind: 'html', body: '<p>html version</p>' })
  })

  it('returns null for nothing readable, a malformed payload or an attachment-only message', async () => {
    expect(await buildOriginal(null)).toBeNull()
    expect(await buildOriginal({} as GmailPart)).toBeNull()
    expect(await buildOriginal({ mimeType: 'multipart/mixed', parts: [{ mimeType: 'application/pdf', filename: 'r.pdf', body: { attachmentId: 'A' } }] })).toBeNull()
    expect(await buildOriginal({ mimeType: 'text/plain', filename: 'notes.txt', body: { data: b64url('attached') } })).toBeNull()
  })
})

describe('charset and transfer decoding', () => {
  it('decodes quoted-printable iso-8859-1 html and plain', async () => {
    const qpHtml = html('<p>Caf=E9 total=A0=2412.00 =E2=82 </p>', {
      headers: [hdr('Content-Type', 'text/html; charset="iso-8859-1"'), hdr('Content-Transfer-Encoding', 'quoted-printable')],
    })
    const r = await buildOriginal(qpHtml)
    expect(r?.kind).toBe('html')
    expect(r?.body).toContain('Café total')
    expect(r?.body).toContain('$12.00')

    const qpPlain = plain('Caf=E9 =\r\ncr=E8me =A31.50', {
      headers: [hdr('Content-Type', 'text/plain; charset=iso-8859-1'), hdr('Content-Transfer-Encoding', 'quoted-printable')],
    })
    const t = await buildOriginal(qpPlain)
    expect(t).toEqual({ kind: 'text', body: 'Café crème £1.50' })
  })

  it('decodes utf-8 by default', async () => {
    const r = await buildOriginal(html('<p>Crème brûlée — 5€</p>'))
    expect(r?.body).toContain('Crème brûlée')
    expect(r?.body).toContain('5€')
  })
})

describe('output hygiene', () => {
  it('never lets a hostile document produce an active construct', async () => {
    const hostile =
      '<!DOCTYPE html><!--[if gte mso 9]><script>x</script><![endif]--><p>a<scr<script>ipt>alert(1)</scr</script>ipt>' +
      '<img src=x onerror=alert(1)><img/src="x"/onerror="alert(2)"><a href=" javascript:alert(3)">j</a>' +
      '<div style="x:y" onfocus=alert(4) autofocus tabindex=1>d</div><math><mtext><table><mglyph><style><img src=x onerror=alert(5)>' +
      '<textarea></textarea><img src="data:text/html,<script>alert(6)</script>">'
    const r = await buildOriginal(html(hostile))
    expect(r?.kind).toBe('html')
    const out = r?.body ?? ''
    expect(out).not.toMatch(/<\s*(?:script|style|iframe|svg|math|link|meta|base|form|a)\b/i)
    expect(out).not.toMatch(/\son\w+\s*=/i)
    expect(out).not.toMatch(/javascript:/i)
    expect(out).not.toContain('data:')
  })
})
