VERDICT: FIX

RISK: high (agree with the writer's rating). I did not lower it.

I read the diff and the code around it, and ran nothing. The writer's raw vitest and typecheck output is in the brief (1242 passed, typecheck clean). It covers the changed dirs but not `ReceiptLightbox.test.ts` coverage of the renamed testid (finding 2). I have no write tool, so this reply is the report that was meant for `REVIEW-lb-s6.md`.

I found no ADR deviation. ADR 0005 and 0007 hold: the viewer is the shared `LightboxPanel` and `ModalPanel`, and the one-off `ReceiptPhotoModal` is deleted. No source or doc still references the deleted file.

### Should-fix

1. **Previous and Next step through the wrong list when a filter or sort is on.** `BudgetTable.vue:266` builds the items from `rows.value`, but the table draws `viewRows` (`:142`, passed as `:rows="viewRows"` at `:346`). `viewRows` is `applyTxnView(rows, viewPrefs)`, which filters by search, merchant, category, account, person and date, and orders by `sortKey` and `sortDir`.
   - With a search active, Next lands on receipts of rows that are hidden. "n of m" counts hidden rows too.
   - With a non-default sort, Next goes in server date order, not the order on screen.
   - The open index is found by `txnId`, so the first receipt shown is correct. The bug is only in stepping and the count.
   - `receiptView.ts:1` says "in list order", and the CHANGELOG bullet says "the other receipts in the list". Both describe the visible list. `viewRows.value` is the likely fix.
   - No test covers filter or sort. A test should set `viewPrefs` or search and check that "n of m" and Next follow the visible rows.
   - The plan text said "rows x receiptOf", but the plan's own intent was "in the list".

2. **A test guard in `ReceiptLightbox.test.ts:237` now checks nothing.** It asserts `receipt-card` contains no `[data-testid="receipt-photo-btn"]`. The diff renamed that testid to `receipt-view-btn`, so the assertion passes whatever the card renders. This is the lightbox-side proof that the fallback card has no View button of its own. `ReceiptBlock.test.ts` still checks `inLightbox`, but this integration check lost its teeth. The writer's own grep for `receipt-photo-btn` would have caught it.

3. **Button inside button (the writer's note 1): the event handling holds, but real-browser behaviour is unverified.** The nested `<button>` sits in the slot rendered inside `button.et-text-btn` (`EditableTable.vue:630-647` and `:750-757`).
   - **Click:** `@click.stop` runs on the inner button, which is below the outer `@click="onTextClick"`, so peek and edit never fire.
   - **Hold:** `@pointerdown.stop` keeps the event from the outer `holdStart`.
   - **Tip stays put on press:** `useToggletip`'s capture-phase `pointerdown` ignores targets inside `.et-hold`, and the outer button is that class.
   - **Enter and F2:** Vue compiles `@keydown.enter.f2.stop` to `withKeys(withModifiers(fn, ['stop']), ['enter','f2'])`. The stop only runs for those keys, so Enter synthesises a click on the inner button and the outer `onTextKey` (which calls `preventDefault` and `openText`) is skipped.
   - **Focus:** `focus` doesn't bubble, so focusing the inner button doesn't trigger the outer `onTextFocus` (the keyboard-focus tip).
   - **Content model:** a button inside a button breaks the HTML content model. axe-core's `nested-interactive` rule flags it. ARIA marks button children as presentational, and the outer button carries `aria-label="Edit …"`. So a screen reader may never announce "View receipt: …". I could not verify AT behaviour.
   - **Firefox:** bug 1089326 (child click targeting) was fixed in Firefox 66. I found no source on nested-button activation in Firefox or Safari.
   - **Disabled outer button:** while a row is `pending`, the outer button is `disabled` (`EditableTable.vue:275`, `:636`). Browsers may swallow clicks on the inner button during that window. This is transient.
   - **Read-only viewers:** with `canEdit` false the table renders the slot without the outer button (`:649`), so the nesting doesn't apply and the button is fine there.
   - **Checks for the later browser stage:** Firefox and Safari on mouse, touch and keyboard (Tab to inner, Enter). VoiceOver and NVDA reading the note cell. A row with a pending PATCH. These need to happen before this is called done. If they fail, the fix is to render the button outside `.et-text-btn`, which means an `EditableTable` slot change.

### Nits

4. **Stale comment at `BudgetTable.vue:442`.** It says "a click or tap opens the tip, which shows the whole Receipt block". Clicking the receipt line now opens the viewer. The tip opens from the note text only.

5. **The tip's "View receipt" button stays 36px on phones.**
   - `ReceiptBlock.vue:129-133` leaves `.rb-view` at `min-height: 36px`. The same diff lifts the adjacent `.rb-link` to 44px under 600px (`:144-149`).
   - On a phone this button is the main route from tapping the note to the viewer, so it is inconsistent with the 44px rule the stage applies elsewhere.
   - No test covers the new Gmail 44px rule either.

6. **`@pointerdown.stop` stops the bubbling `pointerdown` on the receipt button.** `AccountMenu.vue:66` closes on a non-capture document `pointerdown`, so pressing the receipt button no longer closes an open account menu. The other listeners (`useToggletip`, `TxnToolbar`, `NavPopover`, `SmartDateRange`) use capture and are fine. Very minor, but the stop is broader than the "no hold-to-edit" goal needs.

7. **Two new tests claim more than they check.**
   - "keeps the same receipt on show across a re-render" (`BudgetTableReceipts.test.ts`) only does `setProps({ canEdit: false })`. Nothing changes the rows, so it would also pass with live (non-snapshot) items. It doesn't prove the S5 "stable items" note. A test that reloads rows (`refreshKey` or load more) while the viewer is open would.
   - "Enter on the button opens the viewer, not the editor" only asserts that no editor appears, not that the viewer opened. It does catch a removed `.stop`.

8. **`aria-label` repeats itself when there is no merchant or total.** `receiptSummary` returns `'Receipt'` then, so the label reads "View receipt: Receipt".

9. **`ReceiptsReview.vue:306-321` maps a `ReceiptRow` to a `ReceiptLink` inline.** A pure mapper next to `receiptLabel` in `receiptView.ts`, with a unit test, would match where the other lightbox helpers live. It is only used there, so this is low priority.

10. **Edge: `openReceipt` returns silently when the row is gone.** At `BudgetTable.vue:267`, if rows reload after the tip opens, `index < 0` and "View receipt" in the tip does nothing, leaving the tip open.

### Checked and fine

- ReceiptBlock now emits `view` with no payload. No other consumer listens for `view-photo`. The `receipt-photo-btn` and `rb-photo` names no longer appear in source except the stale test at finding 2.
- `ReceiptsReview.vue` passes one photo item, so there is no stepper. The test asserts Close returns focus to the button.
- The CHANGELOG has one bullet under `[Unreleased]`, in the project's format, with no filenames.
- No README sentence describes the tip's old "View photo" button. README `:2917` is about the review list, which still has it.
- The `TxnToolbar` line is untouched.
- `?raw` source-text tests are an established pattern here, for example `BudgetTable.test.ts:670`.

### Checks I would have run (not run: no shell)

- `vitest run` on these test files: `BudgetTableReceipts.test.ts`, `BudgetTable.test.ts`, `ReceiptBlock.test.ts`, `ReceiptsReview.test.ts`, `ReceiptLightbox.test.ts`, `receiptView.test.ts`.
- A new test for finding 1. It would mount with a search or sort active and check that "n of m" and the Next order match `viewRows`.
- The browser checks listed under finding 3. Not checked for real: the changed behaviour was not checked in a browser, which is by design for this stage.

(review path: API credits, sdk, claude-sonnet-5-5, 23 turns, $0.76, target primary)
