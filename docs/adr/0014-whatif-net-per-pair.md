# ADR 0014: The what-if's net gain or loss per asset and debt

- Status: Accepted, 2026-12-05; amended 2026-12-10 (decisions 5, 6, 7, 8); amended 2026-12-12 (decision 8)
- Amends: ADR 0012 decision 3 (migration 0014), decision 4 (no colour that marks one path) and decision 5 (what the what-if shows); ADR 0005 Exceptions (the Compare panel row)

## Context

The Assets what-if compares two paths for one asset and the ticked debts: leave the asset and pay the debts on their schedule, or take
money out now and put the cash in hand toward the debts. It showed the parts (interest, tax and penalty now, growth, a value line per path)
but no single figure for the difference, and the later tax rate was a blank box. On 2026-12-05 the owner asked:

> "see here we have a net loss for the what if that can be calculated. the estimated net loss or gain should be shown under each what if
> debts to cover row in green or red text. I don't understand the tax rate later? We can add an estimated tax rate later based off current
> tax rate. And those estimated net gain or loss from payoff are what I wanted in a table showing from each assets as the collumn and each
> debt as the row."

## Decision

1. **One net per (asset, debt) pair.** Net = the cover path's value minus the leave path's value at the end of the horizon, rounded to the
   cent. A path's value is the asset after tax and penalty later, plus savings, minus what is still owed. It splits exactly into five parts:
   interest saved, growth on freed-up payments, tax and penalty now, growth given up, and tax and penalty later avoided. The page shows
   the first four as computed and the growth on freed-up payments as the rest, so the five always add up to the net.
2. **Assumptions, one per term.**
   - Withdrawal: the smallest amount whose cash in hand, after federal, state and penalty each rounded to the cent, covers the debt, up
     to the balance (the existing solver). If the balance can't cover it, the whole balance is used and the cell says how much it covers.
   - Interest saved: each debt at its fixed rate on both paths; an interest-only debt pays its own interest each month on both paths, and
     the interest the cover path no longer owes is kept as cash with no growth (also when the debt is cleared in full).
   - Freed-up payments: a payment the cover path no longer needs goes to savings that grow at the asset's return, with no tax on that growth.
   - Growth given up: the withdrawn amount at the asset's return over the horizon.
   - Tax and penalty later: charged at the horizon end on the leave path's asset as if it were taken out then. Retirement accounts and
     HSAs: on the whole balance, at the later rate plus the later penalty. Taxable investments: on the growth only, at the gains rate;
     the cost basis is unknown, so today's balance is taken as the basis and there is no tax now. Cash and savings: none.
3. **Later rates are filled, not blank.** The later tax rate starts at the same federal + state rate the estimate uses now (the
   household's current estimate from its W-2 and the cited brackets), labelled as taken from the current tax estimate. Today's brackets
   applied to a grown balance would overstate it, and future brackets and income are unknown, so the current rate is the neutral guess.
   A taxable account starts at the federal long-term gains rate for the middle bracket plus the W-2 state rate. The later penalty follows
   the age rule at the horizon end from the birth year on file; with no birth year, the penalty now is taken as still due. Every later
   value can be typed over; with no tax profile, the later rate waits for typed rates now.
4. **Colour on the net only (amends ADR 0012 decision 4).** A net gain is green and a net loss red, always with a sign (+ or −) and a
   word (gain, loss, even), so colour is never the only signal. The two path lines stay neutral; nothing is called a winner or
   highlighted. Two theme tokens, `--gain` and `--loss`, carry readable contrast on every surface in light and dark.
5. **The pair table (amends ADR 0012 decision 5).** Rows are the debts counted in totals (cosigned and rate-less debts left out); columns
   are the counted assets that can be withdrawn (property left out, and assets marked can't withdraw left out; the table names the ones it leaves out). The picked asset's column uses the panel's typed values; every other
   column uses its own estimates. The net under each "Debts to cover" row comes from the same function as the table cell, so the two match.
6. **It is an existing pattern, not a new widget (ADR 0005, ADR 0007).** The table reuses the panel's `cp-table` styles and stacks to
   labelled cards on phones; it lives inside the Compare panel, which is already the listed exception, and adds no new chart or card type.
   Amended: the same table (one component, `NetTable.vue`) also shows on the Assets page while no asset is picked, with every column on its own estimates and its own years box (5, 1 to 30, client-only). Only one net table is on screen: the panel's while an asset is picked, the page's otherwise.
7. **Nothing saved.** No D1 or KV change: typed later rates live in the panel's state, like every other what-if value. Amended by decision 8: a rate and a can't-withdraw choice are saved per asset.
8. **Saved per-asset values.** Each asset keeps an optional yearly rate and a can't-withdraw choice (migration `0014_asset_rates.sql`). The
   return starts from, in order: a rate typed in the panel, the saved rate, a cash-like asset's APY from the bank, the growth estimate (one
   function, `fundGrowthAuto`, where a per-fund source can plug in later), else 0. Can't withdraw is automatic for a health reimbursement or
   giving account (subtype or generic name words) and a person's choice wins; a re-sync never changes it. Saved past returns (migration `0015_asset_returns.sql`, [ADR 0012](0012-assets-net-worth.md) decision 3) are shown beside the rate and never used in it.

## Consequences

- The what-if reads as one signed figure per pair, with the parts beside it; a typed rate or return can turn a gain into a loss, and the
  page says so.
- An interest-only debt cleared in full now counts the interest the cover path no longer pays, as a partly cleared one already did; the
  value lines and break-even for that case move accordingly.
- The later rate is an estimate built on today's rate; it can't see future income, brackets or law.

## Alternatives not taken

- Today's brackets on the grown balance for the later rate: overstates tax on a nominal balance and reads as precise when it is not.
- A gains tax now on a taxable account: needs a cost basis the data does not hold.
- Colour alone, or colour on the path lines: fails without colour vision and marks one path as the favoured one.
- A separate card or chart for the table: a one-off widget under ADR 0005.
