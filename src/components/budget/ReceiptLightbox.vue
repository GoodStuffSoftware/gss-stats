<script setup lang="ts">
// The receipt viewer (plan section 3): the shared LightboxPanel around one receipt. What it draws depends on the receipt:
//   - a photo the viewer may see: the image (if it fails to load, the parsed card and a line saying so);
//   - an upload with no image URL: the card and why (not shared, or past the keep time);
//   - an email with an original: the stored email in a sandboxed frame (receiptDoc.ts); a 404 code or a failed load falls back
//     to the card with a line, and a failed load offers Retry;
//   - an email without one: the card only.
// The card is ReceiptBlock (`inLightbox`: no View buttons) on a white "paper" panel. The host owns `index` (v-model:index) and the
// open state is "there is an item at `index`". Every string here came from an email or a photo reading and is drawn as text.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import LightboxPanel from '../ui/LightboxPanel.vue'
import ReceiptBlock from './ReceiptBlock.vue'
import { buildSrcdoc } from '../../lib/budget/receiptDoc'
import type { ReceiptView } from '../../lib/budget/receiptView'
import { fetchOriginal, originalUrlOf, photoUrlOf, type OriginalBody, type OriginalMissing } from '../../lib/budget/receiptsClient'
import { gmailUrl, receiptText } from '../../lib/budget/tableModel'

const props = defineProps<{ items: ReceiptView[]; index: number; returnTo?: HTMLElement | null }>()
const emit = defineEmits<{ close: []; 'update:index': [index: number] }>()

const current = computed<ReceiptView | null>(() => props.items[props.index] ?? null)
const link = computed(() => current.value?.link ?? null)
const store = computed(() => receiptText(link.value?.merchant, 40))
const photo = computed(() => photoUrlOf(link.value?.imageUrl))
const originalUrl = computed(() => originalUrlOf(link.value?.originalUrl))
const isEmail = computed(() => link.value?.source === 'email')
const gmail = computed(() => gmailUrl(link.value?.gmailMsgId))

/** Same receipt, same sources: a rebuilt items array (new rows loaded) does not refetch. */
const itemKey = computed(() => (current.value ? `${current.value.txnId}|${photo.value}|${originalUrl.value}` : ''))

type OriginalState =
  | { s: 'none' }
  | { s: 'loading' }
  | { s: 'error' }
  | { s: 'ok'; original: OriginalBody }
  | { s: 'missing'; code: OriginalMissing['code'] }
const original = ref<OriginalState>({ s: 'none' })
const photoFailed = ref(false)
let seq = 0
let inflight: AbortController | null = null
const box = ref<InstanceType<typeof LightboxPanel> | null>(null)

async function loadOriginal() {
  const mine = ++seq
  inflight?.abort() // the request for an item stepped away from is not wanted any more
  inflight = null
  if (!isEmail.value || !originalUrl.value) {
    original.value = { s: 'none' }
    return
  }
  original.value = { s: 'loading' }
  const ac = (inflight = new AbortController())
  try {
    const r = await fetchOriginal(originalUrl.value, ac.signal)
    if (mine !== seq) return
    original.value = 'kind' in r ? { s: 'ok', original: r } : { s: 'missing', code: r.code }
  } catch {
    if (mine !== seq) return
    original.value = { s: 'error' }
  }
}
/** Retry leaves the page while it loads, so park focus on Close first: focus must never sit on a node that is about to go (Esc and the Tab trap act on the dialog). */
function retry() {
  box.value?.focusClose()
  void loadOriginal()
}
onBeforeUnmount(() => inflight?.abort())
watch(
  itemKey,
  () => {
    photoFailed.value = false
    void loadOriginal()
  },
  { immediate: true },
)

const MISSING_LINES: Record<OriginalMissing['code'], string> = {
  pending: 'The original email is still being copied from Gmail. Check back later.',
  expired: 'Original emails are kept for 6 months; this one has been deleted.',
  gone: 'The original email is no longer in Gmail.',
  too_large: 'The original email is too large to keep.',
  unknown: "The original email isn't available.",
}

/** The one line shown above the fallback card, or '' when the receipt itself is on show. */
const note = computed(() => {
  const l = link.value
  if (!l) return ''
  if (photo.value) return photoFailed.value ? 'The photo is no longer stored.' : ''
  if (original.value.s === 'missing') return MISSING_LINES[original.value.code]
  if (original.value.s === 'error') return "Couldn't load the original."
  if (l.source === 'upload') return l.hasImage ? "The photo isn't shared with you." : 'Photos are kept for 6 months; this one has been deleted.'
  return ''
})
const showImage = computed(() => !!photo.value && !photoFailed.value)
const showFrame = computed(() => original.value.s === 'ok')
const loading = computed(() => original.value.s === 'loading')
const showCard = computed(() => !showImage.value && !showFrame.value && !loading.value)
const doc = computed(() => (original.value.s === 'ok' ? buildSrcdoc(original.value.original) : ''))
const frameTitle = computed(() => `Original receipt email from ${store.value || 'the store'}`)
/** What a screen reader hears when the state changes: one live region that is always there (a node inserted with its text is announced unreliably). */
const announce = computed(() => (loading.value ? 'Loading the original email…' : note.value))
const imgAlt = computed(() => (store.value ? `Photo of the receipt from ${store.value}` : 'Photo of the receipt'))
</script>

<template>
  <LightboxPanel
    ref="box"
    :open="!!current"
    :title="current?.label ?? 'Receipt'"
    :count="items.length"
    :index="index"
    :return-to="returnTo ?? null"
    @close="emit('close')"
    @step="(d) => emit('update:index', index + d)"
  >
    <template v-if="current && link">
      <div class="rl-live" role="status" aria-live="polite" data-testid="receipt-live">{{ announce }}</div>
      <img v-if="showImage" :key="itemKey" :src="photo" :alt="imgAlt" class="rl-img" data-testid="receipt-photo-img" @error="photoFailed = true" />
      <iframe
        v-else-if="showFrame"
        :key="itemKey"
        :sandbox.attr="''"
        :srcdoc="doc"
        referrerpolicy="no-referrer"
        allow=""
        :title="frameTitle"
        class="rl-mail"
        data-testid="receipt-email-frame"
      ></iframe>
      <p v-else-if="loading" class="rl-note" data-testid="receipt-loading">Loading the original email…</p>
      <div v-if="note" class="rl-note-row">
        <p class="rl-note" data-testid="receipt-note">{{ note }}</p>
        <button v-if="original.s === 'error'" type="button" class="btn btn-ghost rl-btn" data-testid="receipt-retry" @click="retry">Retry</button>
      </div>
      <div v-if="showCard" class="rl-paper" data-testid="receipt-card">
        <ReceiptBlock :link="link" in-lightbox />
      </div>
      <a v-else-if="gmail" class="rl-gmail" :href="gmail" target="_blank" rel="noopener noreferrer" data-testid="receipt-gmail">Open in Gmail</a>
    </template>
  </LightboxPanel>
</template>

<style scoped>
.rl-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.rl-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  min-height: 0;
  margin: 0 auto;
  object-fit: contain;
}
.rl-mail {
  flex: 1 1 auto;
  width: 100%;
  min-height: 50dvh;
  border: 0;
  border-radius: 6px;
  background: #fff;
}
.rl-note-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
}
.rl-note {
  margin: 0;
  color: rgb(var(--ink-2));
}
.rl-paper {
  /* A receipt reads as paper in either theme: the card's own colours are pinned dark on white. */
  --ink: 17 17 17;
  --ink-2: 85 85 85;
  --line-2: 221 221 221;
  --amber-hover: 146 64 14;
  padding: 12px;
  border-radius: 6px;
  background: #fff;
  color: #111;
  font-size: 14px;
}
.rl-gmail {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  margin-top: 8px;
  color: rgb(var(--amber-hover));
  text-decoration: underline;
}
.rl-btn {
  min-height: 36px;
  min-width: 36px;
}
@media (max-width: 599px) {
  .rl-btn,
  .rl-gmail {
    min-height: 44px;
    min-width: 44px;
  }
}
</style>
