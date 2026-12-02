// Gmail message payload -> the stored, sanitized original of a receipt email (lightbox plan section 4, "Ingest").
// Pure apart from the optional attachment resolver the caller passes in (S2 wires gmail.getAttachment to it).
// The email is untrusted input: everything that leaves here went through an allowlist (sanitize-html, htmlparser2,
// no DOM), and the browser adds a second layer (sandboxed iframe with an empty sandbox + a meta CSP).
//
// Result: { kind: 'html', body } | { kind: 'text', body } | { kind: 'too_large' }, or null when the message has
// no readable body at all (nothing worth keeping).
//
// Rules (plan section 4, steps 1-7):
//   - prefer text/html, else text/plain; html over 512 KB decoded falls to the text/plain part, else 'too_large'
//   - links are inert (<a> becomes <span>, href dropped); remote images are dropped with their alt text kept
//   - the only images kept are inline cid: parts (png, jpeg, gif, webp by magic bytes, never SVG) as data: URLs:
//     at most 8, each at most 200 KB, at most 1 MB in all
//   - output over 1.5 MB drops the images; still over falls to text; still over is 'too_large'
//   - text kind keeps digits and URLs (no masking), at most 100k chars, rendered escaped by the client
import sanitizeHtml from 'sanitize-html'
import {
  type GmailPart,
  INVISIBLE,
  b64urlToBytes,
  header,
  htmlToText,
  isAttachment,
  looksLikeHtml,
  partText,
} from './bodyText'

export type OriginalKind = 'html' | 'text' | 'too_large'
export interface OriginalResult {
  kind: OriginalKind
  body?: string
}

/** Fetches the bytes of a cid part whose data is not inline (S2: gmail.getAttachment). Null or a throw drops the image. */
export type CidResolver = (part: GmailPart) => Promise<Uint8Array | null | undefined> | Uint8Array | null | undefined

export const HTML_MAX_BYTES = 512 * 1024 // decoded, before sanitizing
export const OUTPUT_MAX_BYTES = 1_500_000
export const TEXT_MAX_CHARS = 100_000
export const IMAGE_MAX_COUNT = 8
export const IMAGE_MAX_BYTES = 200 * 1024 // each, decoded
export const IMAGES_TOTAL_MAX_BYTES = 1024 * 1024 // all, decoded

const MAX_PARTS = 60
const MAX_DEPTH = 10
const MAX_ALT_CHARS = 200
const MAX_STYLE_VALUE_CHARS = 200

// ---------- MIME walk ----------

interface Found {
  html: GmailPart | null // the first non-blank text/html part
  plain: GmailPart[] // every non-blank text/plain part, in order
  cids: Map<string, GmailPart> // normalized Content-ID -> image part (first wins)
}

const RASTER_MIME = /^image\/(?:png|jpe?g|gif|webp)$/i

/** Content-ID header value to the key an HTML `cid:` reference uses: angle brackets off, lower case. */
export function normalizeCid(raw: string): string {
  let s = raw.trim()
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1)
  return s.trim().toLowerCase()
}

function cidFromSrc(src: string): string | null {
  const m = /^\s*cid:(.*)$/is.exec(src)
  if (!m) return null
  let id = m[1]
  try {
    id = decodeURIComponent(id)
  } catch {
    // keep the raw form
  }
  return normalizeCid(id) || null
}

function walkParts(root: GmailPart): Found {
  const found: Found = { html: null, plain: [], cids: new Map() }
  let count = 0
  const visit = (part: GmailPart, depth: number): void => {
    if (!part || typeof part !== 'object' || depth > MAX_DEPTH || count >= MAX_PARTS) return
    count++
    const mime = (part.mimeType ?? '').toLowerCase()
    if (mime.startsWith('multipart/') || (!mime && part.parts)) {
      for (const k of (part.parts ?? []).slice(0, MAX_PARTS)) visit(k, depth + 1)
      return
    }
    const cid = header(part, 'content-id')
    if (cid && RASTER_MIME.test(mime)) {
      const key = normalizeCid(cid)
      if (key && !found.cids.has(key)) found.cids.set(key, part)
      return
    }
    if (isAttachment(part)) return
    if (mime === 'text/html') {
      if (!found.html && part.body?.data && partText(part).trim()) found.html = part
    } else if (mime === 'text/plain' || (!mime && part.body?.data)) {
      if (part.body?.data) found.plain.push(part)
    }
  }
  visit(root, 0)
  return found
}

// ---------- text kind ----------

function cleanText(raw: string): string {
  return raw
    .replace(INVISIBLE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, TEXT_MAX_CHARS)
    .toWellFormed()
}

/** The readable text of the message: the text/plain parts when there are any, else the HTML run through the
 *  bodyText scanner. No URL stripping and no digit masking: this is for a person to read, not for the model. */
function textOf(found: Found, htmlSource: string | null): string {
  const parts: string[] = []
  for (const p of found.plain) {
    const t = partText(p)
    if (!t.trim()) continue
    parts.push(looksLikeHtml(t) ? htmlToText(t) : t)
  }
  const joined = cleanText(parts.join('\n'))
  if (joined) return joined
  return htmlSource ? cleanText(htmlToText(htmlSource)) : ''
}

// ---------- images ----------

function sniffImageMime(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif'
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  )
    return 'image/webp'
  return null
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Raster bytes by normalized cid for the cids the HTML references. Inline data is used as it is; an attachmentId
 *  part goes to the resolver. A part that is too big, unreadable or not a raster image (by its bytes) is left out. */
async function resolveCidImages(
  found: Found,
  html: string,
  resolve: CidResolver | undefined,
): Promise<Map<string, { mime: string; b64: string; bytes: number }>> {
  const out = new Map<string, { mime: string; b64: string; bytes: number }>()
  const wanted: string[] = []
  for (const m of html.matchAll(/cid:([^"'\s<>)]{1,200})/gi)) {
    const key = cidFromSrc('cid:' + m[1])
    if (key && !wanted.includes(key) && found.cids.has(key)) wanted.push(key)
    if (wanted.length >= IMAGE_MAX_COUNT) break
  }
  for (const key of wanted) {
    const part = found.cids.get(key)!
    const declared = part.body?.size
    if (typeof declared === 'number' && declared > IMAGE_MAX_BYTES) continue
    let bytes: Uint8Array | null | undefined
    try {
      if (part.body?.data) {
        if (part.body.data.length > Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 8) continue
        bytes = b64urlToBytes(part.body.data)
      } else if (part.body?.attachmentId && resolve) {
        bytes = await resolve(part)
      }
    } catch {
      bytes = null
    }
    if (!bytes || bytes.length === 0 || bytes.length > IMAGE_MAX_BYTES) continue
    const mime = sniffImageMime(bytes)
    if (!mime) continue
    out.set(key, { mime, b64: toBase64(bytes), bytes: bytes.length })
  }
  return out
}

// ---------- sanitize ----------

const ALLOWED_TAGS = [
  'b', 'blockquote', 'br', 'caption', 'center', 'code', 'col', 'colgroup', 'dd', 'div', 'dl', 'dt', 'em', 'font',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 's', 'small', 'span', 'strike',
  'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
]
// 'a' is not listed: transformTags turns it into a span before the allowlist check, so no anchor can reach the output.
// Contents dropped with the tag. xmp, option, svg and math go beyond the plan's list: xmp is raw text for htmlparser2
// (sanitize-html's own default list has it), and svg/math/option text is junk that is never a receipt.
const NON_TEXT_TAGS = ['script', 'style', 'title', 'textarea', 'noscript', 'head', 'template', 'xmp', 'option', 'svg', 'math']

const GLOBAL_ATTRS = ['align', 'valign', 'width', 'height', 'bgcolor', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'dir', 'style']

// A CSS value is kept only when it is made of plain characters (no ':', ';', '\', '@', '<', '&', braces) and has no
// url(, expression, image-set, comment or binding. Every allowed property uses this.
const SAFE_CSS_VALUE = new RegExp(
  `^(?![\\s\\S]*(?:url\\s*\\(|expression|image-set|\\/\\*|-moz-binding|behavior))[\\w\\s#.,%()'"+\\-/!*]{1,${MAX_STYLE_VALUE_CHARS}}$`,
  'i',
)
const DISPLAY_VALUE = /^\s*(?:none|block|inline|inline-block|table|table-cell|table-row)\s*$/i
const SAFE_CSS_PROPS = [
  'color', 'background-color', 'text-align', 'vertical-align', 'font-size', 'font-weight', 'font-style', 'font-family',
  'text-decoration', 'line-height', 'width', 'max-width', 'height',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-color', 'border-style', 'border-width', 'border-collapse', 'border-spacing', 'border-radius',
]
const ALLOWED_STYLES: Record<string, Record<string, RegExp[]>> = {
  '*': { ...Object.fromEntries(SAFE_CSS_PROPS.map((p) => [p, [SAFE_CSS_VALUE]])), display: [DISPLAY_VALUE] },
}

const TINY_STYLE = /(?:^|;)\s*(?:width|height)\s*:\s*[01](?:px)?\s*(?:;|$)/i

function isTinyImage(attribs: Record<string, string>): boolean {
  for (const k of ['width', 'height']) {
    const v = attribs[k]
    if (v !== undefined && /^\s*\d+(?:px)?\s*$/i.test(v) && parseInt(v, 10) <= 2) return true
  }
  return attribs.style ? TINY_STYLE.test(attribs.style) : false
}


/** Allowlist sanitizer. `images` maps normalized cid -> bytes already resolved and size-checked; pass an empty map
 *  to drop every image. Counts and byte budgets apply per call. */
export function sanitizeOriginalHtml(
  html: string,
  images: Map<string, { mime: string; b64: string; bytes: number }>,
): string {
  let used = 0
  let usedBytes = 0
  const out = sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    nonTextTags: NON_TEXT_TAGS,
    allowedAttributes: { '*': GLOBAL_ATTRS, img: ['src', 'alt', 'width', 'height'], font: ['color', 'size', 'face'] },
    allowedStyles: ALLOWED_STYLES,
    allowedSchemes: [],
    allowedSchemesByTag: { img: ['data'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    nestingLimit: 60,
    transformTags: {
      // Inert links: the text stays, the href and every other attribute go.
      a: () => ({ tagName: 'span', attribs: {} }),
      img: (_tag, attribs) => {
        const alt = (attribs.alt ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ALT_CHARS)
        // An allowed tag (span) carrying the alt text: a skipped tag would set sanitize-html's addedText flag and
        // swallow the text that follows the image in the same parent.
        const drop = { tagName: 'span', attribs: {}, text: alt }
        const cid = cidFromSrc(attribs.src ?? '')
        const img = cid ? images.get(cid) : undefined
        if (!img || isTinyImage(attribs) || used >= IMAGE_MAX_COUNT || usedBytes + img.bytes > IMAGES_TOTAL_MAX_BYTES) {
          return drop
        }
        used++
        usedBytes += img.bytes
        const kept: Record<string, string> = { src: `data:${img.mime};base64,${img.b64}`, alt }
        if (attribs.width) kept.width = attribs.width
        if (attribs.height) kept.height = attribs.height
        if (attribs.style) kept.style = attribs.style
        return { tagName: 'img', attribs: kept }
      },
    },
  })
  return out.replace(INVISIBLE, '')
}

function hasVisibleContent(sanitized: string): boolean {
  return /<img\b/i.test(sanitized) || sanitized.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/g, '').length > 0
}

const byteLength = (s: string): number => new TextEncoder().encode(s).length

// ---------- entry point ----------

/** Builds the stored original from a Gmail message payload. `resolve` supplies the bytes of cid parts that carry an
 *  attachmentId (it is called only for images the HTML references, at most 8, and never for a part declared over the
 *  per-image cap). Never throws on malformed input; a payload with nothing readable gives null. */
export async function buildOriginal(
  payload: GmailPart | null | undefined,
  resolve?: CidResolver,
): Promise<OriginalResult | null> {
  if (!payload || typeof payload !== 'object') return null
  try {
    const found = walkParts(payload)
    const htmlRaw = found.html ? partText(found.html) : ''
    const htmlBytes = htmlRaw ? byteLength(htmlRaw) : 0
    const htmlOk = htmlRaw.trim().length > 0 && htmlBytes <= HTML_MAX_BYTES
    const htmlTooBig = htmlBytes > HTML_MAX_BYTES

    let oversize = htmlTooBig
    if (htmlOk) {
      const images = await resolveCidImages(found, htmlRaw, resolve)
      let body = sanitizeOriginalHtml(htmlRaw, images)
      if (byteLength(body) > OUTPUT_MAX_BYTES) body = sanitizeOriginalHtml(htmlRaw, new Map())
      if (byteLength(body) <= OUTPUT_MAX_BYTES) {
        if (hasVisibleContent(body)) return { kind: 'html', body }
      } else oversize = true
    }

    // Text: the plain parts, or (HTML within the cap that sanitized to nothing or to too much) the HTML as text.
    const text = textOf(found, htmlOk ? htmlRaw : null)
    if (text) return { kind: 'text', body: text }
    if (oversize) return { kind: 'too_large' }
    return null
  } catch {
    return null
  }
}
