// @vitest-environment happy-dom
// The receipt lightbox: each case's content and every fallback line. Made-up stores, ids and mail.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ReceiptLightbox from './ReceiptLightbox.vue'
import src from './ReceiptLightbox.vue?raw'
import type { ReceiptLink } from '../../lib/budget/receiptsClient'
import type { ReceiptView } from '../../lib/budget/receiptView'

const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; connect-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"
const ORIG = '/api/budget/email/receipts/r0123456789abcdef/original'
const GMAIL_ID = '18c0ffee12345678'

const fetchMock = vi.fn()
let wrapper: VueWrapper | null = null
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  document.body.style.overflow = ''
  vi.unstubAllGlobals()
})

function reply(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
}
function link(over: Partial<ReceiptLink> = {}): ReceiptLink {
  return { merchant: 'Corner Shop', date: '2024-10-05', totalCents: 1234, taxCents: null, currency: 'USD', orderRef: null, cardLast4: null, items: [], source: 'email', ...over }
}
const view = (id: string, over: Partial<ReceiptLink> = {}): ReceiptView => ({ txnId: id, label: `Shop ${id}`, link: link(over) })
const emailView = (over: Partial<ReceiptLink> = {}) => view('t1', { source: 'email', originalUrl: ORIG, gmailMsgId: GMAIL_ID, ...over })

async function open(items: ReceiptView[], index = 0, props: Record<string, unknown> = {}) {
  wrapper = mount(ReceiptLightbox as never, { props: { items, index, ...props }, attachTo: document.body } as never) as unknown as VueWrapper
  await flushPromises()
  return wrapper
}
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const text = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ').trim()

describe('ReceiptLightbox: email with an original', () => {
  it('shows the email frame for a link shaped exactly like the links route output for an owner email receipt', async () => {
    reply({ kind: 'html', body: '<p>Thanks for your order</p>' })
    const routeShaped: ReceiptLink = {
      merchant: 'Corner Shop', date: '2024-10-05', totalCents: 1234, taxCents: 100, currency: 'USD', orderRef: '111-222', cardLast4: '4242',
      items: [{ description: 'first item', quantity: 2, amountCents: 934, categoryId: null, category: null }],
      source: 'email', gmailMsgId: GMAIL_ID, originalUrl: ORIG,
    }
    await open([{ txnId: 't1', label: 'Shop t1', link: routeShaped }])
    expect(fetchMock.mock.calls[0][0]).toBe(ORIG)
    expect(q('receipt-email-frame')).not.toBeNull()
  })

  it('shows the original in a sandboxed frame: empty sandbox, the exact CSP in srcdoc, no referrer', async () => {
    reply({ kind: 'html', body: '<p>Thanks for your order</p>' })
    await open([emailView()])
    expect(fetchMock.mock.calls[0][0]).toBe(ORIG)
    const frame = q('receipt-email-frame') as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.hasAttribute('allow-scripts') || frame.hasAttribute('allow-same-origin')).toBe(false)
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(frame.getAttribute('title')).toBe('Original receipt email from Corner Shop')
    const doc = frame.getAttribute('srcdoc') ?? frame.srcdoc
    expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`)
    expect(doc).toContain('<p>Thanks for your order</p>')
    expect(q('receipt-card')).toBeNull()
  })
  it('a text original is escaped: <b> shows literally', async () => {
    reply({ kind: 'text', body: 'Total <b>$12.34</b>' })
    await open([emailView()])
    const doc = (q('receipt-email-frame') as HTMLIFrameElement).getAttribute('srcdoc')!
    expect(doc).toContain('<pre>Total &lt;b&gt;$12.34&lt;/b&gt;</pre>')
    expect(doc).not.toContain('<b>$12.34')
  })
  it('shows a loading line until the original arrives', async () => {
    let done!: (r: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (done = r)))
    wrapper = mount(ReceiptLightbox as never, { props: { items: [emailView()], index: 0 }, attachTo: document.body } as never) as unknown as VueWrapper
    await flushPromises()
    expect(q('receipt-loading')).not.toBeNull()
    expect(q('receipt-card')).toBeNull()
    done(new Response(JSON.stringify({ kind: 'text', body: 'x' }), { status: 200 }))
    await flushPromises()
    expect(q('receipt-loading')).toBeNull()
    expect(q('receipt-email-frame')).not.toBeNull()
  })
  it('offers Open in Gmail beside the frame when the receipt has a Gmail id, and none without', async () => {
    reply({ kind: 'text', body: 'x' })
    await open([emailView()])
    expect(q('receipt-gmail')!.getAttribute('href')).toBe(`https://mail.google.com/mail/#all/${GMAIL_ID}`)
    wrapper!.unmount()
    document.body.innerHTML = ''
    reply({ kind: 'text', body: 'x' })
    await open([emailView({ gmailMsgId: undefined })])
    expect(q('receipt-gmail')).toBeNull()
  })

  const LINES: [string, string][] = [
    ['pending', 'The original email is still being copied from Gmail. Check back later.'],
    ['expired', 'Original emails are kept for 6 months; this one has been deleted.'],
    ['gone', 'The original email is no longer in Gmail.'],
    ['too_large', 'The original email is too large to keep.'],
  ]
  it.each(LINES)('a 404 %s shows its line and the card, no frame and no Retry', async (code, line) => {
    reply({ code }, 404)
    await open([emailView()])
    expect(text('receipt-note')).toBe(line)
    expect(q('receipt-card')).not.toBeNull()
    expect(q('receipt-card')!.textContent).toContain('Corner Shop')
    expect(q('receipt-email-frame')).toBeNull()
    expect(q('receipt-retry')).toBeNull()
  })
  it('a 502 shows "Couldn\'t load the original." with the card and Retry; Retry refetches', async () => {
    reply({ code: 'unavailable' }, 502)
    await open([emailView()])
    expect(text('receipt-note')).toBe("Couldn't load the original.")
    expect(q('receipt-card')).not.toBeNull()
    reply({ kind: 'html', body: '<p>ok</p>' })
    q('receipt-retry')!.click()
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(q('receipt-email-frame')).not.toBeNull()
    expect(q('receipt-note')).toBeNull()
    expect(q('receipt-retry')).toBeNull()
  })
  it('a network failure also offers Retry', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 })) // the session probe
    await open([emailView()])
    expect(text('receipt-note')).toBe("Couldn't load the original.")
    expect(q('receipt-retry')).not.toBeNull()
  })
  it('Retry keeps focus inside the dialog while it reloads and after, and Esc still closes', async () => {
    reply({ code: 'unavailable' }, 502)
    const w = await open([emailView()])
    const retry = q('receipt-retry') as HTMLButtonElement
    retry.focus()
    expect(document.activeElement).toBe(retry)
    const dialog = document.querySelector('[role="dialog"]')!
    let done!: (r: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (done = r)))
    retry.click()
    await nextTick()
    // loading: the Retry button is gone from the page, and focus is on Close, not dropped to <body>
    expect(q('receipt-retry')).toBeNull()
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(q('lightbox-close'))
    // Esc from where focus is now reaches the dialog's handler
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(w.emitted('close')).toHaveLength(1)
    // the reload ends (frame shown): focus is still inside the dialog
    done(new Response(JSON.stringify({ kind: 'html', body: '<p>ok</p>' }), { status: 200 }))
    await flushPromises()
    expect(q('receipt-email-frame')).not.toBeNull()
    expect(dialog.contains(document.activeElement)).toBe(true)
  })
  it('a second failure after Retry shows the line and a new Retry again', async () => {
    reply({ code: 'unavailable' }, 502)
    await open([emailView()])
    reply({ code: 'unavailable' }, 502)
    q('receipt-retry')!.click()
    await flushPromises()
    expect(text('receipt-note')).toBe("Couldn't load the original.")
    expect(q('receipt-retry')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true)
  })
  it('stepping away aborts the original still loading, and closing aborts it too', async () => {
    let signal: AbortSignal | undefined
    fetchMock.mockImplementationOnce((_u: string, init: RequestInit) => {
      signal = init.signal as AbortSignal
      return new Promise<Response>(() => {})
    })
    const w = await open([emailView(), view('b', { source: 'upload', hasImage: false })], 0)
    expect(signal!.aborted).toBe(false)
    await w.setProps({ index: 1 })
    expect(signal!.aborted).toBe(true)
    fetchMock.mockImplementationOnce((_u: string, init: RequestInit) => {
      signal = init.signal as AbortSignal
      return new Promise<Response>(() => {})
    })
    await w.setProps({ index: 0 })
    expect(signal!.aborted).toBe(false)
    w.unmount()
    wrapper = null
    expect(signal!.aborted).toBe(true)
  })
  it('announces loading and then the result in one live region that is always there', async () => {
    let done!: (r: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (done = r)))
    wrapper = mount(ReceiptLightbox as never, { props: { items: [emailView()], index: 0 }, attachTo: document.body } as never) as unknown as VueWrapper
    await flushPromises()
    const live = q('receipt-live')!
    expect(live.getAttribute('aria-live')).toBe('polite')
    expect(live.textContent).toBe('Loading the original email…')
    // the visible lines are not live regions of their own
    expect(q('receipt-loading')!.hasAttribute('role')).toBe(false)
    done(new Response(JSON.stringify({ code: 'gone' }), { status: 404 }))
    await flushPromises()
    expect(q('receipt-live')).toBe(live)
    expect(live.textContent).toBe('The original email is no longer in Gmail.')
    expect(q('receipt-note')!.hasAttribute('role')).toBe(false)
  })
  it('an email with no original URL (the other person on the Budget: originals are owner-only) shows the card and no error', async () => {
    await open([emailView({ originalUrl: undefined })])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(q('receipt-card')).not.toBeNull()
    expect(q('receipt-card')!.textContent).toContain('Corner Shop')
    expect(q('receipt-note')).toBeNull()
    expect(q('receipt-retry')).toBeNull()
    expect(q('receipt-loading')).toBeNull()
    expect(q('receipt-email-frame')).toBeNull()
    expect(q('receipt-live')!.textContent).toBe('')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })
  it('does not fetch an original path that is not the server route', async () => {
    await open([emailView({ originalUrl: 'https://evil.example.test/original' })])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(q('receipt-card')).not.toBeNull()
  })
})

describe('ReceiptLightbox: photos', () => {
  const PHOTO = '/api/budget/uploads/r0123456789abcdef/image'
  it('shows the photo with its alt and fit', async () => {
    await open([view('u1', { source: 'upload', hasImage: true, imageUrl: PHOTO })])
    const img = q('receipt-photo-img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(PHOTO)
    expect(img.getAttribute('alt')).toBe('Photo of the receipt from Corner Shop')
    expect(q('receipt-card')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('does not load a photo path that is not an uploads path', async () => {
    await open([view('u1', { source: 'upload', hasImage: true, imageUrl: 'https://evil.example.test/p.jpg' })])
    expect(q('receipt-photo-img')).toBeNull()
  })
  it('an image error falls back to the card with "The photo is no longer stored."', async () => {
    await open([view('u1', { source: 'upload', hasImage: true, imageUrl: PHOTO })])
    q('receipt-photo-img')!.dispatchEvent(new Event('error'))
    await flushPromises()
    expect(q('receipt-photo-img')).toBeNull()
    expect(text('receipt-note')).toBe('The photo is no longer stored.')
    expect(q('receipt-card')).not.toBeNull()
    expect(q('receipt-card')!.querySelector('[data-testid="receipt-view-btn"]')).toBeNull() // the card has no View button of its own
  })
  it('an upload with no image URL: not shared when a photo exists', async () => {
    await open([view('u1', { source: 'upload', hasImage: true })])
    expect(text('receipt-note')).toBe("The photo isn't shared with you.")
    expect(q('receipt-card')).not.toBeNull()
  })
  it('an upload with no image URL and no photo: kept for 6 months, deleted', async () => {
    await open([view('u1', { source: 'upload', hasImage: false })])
    expect(text('receipt-note')).toBe('Photos are kept for 6 months; this one has been deleted.')
    expect(q('receipt-card')).not.toBeNull()
  })
})

describe('ReceiptLightbox: panel and stepping', () => {
  it('draws nothing without an item at the index', async () => {
    await open([], 0)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await wrapper!.setProps({ items: [view('a', { source: 'upload' })], index: 3 })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
  it('titles the dialog with the receipt label and counts the items', async () => {
    await open([view('a', { source: 'upload' }), view('b', { source: 'upload' }), view('c', { source: 'upload' })], 1)
    expect(text('lightbox-title')).toBe('Shop b')
    expect(text('lightbox-count')).toBe('2 of 3')
  })
  it('Next asks the host for the next index, and the content follows it', async () => {
    const PHOTO = '/api/budget/uploads/r0123456789abcdef/image'
    const items = [view('a', { source: 'upload', hasImage: true, imageUrl: PHOTO }), emailView()]
    reply({ code: 'gone' }, 404)
    const w = await open(items, 0)
    q('lightbox-next')!.click()
    expect(w.emitted('update:index')).toEqual([[1]])
    await w.setProps({ index: 1 })
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(text('receipt-note')).toBe('The original email is no longer in Gmail.')
    expect(q('receipt-photo-img')).toBeNull()
    q('lightbox-prev')!.click()
    expect(w.emitted('update:index')![1]).toEqual([0])
  })
  it('a slow answer for the item stepped away from does not replace the new item', async () => {
    let slow!: (r: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (slow = r)))
    const w = await open([emailView(), view('b', { source: 'upload', hasImage: false })], 0)
    await w.setProps({ index: 1 })
    slow(new Response(JSON.stringify({ kind: 'text', body: 'late' }), { status: 200 }))
    await flushPromises()
    expect(q('receipt-email-frame')).toBeNull()
    expect(text('receipt-note')).toBe('Photos are kept for 6 months; this one has been deleted.')
  })
  it('hides the step controls with one item', async () => {
    await open([view('a', { source: 'upload' })])
    expect(q('lightbox-prev')).toBeNull()
    expect(q('lightbox-next')).toBeNull()
    expect(q('lightbox-count')).toBeNull()
  })
  it('Esc and the scrim emit close; focus returns to the trigger', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    const w = await open([view('a', { source: 'upload' })], 0, { returnTo: trigger })
    document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    ;(document.querySelector('.mp-scrim') as HTMLElement).click()
    expect(w.emitted('close')).toHaveLength(2)
    await w.setProps({ items: [] })
    await flushPromises()
    expect(document.activeElement).toBe(trigger)
  })
  it('sets no touch-action and blocks no scaling', () => {
    expect(src).not.toMatch(/touch-action/i)
    expect(src).not.toMatch(/user-scalable/i)
  })
})
