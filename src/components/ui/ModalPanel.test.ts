// @vitest-environment happy-dom
// The shared modal shell: Esc, scrim, focus in and back, Tab trap, the sheet class and the body lock.
import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ModalPanel from './ModalPanel.vue'

let wrapper: VueWrapper | null = null
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

function mountPanel(props: Record<string, unknown> = {}) {
  wrapper = mount(ModalPanel as never, {
    props: { open: true, title: 'Hello', ...props },
    slots: { default: '<button id="first">One</button><button id="last">Two</button>', actions: '<button id="act">Go</button>' },
    attachTo: document.body,
  } as never) as unknown as VueWrapper
  return wrapper
}

describe('ModalPanel', () => {
  it('draws a labelled modal dialog and moves focus to the first control', async () => {
    mountPanel()
    await nextTick()
    await nextTick()
    const dlg = document.querySelector('[role="dialog"]')!
    expect(dlg.getAttribute('aria-modal')).toBe('true')
    expect(dlg.getAttribute('aria-labelledby')).toBe('mp-title')
    expect(document.getElementById('mp-title')?.textContent).toBe('Hello')
    expect(document.activeElement?.id).toBe('first')
  })
  it('Esc and the scrim emit close', async () => {
    const w = mountPanel()
    await nextTick()
    document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    ;(document.querySelector('.mp-scrim') as HTMLElement).click()
    expect(w.emitted('close')).toHaveLength(2)
  })
  it('Tab wraps at both ends', async () => {
    mountPanel()
    await nextTick()
    await nextTick()
    const dlg = document.querySelector('[role="dialog"]')!
    ;(document.getElementById('act') as HTMLElement).focus()
    dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement?.id).toBe('first')
    dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(document.activeElement?.id).toBe('act')
  })
  it('an iframe is a tab stop: Shift+Tab from the first control wraps to it', async () => {
    // (Keys pressed inside the frame never reach this handler; the `sentinel` prop covers leaving it, see below.)
    wrapper = mount(ModalPanel as never, {
      props: { open: true, title: 'Hello' },
      slots: { default: '<button id="first">One</button><iframe id="frame" title="x"></iframe>' },
      attachTo: document.body,
    } as never) as unknown as VueWrapper
    await nextTick()
    await nextTick()
    const dlg = document.querySelector('[role="dialog"]')!
    ;(document.getElementById('first') as HTMLElement).focus()
    dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(document.activeElement?.id).toBe('frame')
  })
  it('sentinel: absent by default; when on, it comes last, redirects focus to the first control and is not counted by the Tab trap', async () => {
    mountPanel()
    await nextTick()
    expect(document.querySelector('[data-mp-sentinel]')).toBeNull()
    wrapper!.unmount()
    mountPanel({ sentinel: true })
    await nextTick()
    await nextTick()
    const dlg = document.querySelector('[role="dialog"]')!
    const s = document.querySelector('[data-mp-sentinel]') as HTMLElement
    expect(dlg.lastElementChild).toBe(s)
    s.focus()
    expect(document.activeElement?.id).toBe('first')
    ;(document.getElementById('act') as HTMLElement).focus()
    dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement?.id).toBe('first') // wrapped from the last real control, not onto the sentinel
  })
  it('a radio group is one tab stop: Shift+Tab on the checked 2nd radio wraps to the last button', async () => {
    wrapper = mount(ModalPanel as never, {
      props: { open: true, title: 'Hello', initialFocus: 'input:checked' },
      slots: {
        default:
          '<input type="radio" name="d" value="a" /><input type="radio" name="d" value="b" checked /><input type="radio" name="d" value="c" />',
        actions: '<button id="cancel">Cancel</button><button id="act">Go</button>',
      },
      attachTo: document.body,
    } as never) as unknown as VueWrapper
    await nextTick()
    await nextTick()
    const dlg = document.querySelector('[role="dialog"]')!
    expect((document.activeElement as HTMLInputElement).value).toBe('b')
    const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    dlg.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(document.activeElement?.id).toBe('act')
  })
  it('moves focus in again when openKey changes while open', async () => {
    const w = mountPanel({ openKey: 'A', initialFocus: '#last' })
    await nextTick()
    await nextTick()
    ;(document.getElementById('act') as HTMLElement).focus()
    await w.setProps({ openKey: 'B' })
    await nextTick()
    await nextTick()
    expect(document.activeElement?.id).toBe('last')
  })
  it('gives focus back to the opener on close', async () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const w = mountPanel({ open: false })
    await w.setProps({ open: true })
    await nextTick()
    await nextTick()
    await w.setProps({ open: false })
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(opener)
  })
  it('fires returnLost when the opener is gone', async () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const w = mountPanel({ open: false })
    await w.setProps({ open: true })
    await nextTick()
    opener.remove()
    await w.setProps({ open: false })
    await nextTick()
    await nextTick()
    expect(w.emitted('returnLost')).toHaveLength(1)
  })
  it('the sheet option sets the class and locks body scroll while open; wide sets its class', async () => {
    const w = mountPanel({ sheet: true, wide: true })
    await nextTick()
    const cls = document.querySelector('.mp-panel')!.classList
    expect(cls.contains('mp-sheet') && cls.contains('mp-wide')).toBe(true)
    expect(document.body.style.overflow).toBe('hidden')
    await w.setProps({ open: false })
    expect(document.body.style.overflow).toBe('')
  })
  it('draws nothing when closed', () => {
    mountPanel({ open: false })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
})
