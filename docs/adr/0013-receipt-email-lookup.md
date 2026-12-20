# ADR 0013: Receipts settle Needs review rows, and a related-email lookup

- **Status:** Accepted (2026-12-04)
- **Date:** 2026-12-04
- **Amends:** [ADR 0008](0008-email-receipts.md) decision 8 (auto-apply stays off for suggestions; a narrow,
  undoable settle of Needs review rows is added) and [ADR 0010](0010-receipt-photo-uploads.md) is kept: a photo
  upload is never settled.

## Context

PayPal and similar rows land in Needs review because the bank text names no seller, while the email receipt that
names it is sitting in Gmail, matched or not yet read. Mike asked to rectify those rows from email and to look for a
related email first, in his words: "rows that arn't filled and emails it hasnt looked at. and all emails that are
looked at should only be withing 3 days plus or minus the purchase record".

## Decisions

1. **Settle rules.** A Needs review row settles only on a Strong match (score 90 or more) from an email receipt
   (`source = 'email'`, never an upload: ADR 0010 decision 5), on a posted row (`pending = 0`), of kind spend, fee or
   refund, never a person-set kind or category. Excluded reasons: `possible_duplicate`, `transfer_to_unknown_account`,
   `rule`. A rule-flagged row settles only when its rule is opted in (`receipt_settle_rules`) and the row carries that
   rule's own message. A PayPal or Venmo row also needs the seller to agree with the receipt (a shared token, or the bank's
   token as a prefix of 8 or more letters on a single word, exact on a joined run; "paypal" alone never agrees). The category comes from the seller's rule, then history, then item
   hints (share of 0.8 or more), else the existing category is kept. The flag `RECEIPTS_REVIEW_AUTO_APPLY` turns it on.
2. **Undo.** `receipt_review_applies` stashes the row's prior state per match. Undo (Applied tab, `POST
   /api/budget/email/apply` with `undo`) restores it only if the row is still the settle's own work (updated by the
   Worker, same category, not in review, no later person edit); otherwise it only unlinks. The receipt goes back to
   unmatched and the row stays in Needs review until a person files it. An undone row is never settled or looked up
   again.
3. **Lookup flow.** Per due Needs review row with no applied receipt, in tiers (fresh rows first, with a reserve of the
   daily calls; then the backlog): claim the row first (`txn_email_lookups`: tries + 1, next try after 1 then 2 days,
   three tries at most), build a Gmail query from the amount and seller terms, read each candidate's metadata, then
   send at most 3 messages per row to the extraction. Each message goes to the model at most once, ever: the
   looked-at record is `receipts(connection_id, gmail_msg_id)`. A state of found, none or ambiguous is kept, and a
   transient Gmail error is a strike, not a try.
4. **The +-3 day window.** Only emails dated within 3 days either side of the posted date are listed (`after:` and
   `before:` with day padding in the query) AND the fetched metadata date is checked as a hard filter before any model
   call, so nothing outside the window is read in full or billed.
5. **The auth gate.** A candidate must pass `authPass`: the Authentication-Results header shows SPF, DKIM or DMARC pass
   for the From domain. This proves only the From domain, not that the sender is who the receipt claims, so the gate
   is a filter on spoofing noise and not an identity proof. A message that fails the gate stores no receipts row and is
   not "looked at", so the live scan may still read it.
6. **Caps and consent.** Spend is counted per day, connection and tier in `receipt_lookup_spend` (tokens times the
   price vars). The pass stops at `LOOKUP_DAILY_USD` or `LOOKUP_DAILY_CAP` calls (checked before a claim and before
   each ingest); a fresh reserve (`LOOKUP_FRESH_RESERVE`) keeps the backlog from starving new rows; a capped fresh row
   is marked done as `capped`. A missing or bad price var stops the pass with `lookup_price_unset`. Consent version 3
   (a mail-search line on the Receipts page) is required; a connection on an older version is asked once more. Manual
   runs do not look up.
7. **The hold.** A fresh Needs review row (updated within 3 hours, posted within 2 days, an eligible reason, not
   person-set, no suggestion or settle, lookup not finished) stays out of the Needs review count and filter while a
   lookup heartbeat (`receipt_lookup_beat`) is under 25 hours old (mail is read once a day, so a healthy heartbeat is up to 24 hours old; the hold itself still ends 3 hours after the row was updated). If the lookup stalls, rows show again. The predicate
   is `reviewHoldSql` in `functions/_lib/budgetDb.ts`; old schemas fall back to no hold.
8. **Pairing.** Same-amount charges within a few days of each other pair to the receipt nearest in date
   (`pairByDate`, `PAIR_GAP_DAYS = 4`); a pairing made by date alone is capped at score 89, so it never settles (see Review fixes). One test expectation changed on purpose: in `ties and ambiguity > ties rank by
   evidence` the weak row moved from 9 to 3 days out (the old 9-day row is now correctly dropped by pairing) and its
   score is 66, not 64.

## Scope

Mike's +-3 day rule governs the lookup only. The platform-sender scan and the matcher's own windows are unchanged
(Amazon charges post at shipment, often more than 3 days after the order email).

## Costs

Live model: Haiku 5.5 at $0.10 in / $0.50 out per MTok (`LOOKUP_USD_PER_MTOK_IN` and `_OUT`). Caps: $1.00 a day and 120
calls per mailbox per day; the backlog is about $3. After the backlog clears, `LOOKUP_DAILY_USD` is lowered to fit the
measured daily volume (a var change, no code). Read the spend with one count query over `receipt_lookup_spend`
(backlog tier = the backlog, fresh tier = the daily cost).

## Deviations recorded by the stage writers

- The lookup window is +-3 days, bare terms OR-ed, with no trailing `-from:me` or category exclusions (plan had -11/+4
  and a refund -22 window); Mike's rule replaced it.
- `tries` and `strikes` allow 0..10 (schedule uses 3). No `idx_lookup_conn`; add it if a connection delete is ever added.
- The stash is keyed by `match_id` with an FK; `applied_stamp` is informational and undo never tests it; no `score` or
  `restored` columns.
- The heartbeat is written when every due fresh row was served or capped, including the idle case with none, so a
  healthy idle pass keeps it fresh.
- "Created within 3 hours" is `updated_at` within 3 hours plus the 2-day posted floor, because `transactions` has no
  `created_at`; the rule-opt-in reason is left out of the hold (those rows show at once).
- Settle runs after the lookup only for the rows the pass touched, and only when the settle flag is on.
- Any future rebuild of `transactions` must copy and restore `txn_email_lookups` and `receipt_review_applies`.

## Review fixes (2026-12-04)

- **At most once.** The Gmail message id is written to `receipt_lookup_seen` before the model call, so a retry never bills it twice.
- **Found.** The row's lookup state is set to found only when a real match exists after the rematch.
- **Backlog.** The backlog tier runs once a day, not every pass.
- **Amounts.** The `1,234.56` amount form is read as well as `1234.56`.
- **Seller check.** Only the bank token may be a prefix (5 or more letters), and mail-host labels (mail, info, noreply and the like) in the sender domain never count. A bank token that runs the seller's name together (`homedepot`) also agrees with the receipt's merchant words joined (`home` + `depot`).
- **Date pairs.** A date-paired match is capped below both `AUTO_MIN_SCORE` and the configured `RECEIPTS_AUTO_MIN_SCORE` (minus 1, as the near rule is): shown to a person, never auto-applied, settled or counted Strong, whatever the variable is set to.
- **Consent.** Consent version 3 wording is the one shown on the Receipts page. The Gmail message id of a searched mail is kept so it is not sent to Claude again while the mailbox stays connected; a purge on disconnect clears the seen list.
- **Time window.** The plus or minus 3 days of the lookup's date window are UTC days, so a US time zone sees up to 8 hours of drift at the edges.

## Open

- Functions N2: the Applied readback can attribute a concurrent undo to the wrong actor.
- Functions N3: when the rule is gone, Undo restores the category source `rule` with a NULL `rule_id`.
- Functions N4: bank writes extend the settle hold.
- Worker N2: the lookup reads the mail meta before the per-row cap is checked.
- Worker N3: bare search terms (recorded deviation; safe).
- Matcher: seller agreement on a single shared common word (`american`, `blue`) has no specificity floor.
- Worker: weekly-repeat rows (date-paired, score under 90) never reach `found`, so the lookup re-searches them up to the tries limit.
- Worker: a 429/529 that hits one row while others succeed still counts as a strike.
- Worker: a lone poison 400 repeats every daily read, unbilled.
- Worker: the 50-minute `next_at` is long past by the next daily read, so a run that overruns skips nothing.
- Seller check: a bank name shortened on a joined run (`homedepo` vs "Home Depot") now goes to review instead of settling.
- Worker: a connection failure before anything is sent still uses up that message, one per run during an outage (it fails closed).
- Seller check: apostrophe stripping can make a short Venmo handle like `johns` agree with "John's Pizza".

## Rollback

Set `RECEIPTS_LOOKUP` to `"0"` (kill switch: no more searches, spend stops) and `RECEIPTS_REVIEW_AUTO_APPLY` to `"0"`
(no more settles). Existing settled rows can be undone from the Applied tab. For a full rollback revert the Pages and
Worker code first (the hold names the new tables), then run the ROLLBACK block at the end of
`migrations/gss-budget/0013_receipt_email_lookup.sql` (six DROPs, then the `d1_migrations` row).

## Alternatives considered

A `receipt` category source (needs a table rebuild); an insert trigger; re-running the matcher for the backlog;
amount-only search (too many false hits).
