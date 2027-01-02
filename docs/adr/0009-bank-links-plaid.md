# ADR 0009: Bank links for Budget through Plaid and a separate Worker

- **Status:** Accepted (2026-11-27)
- **Date:** 2026-11-27
- **Amends:** [ADR 0002](0002-google-auth.md) (one more unauthenticated path, `POST /hooks/plaid`, checked by
  signature instead of a session); [ADR 0007](0007-budget-section.md) decision 2 ("nothing else binds" the budget
  database): one more binder, the banks Worker (as [ADR 0008](0008-email-receipts.md) already added the receipts
  Worker).
- **Amended by:** [ADR 0015](0015-business-accounts.md) (automatic categorizing respects the account's purpose).

## Context

Budget is fed by statement files a person loads by hand. That is accurate but late, and a card's balance and due
date are only as fresh as the last file. Plaid can deliver the same transactions, the balances and, for cards and
loans, the payment details directly from the bank, so the page stays current without a load.

Three things make this the most sensitive addition to Budget so far. A Plaid access token reads a bank login's
transactions until it is revoked. The repository is public, so no bank data, name, amount or id may reach code,
tests or docs. And Plaid's free plan allows 10 production Items (bank logins) for life; removing one does not
return its slot, so a careless link is a permanent cost.

## Decisions

1. **The Plaid Link web SDK, not Hosted Link.** The page opens Link in the browser, which hands the public token
   to `onSuccess` directly, so the server can check for a duplicate bank login before it spends a slot. Hosted
   Link has no plan restriction but would need the `SESSION_FINISHED` webhook or polling to get the token back.
   The SDK script is loaded from `cdn.plaid.com` only when a person clicks Link (Plaid does not allow
   self-hosting it); the site's CSP is only `frame-ancestors 'none'`, so no CSP change is needed. A bank that uses
   OAuth returns to `/banks/return`, a path (Plaid forbids query strings in the redirect URI) that Pages serves as
   the single-page app, behind sign-in. The page stores the link token locally for 30 minutes so it can resume
   Link there, then replaces the address with the Banks page.
2. **A separate Worker holds every Plaid secret.** `gss-budget-banks` (`workers/banks/`) has no public URL and no
   route (`workers_dev = false`, `preview_urls = false`). It alone holds the Plaid client id and secret and the
   token key (account Secrets Store bindings), creates link tokens, exchanges the public token, fetches and
   applies transactions on a cron, and removes Items. Pages reaches it only through the `BANKS` Service Binding,
   so compromising a Pages Function does not reveal an access token. The Worker must deploy before Pages, which
   the deploy workflow orders (`deploy-banks`). Every caller route re-checks the owner address against the
   allowed list, so a stray binding cannot act for a stranger.
3. **One unauthenticated path, `POST /hooks/plaid`, amending ADR 0002.** Plaid cannot sign in. The path is the
   exact string `/hooks/plaid`, method POST, and skips the session gate and the origin check (Plaid sends no
   Origin); the host guard and the https redirect still apply and any other method gets the normal gate. Pages
   reads at most 64 KB, requires the `plaid-verification` header, forwards the raw bytes to the Worker and
   never parses or logs them. The Worker verifies Plaid's ES256 JWT (algorithm, key id, key age, signature over
   the header and payload, `iat` within five minutes, and the body's SHA-256 against the signed claim, compared in
   constant time) before it touches D1, and answers 401 with no detail otherwise. A webhook only sets flags
   (sync requested, reconnect needed, new accounts) or, on a revoke (`USER_PERMISSION_REVOKED`,
   `USER_ACCOUNT_REVOKED`), removes the Item at Plaid and wipes its token; no HTTP path runs a sync.
4. **The slot log is append-only.** `plaid_slot_log` gets one row per production exchange attempt, written before
   the exchange call and counted from then on (a timeout keeps counting: over-counting is the safe side). Three
   triggers refuse a delete, an update other than pending to done or failed, and an insert that reuses an id (how
   REPLACE would delete). The slot counter and the guard count only this table, so the number of the 10 used
   cannot be edited or drift when an Item is unlinked. The guard is one atomic `INSERT ... SELECT ... WHERE count
   < 10`. Sandbox Items never count. Items made before this app existed are entered once by hand as `prior` rows.
5. **The access token is encrypted with AES-256-GCM, and the Item id is the AAD.** The code is the receipts
   Worker's `tokenCrypto.ts` (imported, not copied); the key is its own (`BANKS_TOKEN_KEY`), not the receipts key,
   so one leak does not open both. A stored token copied onto another row will not decrypt. The key can rotate:
   `BANKS_TOKEN_KEY_OLD` still decrypts, and a sync that used it re-encrypts under the current key. The plaintext
   token exists only inside a Worker request or tick, never in a response, a log, Pages or D1. The public token
   crosses Pages once (single use, 30-minute life). Logs hold counts and codes only.
6. **Sync is a cron, one whole update at a time, and every write is keyed.** A webhook or "Sync now" only sets
   `sync_requested_at`; the Worker's `*/10 * * * *` cron picks at most three due Items, claims each with a
   15-minute guard, fetches the whole `/transactions/sync` update in memory (restarting on a mid-pagination
   mutation, stopping at 60 pages; an empty answer for an Item whose accounts are all investment counts as a good sync, because
   `/transactions/sync` does not cover investment accounts and a retry every tick would never change it), then applies it in D1 batches whose last statement moves the cursor. A run that
   dies part way and repeats from the old cursor ends in the same state. A daily check asks Plaid about Items that
   need a reconnect, and liabilities and balances refresh about every 20 hours (never the paid balance call).
   **Chunks and the cursor base.** A long first sync is applied in chunks of 6 pages, each ending with its own cursor write, so a
   later tick resumes mid-update. Plaid can refuse a mid-update cursor (`TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`) when the data changes under it, so the Item also keeps
   `sync_cursor_base`, the cursor the update began at (empty for the very first sync, NULL when no update is in progress). It is
   saved with the first chunk and cleared with the chunk that ends the update (`has_more` false). If a mutation error or an
   `INVALID_REQUEST` arrives on the first page of a resumed chunk, the run restarts once from the base, and only once per run: a
   second failure, or a failure from the base itself, fails the run normally and the Item stays as it was for the next tick.
   Rows already applied are rewritten to the same state, so the restart is safe for every row the replay from the base lists.
   **Known edge case.** A row written in an already-saved 6-page chunk that Plaid then removes during a mid-update mutation is not
   in the replay from the base, so it stays as an extra row. It takes an update over 3,000 rows plus a mutation part way through.
   A person can exclude the row, no person edit is lost, and pending-to-posted is not affected (the posted row's pending id maps
   to the earlier row and posts it in place). Follow-up fix: stamp the rows written since the base, then after the replay prune
   the unedited ones the replay did not list.
   **Tick budget.** D1 allows 1,000 queries per Worker invocation (a batch counts as one). A chunk starts only if the queries used
   so far plus `WORST_CHUNK_QUERIES` (280, derived in `sync.ts` from the 3,000-update chunk: 120 loading state, 35 planning pairs,
   122 applying) fit under `TICK_QUERY_BUDGET` (600); `OTHER_TICK_QUERIES` (150) is reserved for the reconnect check and the
   liabilities tick in the same invocation, so the worst case is 600 + 150 = 750, under 1,000. A test counts the real queries of a
   worst-case chunk against the constant.
7. **Dedupe, and what a person's edit is worth.** A Plaid transaction maps to a Budget row in `bank_txns`: the sync
   either inserted the row or only claimed an existing statement row (role `matched`, never written). A pending row
   that posts is updated in place, keeping its id, category, edits and receipt matches. At the cutover (`sync_from`,
   the day after the account's newest row) one same-amount row within three days is matched, two are flagged
   `possible_duplicate`, none inserts. A manual category or kind, a note and an address in `updated_by` are never
   overwritten by a modify, a posting or a resync. If Plaid removes a row a person has edited, it is marked
   `dropped` and waits for Delete or Keep on the Banks page; an unedited removed row is deleted.
   Deleting a removed row first unpairs its partner, in the same batch and only while the removed row is still untouched, so a
   delete never leaves a dangling `pair_id` and a kept row keeps its link. Only the partner's `pair_id` is cleared; its category,
   kind, included and note are never written, so a person's edit of the partner survives. Two pending sides that post in the
   same update are paired like any other new rows.
8. **The statement load steps aside for a linked account.** The load's insert is guarded: rows dated on or after
   `sync_from` for an account whose bank feed is on are skipped, so a file and the bank never double up. Rows before
   the cutover still load, and the statement's own facts (balances, APR) load as before. When an account is linked with no statement rows, its `sync_from` is NULL and is set to the earliest posted date the bank returned for it, but only once Plaid reports the historical pull complete (`HISTORICAL_UPDATE_COMPLETE` on a page, or the `historical_done` flag the webhook sets), because the initial update carries only the recent days and the older historical rows arrive later, and setting it earlier would skip them. Loan and debt readings
   taken from the bank are marked source `bank` and never replace a person's own entry for the same day.
9. **Bank data is household data; management is the linker's.** Both listed Budget people see every linked
   account and row (the person filter is only a view), as with statement files. Only the person who linked an Item
   maps its accounts, reconnects, shares new accounts and unlinks it. Anyone listed can ask for a sync. The slot
   count is household-wide. One exception: the Banks status read, when `BANKS` is bound (never from the preview), fills
   the Budget account of a never-set-up bank account that matches exactly one Budget account by last 4 (kind fitting
   the account type); it only fills an empty mapping on a Sync-off row, so nothing imports until the linker turns Sync
   on, and a person's choice (including none) is never changed.
10. **No Item from the preview.** `dev.gss-stats.pages.dev` shares the production budget database, so it does not
    bind `BANKS`: every bank route but the status read answers 503 `banks_not_configured` there, and so does the
    webhook path. No agent, test or script creates a production Item; development uses Plaid's sandbox, locally.
11. **What is read and kept is bounded.** Transactions (date, amount, description, merchant name as the fallback
    description, pending or posted) for up to two years, USD only; each account's name (masked), type, last four
    digits, balances and credit limit; for cards, mortgages and student loans the typed fields: interest rate,
    minimum payment, next monthly payment, due date, overdue flag, past-due amount, last statement date and balance,
    last payment amount and date, escrow balance, original loan amount and date, interest and principal paid this
    year, and payoff or maturity dates. Masking (`maskDigits`) cuts a run of 5 or more digits, and a number written
    in groups (single spaces, dashes or slashes) that totals 9 or more digits, to a bullet plus its last four;
    shorter numbers and dates stay, and so does a phone number written in groups (3-3-4) with spaces or dashes; an unbroken 10-digit number is cut. It is applied to descriptions and to account and bank
    names. Plaid's own ids are kept (item, institution, account and transaction ids, and `transactions.bank_ref`
    as `plaid:` plus the transaction id) and stay after an unlink. Never kept or logged: the full account number,
    routing numbers, property or servicer addresses, payment reference numbers, and Plaid's own category.
    `/privacy` names every field above and must change with this list. Consent is asked of each person before
    their own first link (the card shows until they own an Item); `consented_at` (when that link was made, not the person's first agreement) and `consent_version` are stored
    per Item.
12. **Deleting a Budget account that a bank account feeds is refused.** `bank_accounts.account_id` is
    `ON DELETE SET NULL`, but the table's CHECK (`sync <> 'on' OR account_id IS NOT NULL`) fails first, so such a
    delete errors. That is a backstop, pinned by a test. No account-delete route exists today; one added later must
    answer 409 `account_synced` ("This account gets bank transactions. Stop syncing it on the Banks page first.")
    before it touches the row.

## Consequences

- One more place holds secrets, a small one with no public surface. The cost of a leak at Pages is a link token
  or a flag, not a bank login.
- Unlinking ends Plaid's access (`/item/remove`) and wipes the token, key id, cursor and the card and loan details;
  the `debt_balances` rows the sync wrote (balance and rate, source `sync:plaid`) stay as part of each debt's history; the Item's name, the accounts' masked names, last four digits and balances, and every transaction already in
  Budget stay as household records, with the owner address, consent record, Plaid's ids and the sync-run counts. It
  does not return the slot; `plaid_slot_log` keeps the Plaid item id, institution id and the linker's address.
  Revoking access at the bank or through Plaid does the same once Plaid sends the webhook.
- The slot counter is only as right as the number of Items made outside this app, which a person enters once.
- The one public path accepts anonymous POSTs; the cost is bounded (64 KB cap, a header check, then a signature
  check before any database read, and negative caching of unknown key ids).
- The migration (`migrations/gss-budget/0005_bank_links.sql`, six tables, three triggers and `transactions.pending`)
  is additive and applied by hand, once, with a Time Travel bookmark first. The deployed code runs unchanged
  against either state, but the guarded statement load needs 0005 before it runs.
- A webhook-driven sync can lag by up to ten minutes (the cron tick), and a first pull of two years runs in the
  background, not in a request.
- The privacy policy at `/privacy` gains its own Bank links section. Plaid's own end-user terms apply to the
  bank login step.

## Alternatives considered

- **Hosted Link.** Rejected (decision 1): the duplicate check before the exchange needs the public token at once.
- **Doing it in Pages Functions.** Rejected: the client secret, token key and access tokens would sit in the
  public-facing project, and a two-year first pull does not fit a request.
- **Counting slots from Plaid or from live Items.** Rejected: neither survives an unlink. An append-only log
  does, and a wrong row can never be removed, so rows are only written, never corrected.
- **Plain-text token behind D1 access control.** Rejected, as in ADR 0008: a database read would hand over bank
  logins. With AES-GCM the key lives only in the Worker's Secrets Store.
- **Reusing `RECEIPTS_TOKEN_KEY`.** Rejected: one leak would open mail and bank tokens together.
- **Replacing statement rows with bank rows.** Rejected: statement rows carry a person's edits and receipt matches.
  Matching at the cutover and skipping the load afterwards keeps them.
- **Plaid's own category.** Not stored: the site's classifier and merchant rules already categorize statement rows,
  so a bank row gets the same category as the same purchase on a statement.

## Amendment 2026-12-02: categorize synced rows from history

**Cause.** Plaid's description text yields different merchant keys than the same purchase on a statement, and a bank row was
categorized only by the person's merchant rules and the keyword map. Rows with no rule landed uncategorized or in Needs review
even for merchants the person had filed many times.

**History layer** (`src/lib/budget/history.ts`, pure). The classifier order is now: rules, history, an empty slot for Plaid's
category hint (stage 2), the keyword map, then low confidence (Needs review). A history hit saves `category_source = 'auto'`
with confidence 55, above the 40 `low_confidence` threshold. Lookup is by merchant key first, then by the shown merchant name;
ambiguous key evidence is not overridden by the name tier. A category is used only when it holds at least 80% of at least 2
evidence rows, or when the evidence is a single manual pick: with 2 rows both must agree, with 5 one stray row is tolerated
but a 3-2 split is not, a lone rule row is not enough (a rule can be broad), and a lone manual pick is a deliberate choice. A
wrong silent category costs more than one more row to review. Non-category kinds and hidden-merchant rows do not use history.
Plaid's `merchant_name` is tried as a second wording (never stored). History applies to synced rows and to the hourly
re-check pass; statement imports use it too since 0.94.0 (the load tool's `--context` read fills `PlanContext.history`; see the
0.94.0 amendment below). A sync that inserts rows pays one indexed read by merchant key.

**Evidence rule.** Only rows a person or a rule categorized (`category_source` `manual` or `rule`) count, never `auto`;
otherwise a history-made category would reinforce itself row after row.

**Re-categorize pass** (`workers/banks/src/recategorize.ts`). Handles bank-synced rows still uncategorized or in review for low
confidence or a hidden merchant. It never touches a row a person touched (manual category or kind, category edits, receipt
matches, notes, excluded rows, rows edited by a signed-in person) nor rows in review as a possible duplicate or a transfer to
an unknown account. Writes are compare-and-set on `updated_at`, with the guards repeated in the UPDATE. It runs in the sync
tick after inserts, or in the first 10 minutes of each UTC hour. The candidate read is driven by the partial index
`idx_txn_recat` (migration 0007), so it reads rows in proportion to the unsettled ones, not to the table; a run with no
candidates costs that one read, and rows nothing can settle stay candidates and add the accounts, rules and history reads. Each
run is capped at 2000 rows read and 500 writes. The row keeps Needs review, with its reason, while the fresh classification
still raises one; it never sets `possible_duplicate`.

**Receipt re-match.** After a sync inserts rows, the banks Worker asks the receipts Worker to re-match receipts
(`RECEIPTS` service binding, `POST /rematch`, fire-and-forget; a missing binding or failed call only skips it).

**Stage 2 (same release).** Plaid's category is added as a fallback after history and before the keyword map; see
Amendment 2026-12-02 (b) below.

## Amendment 2026-12-02 (b): store Plaid's category

**Decision.** Plaid's category for each synced transaction (primary, detailed, confidence, taxonomy version) is now stored,
in four `bank_txns.pfc_*` columns (migration 0007). The classifier uses it after the person's rules and history and before
the keyword map, only at HIGH or VERY_HIGH confidence and only when it maps to an active Budget category; never for income,
transfers or loans. Such a row is saved `auto` at confidence 50 (above the 40 `low_confidence` line, below history and
keyword), so it never counts as history evidence. The full order is in the README, "How rows get a category". Rows synced before this release get Plaid's category
once per bank link by a read-only fetch, so the hourly pass can re-categorize them.

**Why.** It lifts categorization for merchants the person has no history with. This reverses two earlier lines: decision 11's
list of data never kept (it named Plaid's own category) and the Alternatives entry "Plaid's own category. Not stored".

**Consequences.** Four more columns per synced row and a once-per-link fetch to fill older rows. The privacy page's Bank links
section says the label is stored and used only to suggest a category. A wrong Plaid label can file a row silently, but only
at high confidence, and a person's edit or rule always wins.

**Undo.** Stop reading it (the classifier slot) and drop the four `bank_txns.pfc_*` columns with 0007's rollback block.

**Amended 0.94.0 (statement rows).** Plaid's category is for synced rows only; a statement row, even a bank row's later match,
never takes it. The hourly pass now also covers statement rows (`transactions.statement_end` set: no `bank_txns` row, or one whose role is not
`inserted`) that are still uncategorized or in review for low confidence or a hidden merchant, in the first run of each hour (UTC
minute under 10, `statementsDue`) and in production only, never in a pass that runs only because a sync inserted rows or a backfill
filled some. Same order, same guards and the same compare-and-set as for synced rows.

**Amended 0.94.0 (capped statement pass).** The first version of that pass read every unsettled statement row on every tick and a history
lookup for all their merchants; at today's size that was a large share of the daily read budget, and it grew with the backlog. It is now
capped, so one run reads a fixed worst case however many rows are stuck:

- **One window a run.** `recategorizeStatements` takes `STMT_WINDOW` (40) rows, newest first, strictly older than a cursor kept in the
  one-row table `recat_state` (migration 0010), and writes the cursor once per run, before the writes (a row that cannot be written cannot
  hold the walk). A window that comes back short wraps the cursor to the newest. A row the guards refuse (a person touched it, a possible
  duplicate) is only passed over.
- **The window query.** Two index branches on `idx_txn_recat_stmt` (`posted_date = ? AND rowid < ?`, then `posted_date < ?`), each
  `LIMIT 40`, merged and limited to 40 again before any table row, `bank_txns` or guard probe is read. Deviation from the plan: the row-value
  form `(posted_date, rowid) < (?, ?)` is served by SQLite only as `posted_date < ?`, which would walk and discard the cursor day.
- **Capped companions.** Accounts `LIMIT 101` and rules `LIMIT 401` (more than 100 accounts or 400 rules skips the part and logs
  `accounts_cap` or `rules_cap`); at most 12 distinct merchant keys and 12 distinct shown names a run (a row that would add a 13th stops the
  take, logged as `stopped`; the rest of the window follows next run).
- **The evidence read.** One query, `STMT_EVIDENCE_SQL`, for every taken row's merchant: per merchant key and per shown name, the first and
  the last `STMT_EVIDENCE_ENDS` (30) entries, in index order, of that merchant's history evidence (a spending row a person or a rule filed:
  `category_source IN ('manual','rule')`, a category, `kind IN ('spend','refund','fee')`), from two partial indexes:
  `idx_txn_evid_key_acct (merchant_key, category_id, category_source, kind, account_id)` (migration 0017) and
  `idx_txn_evid_name (lower(merchant_name), category_id, category_source, kind)` (0010), each read in its own column order. Their WHERE text
  equals `EVIDENCE` in `recategorize.ts` (a test pins them against each other). `idx_txn_evid_key` (0010, the same without `account_id`)
  stays until a later release, for a rolled-back Worker. The read per
  lookup is two index range ends with a LIMIT, so it does not grow with the merchant. `historyFromEnds` tallies the two ends (deduped by
  rowid) and the unchanged `lookupHistory`/`unambiguous` decide, so every merchant now gets rules, then history, then keywords: there is no
  "too big" rules-only path any more (`STMT_MERCHANT_ROWS_MAX`, the size check, `big_rows`/`big_lookups` are gone).
  `HISTORY_SQL` is unchanged (the statement load tool shares it) and still uses `idx_txn_merchant`/`idx_txn_mname`.
  Why not an exact count: a B-tree keeps no subtree counts, so deciding `unambiguous` (the top category holds 80% or more) for a merchant with
  R strays reads about 5R entries and R is unbounded; the only exact bounded design is a trigger-kept tally table, rejected because a dropped
  or bypassed trigger leaves a stale tally that files rows into a wrong category silently. This design fails only toward Needs review.
- **When the two ends equal the full history.** Let T be a merchant's history rows and P = 30. (i) T below 2P: the two ends overlap and
  cover everything, so the answer is exact. (ii) T at least 2P: whenever the two ends say category c, the full history says c too (c holds
  80% of the ends, so it holds more than P of them, its block covers the middle, every other row is inside the ends, and c's share of the
  full history is at least its share of the ends): never a different category. (iii) the full history says c and the other categories hold at
  most 2P/5 = 12 rows: the ends say c. **EDGE-S** (the safe side): T at least 60, the full history says c, and the others hold more than 12
  rows (so c has 52 or more): the ends say nothing, but the lookup was cut short, so the row is left as it is: no keyword guess, because the
  full history might decide and a keyword could name another category (a rule still files it first). The pass tells a cut-short lookup by its
  two ends sharing no entry (the range holds 60 or more; exactly 60 counts too, the safe side), from the same evidence read, no extra read; the
  run log counts such rows as `cut_short` (a count only). A merchant with fewer than 60 filings that is split is not cut short: the ends are its
  whole history, it is undecided in `HISTORY_SQL` too, and it goes on to keywords then Needs review as there. Where exact parity is impossible
  the pass therefore files nothing, for EDGE-S as for EDGE-N. **EDGE-N**: `HISTORY_SQL` also reaches the rows an active rule of another key
  filed (`historyKeysFor` adds that rule's key for a text whose shown name is the rule's display name) and counts them under
  `storeNameKey(merchant_name)`, the display name. The name range (`lower(merchant_name) = the shown name`) finds them only when SQLite's
  `lower()` of the stored name equals its folded form; for a display name with a double or edge space or a non-ASCII character it
  misses them, tallies a subset, and could name another category (2 manual groceries rows in range and 20 rule-filed dining rows missed: groceries
  where `HISTORY_SQL` says dining). The pass does not guess there. `nameUnreadable` (recategorize.ts) finds the case from the active rules it
  already read (no extra read): such a rule of another key, or any such rule when the shown name has a non-ASCII character or is 120 characters
  long (these last two are guards: a display name is capped at 60 characters and a shown name from a statement description is ASCII, so neither
  arises today; the unit test pins them). The row is then looked up by name nowhere and may be filed only by a rule or by its own key's evidence (exact, and it stops the lookup
  there); no history from the name range and no keyword guess, so it stays as it is. Not detectable from memory and accepted: a row of that
  rule's key whose stored name is not the display name, differs from it only by extra spaces, and so folds to the same shown name (the sync and
  the classifier collapse spaces before storing, so it arises only from rows filed under an earlier display name of that key, since edited or
  switched off, that had irregular spacing). Separately `HISTORY_SQL` is batch-dependent (other rows' keys in the
  same read); that is another effect, no worse than today, and a one-row read is the reference here. `workers/banks/test/stmtParity.test.ts`
  runs both reads on real SQLite over 300 made-up merchants (the EDGE-S edge), pins EDGE-S in the pass (a keyword the exact answer would have
  overridden is not said, a rule still files, the log counts it) and pins EDGE-N with a made-up rule whose display name is
  double-spaced (the folded form agrees, the double-spaced form files nothing, a keyword is not said, the row's own key evidence and an own-key
  rule still decide).
- **The bound.** At most 7 queries (cursor, window, accounts and rules, evidence, cursor write, batch) and 3,684 rows read a run
  (`STMT_ROWS_READ_MAX`, computed from the caps by `stmtRowsReadMax`: index entry 1, table row 1, an empty probe 1): cursor 2, window 281,
  accounts 101, rules 802, evidence 12 x 63 per key lookup (1 + 2 x 31, covering `idx_txn_evid_key_acct`, migration 0017, which holds the
  account) and 12 x 125 per name lookup (each entry's table row, for the account), cursor write 2, batch 240. 24 runs a day is 88,416 rows,
  1.77% of the 5M daily budget. Counting the table rows the window and the guarded UPDATEs touch and the evidence-index writes for rule-filed
  rows (one more per write while both key indexes exist), the pessimistic figure is 4,044 (97,056 a day, 1.94%). Once a day, at the daily slot
  tick (10:50 UTC), the synced pass also reads the business-account rows posted in the last 45 days
  to find household categories to take back, 2 rows each. That read has no cap: it grows with the number of such rows, and with
  the pessimistic figure above it reaches 2% of the daily budget at about 1,470 business rows in 45 days (about 33 a day), not
  counting the personal synced reads and the history reads. An account marked Business in
  the last 24 hours is read whole at each run, so a large account finishes at the following hourly slots. The synced candidate
  read walks `idx_txn_recat_sync_acct (account_id, posted_date)` (migration 0018) for personal accounts only, so an uncategorized
  business row costs that read nothing: it is filed when it arrives, by a rule, by Apply to similar or by hand. So a business
  row older than 45 days adds no daily reads, and one posted within them adds 2, categorized or not. The exception is a
  one-time walk of the business rows that were already waiting (migration 0019, applied by hand at landing): at the daily slot, in
  production, one business account's next 50, newest first, from a cursor per account in `recat_state`. While it runs it shares the
  accounts, rules, history and categories reads (a day with no synced candidates adds them too, and the history read has no cap).
  Besides those it reads at most 716 more rows a day at the counted sizes (5 business accounts, 10 linked banks, 40 bank accounts; the walk itself has no
  account limit), which lowers the 2% point to about 1,110 business rows in 45 days; after every account is done it reads about 4
  rows per business account a day, all of them. Every cap is a constant pinned by a test, and the query plans are pinned before and
  after `ANALYZE`: index named and no scan of `transactions`, with four evidence searches and no sort in the
  evidence read. The statement window sorts at most 80 rows. The walk sorts only the business accounts (cursor read) and at most 100 window rows.
- **Measured locally (not on production).** `STMT_EVIDENCE_SQL` on a local D1 (`wrangler d1 execute --local`, migrations 0001-0010 applied, 10,800
  made-up rows: 12 keys and 12 names with 200 evidence rows each, plus 6,000 other rows): 24 result rows, every `lo` and `hi` exactly 30 entries,
  and the plan was the pinned one of that time (four `SEARCH x USING COVERING INDEX idx_txn_evid_*`, no sort, no scan of `transactions`). Local D1 reports no
  `meta.rows_read` (only a duration), so the figure above is the cap arithmetic, not a counted read; the first production runs log
  `rows_read` in `recategorize_statements`, which is where to check it.
- **One write cap.** The synced part and the statement part share `RECAT_MAX_WRITES` (500): each adds its batches to `budget.written` as
  it writes, so a synced part that throws after a batch still counts, and the statement part is given 500 minus what was written.
- **The backlog bound.** Each taken row adds at most one key and one name, so a run takes at least 12 eligible rows however many lookups they
  need. One cycle over U stuck rows is then between ceil(U/40) runs (everything fits the window) and ceil(U/12) + 1 runs (every run stops at
  12), and any row is attempted within 2 x that (U = 45 today: 2 to 5 runs a cycle, any row within 10 hours). Stuck rows with no evidence are
  retried every cycle; rows a person must settle only cost a pass-over. The statement log's `wrapped` is 1 only on the run that came back
  round from a cursor, not on a short window from the start.
- **Synced ticks no longer walk statement rows.** Migration 0010 adds `idx_txn_recat_sync` (the unsettled rows with `statement_end IS
  NULL`) and `idx_txn_recat_stmt` (`statement_end IS NOT NULL`) next to the unchanged `idx_txn_recat`; the synced candidate read names the
  first, returns the rows 0.93.0 returned in the same order, and reads about 5 fewer rows per statement row per pass. From 0018 the synced read names
  `idx_txn_recat_sync_acct`; `idx_txn_recat_sync` stays for a rolled-back Worker.
- **Cost of the indexes.** Each of the four builds reads every `transactions` row once (the migration says so). After that, every unsettled
  row keeps an entry in `idx_txn_recat` and in one of the sync/stmt indexes, and every history-evidence row keeps one in each of the two
  evidence indexes, written on insert and delete and on an update that changes `category_id`, `category_source`, `kind`, `merchant_key` or
  `merchant_name`. A later release drops `idx_txn_recat`.
- **Failure.** Without 0010 the synced pass fails too (its candidate read names `idx_txn_recat_sync`; it is caught and logged as
  `scheduled_failed`, and the sync is unaffected), and the statement part logs `no_state` and skips. Apply 0010 before the Worker deploys
  (the order in the migration's header). Each part has its own try/catch in `handleScheduled`, so neither stops the sync or the other.

Undo: deploy a 0.93.x Worker first (it names neither new index nor the table), then run the 0010 rollback block, which drops the four
indexes and the table. Dropping them under a 0.94.0 Worker fails both parts of the pass.

## Amendment 2026-12-20: one bank sync a day

**Decision.** Decision 6 changes how often an Item is synced. Once its first load has finished, an Item is read from Plaid once a day,
at the first tick at or after 10:50 UTC (`DAILY_SYNC_SLOT_UTC_MINUTES`; early morning Eastern, about half an hour before the receipts
Worker's 11:23 UTC mail read, so new bank rows are there to match). It is due when its last good sync is older than the most recent slot,
so a missed tick catches up and "Sync now" during the day does not move the next morning's sync. "Sync now" still works at any time.
A "new transactions" webhook sets `sync_requested_at` only while the first load (historical pull) is unfinished; after that the daily
read picks the rows up through the cursor. Webhook paths for errors, reconnect, new accounts and revoked access are unchanged.
A `LIABILITIES` details webhook no longer clears `liabilities_at`, so card and loan details refresh about daily, not on every webhook.
The cron stays `*/10 * * * *`: it picks up Sync now and retries a failed sync on the next tick, and an idle tick reads only D1.

**Why.** Webhooks could cause several bank syncs a day; the owner wants a bank read once a day or on demand.

**Consequences.** New rows appear by the next morning, or on Sync now, not within ten minutes of the bank posting them. The Banks page
text and the three-day stale threshold on Assets still hold. `last_webhook_at` is still recorded (outside a pending Sync now flag).

**Undo.** Restore the 20-hour due test in `pickDue` and the unconditional flag in the `SYNC_UPDATES_AVAILABLE` handler.

## Amendment 2026-12-02 (c): balance history for Assets

**Decision.** The banks Worker now keeps one balance per linked account per day (`bank_balance_days`, migration 0009), so
the Assets page ([ADR 0012](0012-assets-net-worth.md)) can show investment, savings and retirement accounts and draw a
trend. Balances are read from the liabilities call for a link with an `on` debt, otherwise from `/accounts/get`, which the code treats as free (cached balances; already used by the link and account flows). The refresh's due pick
now includes links that hold only depository or investment accounts, so those links get a `/accounts/get` about every 20 hours that they did not get before. Still no new Plaid product: no Investments product,
no `/accounts/balance/get`, and no holdings, securities or investment transactions are stored.

**Why.** Those accounts were linked but their balances were shown only as the latest number, and a link holding only such
accounts was not refreshed daily.

**Consequences.** One more small row per account per day. The privacy page's Bank links section says so. Only the person
who linked a bank can change how its accounts are classified for Assets.

**Undo.** Stop the write in the Worker and drop the four 0009 tables with its rollback block.
