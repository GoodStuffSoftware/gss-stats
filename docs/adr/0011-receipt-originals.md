# ADR 0011: Cleaned copies of email receipts

- **Status:** Accepted (2026-12-02)
- **Date:** 2026-12-02
- **Amends:** [ADR 0008](0008-email-receipts.md) decision 4 (who sees what) and decision 10 ("no mail text is
  stored beyond the fields"). A sanitized copy of each receipt email is now kept for 183 days, owner-only by default.

## Context

A parsed card is not the receipt. Mike asked to see the receipt itself from its transaction and to keep it for six
months. Until now the receipts Worker discarded the email text once the fields were extracted.

## Decisions

1. **Keep a cleaned copy, made at ingest.** The receipts Worker stores a sanitized copy of each email receipt in the
   private KV namespace `RECEIPT_IMAGES_KV`, key `mail/<connection id>/<receipt id>` (opaque ids only). Scripts are
   removed, links are made inert, remote images are dropped (alt text stays), inline images stay. The browser shows it
   in a sandboxed frame. The copy is never sent to Anthropic.
2. **183 days, absolute.** The KV expiration is 183 days (about 6 months) after the receipt was added, so a backfill never
   extends it. After that the lightbox shows the parsed card. Parsed fields, items and matches stay until the receipt
   is deleted. Disconnecting Gmail deletes the copies (purge of the `mail/<connection id>/` prefix).
3. **Owner only by default.** Only the mailbox owner can view the copy. The other person keeps seeing receipt fields
   only, as in ADR 0008 decision 4. The Pages var `RECEIPTS_ORIGINAL_SHARE` is `owner` (default and production) or
   `both`; `both` lets the other person view it once a match is applied. Switching to `both` needs new consent
   wording first.
4. **Automatic backfill.** Older email receipts get their copy in small daily batches (20 messages per mailbox per
   mail run), newest first, applied matches before suggested before unmatched, by reading the message again from Gmail. The
   scope stays read-only. Nobody re-runs anything.
   The stages run in the order applied, suggested, unmatched, no_total, dismissed (never skipped, pending or error rows),
   each newest first, with a keyset cursor kept in KV. A message gone from Gmail (404 or 410) or unreadable gets a `gone`
   or `none` marker, so it is never read again; one that keeps failing with a server error gets a `none` marker on the third
   strike, and one that keeps ending runs on a rate limit, a network error or a reconnect request is skipped past after six
   runs with no marker. A finished pass starts over a week later, to catch any copy an ingest could not store. The
   backfill writes to KV only (no D1 write), and checks the connection is still active before every write. A disconnect
   purges the mailbox's copies and cursor in pages, and an hourly sweep finishes the purge of any revoked connection,
   also with the kill switch off.
5. **Kill switch.** The Worker var `RECEIPTS_ORIGINALS` (`"1"` = on).

## Consequences

- Stored copies hold more personal data than the fields (address, order details). They sit in private KV, behind
  sign-in, and expire at 183 days. KV is not in the D1 Time Travel backup.
- `/privacy` and the consent text say so; `public/privacy.html` is the public statement.
- Copies (ingest and backfill) need the connection's recorded consent version to be at least 2, the wording that names them; a connection on v1 keeps parsing and syncing, and gets copies after one click on Agree on the card (`POST /api/budget/email/consent`, no Google round trip).
- The Google restricted-scope check applies to stored message content: confirm the OAuth app status before landing.

## Alternatives considered

- **Read from Gmail on demand.** Pages would need the token key, would use the owner's token for another viewer, fails
  when mail is deleted or Gmail is disconnected, and keeps nothing.
- **Parsed card only.** Not "see the receipt"; it remains the fallback.
- **Show the copy to both people by default.** Rejected: the consent text promised fields only.
- **Retention counts from the email's date (2026-12).** A copy expires 183 days after the email's own date, not after the receipt was stored, so history-scan mail older than that gets no copy.
