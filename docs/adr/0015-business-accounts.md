# ADR 0015: Business accounts and business expenses in Budget

- **Status:** Accepted (2027-01-01)
- **Amends:** [ADR 0007](0007-budget-section.md) (an account purpose; a Business page), [ADR 0009](0009-bank-links-plaid.md)
  (categorizing respects account purpose), [ADR 0012](0012-assets-net-worth.md) (a Business group in net worth; Compare leaves
  business assets out). One row added to [ADR 0005](0005-retire-bespoke-widgets.md)'s Exceptions.

## Context

The owner linked a business checking and a business savings account and asked to "track granular business expenses". Budget
had no notion of business money: every account counted as household spending, and automatic categorizing learned across
all accounts.

## Decisions

1. Each Budget account has a purpose, personal or business (`accounts.purpose`, migration 0016, default personal). Only the
   bank link's owner changes it, on the Banks page. A debt account stays personal in this release.
2. Household spending, its pies, list and review count, and the Compare panel use personal accounts only. Net worth counts
   business balances in a separate Business group. A row's purpose is its account's, so changing an account rewrites no row.
3. Business categories have two levels in the `categories` table (migration 0018): a parent is a federal Schedule C expense
   line of the 2026 form (26 lines, `sc-` ids, seeded, with `tax_line`), a child is a person's finer category (`bu-` ids, `parent_id` set). The id prefix
   is the purpose. A name is unique, ignoring case, across all the business categories and across all the household ones;
   one of each may share it. No state names or rates.
4. Automatic categorizing is partitioned by purpose: history evidence comes only from accounts of the row's purpose, a rule
   whose category is the other purpose does not match, and an automatic category of the wrong purpose becomes Needs review.
   A manual category is never changed by a re-import, a sync, the hourly pass or a receipt.
5. A transfer between a business and a personal account is an owner draw (out of business) or contribution (into business),
   derived at read time from the business side; it is neither household spending nor a business expense. A card or loan
   payment paired between the two purposes counts the same way. A debt account is never business, so a debt payment from a
   business account is a draw, as is a card or loan payment from one with no linked other side. An outside transfer into a
   business account with no linked other side is a contribution, marked in the list; re-kinded Income it counts as gross
   receipts. A payment of the same amount going back the other way on the same account
   within 30 days (a bounce or a refund) comes off the draw or contribution it reverses, marked returned. The money back
   may be stored as a payment or loan advance, or, for a draw, as a refund or income. A refund or income row counts as a
   return only under the payment's name (merchant, else description; case, spacing, last-4 digits and reference numbers ignored), so client pay and shop
   refunds of the same amount stay what they are. A payment service's name (Zelle, Venmo, Cash App, PayPal) or Unknown
   never matches, as it names no one payee. A matched one is counted once: it comes off the draw and is left out of
   the year's gross receipts and expense lines. The month pie and lists run no match and still net such a refund. The 30 days reach into the year before, so a January return of a December
   payment comes off the new year's draws, which can then be below zero. Otherwise a loan
   advance or overdraft move into a business account is in no bucket: it is borrowing or bank cover, not a transfer the
   owner made or money the business earned. Gross receipts, draws and contributions leave out rows
   switched off. Transfers are never matched, so a transfer contribution that is sent back stays both a contribution and a
   draw, as gross flows, and a card refund with no matching payment and no household account behind it is not listed.
6. A Business page shows business spending by month (drill pie by Schedule C line, then category, then purchase), the
   transactions table, year-to-date totals per Schedule C line and draws and contributions, built from the existing pie,
   table and range parts. Tax figures carry "An estimate, not tax advice." The page uses facts-only wording (ADR 0012
   decision 4).
7. The key index behind history evidence holds the account (migration 0017), so decision 4 stays within the statement pass's read
   bound ([ADR 0009](0009-bank-links-plaid.md)).
8. The synced re-categorize read skips business rows (migration 0018), so an uncategorized business row is filed when it
   arrives, by a rule, by Apply to similar, by hand or by an email receipt (decision 9).
9. A receipt files a business row on the Schedule C line of its item hint only, never from household rules or seller
   history. The settle never replaces a business category already on the row: a different line leaves it in review. The Needs-review settle ([ADR 0013](0013-receipt-email-lookup.md)) reads both purposes in one query: up to 200
   household rows come first, then up to 200 business rows of their own, so business rows take no household row's
   place, and each side has its own 50 settles a call. A business row whose receipt cannot file it takes no place in its 50.
   That read uses `idx_txn_review` and keyed lookups, with no table scan (`EXPLAIN QUERY PLAN` on a local D1). It visits every
   review row of its window: 14 days on the hourly call, 365 days on the first call of a day and on a mail run's call, at
   about 12 rows read each. With N14 and N365 review rows in those windows, a day of 23 hourly, one daily and two mail-run
   calls reads at most 12 x (23 N14 + 3 N365) rows. At 500 and 5,000 that is 318,000, 6.4% of the 5 million a day limit (an
   estimate from the plan, not a measured count).

## Consequences

- Business rows no longer appear in the Overview list; their review happens on the Business page.
- Only a person, a rule, Apply to similar or an email receipt files the uncategorized business backlog.
- Business accounts are visible to every Budget person until a business allowlist is added.

Built so far: the purpose column, the owner's control, the household and Assets reads, purpose-partitioned categorizing, and
business categories (migration 0018), and suggested business categories from Plaid's category, and a one-time walk that files the business purchases already
waiting (migration 0019), and the Business page with its monthly pie, transactions list, year-to-date totals and owner
draws and contributions, and email receipts filing business rows.

## Rollback

Revert the code first (banks Worker before Pages), then the comment block at the end of 0018, 0017, then 0016.
