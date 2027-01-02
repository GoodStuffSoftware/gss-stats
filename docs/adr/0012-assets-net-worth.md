# ADR 0012: An Assets page, net worth and a daily balance history

- **Status:** Accepted (2026-12-02)
- **Date:** 2026-12-02
- **Amends:** [ADR 0007](0007-budget-section.md) (one more Budget page, Assets, and four more tables in the budget
  database); [ADR 0009](0009-bank-links-plaid.md) (a daily balance per linked account is now kept; see its amendment
  of the same date). One row added to [ADR 0005](0005-retire-bespoke-widgets.md)'s Exceptions, as ADR 0007 did.
- **Amended by:** [ADR 0014](0014-whatif-net-per-pair.md) (decisions 4 and 5: the what-if's net gain or loss; decision 3: saved rates and can't-withdraw, migration 0014).
- **Amended by:** [ADR 0015](0015-business-accounts.md) (a Business group in net worth; Compare leaves business assets out).

## Context

The Budget section shows spending and debts. It has no view of what the household owns, so there is no net worth, and
the bank links already syncing investment, savings and retirement accounts feed only the Banks page. Some assets have no
bank link at all (a home, a car). Balances also arrive as a single latest number, so nothing shows how they move.
The repository is public and the data is the most sensitive the project holds, so the rules for what is kept, who sees
it and what the page may say have to be written down before the code lands.

## Decisions

1. **An Assets page next to Loans.** One code-defined Budget page (as ADR 0007 decision 1), not a layout widget and
   not an Overview tab. Top to bottom: a net worth card (with a donut by Type or by Tax from 1024 px), one holdings
   table (assets, then debts with estimated interest per month and per year, then net worth), a yearly-interest-by-type
   chart, the Compare panel, a net worth trend card, the editor for typed-in assets, and a one-line footnote. It uses the
   shared chart and table parts; no one-off widget (ADR 0005).
2. **Linked investment accounts never get a Budget `accounts` row.** They are classified in a side table
   (`bank_account_assets`: type, tax treatment, person, counted flag) and read from the bank link directly, so they
   cannot leak into spending, transactions or the debt list.
3. **Data kept** (migration `0009_assets.sql`, additive; the existing tables are unchanged):
   - `bank_balance_days`: one balance per linked account per UTC day, written by the banks Worker from its daily
     refresh: the liabilities call for a link with an `on` credit or loan account, otherwise `/accounts/get`, which the
     code treats as free (cached balances; the same call the link and account flows already make). The refresh now also
     picks links that hold only depository or investment accounts, so they get one `/accounts/get` about every 20 hours
     they did not get before. No new Plaid product. Same-day writes replace the day. History starts the day the migration is applied;
     there is no backfill. It also fixes balances that looked frozen (an account whose latest balance stopped moving now
     has a dated row each day).
   - `manual_assets` and `manual_asset_values`: a thing a person types in (a home, a car, or a holding no link covers)
     and its dated values, each with who entered it and when. The same day entered again replaces that day.
   - Retention: balances and typed values are kept until the account or the entry is deleted. Unlinking a bank keeps
     its history (like its transactions) but hides it from totals, since the link is no longer live.
   - Amended 2026-12-10: migration `0014_asset_rates.sql` adds the bank's APY to `bank_accounts` and a saved rate and can't-withdraw
     choice to `bank_account_assets` and `manual_assets` ([ADR 0014](0014-whatif-net-per-pair.md) decision 8).
   - Amended 2026-12-12: migration `0015_asset_returns.sql` adds `asset_returns`, the past returns a linked account's own statement or
     performance page printed, kept as printed and written only by a private load (no route, no Worker). The Compare panel and the Edit
     form show them beside the rate in use; they are never an input to the what-if ([ADR 0014](0014-whatif-net-per-pair.md) decision 8).
     Retention: the foreign key to `bank_accounts` has no cascade, so it also stops a delete of a bank item whose accounts have saved
     returns (through the cascade in 0005); delete the saved returns first.
4. **Facts only; no advice.** The Assets page states numbers and arithmetic and never a verdict. Fixed footnote: "Facts
   only. This page does not give financial advice." In practice that means no "should", no recommendation, no ranking of
   debts or assets, no pairing of a specific account with a specific debt, no colour that marks one outcome as good, and
   no "better", "makes sense" or "worth it". A test checks the page's wording for these words. Amended by
   [ADR 0014](0014-whatif-net-per-pair.md): a net gain or loss figure is coloured green or red, always with a sign and a word.
5. **The Compare panel shows the person's own assumptions.** The person picks an asset and ticks debts; the expected return is filled from the published long-run average for an investment or retirement asset (item 8) and typed by them otherwise, and the federal and state rates are typed unless the asset is taxable cash or savings or a retirement asset with a tax profile (item 8). Several fields start filled from data we already hold, each overtypable and each with a short source note under it (the existing note style, no new widget): a ticked debt's payment (the first source with a value above 0, in the order set in the amendment below the list), the penalty (10 for a retirement tax type, 20 for a health savings account, else 0), the amount to withdraw (what covers the ticked debts after tax and penalty, up to the balance), federal and state tax (0 for taxable cash or savings, from the tax profile for a retirement asset, else blank), tax later (0 except a retirement tax type, which is blank), and years (5, range 1-30). A typed value stays until another asset is picked, which refills every field from the new asset. An empty payment means interest only on each path's own balance, so the balance stays level, and the
   interest the cash in hand saves is kept as cash in the Use path's value, so the lines, years table, crossing and
   break-even count the same money as the interest sentence. It prints four fixed-template sentences over Y years, a two-line what-if chart and a break-even return, each
   figure marked "about", with a note that returns and tax rates are guesses and that this is not advice. It runs
   entirely in the browser: no API, no database, nothing saved and no number in the URL. Amended by
   [ADR 0014](0014-whatif-net-per-pair.md): the panel also shows a net gain or loss per (asset, debt) pair and a table of them,
   and tax later, penalty later, tax now on a taxable account and the return on cash start filled.
   - Amended 2026-12-10: the payment order is now the newest statement that carries a payment (a card's minimum due, a loan's
     scheduled or regular payment), whether or not it gave the balance; a card uses the bank's min due instead when that is for a
     newer statement. Then the bank's min due, the bank's next monthly payment, a loan-terms payment (monthly as it is, see the amendment of 2026-12-12), the median of the
     last 3 full months of payments, the bank's last payment. The newest statement's escrow comes off every source but the
     loan-terms payment (taxes and insurance do not reduce principal), unless it is not less than the payment, and the note says
     "less escrow". No new column: the figures were already stored.
   - Amended 2026-12-12: a loan-terms payment paid every two weeks counts as payment x 26 / 12 a month and one paid twice a month as
     payment x 2, rounded to the cent, so such a loan no longer falls back to a median of recent months. The note says the payment was
     converted ("loan terms, paid every two weeks, as a monthly figure"). The order of sources and the escrow rule do not change.
6. **Access.** Every route is under `/api/budget/assets/*`, behind the Budget allowlist middleware (403 for anyone
   else), uncached (`private, no-store`). A listed Budget viewer with full Budget access sees Assets and may add and
   update typed assets and values. **Only the person who linked a bank (its owner) can change how that link's accounts
   are classified** or counted; the route checks the owner on the server, and the Banks page hides the control for
   anyone else.
7. **Out of scope, each needing Mike's approval first:** per-fund holdings or securities, Plaid's paid Investments
   product and `/accounts/balance/get`, and any after-tax estimate of a balance. Retirement balances count in full, as
   the bank reports them, with the tax type beside them.
8. **Tax estimate.** A typed-in tax profile lets the Compare panel fill its tax fields for a retirement asset, as facts with a note and no verdict. Per person (table `tax_profiles`, migration `0012_tax_profiles.sql`; route `/api/budget/tax-profile`, GET, PUT and DELETE, behind the same Budget allowlist, `private, no-store`): the W-2 year, the filing status, Box 1 wages, Box 16 state wages and Box 17 state tax (both or neither), an optional spouse and an optional birth year. Only these boxes are typed; the W-2 is never uploaded, because it carries a Social Security number, and nothing else from it is kept. Federal: the extra tax the withdrawal adds on top of the household's Box 1 wages (a joint return adds the spouse's profile only when that profile also files jointly and names this person back), after the standard deduction, from the cited IRS bracket table for the year (`taxTables.ts`: source, URL and read date per year, a new year added each January; the newest earlier year is used, and said so, when the current one is not loaded). The whole withdrawal counts as income, since a Roth cannot be told apart. State: Box 17 divided by Box 16, an average withholding rate and not a bracket; no state figures are kept in the repo. Penalty: 10 for a retirement account until 59½ (a birth year decides, by year), 0 after; 20 for a health savings account before 65. Expected return: investment and retirement assets start at the long-run US stock average (Damodaran, NYU Stern, 1928-2025, compounded), labelled as a past average and not a forecast. Not counted: itemizing, credits, other income, the age-65 or blind extra deduction, the 0.9% Medicare surtax and the net investment income tax. The amount to withdraw is the smallest withdrawal whose cash in hand, after federal, state and penalty each rounded to the cent, covers the ticked debts, up to the balance. One solver finds it (a bisection on whole cents, then a check of the few cents below, since rounding each part on its own can leave a cent or two less in hand for one more cent out). It runs on the bracket table to find the amount the federal rate is worked out at, and again at the shown federal rate to fill the box. The two amounts match, or differ by a cent, when the shown rate is exact (12% inside one bracket, say); when the shown rate is rounded to 2 decimals the box follows the shown rate, so its breakdown always leaves at least the ticked total in hand. The solve gives up (blank) when the table's top federal rate, the state rate and the penalty together take everything. Every filled figure is labelled an estimate, not tax advice, and stays editable; emptying a filled box returns it to its filled value. This is a rate for a withdrawal the person typed or ticked debts imply, not an after-tax value of a balance, so item 7 still holds.
9. **Merging a bank copy into a statement debt.** The copy's pending rows always move to the kept account, whatever
   their date, so a purchase or payment that has not posted does not drop out of the totals; when one posts it posts in
   place on the kept account. Posted rows on or before the kept account's newest statement row stay on the archived
   copy. A moved row, posted or pending, dated within 3 days of a same-amount statement row of the kept account (a row
   the merge did not move and the bank did not insert) is flagged "possible duplicate" for a person to look at, the same
   call the bank sync makes at the statement boundary; a pending row keeps the flag when it posts. It is never matched
   or dropped automatically, and only the flag is set: a person's category, kind and note stay. Rules scoped to the
   archived copy stop applying after a merge, since new bank rows land on the kept account, where only global rules
   match; a copy-scoped rule is re-created on the kept account if it is still wanted. After a merge the kept account's
   balance history mixes statement closing balances with the copied daily bank balances; where both exist for one day
   the kept account's own balance wins, and the trend steps
   between the two sources.

## Consequences

- One balance row per linked account per day, and a trend read that is capped by range and checked with EXPLAIN tests;
  no production probe sweeps (the D1 read budget).
- The privacy page and the ADR 0009 amendment land in the same release as the data.
- Investment balances reported only weekly by the free call show as steps in the trend; checked after a week, and a paid
  call stays out unless approved.
- A typed asset that duplicates a linked account double counts; the editor hints at this and defaults to Property.

## Rollback

Revert the code that names the tables first (the Worker before the Pages deploy), then run the comment block at the end
of `0009_assets.sql`. Applying order is the reverse: apply 0009 by hand (Time Travel bookmark, list check, apply) BEFORE the
landing merge to `main`, because the merge deploys the banks Worker and then Pages; a Worker deployed before 0009 fails
every refresh batch. Leaving 0009 in place when only
the code is reverted is safe, since the old code ignores the tables.

## Alternatives considered

- **An Overview tab.** Overview's range and tabs belong to spending. Rejected for its own page.
- **Giving investment accounts a Budget `accounts` row.** Would mix them into spending and the debt list. Rejected.
- **An after-tax estimate for retirement balances, or a "best use" ranking.** Edges into advice. Rejected.
- **Plaid's Investments product for holdings.** Paid and not needed for totals. Deferred.
