<script setup lang="ts">
// The ONE searchable multi-select of the site (ADR 0005: no one-off widgets): a field of chips and a text box over a list
// of options. Modelled on budget/CategorySelect.vue (the single-select sibling) and the WAI-ARIA combobox pattern with
// list autocomplete: the input has role="combobox" and keeps focus; the popup is a role="listbox" with
// aria-multiselectable, and the active option is named by aria-activedescendant. It only reports the picks
// (`update:modelValue`, the picked values in the order they were picked); the owner stores them.
//
// Props: modelValue (picked values), options ({ value, label }[], all choices; filtering is client-side as you type, never
// a request), label (the accessible name, e.g. "Merchant"), noun (plural, for the "No matching ..." and count text),
// placeholder, testid (prefix for data-testid hooks: -input, -list, -opt, -chip, -chip-x).
// Behaviour: click, type or Down opens the list; typing narrows it (case-insensitive, anywhere in the label); Enter or a
// click picks or unpicks the active option and the list stays open for the next pick; every pick shows as a chip with its own
// remove button; Backspace in an empty text box removes the last pick; Esc closes only this list (it stops there, so a
// panel around it stays open) and a second Esc, with the list closed, goes on to the panel; Tab or leaving closes.
// The popup is position: fixed, so no scrolling panel clips it, and opens upward when there is more room above.
// Phone width: 44 px field and options, 16 px text (no iOS zoom).
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'

export interface ComboOption { value: string; label: string }

const props = defineProps<{
  modelValue: string[]
  options: ComboOption[]
  label: string
  noun?: string
  placeholder?: string
  testid?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [values: string[]] }>()

/** The most options drawn at once: past this the list says to type to narrow it (a year of stores is a few hundred). */
const MAX_SHOWN = 300

const uid = useId()
const listId = `${uid}-list`
const optId = (i: number) => `${uid}-opt-${i}`
const tid = (s: string) => (props.testid ? `${props.testid}-${s}` : undefined)

const field = ref<HTMLElement | null>(null)
const input = ref<HTMLInputElement | null>(null)
const list = ref<HTMLElement | null>(null)
const open = ref(false)
const query = ref('')
const active = ref(-1)
const place = ref<Record<string, string>>({})
const said = ref('')

const labelOf = computed(() => new Map(props.options.map((o) => [o.value, o.label])))
const picked = computed(() => props.modelValue.map((v) => ({ value: v, label: labelOf.value.get(v) ?? v })))
const needle = computed(() => query.value.trim().replace(/\s+/g, ' ').toLocaleLowerCase())
const matches = computed(() => (needle.value ? props.options.filter((o) => o.label.toLocaleLowerCase().includes(needle.value)) : props.options))
const shown = computed(() => matches.value.slice(0, MAX_SHOWN))
const noun = computed(() => props.noun ?? 'choices')
const announce = computed(() => {
  if (said.value) return said.value
  if (!open.value) return ''
  const n = matches.value.length
  return n === 0 ? `No matching ${noun.value}` : `${n} ${n === 1 ? 'choice' : 'choices'}`
})

function placePopup() {
  const el = field.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const vv = window.visualViewport
  const top = vv?.offsetTop ?? 0
  const height = vv?.height ?? window.innerHeight
  const below = top + height - r.bottom - 8
  const above = r.top - top - 8
  const up = below < 180 && above > below
  const room = Math.max(120, Math.min(280, up ? above : below))
  const width = Math.min(Math.max(r.width, 200), window.innerWidth - 8)
  const left = Math.max(4, Math.min(r.left, window.innerWidth - width - 4))
  place.value = {
    left: `${left}px`,
    width: `${width}px`,
    maxHeight: `${room}px`,
    ...(up ? { bottom: `${window.innerHeight - r.top + 2}px` } : { top: `${r.bottom + 2}px` }),
  }
}
function onOutsideScroll(e: Event) {
  if (list.value && e.target instanceof Node && list.value.contains(e.target)) return
  // A phone scrolls the page by itself when the keyboard opens (to bring the text box into view): follow the field instead of
  // closing, and close only once the field has left the visible area.
  const r = field.value?.getBoundingClientRect()
  const vv = window.visualViewport
  const top = vv?.offsetTop ?? 0
  const bottom = top + (vv?.height ?? window.innerHeight)
  if (!r || r.bottom < top || r.top > bottom) close()
  else placePopup()
}
function scrollActive() {
  void nextTick(() => list.value?.querySelector<HTMLElement>(`[id="${optId(active.value)}"]`)?.scrollIntoView?.({ block: 'nearest' }))
}
function openList() {
  if (open.value) return
  open.value = true
  query.value = ''
  active.value = shown.value.length ? 0 : -1
  placePopup()
  window.addEventListener('scroll', onOutsideScroll, true)
  window.addEventListener('resize', placePopup)
  // The on-screen keyboard shrinks the visual viewport (not the window): re-place so the popup never sits under it.
  window.visualViewport?.addEventListener('resize', placePopup)
  window.visualViewport?.addEventListener('scroll', placePopup)
}
function close() {
  if (!open.value) return
  open.value = false
  query.value = ''
  active.value = -1
  window.removeEventListener('scroll', onOutsideScroll, true)
  window.removeEventListener('resize', placePopup)
  window.visualViewport?.removeEventListener('resize', placePopup)
  window.visualViewport?.removeEventListener('scroll', placePopup)
}
onBeforeUnmount(close)
// The chips can change the field's height (they wrap): keep the popup glued to the field.
watch(() => props.modelValue.length, () => open.value && nextTick(placePopup))

function setPicks(next: string[], text: string) {
  said.value = text
  emit('update:modelValue', next)
}
function toggle(value: string) {
  const label = labelOf.value.get(value) ?? value
  if (props.modelValue.includes(value)) setPicks(props.modelValue.filter((v) => v !== value), `Removed ${label}, ${props.modelValue.length - 1} selected`)
  else setPicks([...props.modelValue, value], `Added ${label}, ${props.modelValue.length + 1} selected`)
  query.value = ''
}
function removeChip(value: string) {
  const label = labelOf.value.get(value) ?? value
  setPicks(props.modelValue.filter((v) => v !== value), `Removed ${label}, ${props.modelValue.length - 1} selected`)
  input.value?.focus()
}
function move(delta: number) {
  const n = shown.value.length
  if (!n) return
  active.value = (active.value + delta + n) % n
  scrollActive()
}
function onFieldDown(e: MouseEvent) {
  // Anywhere in the field but the text box (chips area, caret, empty space): put the focus INTO the text box right here, inside
  // the tap (a phone opens its keyboard only for a focus made in a tap), then stop the browser's own focus move so the box
  // does not lose focus and close the list on the way.
  if (e.target !== input.value) {
    input.value?.focus()
    e.preventDefault()
  }
}
function onFieldClick() {
  input.value?.focus()
  openList()
}
function onInput(e: Event) {
  said.value = ''
  const text = (e.target as HTMLInputElement).value
  if (!open.value) openList()
  query.value = text
  active.value = shown.value.length ? 0 : -1
  placePopup()
  scrollActive()
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    said.value = ''
    if (!open.value) openList()
    else move(e.key === 'ArrowDown' ? 1 : -1)
  } else if (e.key === 'Enter') {
    if (open.value) {
      e.preventDefault()
      const it = shown.value[active.value]
      if (it) toggle(it.value)
    }
  } else if (e.key === 'Escape') {
    if (open.value) {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  } else if (e.key === 'Backspace') {
    if (!query.value && props.modelValue.length) {
      e.preventDefault()
      const last = props.modelValue[props.modelValue.length - 1]
      setPicks(props.modelValue.slice(0, -1), `Removed ${labelOf.value.get(last) ?? last}, ${props.modelValue.length - 1} selected`)
    }
  } else if (e.key === 'Tab') {
    close()
  }
}
</script>

<template>
  <div class="cb">
    <div ref="field" class="cb-field" :class="{ 'cb-open': open, 'cb-on': modelValue.length > 0 }" @mousedown="onFieldDown" @click="onFieldClick">
      <span v-for="p in picked" :key="p.value" class="cb-chip" :data-testid="tid('chip')">
        <span class="cb-chip-text">{{ p.label }}</span>
        <button
          type="button"
          class="cb-x"
          tabindex="-1"
          :aria-label="`Remove ${p.label}`"
          :data-testid="tid('chip-x')"
          @click.stop="removeChip(p.value)"
        >×</button>
      </span>
      <input
        ref="input"
        class="cb-input"
        type="text"
        role="combobox"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        :aria-expanded="open"
        :aria-controls="open ? listId : undefined"
        :aria-activedescendant="open && active >= 0 ? optId(active) : undefined"
        :aria-label="modelValue.length ? `${label}, ${modelValue.length} selected` : label"
        :placeholder="modelValue.length ? '' : (placeholder ?? label)"
        :value="query"
        :data-testid="tid('input')"
        @input="onInput"
        @keydown="onKeydown"
        @blur="close"
      />
      <span class="cb-caret" aria-hidden="true">▾</span>
    </div>
    <div
      v-if="open"
      :id="listId"
      ref="list"
      class="cb-list"
      role="listbox"
      aria-multiselectable="true"
      :aria-label="`${label} choices`"
      :style="place"
      :data-testid="tid('list')"
      @mousedown.prevent
    >
      <div
        v-for="(o, i) in shown"
        :id="optId(i)"
        :key="o.value"
        class="cb-opt"
        :class="{ on: i === active, sel: modelValue.includes(o.value) }"
        role="option"
        :aria-selected="modelValue.includes(o.value)"
        :data-testid="tid('opt')"
        @click="toggle(o.value)"
        @mousemove="active = i"
      >
        <span class="cb-tick" aria-hidden="true">{{ modelValue.includes(o.value) ? '✓' : '' }}</span>
        <span class="cb-opt-text">{{ o.label }}</span>
      </div>
      <div v-if="!matches.length" class="cb-empty">No matching {{ noun }}.</div>
      <div v-else-if="matches.length > shown.length" class="cb-empty">Showing {{ shown.length }} of {{ matches.length }}. Type to narrow the list.</div>
    </div>
    <span class="cb-sr" role="status" aria-live="polite">{{ announce }}</span>
  </div>
</template>

<style scoped>
.cb {
  position: relative;
  min-width: 0;
}
.cb-field {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  min-height: 36px;
  max-height: 104px; /* a long run of chips scrolls inside the field instead of pushing the panel down */
  overflow-y: auto;
  padding: 3px 24px 3px 6px;
  border: 1px solid rgb(var(--line-2));
  border-radius: 9px;
  background: rgb(var(--surface));
  color: rgb(var(--ink));
  font-size: 13px;
  cursor: text;
  touch-action: manipulation;
}
.cb-field.cb-on {
  border-color: rgb(var(--amber));
}
.cb-field:focus-within {
  outline: 2px solid rgb(var(--amber));
  outline-offset: 1px;
}
.cb-chip {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  min-width: 0;
  border-radius: 999px;
  background: rgb(var(--sunken));
  border: 1px solid rgb(var(--line-2));
}
.cb-chip-text {
  min-width: 0;
  overflow: hidden;
  padding: 1px 2px 1px 8px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cb-x {
  flex: none;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 50%;
  background: none;
  color: rgb(var(--ink-3));
  font: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.cb-x:hover {
  color: rgb(var(--ink));
}
.cb-input {
  flex: 1 1 80px;
  min-width: 60px;
  min-height: 28px;
  padding: 0 2px;
  border: 0;
  outline: 0;
  background: transparent;
  color: inherit;
  font: inherit;
}
.cb-caret {
  position: absolute;
  top: 10px;
  right: 8px;
  font-size: 11px;
  color: rgb(var(--ink-3));
  pointer-events: none;
}
.cb-list {
  position: fixed;
  z-index: 1200;
  box-sizing: border-box;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
  border: 1px solid rgb(var(--line-2));
  border-radius: 8px;
  background: rgb(var(--surface));
  box-shadow: 0 10px 30px rgb(0 0 0 / 0.16);
  font-size: 13px;
}
.cb-opt {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 4px 8px;
  border-radius: 6px;
  color: rgb(var(--ink));
  cursor: pointer;
}
.cb-opt.on {
  background: rgb(var(--sunken));
}
.cb-opt.sel {
  font-weight: 600;
}
.cb-tick {
  flex: none;
  width: 14px;
  color: rgb(var(--amber));
}
.cb-opt-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
.cb-empty {
  padding: 8px;
  font-size: 12px;
  color: rgb(var(--ink-2));
}
.cb-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
@media (pointer: coarse) {
  .cb-input {
    font-size: 16px; /* under 16px a phone zooms the page when the box takes focus */
  }
}
@media (max-width: 700px) {
  .cb-field {
    min-height: 44px;
    font-size: 16px;
  }
  .cb-caret {
    top: 14px;
  }
  .cb-x {
    width: 32px;
    height: 32px;
  }
  .cb-input {
    min-height: 34px;
    font-size: 16px;
  }
  .cb-opt {
    min-height: 44px;
    font-size: 16px;
  }
}
</style>
