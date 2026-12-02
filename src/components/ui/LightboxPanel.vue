<script setup lang="ts">
// The shared lightbox (ADR 0005/0007: one viewer, no one-off widgets): the ModalPanel shell (Esc, scrim, focus trap, focus back
// to `returnTo`) sized for viewing, with a title, a Close button and, when `count` > 1, Previous / Next and an announced
// "3 of 17" counter. It holds no content: the item goes in the default slot and the host owns `index`, moving it on `step`.
// ArrowLeft / ArrowRight step too, while focus is in this page (a frame the item holds keeps its own keys). Pinch zoom is the
// page's own: nothing here restricts touch gestures or blocks scaling.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import ModalPanel from './ModalPanel.vue'

const props = defineProps<{
  open: boolean
  title: string
  /** How many items there are; the step controls only show above 1. */
  count: number
  /** Zero-based position of the item shown. */
  index: number
  returnTo?: HTMLElement | null
}>()
const emit = defineEmits<{ close: []; step: [delta: -1 | 1] }>()

const many = computed(() => props.count > 1)
const atStart = computed(() => props.index <= 0)
const atEnd = computed(() => props.index >= props.count - 1)
const counter = computed(() => `${props.index + 1} of ${props.count}`)

function step(delta: -1 | 1) {
  if ((delta < 0 && atStart.value) || (delta > 0 && atEnd.value)) return
  emit('step', delta)
}

function onKey(e: KeyboardEvent) {
  if (!many.value || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  const t = e.target
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
  e.preventDefault()
  step(e.key === 'ArrowLeft' ? -1 : 1)
}
watch(
  () => props.open,
  (o, was) => {
    if (o && !was) document.addEventListener('keydown', onKey)
    else if (!o && was) document.removeEventListener('keydown', onKey)
  },
  { immediate: true },
)
onBeforeUnmount(() => document.removeEventListener('keydown', onKey))

const closeBtn = ref<HTMLButtonElement | null>(null)
/** For content that is about to remove the control that has focus (Retry): park focus on Close so Esc and the Tab trap keep working. */
function focusClose() {
  closeBtn.value?.focus()
}
defineExpose({ focusClose })
</script>

<template>
  <ModalPanel
    :open="open"
    title-id="lb-title"
    wide
    sheet
    panel-class="lb-panel"
    sentinel
    :open-key="index"
    :return-to="returnTo ?? null"
    @close="emit('close')"
  >
    <template #title><span class="lb-title" data-testid="lightbox-title">{{ title }}</span></template>
    <button ref="closeBtn" type="button" class="btn btn-ghost lb-btn lb-close" aria-label="Close" data-testid="lightbox-close" @click="emit('close')">
      <span aria-hidden="true">&times;</span>
    </button>
    <div class="lb-body" data-testid="lightbox-body"><slot /></div>
    <template v-if="many" #actions>
      <div class="lb-foot">
        <button type="button" class="btn btn-ghost lb-btn" aria-label="Previous receipt" :disabled="atStart" data-testid="lightbox-prev" @click="step(-1)">
          <span aria-hidden="true">&lsaquo;</span> Prev
        </button>
        <span class="lb-count" aria-live="polite" data-testid="lightbox-count">{{ counter }}</span>
        <button type="button" class="btn btn-ghost lb-btn" aria-label="Next receipt" :disabled="atEnd" data-testid="lightbox-next" @click="step(1)">
          Next <span aria-hidden="true">&rsaquo;</span>
        </button>
      </div>
    </template>
  </ModalPanel>
</template>

<!-- The panel is ModalPanel's element, so its size is set here without `scoped`. ModalPanel's own rules are scoped, so `.mp-panel.mp-wide`
     and `.mp-panel.mp-sheet` compile to three-part selectors (0,3,0); the `body` name on top of the same parts (0,3,1) outranks them,
     including the sheet's 85vh max-height under 600px. -->
<style>
body .mp-panel.mp-wide.lb-panel {
  display: flex;
  flex-direction: column;
  height: min(92dvh, 1000px);
  max-height: none;
  overflow: hidden;
}
@media (min-width: 600px) {
  body .mp-panel.mp-wide.lb-panel {
    width: min(calc(100vw - 16px), 960px);
  }
}
body .mp-panel.mp-wide.lb-panel .mp-actions {
  flex: 0 0 auto;
}
</style>

<style scoped>
.lb-title {
  display: block;
  min-width: 0;
  max-width: calc(100% - 52px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lb-close {
  position: absolute;
  top: 8px;
  right: 8px;
  font-size: 20px;
  line-height: 1;
}
.lb-btn {
  min-width: 36px;
  min-height: 36px;
}
.lb-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: auto;
}
.lb-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding-top: 8px;
}
.lb-count {
  font-variant-numeric: tabular-nums;
  color: rgb(var(--ink-2));
}
@media (max-width: 599px) {
  .lb-btn {
    min-width: 44px;
    min-height: 44px;
  }
}
</style>
