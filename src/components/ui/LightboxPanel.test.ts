// @vitest-environment happy-dom
// The shared lightbox: Esc and scrim close, focus trap (iframe included) and return, stepping and the announced counter.
import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import LightboxPanel from './LightboxPanel.vue'
import src from './LightboxPanel.vue?raw'

let wrapper: VueWrapper | null = null
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

const SLOT = '<iframe id="frame" title="mail"></iframe>'
async function settle() {
  await nextTick()
  await nextTick()
}
async function mountBox(props: Record<string, unknown> = {}, slot = SLOT) {
  wrapper = mount(LightboxPanel as never, {
    props: { open: true, title: 'Corner Shop · $12.34', count: 3, index: 1, ...props },
    slots: { default: slot },
    attachTo: document.body,
  } as never) as unknown as VueWrapper
  await settle()
  return wrapper
}
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const tab = (shift = false) => document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }))

describe('LightboxPanel', () => {
  it('is a labelled modal dialog with the title and a Close button', async () => {
    await mountBox()
    const dlg = document.querySelector('[role="dialog"]')!
    expect(dlg.getAttribute('aria-modal')).toBe('true')
    expect(document.getElementById(dlg.getAttribute('aria-labelledby')!)?.textContent).toContain('Corner Shop · $12.34')
    expect(q('lightbox-close')!.getAttribute('aria-label')).toBe('Close')
    expect(dlg.classList.contains('lb-panel') && dlg.classList.contains('mp-wide') && dlg.classList.contains('mp-sheet')).toBe(true)
  })
  it('Esc closes', async () => {
    const w = await mountBox()
    document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(w.emitted('close')).toHaveLength(1)
  })
  it('the scrim and the Close button close', async () => {
    const w = await mountBox()
    ;(document.querySelector('.mp-scrim') as HTMLElement).click()
    q('lightbox-close')!.click()
    expect(w.emitted('close')).toHaveLength(2)
  })
  it('moves focus in, wraps Tab at both ends and gives focus back to the trigger', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    const w = await mountBox({ open: false, returnTo: trigger })
    await w.setProps({ open: true })
    await settle()
    expect(document.activeElement).toBe(q('lightbox-close'))
    // last control (Next) -> Tab wraps to Close; Close -> Shift+Tab wraps to Next
    q('lightbox-next')!.focus()
    tab()
    expect(document.activeElement).toBe(q('lightbox-close'))
    tab(true)
    expect(document.activeElement).toBe(q('lightbox-next'))
    await w.setProps({ open: false })
    await settle()
    expect(document.activeElement).toBe(trigger)
  })
  it('the frame is a tab stop: focus can sit on it and Shift+Tab from Close wraps past it', async () => {
    // one item: no footer, so the iframe is the last tab stop
    await mountBox({ count: 1, index: 0 })
    const frame = document.getElementById('frame') as HTMLIFrameElement
    frame.focus()
    expect(document.activeElement).toBe(frame)
    tab() // Tab from the last stop (the frame) wraps to the first (Close)
    expect(document.activeElement).toBe(q('lightbox-close'))
    tab(true) // Shift+Tab from the first stop wraps to the frame, not past it
    expect(document.activeElement).toBe(frame)
  })

  describe('stepping', () => {
    it('shows "2 of 3" in a polite live region', async () => {
      await mountBox()
      const c = q('lightbox-count')!
      expect(c.textContent).toBe('2 of 3')
      expect(c.getAttribute('aria-live')).toBe('polite')
    })
    it('Prev and Next emit step with the direction', async () => {
      const w = await mountBox()
      expect(q('lightbox-prev')!.getAttribute('aria-label')).toBe('Previous receipt')
      expect(q('lightbox-next')!.getAttribute('aria-label')).toBe('Next receipt')
      q('lightbox-prev')!.click()
      q('lightbox-next')!.click()
      expect(w.emitted('step')).toEqual([[-1], [1]])
    })
    it('ArrowLeft and ArrowRight step while focus is in the page', async () => {
      const w = await mountBox()
      q('lightbox-close')!.focus()
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      expect(w.emitted('step')).toEqual([[1], [-1]])
    })
    it('arrows with a modifier, or when closed, do nothing', async () => {
      const w = await mountBox()
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
      expect(w.emitted('step')).toBeUndefined()
      await w.setProps({ open: false })
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      expect(w.emitted('step')).toBeUndefined()
    })
    it('Prev is disabled at the first item and Next at the last, and neither steps off the end', async () => {
      const w = await mountBox({ index: 0 })
      expect((q('lightbox-prev') as HTMLButtonElement).disabled).toBe(true)
      expect((q('lightbox-next') as HTMLButtonElement).disabled).toBe(false)
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      expect(w.emitted('step')).toBeUndefined()
      await w.setProps({ index: 2 })
      expect((q('lightbox-prev') as HTMLButtonElement).disabled).toBe(false)
      expect((q('lightbox-next') as HTMLButtonElement).disabled).toBe(true)
      expect(q('lightbox-count')!.textContent).toBe('3 of 3')
    })
    it('moves focus in again when the item changes', async () => {
      const w = await mountBox()
      q('lightbox-next')!.focus()
      await w.setProps({ index: 2 })
      await settle()
      expect(document.activeElement).toBe(q('lightbox-close'))
    })
    it('hides Prev, Next, the counter and the arrows when there is one item', async () => {
      const w = await mountBox({ count: 1, index: 0 })
      expect(q('lightbox-prev')).toBeNull()
      expect(q('lightbox-next')).toBeNull()
      expect(q('lightbox-count')).toBeNull()
      expect(document.querySelector('.mp-actions')).toBeNull()
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      expect(w.emitted('step')).toBeUndefined()
    })
  })

  describe('touch and zoom', () => {
    it('sets no touch-action and blocks no scaling', () => {
      expect(src).not.toMatch(/touch-action/i)
      expect(src).not.toMatch(/user-scalable/i)
    })
    it('makes the buttons at least 44px under 600px wide', () => {
      const phone = /@media \(max-width: 599px\)\s*\{[^@]*?\.lb-btn[^}]*min-height: 44px[^}]*min-width: 44px|@media \(max-width: 599px\)\s*\{[^@]*?\.lb-btn[^}]*min-width: 44px[^}]*min-height: 44px/s
      expect(src).toMatch(phone)
    })
  })
})
