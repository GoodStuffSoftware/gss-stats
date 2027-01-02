# Changelog

All notable changes to **gss-stats** are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and the project aims to follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.112.1] — 2027-01-02

### Fixed

- **Business rows filed from receipts.** Each run files up to 50 business rows of its own, and a row its receipt cannot file no longer holds back older ones.

## [0.112.0] — 2027-01-02

### Changed

- **Receipts on business purchases.** A receipt's category now lands on the matching Schedule C line.

### Fixed

- **Returned payments stored as refunds or income.** A returned payment that arrives as a refund or income under the same name now comes off owner draws on the Business page, and no longer also counts in gross receipts or lowers expenses in the year totals.

## [0.111.0] — 2027-01-02

### Added
- **Year to date and owner draws.** The Business page totals each Schedule C line with spending for the year and lists money moved between business and household accounts, including debt, card and loan payments made from a business account and any that came back.

### Fixed
- **Drill kept between pie pages.** Going back to a pie page from the menu shows the drill you left it on.

## [0.110.0] — 2027-01-02

### Added

- **Business page.** Business spending by month, drilled by Schedule C line and category, with its own transactions list, review and remembered table filters.

## [0.109.0] — 2027-01-02

### Added

- **Suggested business categories.** New business purchases are filed from your past business filings or the bank's own category, and purchases already waiting get the same once.

### Fixed

- **Taken business names are caught.** Adding a business category with a name already used under another line now says where it is instead of filing there.
- **Business colours stand apart.** Business categories no longer share colours with household ones.
- **The Add button shows when it is off.** In the new business category form it now looks unavailable until the line and name are valid.

## [0.108.0] — 2027-01-01

### Added

- **Business categories.** Business purchases can be filed under the 2026 Schedule C lines, each with finer categories you add.

### Changed

- **Business rows filed with a household category are flagged.** They show in Needs review with a note and keep the category they were given.

### Fixed

- **Apply to similar and business purchases.** A merchant you buy from for both home and business can still get a rule when each side has its own categories.

## [0.107.0] — 2027-01-01

### Changed

- **Business rows are categorized apart.** Past household filings never file a business purchase, and business filings never file a household one.

### Fixed

- **Banks on a phone.** The Sync label no longer sits flush under the text above it.

## [0.106.0] — 2027-01-01

### Added

- **Business accounts.** A bank account can be marked Business on the Banks page, which keeps its money out of household spending while net worth still counts it in its own group.

## [0.105.3] — 2027-01-01

### Changed
- **Lower daily ceiling for email lookups** — the related-email search now stops at $0.10 a day; the backlog has cleared.

### Fixed
- **Email lookups retry on the planned day** — a purchase's second and third email search no longer sometimes runs a day late.

## [0.105.2] — 2026-12-20

### Changed
- **Linked banks update once a day** — each bank is read every morning (about 10:50 UTC) or when you press Sync now, instead of also after every bank notice, and card and loan details no longer refresh early on a bank notice.

## [0.105.1] — 2026-12-20

### Changed
- **Gmail is read once a day** — receipts are now read from Gmail once a day, at 11:23 UTC, instead of every hour; Check now still reads right away, and photo retries and matching against new bank rows keep running every hour.

## [0.105.0] — 2026-12-12

### Added
- **Why the what-if uses its rate** — an account with saved past returns now shows the rate in use, where it comes from and what the account itself returned, with the source and date of each figure.

### Fixed
- **Loans paid every two weeks or twice a month** — the what-if now starts from the loan-terms payment turned into a monthly figure, and the note says so, instead of a lower average of recent months.

## [0.104.1] — 2026-12-12

### Fixed
- **Investment-only bank links no longer show a false error** — a link with only investment accounts now counts an empty answer as a good sync and checks once a day.

## [0.104.0] — 2026-12-10

### Changed
- **The what-if uses your statements first** — a debt's payment now starts from its newest statement (less the escrow on a mortgage), then the bank and loan terms, then your recent payments, and each note says where it came from.

## [0.103.0] — 2026-12-10

### Added
- **Sign-in trial page** — an opt-in page at /signin-ab with the new sign-in panel (Continue with Google, passkeys, idle lock); the existing login is unchanged.
- **Idle lock follows you, not the page** — on the new sign-in panel, background refreshes (including live data updates) no longer keep an unattended dashboard unlocked, and an open dashboard moves to the unlock screen by itself; your own clicks and keys do, and a locked session sends you to the unlock screen.

## [0.102.0] — 2026-12-10

### Added
- **Accounts you can't withdraw from** — a health reimbursement account or a giving fund is marked can't withdraw on its own, you can switch the mark on any asset, and the what-if leaves those accounts out and says which.
- **A saved rate per account** — each asset can keep its own yearly return or interest rate, which the what-if uses for that account everywhere; savings accounts start from the APY the bank sends.
- **The net table shows before you pick an asset** — the Assets page now shows the net gain or loss for each asset and debt on its own estimates (accounts you can't withdraw from and property are left out), with its own years box, and the Compare panel's table takes over once you pick an asset.

### Changed
- **Edit opens a short form on bank assets** — the asset row's "Change on Banks" link is gone; Edit now shows the can't-withdraw choice and the rate, with a link to the Banks page for the rest.
- **Compare is clearly off for some rows** — the Compare button is muted for property, accounts you can't withdraw from and assets with no balance, and a hidden line states why.

## [0.101.0] — 2026-12-05

### Added
- **Net gain or loss in the what-if** — each debt under "Debts to cover" shows the estimated net of covering it from the picked asset, and a new table shows that net for every asset and debt, green with + for a gain and red with − for a loss.
- **Later tax and penalty filled in** — the tax rate later starts from your current tax estimate, a new penalty-later box follows the age rule at the end of the years, and both can be typed over.

### Changed
- **Two paths shows its numbers** — the net and its five parts (interest saved, growth on freed-up payments, tax and penalty now, growth given up, tax and penalty later avoided) appear above the chart, and the interest sentence now reads from and to.
- **Property leaves the what-if** — a property can't be withdrawn, so it is no longer offered.

### Fixed
- **Interest-only debt cleared in full** — using the asset now counts the interest no longer paid, as it already did for a debt cleared in part.
- **No more "-$0.00" on balance charts** — a balance that rounds to zero now reads $0.00 on the axis and tooltip, and a gain or loss no longer breaks between its sign and amount.

## [0.100.0] — 2026-12-04

### Added
- **Fresh rows wait for their receipt** — a new purchase stays out of Needs review for up to a few hours while its email is checked.
- **Related email lookup** — a purchase waiting for review gets a search of your mail within three days of its date, so its receipt can settle it before it asks you.
- **Mail search consent** — the Receipts page asks once more before searching your mail for a purchase's receipt.
- **Receipts settle Needs review:** a Needs review row whose email receipt matches it exactly (the same amount, plus the date or card) is filed under the seller's category and leaves the list, so only rows with no clear receipt wait for you; PayPal rows settle only when the receipt names the same seller, and a category you chose is never changed.
- **Undo an automatic settle:** the Applied tab tags receipts the system applied by itself with Auto and gives each an Undo, which puts the bank row back in Needs review and frees the receipt; a row you have changed since keeps your category and is only unlinked, and an undone row is never settled again.

### Changed
- **Repeating charges pair up** — same-amount charges a week apart now match the right email instead of being offered several competing receipts.

## [0.99.2] — 2026-12-04

### Changed
- **Drag a column name to reorder** — on Transactions you move a column by dragging its name in the table header (press and hold, then drag, on a phone; Alt with the left or right arrow from the keyboard), and the Columns panel no longer has up and down buttons.

## [0.99.1] — 2026-12-04

### Fixed
- **Merging a duplicate debt flags pending look-alikes too** — a pending bank row that moves with the merge is marked for review when a statement row of the same amount sits within 3 days of it.
- **The debt type picker reads in full on a phone** — the first choice is now "Automatic", with a line under the box saying it takes the type from the bank, the account or its name.
- **Pie labels outside the ring keep their share** — when the share does not fit beside a name it goes on the line under the name instead of being dropped, where the rows have room.
- **The amount to withdraw starts at the smallest that covers the ticked debts** — it could start a cent or a few above that amount.

## [0.99.0] — 2026-12-04

### Added
- **Receipts column** — Transactions has a Receipts column after Note that shows each linked receipt's seller, total, date and a short list of what was bought; tapping it opens the receipt viewer, and rows with no receipt stay empty.
- **Suggested receipts in the table** — a transaction with a suggested receipt match shows it in the Receipts column, marked Suggested, with a tick to link it (the category from the items bought is set the same way as on the Receipts page) and a cross to dismiss it.
- **Choose and order the columns** — a Columns button next to Filters lists every Transactions column with a show/hide checkbox, up and down buttons and Reset to default, and on a wide screen a header can also be dragged; the choice is saved per login and follows you to the phone layouts.

## [0.98.0] — 2026-12-02

### Added
- **Debt types** — each debt on the Assets page shows a type such as Mortgage, Home equity or Auto loan and where it came from, and you can set it yourself.
- **Interest by debt** — each bar in the yearly interest chart is split by debt, and tapping a segment names the debt and its share.
- **One count per account** — when a bank-fed account looks like the same account as a statement account, Assets shows a note and a button that counts it once.
- **Tax estimate from your W-2** — typing last year's W-2 boxes (wages, state wages and state tax, filing status, birth year) under Tax estimate details fills the what-if's federal rate, state rate and early-withdrawal penalty for retirement accounts; every figure is an estimate, not tax advice.
- **Expected return filled in** — investment and retirement assets start with the long-run US stock average as the expected return, labelled as a past average and not a forecast.

### Changed
- **What-if fills itself** — the payment per month and the amount to withdraw start filled from your pulled data, each with its source, and stay editable; the early-withdrawal penalty starts filled for every asset, and the federal and state tax rates start at 0 for taxable cash and savings, while tax later starts at 0 for every asset except retirement accounts; a value you typed resets when you pick another asset.
- **Merging a duplicate debt keeps what is pending and flags look-alikes.** Pending bank rows move with the merge, and a moved row that looks like a statement row from the last few days is marked for review.

## [0.97.0] — 2026-12-02

### Added
- **Date field understands month spans and steps by month** — type "June and July", "March to present" or "Jan to Mar 2025", and when the dates are one whole month, previous and next month buttons appear beside the field.

## [0.96.0] — 2026-12-02

### Changed
- **Statement imports use past purchases** — imported statement rows are categorized like bank-synced rows: your rules, then how you filed the same merchant before, then the keyword list, and otherwise they wait in Needs review.
- **Older statement rows catch up** — statement rows still uncategorized or waiting in Needs review for low confidence or a hidden merchant catch up on categories from your past purchases, a batch each hour, including merchants you buy from all the time, and a category you set by hand is never changed.
- **Imports follow rules made in the app** — a rule you created from a transaction now applies to new statement imports too, and a seed rule never replaces it.

## [0.95.0] — 2026-12-02

### Added
- **Assets page with net worth** — a new Budget page shows net worth, with assets split by type or by tax treatment, from linked accounts and typed-in values.
- **Holdings table with debt interest costs** — one table lists assets, then debts with estimated interest per month and per year, then net worth, with a chart of yearly interest by type.
- **Compare panel** — pick an asset and some debts, type your own tax, penalty and return assumptions, and see plain sentences and a two-line chart over the years you choose; nothing is saved.
- **Net worth trend** — a card draws net worth, assets and debts day by day from the recorded balances.
- **Typed-in assets** — add a home, a car or a holding no bank link covers, and update its value over time.
- **Investment rows on Banks** — investment accounts show on the Banks page, and the person who linked the bank chooses how each counts.
- **Daily balance history for linked accounts** — each linked account now records a balance every day, which also fixes balances that looked frozen.

## [0.94.0] — 2026-12-02

### Added
- **Receipts get "close" suggestions** — a receipt with no exact bank match can now be offered a row from the same store whose amount is a little off (tax, shipping, a gift card or promo), shown as Likely with how far off it is; never applied automatically.
- **"Close" suggestions are for purchases only** — a near-amount bank row is suggested only for purchases, subscriptions and payments sent, never for refunds, payments received or declines, and never a row another receipt already claims.
- **PayPal receipts name the seller** — on a PayPal, Venmo, Apple, Google or Amazon Pay receipt the store or person paid is recorded as the merchant, not the payment service.
- **PayPal and Amazon bank rows are matched** — a payment receipt paid through PayPal can match PayPal bank rows, and a bank row printed as AMZN counts as Amazon.
- **Receipts read back through your older mail** — after each hourly read, a slow history pass works backward through older Gmail to the end of 2024, newest first, within a daily limit.
- **Amazon and PayPal mail is found** — order, update, digital-order and PayPal payment mail from those senders is now picked up even without a receipt-style subject (shipment-tracking and PayPal marketing mail are left out).
- **A message that keeps failing is skipped** — the history pass skips a message after three failed runs and moves on, and its trouble no longer marks the hourly run as failed.

### Changed
- **Receipts name the business, not the person or the seller.** A payment to an individual leaves the merchant blank, and an Amazon marketplace order stays Amazon even when a third party sold the item, so near and split matching still find it.
- **Old receipts get a short window to match** — a receipt dated past the 75-day match window stays open for matching for 90 minutes after it is read; one with no match is then dismissed as stale, and one with a suggestion stays for you to review for 75 days.
- **The hourly run has a time limit** — it stops cleanly between messages after 10 minutes and the next run continues.
- **Email copies expire by the email's date** — each cleaned copy is kept 183 days from the date of the email, and older mail gets no copy.

## [0.93.2] — 2026-12-02

### Changed
- **One tap drills a Budget donut on a phone** — a single tap on a slice of the spending or debt donut now opens it, as a click does on a desktop, and the hint under the donut says "Tap a slice to open it".

## [0.93.1] — 2026-12-02

### Fixed
- **Small categories can be drilled from the donut** — clicking the "smaller categories" slice (or its row) now opens a donut of just those categories, each of which drills on, with the fold kept as a step in the crumbs and Back; only the arrow opens or closes the key, and a slice too thin for its label gets an outside callout.

## [0.93.0] — 2026-12-02

### Changed
- **Synced bank rows are categorized for you** — a new bank row takes your rule, then the category you gave the same merchant before, then Plaid's own category when Plaid is confident, then the keyword list, and otherwise waits in Needs review.
- **Waiting rows are re-checked every hour** — synced rows still uncategorized or in Needs review for low confidence or a hidden merchant are categorized automatically, and a row you edited, noted, matched to a receipt or that may be a duplicate is never touched.
- **Existing synced rows get Plaid's category too** — each bank link is filled in once, read-only, so rows synced earlier can be categorized as well.
- **Receipts are matched right after a bank sync** — new bank rows are offered to your open receipts as soon as they arrive (suggestions only).
- **Privacy page names Plaid's category** — the Bank links section says Plaid's category label is stored with each synced transaction and used only to suggest a Budget category.

## [0.92.2] — 2026-12-02

### Fixed
- **Secret scan passes again.** Made-up test addresses on the reserved .test domain are no longer flagged.

## [0.92.1] — 2026-12-02

### Added
- **Receipt suggestions keep up with new bank rows** — the receipts service can now re-match on request instead of only once an hour, and a Gmail connection waiting to be reconnected still gets its saved receipts matched to new rows each hour (suggestions only)

## [0.92.0] — 2026-12-02

### Added
- **Receipt button and viewer** — a transaction with a matched receipt now has a button that opens the receipt, the photo or the saved email, with Previous and Next to step through the other receipts in the list.
- **Saved copies of email receipts** — each matched email receipt is kept as a cleaned copy for 183 days, visible only to you, so the viewer can show the original; existing receipts are filled in automatically, and disconnecting Gmail removes every copy.
- **Gmail consent names the email copies** — the Connect card says a cleaned copy of each receipt email is kept for 183 days; a connection made under the old wording agrees with one click on Agree, with no trip through Google, and copies start only after it agrees.
- **Clearer Suggested receipts** — each row shows the transaction's current category beside the receipt's suggestion in a searchable picker, and a category you set stays as it is, shown as text with a note.
- **Clearer match strength** — Strong now means the amounts match to the cent; split, refund and retried-charge matches show Likely, and every row says "Amount matches" or how much the bank amount differs.

## [0.91.0] — 2026-12-02

### Added
- **Bank accounts match your Budget accounts by last 4** — a linked bank account whose last 4 digits match exactly one of your Budget accounts of the right type now arrives with that account already chosen and a "Matched by last 4." note; Sync stays off until you turn it on. Accounts that match none, or more than one, stay on Choose an account. The account list now shows each account's last 4.

## [0.90.0] — 2026-12-02

### Added
- **Searchable Merchant and Category filters** — type to narrow the list and pick several, shown as chips, with every merchant and category in the period offered, small ones included, not just the rows already loaded, and not narrowed by Needs review. Set Filters dates and the lists offer every one in those dates. A merchant shows once however its statement lines are worded, and picking it keeps all of its rows. On a phone, a tap anywhere on the field opens the keyboard.
- **Clear dates in Transactions Filters** — a Clear dates button appears beside the Dates field while a date is set, and removes the date filter in one click.

### Fixed
- **Budget transactions list on a drill** — the Transactions heading now names the view, Needs review no longer comes back on its own at the next visit, an empty review list explains itself with a one-tap way back, and a "Transactions ↓" link under the Total jumps to the list on a phone.

### Removed
- **Range dropdown on the Budget top row** — the smart Dates field is now the one range control; old links with dates still open on the same range.

## [0.89.0] — 2026-12-02

### Added
- **Receipt photos** — take or choose a photo of a paper receipt on the Receipts page; it's read like an email receipt and suggested for a matching transaction. Photos are sent at higher resolution so small print stays readable.
- **My photos tab** — every receipt photo you took, whatever its state, can be viewed and deleted from the Receipts list, and deleting asks first.
- **Photo viewer stays open** — tapping, scrolling or pinch-zooming a receipt photo no longer closes it.
- **Privacy policy covers receipt photos** — the public /privacy page now has a Receipt photos section: photos are re-encoded, sent to Anthropic to be read, kept privately for 6 months (183 days) and deletable at any time.

## [0.88.2] — 2026-12-02

### Fixed
- **Linking a bank** — Link a bank no longer fails when the bank-return address is not on Plaid's approved list, and a bank-setup problem now shows its own message instead of a generic error.

## [0.88.1] — 2026-12-02

No user-facing changes.

## [0.88.0] — 2026-12-02

### Added
- **Privacy policy covers bank links** — the public /privacy page now says what a linked bank shares (transactions, balances and card and loan payment details, never full account numbers or addresses), where it is kept, who can see it and how unlinking works.
- **Link a bank** — a new Banks page in Budget links a bank through Plaid, shows each bank's accounts with the last 4 digits only, and lets the person who linked it choose which Budget account each one feeds, reconnect it, share new accounts, sync now or unlink.
- **Bank link counter** — the Banks page shows how many of the 10 free bank links are used, warns at 3 left, and explains that unlinking does not give a link back.
- **Pending bank rows** — a transaction the bank has not posted yet shows a muted Pending tag beside the merchant.

### Changed
- **Statement files and bank links don't double up** — once a bank account is linked, a statement load skips rows the bank already sends.

## [0.87.0] — 2026-11-27

### Added
- **Smart date fields in Budget** — type dates in words ("last 30 days", "March", "Oct 1 to Nov 15"), or open the calendar and pick one day or a range, on the Budget date range and the Transactions Filters panel.

## [0.86.1] — 2026-11-27

### Fixed
- **Receipt syncing no longer stops with "the API rejected the request"** — reading receipt emails works again with the current model.

## [0.86.0] — 2026-11-26

### Added
- **Public privacy policy** — a plain page at /privacy, open without signing in, says what the Gmail receipts app reads, keeps and shares and how to disconnect; every other page stays behind sign-in.

## [0.85.1] — 2026-11-24

### Fixed
- **Budget toolbar is always one row** — on any screen from a flip phone to a wide desktop, search and Filters (plus the Cards/Table choice on a phone) stay on one line: the choice folds into a dropdown and the search into a pop-out icon when room runs out, and the Filters panel, which now holds the filters, dates and sort at every width, opens over the page without sideways scroll.

## [0.85.0] — 2026-11-24

### Added
- **Connect Gmail for receipts** — each Budget person can connect Gmail read-only from Budget, and receipt emails are then read and matched to transactions automatically.
- **Review and apply receipts** — a review list shows each matched receipt with its suggested category, to apply or dismiss one at a time or in a batch; a category you set yourself is never changed.
- **Receipt details on transactions** — a transaction with a receipt shows the merchant, date, total and items, and the other Budget person sees them too; only the owner gets the link to the email.
- **Plain words when receipt reading stops** — any check that fails (a spending limit, a rejected request, a lost Gmail connection) shows in plain words with a Reconnect button when one is needed, and reading continues on the next hourly run.

## [0.84.0] — 2026-11-23

### Added
- **Notes can use simple formatting** — bold, italic, lists and web links show formatted in Budget notes, and the note editor takes several lines (Enter adds a line, Ctrl+Enter saves).
- **Save and Cancel on the note editor** — two buttons sit under the note while you edit, with a 36 px tap area on phones, so a phone can save or cancel without tapping away.

## [0.83.1] — 2026-11-23

### Fixed
- **Rule review flags reach existing rows** — turning on review for a store rule now flags the purchases it already covers, not only new imports.
- **Steady review rows** — confirming a review no longer shifts the rows under your finger, and Use for all stays where it was.
- **Compact phone toolbar** — the Cards | Table switch, search and Filters sit on one short line on phones, with the count and Clear inside Filters.
- **Amount in view** — the phone Table view shows the amount next to the merchant, without scrolling sideways.
- **Use for all ignores a double tap** — after you confirm a review, Use for all waits about half a second before it takes a tap, so a second quick tap where the tick was cannot create a rule.
- **Bigger phone taps** — the tick and Use for all have a 36 px tap area on phones, and the button reads "Use for all" with the full wording kept for screen readers.

## [0.83.0] — 2026-11-23

### Added
- **A Both tab on Budget** — Spending, Debts and Both tabs sit above the charts, and Both shows the two together, opening on a wide screen by default.
- **Legend position** — a wide donut has a Legend picker (Left, Right, Below) at the top of its list on the Spending and Debts tabs; the choice is kept per device and chart.

### Changed
- **One breadcrumb trail on the loan page** — the "← Loans" link is now a trail that shows where you came from (Loans, or All debts and the debt you drilled into), and each crumb and the browser Back go to the same place, and one click on a crumb is one step back, even if you double-click it.
- **The top bar agrees with the trail** — a loan opened from the debt drill shows just "Budget" up top, because the trail in the page already says where you are, while one opened from the Loans list still shows "Budget › Loans".
- **One way to choose what Budget shows** — the Show toggles and the "Side by side | Tabs" picker are gone; the tabs replace them. Your old choice carries over once: a hidden chart becomes the other chart's tab, and Side by side becomes Both. A link can still name a tab.
- **Donut sizes** — the size you dragged for two charts side by side now belongs to the Both tab.
- **Resizing a donut never highlights page text**, and two donuts that share a size (both charts in the same mode) resize together while you drag one.
- **A donut starts centred** in its box, and legend names wrap instead of being cut off at the edge.
- **Chart and legend sizing** — the donut starts square and centred beside or above its legend, resizes smoothly, and both donuts in Both stay the same size with their headings and totals lined up.

## [0.82.0] — 2026-11-23

### Added
- **Budget remembers where you left off** — your Show choice, tab, date range, person, drill and open debt are saved to your login and come back when you reopen Budget on any device; a link or Back/Forward still wins, and the layout and donut sizes stay on the device.
- **Side by side or Tabs on desktop** — a layout picker beside the Budget filters (from 1024 px) switches between both charts side by side and one chart at a time in tabs; the choice stays on the device.
- **Debt drill in place** — clicking a debt in the Debts pie opens its balance and balance history right there, with a crumb, Back and a "Loan details" link, instead of jumping to the Loans page.
- **Resizable donuts** — each Budget donut has a corner handle (drag it, use the arrow keys, double-click to reset) and the size is remembered per device, per chart and for one chart alone or two side by side.

### Changed
- **A lone chart uses the room** — when only one chart shows (Tabs, or the other chart hidden) its donut is bigger and sits beside a legend that fills as many columns as fit, with each row's name, amount and share together.

## [0.81.0] — 2026-11-23

### Added
- **Cards or Table on a phone** — a Cards | Table switch above the Budget transactions on a phone shows either the card list or the full table, scrolled sideways; the choice stays on the device.
- **Resizable transaction columns** — drag the edge of a header to resize a column, double-click the edge to reset it; widths stay on the device.
- **Add a note from a phone card** — a row with no note shows a small "Add note" line on the phone cards (and on touch screens), and tapping it opens the editor.
- **Search, filter and sort transactions** — a toolbar above the Budget table searches, filters by merchant, category, account, person and dates, and sorts; it counts "N of M" over the whole period, and your choices are remembered per login across devices.
- **Filter save messages** — if your transaction filters can not be saved to your account, or you have chosen too many to remember, the table says so instead of silently keeping them only on this device.
- **Change similar purchases?** — after you change a category, a dialog lists the same merchant's other purchases with the likely ones ticked; for a merchant that sells many kinds of things, a "Same amount only" switch (remembered per merchant), an optional "Use for this merchant from now on" rule, then "Change N". Purchases you set by hand are never ticked for you.

### Changed
- **Two-column legend** — the category legend under the pie lays out in two columns when it stacks under the pie with room (tablet widths), and stays one column on a phone.
- **Note: click to read, hold to edit** — a click or tap on a note shows the whole note in a tip like the merchant's; press and hold (or Enter or F2) edits it.
- **Change similar purchases (server).** After a category change the app can now fetch the same merchant's other purchases from every month, ticked where safe, and change the chosen ones in one audited step.

## [0.80.0] — 2026-11-22


### Changed
- **No more Exclude in the category picker** — the picker no longer offers Exclude, since taking a purchase out of the totals is the Count in totals switch; purchases excluded the old way are switched off there instead.

### Added
- **Notes you can read and edit in Budget** — each purchase's note (such as the items in an Amazon order) shows on the row and in full in the merchant tip, and clicking it edits it in place.
- **Tap the merchant for its full name** — tapping a merchant in the Budget transactions list (or focusing it with the keyboard) opens a small tip with the full merchant text and the statement description, the same detail desktop hover shows; tap elsewhere or tap it again to close.
- **Count in totals switch for each purchase** — each purchase, refund and fee now has a switch right of its amount, on by default; turning it off takes it out of every spending total, pie and trend, and turning it back on restores it. Transfers, card and loan payments and income have no switch, since they never count as spending.
- **Months shown with the Budget range** — the range picker and a line under it now name the months covered (for example "Last 3 months · Sep – Nov 2026", and the line under it reads "Covers Sep – Nov 2026 (to date)" when it runs to today), and the loan payoff average names its months.
- **Loan payoff without a scheduled payment** — a loan with no scheduled payment now gets its payoff estimate from the average of the last 3 full months of payments, labelled as such.
- **Loans list in Budget** — every loan and card with its balance, rate, monthly payment, interest, payoff month, due date and soonest promo end, under totals for what is owed and paid.
- **Budget section** — a private section for two allowed accounts, with a drill-down spending pie, a separate debt pie and a transaction table whose category edits update the chart.
- **Budget is in the ☰ menu.** Accounts that may open Budget see it under Overview, marked as current while it is open; it replaces the top-bar button, and other accounts see nothing new.
- **Budget has a Loans page.** Overview and Loans sit under Budget in the ☰ menu, Budget reopens on the page you used last, and Back returns to Overview as you left it.
- **Drill-down pies animate and label themselves.** Opening a slice grows the next level out of it, going back up unfurls the pie around the slice you left, with no blank skeleton in between, and the same short motion plays under a reduced-motion setting. Each slice with room shows its name, and its amount and share when those fit, right on the chart.
- **Budget pies label small slices outside the ring.** A slice with no room for text inside gets its name and share at the end of a short leader line, cut with an ellipsis to the room there is; labels never overlap each other, the ring or the chart edge, and the smallest are dropped when there is no room. The chart has more room at the sides, and the labels appear once the drill motion ends.
- **Budget table shows a purchase's purpose.** A transaction with a note shows it in a Note column (on a phone, a line on the card), wrapped to a few lines when long.
- **Budget charts line up and can be hidden.** On desktop the spending and debt donuts now sit at the same height, with the lists under them starting together, even when the spending header has an extra line; a "Show: Spending | Debts" control beside the filters hides either chart (the other centres, the transactions stay), the last one shown cannot be hidden, and the choice is remembered per signed-in account in this browser.
- **Budget categories are searchable, and you can add your own.** The category list on a transaction filters as you type (any case, anywhere in the name) with arrow keys, Enter and Esc, and text that matches nothing offers "Add category", which creates it and applies it to that row in one step, with its own colour in every list and the pie.

### Changed
- **Opening a spending slice follows your input.** With a mouse, one click opens a slice (the hover tooltip stays, and a double-click opens only one level); on touch and pen a tap only shows the tooltip, and a double-tap or pressing and holding for half a second opens it. A hint under the pie says which, the list rows and breadcrumbs still open with one click, the purchase level (nothing to open) has no hint, and the debt pie is unchanged.
- **The browser's Back button climbs the Budget drill-down.** Each level you open adds one history entry, so Back (toolbar, mouse back button, Alt+Left, a trackpad swipe, Android back) goes up one level and Forward opens it again; jumping with the breadcrumb keeps Back and Forward consistent, and at the top Back works as before. Reloading the page keeps you at the level you were on (remembered in the tab, never in the address, so no category or store name appears in a link).

### Fixed
- **Top-bar trail on a very narrow phone.** Below about 360 px the trail shows only the current page ("Loans") instead of a clipped "› B Loans".
- **Back and Forward after a reload.** After reloading on a loan opened from the Overview debt pie, Back returns to the Overview as you left it and Forward reopens the drill and the loan instead of jumping back on its own.
- **Cosigned debt is out of the Overview debt total.** The debt pie and its total leave cosigned debt out, as the Loans page does, with a "+ cosigned" line and a badged list so it can still be opened.
- **Loan tables line up.** The number column headings in a loan's Payments and Interest by statement tables now sit right-aligned over their figures.
- **The Budget crumb keeps the current page on a narrow phone.** At 320 px the parent crumb is cut short first, so "Loans" stays visible instead of being clipped.
- **Budget pie labels stay inside their slice.** A label is drawn only when all of its text fits within the slice, and more slices get one: a long name wraps on two lines, a narrow slice can carry its text across the ring instead of along it, and the amount or share is dropped before the name.
- **Budget legends read better.** Purchases show a short date ("Aug 11") instead of the full ISO date, a long debt name wraps instead of being cut off, the two panel headers line up on desktop, and every category gets its own colour.
- **Budget shows why a purchase needs review, and lets you confirm it in one tap.** A flagged row now says why under the merchant (and on hover), and a small ✓ "Looks right" button saves it as it stands, so it leaves the review list and the "Needs review" count drops straight away.
- **Budget pie outside labels keep the whole name.** When a name would be cut, the share is dropped first and the full name shows if it fits; the name is cut only when even it does not.
- **Budget no longer offers "Use for all" where it would recategorize other merchants.** After an edit or a ✓, the offer shows only when every row under that merchant's key carries one name and the key is not a payment service (PayPal, Venmo, Cash App, Zelle); the server refuses such a rule too.

## [0.79.4] — 2026-11-22

### Fixed
- **Navigation state follows the login.** Where you were, and which groups you folded, is now saved in this browser per signed-in account, so two people on one computer no longer share it; the state already saved here carries over to the first account that signs in.

## [0.79.3] — 2026-11-21

### Added
- **1.108.1 on the charts.** The no-ads landing page release (live 2026-11-21 18:32 ET) shows as a labelled line, and a new Traffic card counts its visits per day, split by ad source.

## [0.79.2] — 2026-11-20

### Fixed
- **Chart labels stack instead of vanishing on a phone.** Change, release and go-live labels that crowd each other now take extra rows above the chart (it grows only as much as needed), and flight band names show in full and move to another row when they would touch.

## [0.79.1] — 2026-11-14

### Fixed
- **Before and after counts whole days only.** On a rolling range the first day shown holds only part of a day; the readout no longer counts it as a "before" day, so it cannot print a rise that is only that missing part.
- **Clear text when the change is older than the range.** A card whose change happened before the days shown now says to widen the range, instead of "too early to compare".
- **Flight band names no longer crowd.** Where two flights overlap, their names sit on separate lines further apart.
- **Readout cards show their own range.** The Traffic and Sign-in cards that carry a before and after readout now show 10 days (sign-in 14) whatever the page range is, so the readout has numbers; the "no ad tag" card's note says exactly what it counts.

## [0.79.0] — 2026-11-14

### Added
- **Product changes on the daily charts.** A chart can now draw the changes that are not releases (the first-50 free days ending on 11-09, the Play listing text fix on 11-09) as dashed lines with a note, next to the release lines. The 1.107.0 sign-in copy and 1.108.0 no-ads web releases now show by name.
- **Before and after readout.** A line chart can show, under it, each line's average per day before and after a chosen release or product change, over equal-length windows (the change day left out). It says so when fewer than 3 whole days have passed since the change.
- **Ratio lines.** A chart can draw one line as another divided by a second (for example sign-ins accepted over sign-ins shown) on a percent axis; the readout then compares the rate before and after. No extra data is fetched.

## [0.78.6] — 2026-11-11

### Fixed
- **Google-reported installs stay current after a flight.** Every day's install count is now read again from Google once a day while a flight runs and for 14 days after it ends, as cost already was, so cost per install matches Google instead of keeping early days' first counts.

## [0.78.5] — 2026-11-11

### Added
- **Ready for the no-ads landing page visit row.** Best Sudoku's coming `/landing/sudoku-no-ads` visit row is kept out of page views, new devices per day and the new-versus-returning charts (the page cannot tell new from returning), but it can still be split by hour, country, device and source, and a visit carrying a campaign tag counts as a tagged arrival.

## [0.78.4] — 2026-11-11

### Fixed
- **Captions fit on phones.** Chart and map notes are no longer cut off on narrow screens: a card with notes grows to show them in full, and the chart keeps its size.
- **Traffic Pageviews card in the factory layout.** Its title, number and caption no longer overlap; the card now fits its content.

## [0.78.3] — 2026-11-11

### Added
- **v1.108.0 release markers.** Web at 2026-11-11 17:28Z and Play at 17:52Z (a labelled line; Play review was still pending, so devices update later), noting that the store-review request rows (`/review-prompt/requested`, app only, once per device) start there.

## [0.78.2] — 2026-11-09

### Added
- **Ready for the store-review request row.** Best Sudoku's coming `/review-prompt/requested` row (once per device, native Play and App Store installs only) is kept out of page views and screen views, can be charted with Include event beacons, and is counts only: no hour, place or device split.

## [0.78.1] — 2026-11-06

### Fixed
- **Flight 4 on the Campaigns page.** Its Android installs campaign now has a card in Funnel per campaign, Arrivals & funnel by country and Return visits, each opening with the note that tagged counts start 2026-10-29; the funnel shows Google-reported installs in place of the site Install row, and the Cost card shows cost per install.
- **Flight 4 in the retention and engagement cards.** The "Beacon-tracked only" choice now drops only spend-only campaigns that carry no tagged rows (Play-direct), so Flight 4 shows there too when you add those cards.

## [0.78.0] — 2026-11-04

### Added
- **Visitors per day on the Traffic page.** Above New devices per day: unique, returning and new devices per Eastern day, web and app, from Best Sudoku's new once-a-day visit rows; it started 2026-11-04 on the web (1.107.0) and the app joins as devices take the Play update.
- **v1.107.0 release markers.** Web at 2026-11-04 18:48Z and Play at about 19:04Z (a labelled line), noting that the daily visit rows start there.

### Changed
- **New devices per day caption** now points to the Visitors per day card for unique and returning.

## [0.77.1] — 2026-11-04

### Changed
- **Paywall shown per day is easier to read.** Four lines by reason, web and app together, instead of eight; both new Traffic cards now say known own and household traffic is excluded.

## [0.77.0] — 2026-11-04

### Added
- **Purchases per day and Paywall shown per day on the Traffic page.** Under New devices per day, one line each for web (Stripe) and app (Google Play) purchases, and for paywall screens shown by site and reason; both follow the page's date range.

## [0.76.5] — 2026-11-04

### Changed
- **Flight 4's budget is $18 a day from 11-04, with a $205 cap.** The Android installs campaign went from $10 to $18 a day on 2026-11-04 (end date unchanged, 11-09), so its planned total is about $200 and its daily line now counts spend against $205; the earlier days stay at $10 in the campaign's notes.

## [0.76.4] — 2026-11-03

### Changed
- **Charts with many filters stay well under the size cap.** Each derived breakdown is worked out once per query instead of once per filter, so the heaviest chart query is less than half its old size, filter combinations that were refused as too large now load, and every number is unchanged.

## [0.76.3] — 2026-11-03

### Added
- **Ready for the daily-visit rows.** Best Sudoku's coming `/visit/day/new` and `/visit/day/returning` rows (one per device per Eastern day) are kept out of page views and screen views, can be charted with Include event beacons, and are counts only: no hour, place or device split.

## [0.76.2] — 2026-11-03

### Changed
- **The Traffic page's visitors note is folded into the New devices per day card.** The separate one-line note tile (a gap on desktop, text under its menu on a phone) is gone; its text opens the card's caption and the card moves up.

## [0.76.1] — 2026-11-03

### Fixed
- **Closed ad-spend days keep converging to Google's final cost.** Every day of a Google Ads flight is now re-read once a day while the flight runs and for 14 days after it ends, so invalid-click credits that Google applies days later reach the daily spend table and the stats site (Flight 4's 10-27 sat $2.43 high).

## [0.76.0] — 2026-11-03

### Added
- **New devices per day on the Traffic page.** A line of the first page view from each new browser or app install, split web and app, with a note that unique and returning visitors per day start with the next Best Sudoku release.
- **A series line can be narrowed by two filters.** The chart editor takes a second field and value for a series, so a line can be, for example, new devices on the web app only.

## [0.75.12] — 2026-11-03

### Added
- **The Best Sudoku v1.106.0 release is marked on the timeline.** The web build and the Play build (the labelled go-live line) are marked on 2026-11-01; the Play build sends the Flight 4 first-open row as soon as the install referrer is read, so the share of tagged first opens should rise from there.

### Changed
- **Flight 4 now runs to 2026-11-09 with a $145 cap.** Its end moved a week with the daily budget unchanged, so the card, its status and the daily line follow the new dates.

### Fixed
- **Apple sign-ins are counted.** The auth-success count, the new-versus-existing split and the Feature health sign-in step now include Sign in with Apple beside Google and email.

## [0.75.11] — 2026-10-31

### Added
- **Flight 5, the Microsoft search test, is on the Campaigns page.** It is registered with its tag `sudoku_funnel_f5_msft_search` for 2026-11-07 to 2026-11-13 ET, so its arrivals, funnel and returns show from the tag; its spend reads blank until the week's total is entered by hand, and it is kept out of every Google Ads sync, read and refresh.

## [0.75.10] — 2026-10-30

### Fixed
- **A failed ads read now says why.** When the Cloudflare database refuses a read or write (for example its daily row limit), the error shows that reason instead of the proxy warning wrangler prints first; ids in the message are masked.
- **A stored daily ads reading carries the routine's verdict.** The proposal column now holds `CONTINUE` or `PROPOSE PAUSE` on daily rows instead of staying empty unless a pause was proposed.

### Added
- **Every stored ads reading says which day its numbers run through.** The read date is the day the read ran; a `data through` date now sits in the row's notes and next to the read date in the CLI report.
- **A missed daily ads read can be backfilled.** `ads:morning-read --as-of <date>` takes a daily reading for a day the routine skipped, as the 08:05 ET read of that day would have, and stores it under that date.

## [0.75.9] — 2026-10-30

### Added
- **Ads readings now say which day they run through.** The readings log has a Data through column, and the Flight 3 rule readouts line adds the same date, so a read taken on a date is not mistaken for spend up to that date. A daily read covers the day before its read date, a post-flight read stops at the last day of the flight, and a lagging sync lowers it; counts still run to the read time.

## [0.75.8] — 2026-10-30

### Fixed
- **The daily ads routine can no longer skip a Flight 3 follow-up read.** The week-after and day-15 reads for the three Flight 3 arms are now written out as dated rows in the routine's runbook (a test checks them against the flight end dates), after the 10-30 run missed the Apps and Apps Play week-after reads; those two were taken by hand.

## [0.75.7] — 2026-10-30

### Fixed
- **The Flight 4 start has a labelled line on the timelines.** The Android build that starts Flight 4's tagged install counts (Best Sudoku 1.105.1 on Play) now draws as a dashed labelled line, like the other go-live moments, instead of a small tick.
- **A timeline tick shows every release at that spot.** When a web and a Play release land on the same day, hovering the mark lists both, not just the first.

## [0.75.6] — 2026-10-29

### Added
- **The Flight 4 card shows the app's own counts.** Installs the app labels with the new `sudoku_funnel_f4_android` tag now feed the same chips as the other flights (game-screen views and arrivals, completed a game, sign-in ask, accept, auth success, install prompt, return rate), beside the Google Ads rows. A short note says the tagged counts start 2026-10-29 11:31 PM ET (Best Sudoku 1.105.1 on Android) and earlier installs are unlabelled; the timeline gets release markers for that build (web and Play). Flight 4 also gets a Tagged arrivals tile on At a glance while it flights, and no cost-per-arrival rows on the Cost card (spend over the few tagged counts would read too high).

## [0.75.5] — 2026-10-29

### Added
- **Post-flight reads can be taken for a past stage day.** `ads:postflight-read --as-of <date>` reads a stage as of the end of that ET day (no beacon, Firebase or Ads data from after it) and stores it under the stage date, so readings that only ran in shadow mode can be backfilled.

## [0.75.4] — 2026-10-29

### Changed
- **The daily Ads cloud routine now stores its post-flight reads.** Stage reads run live by default and record their readings; `ADS_POSTFLIGHT_MODE=shadow` in the routine environment restores the dry-run reads.

## [0.75.3] — 2026-10-29

### Changed
- **No change to any page.** The Ask-order card-editor test runs in about 20 seconds instead of 50 so deploys stop timing out on it, and the render-check guide gains a tool for true 390 px phone screenshots.

## [0.75.2] — 2026-10-29

### Fixed
- **A table that scrolls sideways now shows it.** On a phone the Feature health table (and any other wide card table) has a clear shadow on the cut edge, and another on the left once you scroll.

## [0.75.1] — 2026-10-29

### Fixed
- **The card editor stays quick with the Ask-order steps listed.** The feature and step pickers build their lists once per item instead of on every redraw.

## [0.75.0] — 2026-10-29

### Changed
- **The Ask-order A/B is a card-editor card.** It shows the same numbers as before and can be edited or rebuilt in the card editor; saved layouts keep it in place.
- **Card editor look options.** Cards can use large lines, roomy table rows, a status line dimmed for chosen verdicts, captions kept in view while the body scrolls, and a Notes toggle in the header row.

### Fixed
- **Opening a card in the editor no longer changes it.** A panel title bound to its group, an Ask-order step and a second column group now stay as they were when you use the editor without changing anything.

### Removed
- **The old Features-page panel code.** A saved Ask-order card that shows known traffic now shows the "replaced by a card or a chart" note.

## [0.74.3] — 2026-10-29

### Fixed
- **Half-width card titles wrap instead of being cut off.** A long title or its qualifier now breaks onto a second line at narrow widths.
- **Wide tables no longer lose their right edge.** Table cells wrap, and a table that still overflows scrolls inside its card with a shadow marking the hidden side.
- **Phone pages have an even 16px side gutter.** The page and the top bar line up with it at 390px.

## [0.74.2] — 2026-10-29

### Fixed
- **A spend-only campaign's scorecard card is no longer empty.** Play-direct (like Flight 4) shows Spend and Clicks (Google Ads) under its flight dates; Google installs stay on the card that has an install action, and a campaign with no stored Ads data says so in one line.

## [0.74.1] — 2026-10-29

### Fixed
- **Fit-to-content cards push the cards below them down.** A card that fits its content no longer overlaps the next one at any width, and pulls it back up when it shrinks.
- **A page load never changes the saved layout.** Heights measured on screen are not saved, whatever the window width; a save holds each fit-to-content card at the height it was loaded with.
- **"Today at a glance" shows all its tiles.** The card fits its content in the factory layout, so a third row of tiles is no longer hidden behind the notes.

### Changed
- **Campaign scorecard shows Spend and Clicks (Google Ads).** Campaigns with Google-reported installs (Flight 4) show both beside installs and cost per install; other campaigns are unchanged.

## [0.74.0] — 2026-10-29

### Changed

- **Feature health is one table again.** The Overview card is back to a single grouped table with a status pill, dated day columns and one ratio column, and the card editor can build the same layout.

## [0.73.0] — 2026-10-29

### Changed
- **Shorter, current measurement notes.** The v1.99.2 Play note now says the release is public on Google Play from 2026-10-17, the Coach tips note is two short sentences instead of about 1,400 characters, and the Android sign-in note is shorter, so Today at a glance carries less caveat text.
- **Play rollout caveat is past tense.** The Android caveat no longer says the Play submission is in Google review, and the chart marker reads "Play: Android counts from 26 Sep".
- **Pageview wording on the default charts.** The factory region and map charts are titled "Pageviews by region" and "Pageview map", as they count page views.
- **Campaign scorecard shows Google-reported installs.** Flight 4 gets an installs row and a cost per install row; campaigns without an install action omit them.

## [0.72.0] — 2026-10-29

### Added
- **New-version prompt.** A tab left open across a deploy now notices within about 5 minutes (or as soon as you return to it) and shows a small banner with a Reload button, warning that reloading discards unsaved editor changes; it never reloads by itself.

## [0.71.1] — 2026-10-29

### Changed
- **Cheaper flight charts.** The Campaigns page's flight charts (flight, flight day, arrivals, landing tag) count visits first and work out each visit's flight afterwards, reading about a tenth of the rows they did, with the same numbers.
- **Capacity notes for Workers Paid.** The capacity doc records the account's move to Workers Paid, its D1 and CPU limits, and that the sync Worker's CPU is now within the plan.

## [0.71.0] — 2026-10-29

### Added
- **Collapsible notes under a chart or card.** The chart and card editors have a "Long notes" setting: always shown in full (as before), collapsible (two lines with Show more / Show less), or auto (collapsible once the text is over 250 characters). It folds the caption and every note under it, including the measurement-change and release notes; printing shows the full text. New charts start on auto; every saved chart and card keeps showing its notes in full until the setting is changed.

## [0.70.1] — 2026-10-29

### Changed
- **Funnel per campaign says why Flight 4 has no card.** A caption names the spend-only arms (no tagged arrivals, so no funnel) and points to the Campaign scorecard, which lists them with the same flight-date status and order.
- **One status badge on both campaign cards.** Funnel per campaign now says "flighting today" while a flight runs, as the Campaign scorecard does.


## [0.70.0] — 2026-10-29

### Added
- **Best Sudoku · Features page template.** A new page can start from the Features page's own set: the 14 step charts, the Coach tips card and the Ask-order A/B, and Restore default charts on it brings that set back.
- **Feature steps are picked, not typed.** A chart series filtered on a feature step picks it from the list of known steps; a saved value that names no step shows as unknown and Save waits until it is fixed, so a typo no longer saves a line of zeros.

### Removed
- **The old Feature health, step chart and Coach tips tables.** Saved panels keep drawing as the editor cards and charts they already showed; one that no card or chart can draw shows the "replaced by a card or a chart" note.

## [0.69.0] — 2026-10-29

### Changed
- **Coach tips is an ordinary card.** The Features page's Coach tips readout opens in the card editor as the Coach tips preset, one row per tip with the same shown, dismissed and closed counts and ratios, the "Show me around" totals and the no-data note; once coach rows arrive it shows a "Coach data: Arriving" row.

## [0.68.0] — 2026-10-29

### Changed
- **Feature health is an ordinary card.** The Overview's Feature health readout opens in the card editor as the Feature health preset, one small card per feature with the same counts, status and ratios; the status sentence becomes the status and its 7-day average, a range trimmed to whole ET days says so, and ranges over 400 days are not shown.

## [0.67.3] — 2026-10-29

### Fixed
- **Pageviews over time.** The Traffic trend card is now named for what it counts; a saved page keeps its title until edited.

## [0.67.2] — 2026-10-29

### Fixed
- **Traffic matches At a glance.** New Traffic pages now hide known test and household traffic on every card, so Pageviews agrees with Today at a glance on whole days, and its caption says a 1d range is the last 24 hours, not today since midnight. A saved Traffic page keeps its cards as saved until they are edited.
- **No mislabelled "Visits" card.** Re-pointing a Visits card at beacon data now titles it Pageviews, since beacon data counts page views, not visits.

## [0.67.1] — 2026-10-29

### Fixed
- **Flight 3 now lists before Flight 4.** Campaign lists and "one per campaign" cards show a live Flight 3 arm ahead of Flight 4.

## [0.67.0] — 2026-10-29

### Added
- **"Feature step" in the chart editor.** A beacon chart can group or filter by a Feature health step (e.g. Tour: Started), counted per ET day over whole ET days, web and app combined.

### Changed
- **Features page step charts are ordinary charts.** Each opens in the chart editor with one Feature-step series per step and shows the same numbers; the feature's blurb is now the chart caption instead of a status header, the axis starts at the first day with data, and a click on a point drills into that day.
- **Page filters now apply to the step charts.** A place or device filter narrows them and leaves out their counts-only rows, so a step made only of those rows shows nothing under one.
- **Step charts fetch per chart.** A chart whose series are all feature steps fetches them in one request, so the Features page makes 14 requests where its old step charts shared one, and the step charts without counts-only rows now refresh on live updates.
- **Whole-number ticks on series line charts.** A quiet chart no longer shows fractional counts on its axis.

## [0.66.0] — 2026-10-28

### Added
- **Ad asset leaderboard in the card editor.** A new "One per ad asset" repeat gives one tile or sparkline per headline, description or image of a campaign, with impressions, clicks and conversions per asset and per day, ordered by the metric you pick and cut to the top few.

## [0.65.1] — 2026-10-28

### Added
- **v1.105.0 web and Play release markers.** The release timeline and panel now date v1.105.0 at 2026-10-28 (Play promoted 21:55:45Z, web live 21:58:36Z, web the newest); from these times a single transient sw.js update failure no longer counts as an error row (it goes to `/app/error/sw-update-transient`), so sw-update error rows fall.

## [0.65.0] — 2026-10-28

### Added
- **Installs and cost per install for the Android campaign.** The campaign page can now show Google's installs per day and cost per install, and ad clicks per day, from the stored ads data. A campaign with no install action shows no install figure rather than 0.

### Fixed
- **Campaign statuses follow the flight dates.** The retest no longer shows as active and the second-flight arms and the live Search flight no longer show as upcoming; a flight closes itself the day after it ends.

## [0.64.0] — 2026-10-28

### Added
- **Daily line for the Android install arm.** The spend-only flight 4 now gets one stored line a day with spend, impressions, clicks, Google-reported installs, cost per install and spend so far against its $75 cap, labelled "spend-only, Google-reported installs"; it reports information only and never proposes a pause.

## [0.63.0] — 2026-10-28

### Added
- **Daily conversions and per-asset results in the ads store.** Each campaign's conversions per day and conversion action, and each ad asset's daily impressions, clicks and conversions, are now stored as counts for every campaign, the spend-only arm included.
- **Their own early-morning sync.** A separate run eight times each early morning pulls each flight through 3 days after it ends, in steps sized to fit before anything is fetched, and pulls a stored day again only to re-check the last 3 days for Google's restatements. A failure there leaves the spend data and its "synced" time untouched, and the ads backfill fills every campaign in one uncapped pass.

## [0.62.2] — 2026-10-28

### Fixed
- **Cost per person who finished counts like for like.** The ads morning read and the `campaign.costPerFinisher` metric divided the whole flight's spend by first-finish rows that only exist from the first whole day after Best Sudoku 1.103.0 went live (10-27), which overstated the cost; the morning read now uses 10-27 onward for both spend and finishers and names the days, a read ending before 10-27 prints "not available before 10-27", and the dashboard ratio uses spend from 10-27 with a caption that says so.

## [0.62.1] — 2026-10-27

### Added
- **v1.104.0 web and Play release markers.** The release timeline and panel now date v1.104.0 at 2026-10-27 (web live 17:04:17Z, Play promoted 17:18:40Z), Play the newest; guests now see pass prices on the paywall, so their pass taps count as "Pass tapped, sign-in first" and Paywall shown rises from this release.

## [0.62.0] — 2026-10-27

### Added
- **"Pass tapped, sign-in first" upsell outcome.** A guest who taps the pass on the upsell and is sent to sign in first now has its own outcome (`accept-signin`, from Best Sudoku 1.104.0) in the pop-ups chart, the kind picker, the Feature health Upsell row, the campaign funnel's upsell column, the Pop-ups rate table and the ads reads; "accepted" stays signed-in only.

### Changed
- **Pop-up tap rates count every pass tap.** The tap rate's numerator is now accepted plus "sign-in first" taps, so guests' taps do not dilute it; rates before 1.104.0 are identical, and a caption says so.
- **Ads-read JSON carries the new count.** Each upsell summary gains `acceptSignin` (0 until 1.104.0), and the report prints a "pass tapped (sign-in first)" figure only when it is above zero.

## [0.61.0] — 2026-10-27

### Added
- **Sparkline day list in the card builder.** A sparkline item now has a "List the days" checkbox that prints the latest days with their counts under the line.
- **Add and remove captions on a card.** The card builder's custom mode has an "Add a caption" picker and a Remove button on every caption, so a card's notes are no longer fixed by its preset.
- **Show each slice's share on a doughnut or pie.** The chart editor has a new option for the legend and tooltip shares, which now also works on a chart with a breakdown; the Flight 3 landing-tag donut looks the same.
- **A hosted preview at dev.gss-stats.pages.dev.** Preview deployments of branch `dev` are now served (still behind Google sign-in) with their own saved-layout store, seeded from production's, while reading the same live data; production's hosts, settings and saved layout are unchanged.

### Changed
- **v1.99.4 Play release note.** The release timeline and panel now say v1.99.4 went public on Play at 15:43Z on 10-18.

## [0.60.5] — 2026-10-26

### Added
- **Android sign-in cancels get a note on Sign-in failures.** From 2026-10-26 (Android 1.103.0) the card with the Sign-in failures tile carries a dated caveat that native Google sign-in cancels move from the no-code row to the user-cancelled row; the total does not change, and the release keeps its one v1.103.0 Play timeline marker.

## [0.60.4] — 2026-10-26

### Added
- **v1.103.0 Play release marker.** The release timeline and panel now date v1.103.0 Play at 2026-10-26 (promoted 22:28:21Z), the newest release; no change to existing counts.

## [0.60.3] — 2026-10-26

### Added
- **v1.103.0 web release marker.** The release timeline and panel now date v1.103.0 web at 2026-10-26 (live 22:19:36Z), when the first-finish and chunk-reload rows begin; no change to existing counts.

## [0.60.2] — 2026-10-26

### Fixed
- **Flight 3 Search's interim label follows the running week.** Rule 9 on the daily read said "week 2 running" for the whole extended flight; it now says week 2 through 10-30 and week 3 from 10-31, with the final read still on 11-07.

## [0.60.1] — 2026-10-26

### Changed
- **Flight 3 Search runs a third week.** The Search campaign now ends 2026-11-06 (was 10-30) with the cap raised from $140 to $210; budget and bid are unchanged, so the daily read no longer proposes a pause for the old cap or end date, rule 9 stays labelled interim until its final read on 11-07, and the spend thresholds become $53 / $105 / $158 / $210 with no passed threshold firing again.

## [0.60.0] — 2026-10-26

### Added
- **Flight 4 (Android installs) is registered as a spend-only arm.** The new App install campaign shows its spend; its installs are Google's own count, so no site count includes it. It has no read plan, so the morning and post-flight reads and the kill rules never run on it, and the hourly sync pulls its spend but not placements.

## [0.59.1] — 2026-10-25

### Fixed
- **First-finish sign-in ask stays counts only.** Its showings, eligibility and outcome rows count in totals and per-ET-day trends on the Pop-ups page and in the morning read, but never in an hour, place or device split; the Overview pop-ups-shown tile leaves them out and says so, and the Overview tap rate, whose accepts still include the ask's taps, carries a caveat that it can read high.

## [0.59.0] — 2026-10-25

### Added
- **First-finish sign-in ask is counted.** Best Sudoku's new ask after a player's first finished puzzle now counts as a sign-in ask (shown, eligible and outcome rows), with its own "Earned: first finish" line on the eligibility card.

## [0.58.2] — 2026-10-25

### Fixed
- **Extended-flight dailies label the D+7 verdict interim.** On Search's second week the daily read's rule 9 now says "interim, week 2 running; final on 10-31" instead of reading as final; the week-1 pinned read, Apps and Apps Play are unchanged. Docs now state Search's $140 cap and 35/70/105/140 ladder.

## [0.58.1] — 2026-10-23

### Changed
- **Flight 3 Search runs a second week.** The Search campaign now ends 2026-10-30 (was 10-23) with the cap raised from $70 to $140; budget and bid are unchanged, so the daily read no longer proposes a pause for the old cap or end date.
- **Morning read can pin a week-1 window.** `--window-end YYYY-MM-DD` closes the read's window at that day, so the 10-24 final read still reports Search's first week (10-17 to 10-23).

## [0.58.0] — 2026-10-23

### Added
- **Ads are now judged on people who finished a puzzle.** The morning read counts each device once, the first time it finishes a puzzle while its ad tag is active, and shows the cost per person who finished beside the per-row figure (which now says it includes repeats). Until the app starts sending that signal the line reads n/a. Both numbers are also available to the card and chart editors as "People who finished (first finish)" and "Cost per person who finished".

## [0.57.1] — 2026-10-20

### Fixed
- **Ads reads find the Bitwarden token in its file.** When BWS_ACCESS_TOKEN is not set, the ads read tools take the token from ~/.bws-token (or BWS_TOKEN_FILE), and say plainly when neither exists.

## [0.57.0] — 2026-10-19

### Changed
- **On the Play-direct arm every rule that reads tagged rows is a WATCH line.** Rules 3 (funnel reach), 6 (cost per complete row) and 7 (first-move ratio) join rule 5: they print WATCH, never a pause proposal, and never push; rules 1, 2, 4 and 8 stay real. A new "cost per tagged first open" watch line sits beside the September twin's ~$9.50 per net install, and the D+7 line carries the interim tagged first opens and sign-ins and names the 11-21 read as the install verdict. The cost per first open divides closed-day spend by the opens in the same closed days, and the post-flight read prints the same WATCH lines.

## [0.56.0] — 2026-10-19

### Added
- **The F3 Play arm is registered.** Campaign 24369758153 (display, Sudoku app placements, Play direct) is read from 2026-10-19 to 2026-10-23 with a $49.14 cap, and joins the Campaigns-page flight 3 cards and the daily routine's arm list.
- **The Play-direct tracking check is a WATCH line.** 30+ clicks with no tagged first open now prints a watch note (the app side is proven; chance or the Play referrer hand-off are the open readings) instead of proposing a pause.

## [0.55.0] — 2026-10-19

### Added
- **Play-direct arms read their own Play installs.** A campaign whose ads open the Play listing now gets a tracking check (30+ clicks with no tagged first open proposes a pause), the Play store-listing acquisitions for its utm_campaign labelled PARTIAL or INSTALL VERDICT (or "not landed yet (lags 6-14 days)"), a note that these are not device installs, and a baseline line from the closed Play-direct twin.
- **Staged arms can run a shorter window.** An arm may allow 4 to 7 serving days instead of exactly 7.

## [0.54.11] — 2026-10-19

### Changed
- **Flight 3 day-15 read leaves out purchase counts.** The flight 3 purchases read owns them, so the paid-funnel line on that read shows trial-start and checkout-start only and says where the purchase rows went.

## [0.54.10] — 2026-10-19

### Added
- **Flight 3 Apps reads note the early pause.** Every Apps read, including the D+7 one, now says the arm was paused 10-19 00:59 ET by day-3 rules 6 and 7, with its dates unchanged.

## [0.54.9] — 2026-10-18

### Added
- **v1.99.4 release markers.** The release timeline and panel now date v1.99.4 web and v1.99.4 Play at 2026-10-18 (web live 14:57:49Z, Play promoted 15:15:55Z; no change to the counting beacon).

## [0.54.8] — 2026-10-17

### Changed
- **Captions explain four Flight 3 count effects.** Upsell, Sign-in ask, Install prompt, Money funnel and the two upsell reason charts now say how sign-in taps, the passes upsell, coach-tip holds and iOS install counting change what the counts mean.

## [0.54.7] — 2026-10-17

### Fixed
- **Flight 3 Apps reads keep the Play-install credit note.** The line "Play installs credited from v1.99.2+, public 10-17 06:34Z, before flight 3's first serve." now prints on every flight 3 Apps read, whatever its date, and never on Search reads.

## [0.54.6] — 2026-10-17

### Fixed
- **The Apps Play-install caveat ends when v1.99.3 went public on Play.** The release is public from 06:34Z 10-17, before flight 3's first serve, so flight 3 reads print no caveat and the v1.99.3 Play marker says so.

## [0.54.5] — 2026-10-17

### Fixed
- **The v1.99.3 Play release is marked on 2026-10-17.** It is dated at its production promotion (06:09:41Z, 02:09 ET) and listed after the web entry so it is the release panel's newest; Android coach rows after it are a mix of old and new semantics until updates spread, and the Apps Play-install caveat now waits on v1.99.2 or later clearing Play review.

## [0.54.4] — 2026-10-17

### Added
- **The v1.99.3 web release is marked on 2026-10-17.** The timeline and the coach readouts now split at its go-live (05:58:55Z), noting that notes-tip completions are no longer counted and that all flight-3 web traffic is on it.

## [0.54.3] — 2026-10-16

### Fixed
- **The v1.99.2 Play release is marked again.** It is dated 2026-10-17 (committed 22:49 ET 10-16), the Apps Play-install caveat now waits on v1.99.2 clearing Play review, and the v1.99.3 Play entry stays undated for the coach-tip change only.

## [0.54.2] — 2026-10-16

### Fixed
- **Counts-only notes name every refused family.** The country-column note, the ads report line and the related comments now also list ask-order A/B and paid-funnel rows.

## [0.54.1] — 2026-10-16

### Fixed
- **Paid-funnel rows are counts only.** Trial start, checkout start and purchase rows are no longer split by hour, place or device in any chart, and the live-update ping ignores them.

## [0.54.0] — 2026-10-16

### Added
- **Money funnel on the Features page.** A new Money funnel feature charts trials started, checkouts opened and purchases made, on the web and on Google Play, and it joins the Overview Feature health card.
- **In-app install help is counted.** The Install prompt feature gains an In-app install help step for the help shown inside another app's browser.
- **The sign-in eligibility card gives reasons.** Earned finishes are split by why they earned, and finishes below the floor, "not now" and stopped are counted next to the rate, outside it.
- **Upsell by reason on the Pop-ups page.** Two new charts show the upsell's dismissals and its sign-ins by reason, and the chart editor can now pick the signed-in, installed, returned and still-playing stages.

### Fixed
- **Manual check visits stay off the map and the flight paths.** Rows from the app's manual production checks are now always left out of the geo charts and maps and of the flight paths seen, whatever the known-traffic setting.

## [0.53.0] — 2026-10-16

### Added
- **Flight 3 cards on the Campaigns page.** A rule-readouts card shows each arm's nine rules, numbers, thresholds and verdicts from its newest morning read; a daily-counts card lists each arm's completed games, sign-in asks and new accounts by ET day with a sparkline; and the Cost card gains average CPC, cost per completed game and a note that cost per auth success is approximate from v1.99.2.

## [0.52.0] — 2026-10-16

### Added
- **The v1.99.1 web release is marked.** The Overview timeline shows the release flight 3 runs on (live 2026-10-16 21:07Z), and the release panel keeps reading the newest release.
- **Tour and Upsell carry a comparison caption.** Tour says its start count no longer includes tours opened from the coach strip (from v1.99.1), and Upsell says it is not comparable to flight 2 because the guest trial changed in v1.99.1.

### Fixed
- **Manual checks stay out of pop-up, completion and site counts.** Rows from the app's manual production checks no longer count in the pop-ups readers, game completions or the site list, whatever the known-traffic setting.

## [0.51.0] — 2026-10-16

### Added
- **Coach tip meaning change is marked.** v1.99.3 makes × close one tip and lets a written note end the notes tip; coach readouts flag the switch once its date is set.

## [0.50.0] — 2026-10-16

### Added
- **Flight 3 report gaps closed.** The flight 3 morning read now flags uneven ad impressions, labels the report's arrivals apart from the donut's d0 devices, prints tagged coach counts and new accounts per arm (with the v1.99.2 measurement caveat), shows both arms' cost-per-arrival baselines, and treats serving as noon to midnight ET.

## [0.49.0] — 2026-10-16

### Added
- **Flight 3 Search Ads-side block and day 3 readout.** The Search morning read prints Google's impressions, clicks, average CPC and impression-share figures per day and per keyword, then from flight day 3 a bid-limited, budget-limited or fine line with a raise-or-hold proposal for Mike, and both flight 3 arms' spend line shows average CPC beside the earlier flights' baselines.

## [0.48.1] — 2026-10-16

### Changed
- **The v1.99.2 web release is marked.** Tagged new-account readouts flag the day the sign-in first-touch fallback started; the Play marker now waits for v1.99.3.

### Fixed
- **Manual checks stay out of feature cards.** Rows from the app's manual production checks no longer count on the Features page, even with known traffic shown.

## [0.48.0] — 2026-10-16

### Added
- **Flight 3 rule readouts.** Every flight 3 morning read prints nine numbered rules (the four kill rules plus the tracking check, cost per complete row, first-move row ratio, traffic held and the D+7 verdict), each with its number, threshold and PASS, PROPOSE PAUSE, NOT YET or NO DATA. A pause proposal pushes once per day per arm and the cap decision push names the flight 3 verdict. Flight 2 and retest reads are unchanged.
- **Manual production checks leave the standing counts.** Rows the app's own manual checks write (`manual_check` campaign or paths) are now part of the known-traffic exclusions, so the campaign reads, the morning read and the hide-known-traffic charts leave them out.

## [0.47.1] — 2026-10-16

### Changed
- **Test runs yield CPU.** The test suite runs at below-normal priority so other tools on the machine stay responsive.

## [0.47.0] — 2026-10-16

### Added
- **Flight 3 Search and Apps are live in the stats site for 2026-10-17 to 2026-10-23.** Each arm registers, syncs, charts and reads from its two dates alone, with its return reads derived from them and a Play-install caveat on the Apps report.

## [0.46.0] — 2026-10-16

### Added
- **Ask-order A/B card.** The Features page counts which ask order, sign in first or install first, gets more people to respond, as plain row ratios per group (organic vs tagged), with progress to 150 asks per group and one 1.5x rule on a single primary (responded per assigned once the once-per-device row is seen, else combined response rows), where sign-ins decide if sign-ins and installs disagree, counts only.
- **Measurement-change marker.** Once the day the game's sign-in first-touch fallback starts is entered (and, separately, the day of its Play release, which reaches the Apps arm), the Overall timeline marks it, the tagged new-account cards say the rise is partly measurement, and the ads reports print a marker on and after that day; nothing shows until it is set.

### Changed
- **Ask-order rows are counts only.** The ask-order twin rows are kept out of every hour, place and device split and out of all other totals.

## [0.45.0] — 2026-10-16

### Added
- **Ads report: pre-flight gate line.** The morning report now prints whether real organic coach and sign-in rows have appeared since the v1.99.1 web release (MET or NOT YET), the check flight 3's Search arm waits on.

## [0.44.0] — 2026-10-16

### Added
- **Ads report: hero and features split.** Flight 3's Apps arm runs two display ads, and the ads report now prints each ad's arrivals, completes, sign-in asks, new accounts and cost per arrival (counts only, "—" under 5 arrivals), while every rule still judges the arm's combined total.

## [0.43.0] — 2026-10-16

### Added
- **Flight 3 Apps: No ads (hero) vs Features.** A Campaigns donut splits the Apps arm's arrivals by ad with each slice's count and share, counts only, and reads "Flight 3 isn't live yet" until the arm is activated.

## [0.42.0] — 2026-10-16

### Added
- **Coach tips card.** The bottom of the Features page counts each coach-strip tip (place, wheel, notes, hint, clash) shown, dismissed and closed while showing, with dismissed and closed per shown, for the latest complete day and the range, plus a separate total for "Show me around" taps.
- **Page links.** `?page=<page id>` opens that page (for example `?page=bsk-features`), the address bar follows the page you are on, and the link survives sign-in.

## [0.41.1] — 2026-10-15

### Fixed
- **Feature health no longer cries wolf on bursty features.** "Went silent" now also needs rows on at least 6 of the 7 days before the outage, so a normal gap between bursts stays OK while a real outage keeps flagging for up to a week.
- **Tour card shows one skip count.** The duplicate "Exited at a step" row, which counted the same skips as "Skipped", is gone.

## [0.41.0] — 2026-10-15

### Added
- **Feature health.** An Overview card and a Features page show each feature's daily counts, plain count-per-count ratios and an OK / New / Went silent status, so a feature that quietly stops firing stands out.

## [0.40.0] — 2026-10-15

### Added
- **Web vs app activity on the Overview.** One line chart of page views per ET day, for the website and for the app, so you can see how much activity each gets; every feature card keeps counting web and app together as one number.

## [0.39.0] — 2026-10-15

### Added
- **Ads report prints the day 1-2 tracking-check counts.** The daily "Tagged so far" line and the tagged-funnel block of threshold and post-flight reads now show tagged complete rows, sign-in ask rows (placement, committed-repeat, committed-challenge) and `/coach/shown/place` rows per arm, as ET-day totals with a real 0 when there are none, so the flight 3 check can be read from the report alone.

## [0.38.2] — 2026-10-15

### Changed
- **Flight 3 revised.** The staged Search arm is now a buyer-intent test (the "no ads" keywords, $0.99 max, all devices), so it no longer flags spend on mobile or tablet; the Apps arm carries a price line at $0.35 max. Search is expected to be slow (about 15-25 clicks a week), so one week will likely read inconclusive.
- **Cost per arrival has a benchmark.** The tagged-funnel line in the ads threshold and post-flight reads now shows Mike's benchmark of about $0.32 an arrival beside the cost per arrival (blank until there are 5 arrivals).

### Added
- **Day 1-2 tracking check for flight 3.** The runbook has a read-and-judge check (Search: 10 or more complete rows but no sign-in asks; Apps: 30 or more arrivals but no coach tips shown) that only proposes a pause; it stands in for kill rule 3, which can no longer be computed after v1.99.0.

## [0.38.1] — 2026-10-15

### Fixed
- **Coach tips shown are counts only.** The shown rows are once per tip per device, so they are no longer split by hour, place or device, like returns; the tour-opened taps stay splittable.

## [0.38.0] — 2026-10-15

### Added
- **Ad flight 3 staged.** Best Sudoku's two flight 3 arms (Apps and Search) have their tags, $10/day budget, $70 cap and read settings ready, and the daily ads routine lists them as staged rows it never reads; only the campaign ids and dates are left to fill in. Flight 2's rows are marked past.

## [0.37.0] — 2026-10-15

### Added
- **Coach-strip beacons counted.** Best Sudoku's coach tips (shown, dismissed, closed, and "Show me around" taps) are counted as events, kept out of page views, and listed under a Coach strip path family; dismiss and close rows are counts only, never split by hour, place or device.

## [0.36.0] — 2026-10-14

### Added
- **View-only access.** People on a viewer list can sign in and see every page and chart; every edit control is greyed out for them, and the server refuses any change they send.

## [0.35.3] — 2026-10-14

### Added
- **Reset to default in the chart editor.** A built-in chart can be put back to its factory settings in one click, keeping its place on the grid; nothing changes until Save.

### Fixed
- **Completions by mode × difficulty shows difficulty again.** The Overview card had been saved as a pie with no breakdown, so it drew Normal and Daily only; it is restored, and a pie or doughnut's legend now names what each slice is, so a chart that lost its breakdown says so.
- **A breakdown cannot repeat the Group by dimension**, and a completions chart no longer offers the world map, which would have switched it to geo data.

## [0.35.2] — 2026-10-13

### Changed
- **Dev tooling.** The repo no longer installs the agent-companion plugin at project scope; the user-scope install is the only copy.

## [0.35.1] — 2026-10-13

### Security
- **Old commits scrubbed.** The git history no longer holds the owner’s email addresses or the Cloudflare account and Access ids; replace any clone made before the history rewrite (2026-10-13) with a fresh one.

## [0.35.0] — 2026-10-12

### Added
- **Tolerant parsing for the provisional P1 beacon names.** Old and new `/popup-outcome` and `/signin-eligible` shapes both count, reasons show in breakdowns (old rows as legacy), A/B twin rows stay out of totals, and the new funnel, in-app and eligible-kind rows are counted as plain rows.
- **Kill rule 3 reads NOT COMPUTABLE without a first-session ask beacon.** The committed-repeat and committed-challenge asks join the ask set, and the tutorial-ask mode no longer produces a false trip.

## [0.34.1] — 2026-10-11

### Added
- **Flight 2 return reads in the cloud routine.** Both flight 2 arms (Search and Apps) now get a day 2-to-7 returns report on 2026-10-17 and a day 8-to-14 returns report on 2026-10-25, one report per arm, in the same SHADOW or LIVE mode as flight 1.

## [0.34.0] — 2026-10-11

### Security
- **No env data in the public repo.** The Cloudflare account id now comes from Cloudflare and GitHub secrets (and Bitwarden for the local scripts) instead of the code and workflows, and the owner's email address is gone from the docs.
- **Every push is scanned for secrets.** A pinned gitleaks check fails any push or pull request that adds a token, key, personal email address, public IP address or account id.

### Changed
- **Local stats need the account id in `.dev.vars`.** `wrangler pages dev` and `npm run limits:check` read `CF_ACCOUNT_ID` next to `CF_ANALYTICS_TOKEN`; without it `/api/stats` says it is not configured.

## [0.33.1] — 2026-10-11

### Fixed
- **The cloud routine sends one bus message per report.** Each arm's and each stage's report goes out on its own, cut into numbered parts by the shell when over 15000 characters, so nothing is truncated or abridged. The bus body is the exact report; the written analysis stays in the routine's own output.

## [0.33.0] — 2026-10-06

### Added
- **The ads reads can sign in to Google Ads with a read-only service account.** In the cloud the Google Ads key can now be a service account added as a Read only user, which does not expire, instead of a refresh token.
- **The cloud routine's keys can be minted straight into Bitwarden.** Three no-argument scripts create the read-only Firestore account, the Google Ads service account and a D1-only Cloudflare token, store each in Bitwarden and print only names.
- **One command puts the cloud environment on the clipboard.** `npm run ads:cloud-env` copies the cloud routine's variables for pasting, prints only their names, keeps them out of clipboard history and clears them after a minute.
- **A runbook for one daily cloud routine.** It runs the daily summary for the live campaigns and the post-flight reads on their stage dates, in shadow mode until switched live.

### Changed
- **The read reports print plain ASCII.** The report, the push text and the JSON block no longer carry em dashes, arrows or other typography, so they can be relayed exactly as printed.

## [0.32.1] — 2026-10-06

### Fixed
- **A chart with a breakdown keeps it when its type changes.** "Completions by mode × difficulty" switched to a pie used to lose the difficulty and draw a single "Normal" slice; pie, doughnut, bar, horizontal bar and table now draw one slice, bar or row per mode · difficulty pair, and area stacks one area per difficulty.
- **A breakdown is never dropped silently.** The editor says so when Save would remove one (a date axis, or a data source that cannot break down), and the pop-up data source no longer offers a breakdown it ignored, so its bars and slices stop reading "shown · (none)".
- **Clicking a bar or slice of a mode · difficulty pair drills on its first value.** Pair colours also stay distinct however many pairs a chart has.

## [0.32.0] — 2026-10-06

### Added
- **Day selector on Today at a glance.** Step back through past days with the arrows or a date pick; the card reads that Eastern day whole, compares it with the day before and the seven days before that, and shows no "Updated" countdown for a day that is over.

## [0.31.0] — 2026-10-06

### Added
- **The ads reads can run from plain environment variables, with a preflight check.** Without Bitwarden, the Google Ads, Firestore and Cloudflare credentials now come from named env vars, and `npm run ads:cloud-check` reports which are present and whether each service answers a read-only probe, without printing any value.

## [0.30.3] — 2026-10-05

### Fixed
- **Registering more ad campaigns no longer breaks a chart.** The widest chart would have been refused at the eleventh campaign; it now fits about 19 to 48 even with the heaviest filters, and far more for charts built in the editor, with the same results.

## [0.30.2] — 2026-10-05

### Fixed
- **A path containing a NUL byte is now left out of every hour, place and device split, and out of the default view.** The SQL guard missed such a row where the JavaScript check refused it, so a hand-made `/return`, tour-skip or page path with a NUL in it could be counted, and the default view (event beacons off) still counted it and could mark the chart safe for live refresh; the two now agree, and a path drill by page family that counts event rows is never marked safe for live refresh.

## [0.30.1] — 2026-10-05

### Fixed
- **A chart's Reload refreshes its caption values.** Metric values in a caption used to keep their old numbers until the page reloaded; Reload now refetches them with the chart, and so does a metric card's own ↻ and Retry.
- **A metric value removed from a label or caption stops loading in the background.** It no longer keeps being requested for as long as the card is open.

## [0.30.0] — 2026-10-05

### Added
- **Open dashboards refresh themselves after new traffic.** A visible, recently used tab gets an empty "something changed" ping at the next 15-minute boundary and refetches its cards about two minutes later (at most hourly per chart), and with no connection the dashboard works as before.
- **Counts only is kept.** Refused rows (returns, game completions, tutorial completions, tour skip and exit, game starts) never trigger a ping, the ping carries nothing, and any card that can count one ignores it.
- **A new `gss-live` Worker deploys with the site.** It is not public, deploys before the dashboard, and needs the beacon update to start sending pings.

### Fixed
- **A path with a NUL byte now counts as refused**, matching how the database compares it, so a hand-made address cannot slip past the guard.

## [0.29.0] — 2026-10-05

### Added
- **Metric values in card labels.** A card's title, headings, item labels, captions and hints can now show a live catalog value, picked from the label's Insert value menu (Metrics) the same way as in a chart caption, and the card editor's preview shows it. The card's Reload and Retry refresh those values too.

## [0.28.0] — 2026-10-05

### Added
- **Carry-over completions on the Retention page.** A new card shows games completed each day with no campaign tag (mostly players coming back on their own, a weak signal), beside the site-wide total, and is also in the card picker.

## [0.27.4] — 2026-10-04

### Fixed
- **Registering a campaign no longer eats into the database's 100-parameter query limit.** The campaign, own-host and segment-cut lists are inlined as checked literals, so the busiest chart binds 81 of 100 instead of 99 and a new campaign no longer moves it, and the game-completions read now refuses more than 50 sites with a clear error.

## [0.27.3] — 2026-10-04

### Fixed
- **The Page views tile has its day-over-day arrows back.** It now leaves refused counts-only rows out of its own count, so it compares against the same time yesterday and the 7-day average again instead of showing whole-day totals.

## [0.27.2] — 2026-10-04

### Fixed
- **The stats API's range notice names the range you asked for** when the data source refuses a request whose range was already shortened.

## [0.27.1] — 2026-10-04

### Fixed
- **Escape in the chart editor after turning a chart into a card.** If the Filters popover was open at the time, the first Escape no longer vanishes into it; it cancels the editor.

## [0.27.0] — 2026-10-04

### Added
- **A Filters row in the chart editor.** It says whether the chart uses the page's filters or overrides
  them (and how), with Edit and Clear; a card shows the summary and Clear only, and a pop-up rate tile has Edit too.
  Escape in its popover closes only the popover (a second Escape cancels the editor), and focus stays in the panel after Clear.

### Changed
- **Add chart no longer lists Overview and Campaign cards as data sources.** They are presets of the
  metric card now, with a hint saying so, and a preset saves the same widget (and notes) the old picker did; existing widgets of both still open as cards.
- **Switching a card to a regular chart starts from a source you can pick.** An Overview or Campaigns card goes back to the default source instead of saving a chart with nothing to draw.

### Removed
- **The editor's View picker.** No data source left in the Add chart list needed it.

## [0.26.0] — 2026-10-03

### Changed
- **Restore default charts works on every template page.** A page made from a template now restores that template’s own charts instead of the generic set.
- **The Retention filter bar is trimmed.** It shows only the date range, with a short note when a site or exclusion filter is set.

## [0.25.3] — 2026-10-03

### Fixed
- **Tour skips and tour exits are counts only.** Hour, place and device charts (and the map) now leave out tour-skip rows, and a tour exit with no stage, as they already did for game starts and staged tour exits, while skips still count per day, per web or app site and in the morning read.

## [0.25.2] — 2026-10-03

### Fixed
- **The retention verdict says how long it is maturing** — it now reads "maturing (5 days left)" (or "1 day left") instead of just "maturing", counted in whole US-Eastern days from the end of the flight, on saved pages too.

## [0.25.1] — 2026-10-03

### Changed
- **The editor says where a pop-up rate went** — under Chart type, a new chart now shows a one-line hint to make it a metric card and pick the "Pop-up rates" preset.

### Removed
- **The old single-rate query is gone from the pop-up data source** — a rate tile has been a metric card since 0.23.0, so nothing asked for it; a dashboard tab left open from an older version shows a "reload the page" message on that tile instead of an error.

## [0.25.0] — 2026-10-03

### Added
- **Captions and notes can show catalog numbers.** Insert value has a Metrics group (for example Page
  views over the page range); every widget on a page shares one request, a value that is loading,
  failed or withheld shows "—", and the counts-only rule is unchanged.
- **Note widgets take live values.** A note's text can use release, go-live, Play-submission and
  catalog tokens; a chart value shows "—" in a note.

### Changed
- **One Insert value control everywhere.** A card label's "+ Insert variable…" is now the same menu as
  the caption's, with the card's own fields and the dates, and its dates fill in.
- **Inserting is an explicit choice.** Pick a value, then press Insert; moving through the menu with
  the arrow keys no longer drops a token per option, for Insert value and Insert from library.
- **Insert keeps your place.** After Insert, the cursor returns to the text box right after what was
  added, so typing and Escape carry on as before; a card label that has no room for the value says
  "Label is full" instead of cutting it off.

### Fixed
- **Values in captions and notes roll over at midnight.** A page left open past midnight Eastern
  fetches the new day's values instead of keeping yesterday's.

## [0.24.0] — 2026-10-03

### Changed
- **Stat tiles and bar tables are shared pieces** — the Stat and Table charts and the metric card's tile and bar now draw through the same components, with the same numbers, labels and empty states as before.
- **"Rate" is no longer a chart type in the editor** — a new rate is a metric card; a saved rate tile still opens and edits as before.

## [0.23.1] — 2026-10-03

### Fixed
- **Hide the pop-up note on a rate tile** — the chart editor now has a Show/Hide row for the install-fix note on the installed-rate tile, so it can be hidden as well as brought back.

## [0.23.0] — 2026-10-03

### Changed
- **Pop-up rate tiles are metric cards** — a single pop-up rate tile now renders from the shared card engine (the percentage with its n/d, "too few to report", and the registry's notes under it); existing dashboards need no change, and a hidden install-fix note stays hidden. Before tracking went live the tile now reads "not yet tracking" instead of "—".
- **Percent columns align right** — a percent column in a card table lines up with the other number columns.

## [0.22.0] — 2026-10-03

### Added
- **Captions can show live values.** "Insert value" in the chart editor adds the chart's total, top
  item and its share, the days it covers, or a release, web go-live or Play submission date, filled
  in from what the chart already shows; a value that isn't there shows "—", and a value that won't
  fit says "Caption is full".

## [0.21.0] — 2026-10-03

### Changed
- **Ads readings log is a metric card** — the readings log now renders from the shared card engine, so it can be edited, repeated and fitted like any card; existing dashboards need no change.
- **Rules and Proposal are coloured, and Sign-ups has a tooltip, on any card** — a table cell can take a colour from its reading and a column header can carry a tooltip; the readings log uses both.
- **A card taller than its slot now scrolls** — a card body that does not fit its slot scrolls vertically instead of being cut off.

## [0.20.0] — 2026-10-03

### Added
- **Play installs tile on the Best Sudoku Retention page.** It shows Google Play's device installs,
  uninstalls and active device installs for the date range, with a "data through" date (Play
  reports lag 3-7 days), and says "no Play figures stored yet" until the first sync; the figures
  are whole-app daily totals, include our own household devices, and carry no retention (Play
  publishes none). It is a card preset, and a new Retention page includes it; pages already
  created from the template can add it from the picker. A real read error shows on the tiles as
  an error rather than "no Play figures stored yet", and a count Play re-posts blank keeps the
  last stored number. Needs a one-time database step (see README, "Play installs").

## [0.19.0] — 2026-10-03

### Added
- **Each chart has its own caption.** Type any text under a chart (bold and links work); "Insert
  from library" copies a ready-made note into it, and a `{=…}` spot shows "—" for now until
  value tokens arrive.
- **A "Data caveats" list in the chart editor.** It lists every caveat the chart shows about its
  data, each with a Show/Hide button, so one chart can drop a note another keeps.
- **A chart shows the caveats for its data source on its own.** Nobody has to add them, and one
  added later reaches every chart on that source. Existing charts and the built-in default
  charts look the same after the upgrade: the caveats they did not show start hidden and can be
  switched on in the editor.
- **Caveats about cut or withheld data can't be hidden.** The range limit, the split guard, the
  whole-day counting note, the country-columns note (only on charts that split by country, and
  never on a plain chart) and the retention disjoint-populations note always show.
- **A card's own captions have Show/Hide buttons.** The card builder lists the captions that come
  with a card and hides any of them on that card alone; a note this version doesn't know gets a
  Remove button.

### Changed
- **Notes saved on a chart turn into its caption on the next edit.** Fixed library text becomes
  editable caption text; notes that follow the data (dated, computed or tied to a value) stay
  system caveats, and a chart looks the same before and after.
- **New charts no longer start with notes filled in.** The library's fixed text is yours to add
  with "Insert from library", and the data caveats for the source show by themselves.
- **A tab still open on the old version is told to reload instead of saving over captions.**

### Fixed
- **Duplicating a chart gives the copy its own settings.** Changing the copy's captions, notes
  or card no longer touches the original.

## [0.18.0] — 2026-10-03

### Added
- **A Best Sudoku Retention page template.** "+ New > Page > Start from" now offers it, with the
  retention verdict, return visits and engagement per arrival; it is on no layout until
  someone creates it, so nothing saved changes.

## [0.17.0] — 2026-10-03

### Added
- **A retention-verdict card preset.** It shows each campaign arm and the organic baseline with its
  GO, HOLD, NO-GO, provisional, maturing or too-few verdict, the days 2-7 return rate with 90%
  lower and upper bounds, and first tagged loads; it is in the picker only and counts rows, never
  by hour, place or device. The verdict's bar stays at a fixed 7.5% until organic data is sound
  (1,000 matured arrivals over at least 21 days, with some returns), and says which bar it used.
- **A campaign-engagement card preset.** It shows completed games per arrival for each campaign with
  its two counts, and a note that repeat players push it above the share of arrivals who played.
- **Retention caveats on every return-rate figure and the verdict.** One says organic and campaign
  arrivals are different devices and the bar compares them without netting either out (this note
  cannot be hidden); the other says the rates are a lower bound on people.

## [0.16.1] — 2026-10-03

### Fixed
- **An overwritten layout can now be restored.** Before a save changes the stored layout, the
  server keeps a copy of the previous one plus a daily copy for 30 days, and refuses the save if
  it can't keep that copy.

## [0.16.0] — 2026-10-03

### Added
- **Flight 2's two arms are registered.** The display arm on Sudoku-app placements and the desktop
  search arm now appear on the dashboard and can be read on their own with `--campaign`, each with
  a $10/day budget and a $70 cap, running Oct 4 to Oct 10.

### Changed
- **The notes under each chart are now put together in one place, in one fixed order.** Nothing
  changes in the app.

## [0.15.5] — 2026-10-03

### Fixed
- **A saved card that uses a newer note no longer turns into "can't be shown".** A caption, label
  or empty-message note this version doesn't know yet is kept as saved and shows nothing (a dash
  where a value would be), so an older tab can't erase it on its next save.
- **The card builder stops at 32 badge colours.** Adding more is turned off with a short note, and
  the builder refuses any card a reload would reject, so a card it saves always loads again.

## [0.15.4] — 2026-10-03

### Fixed
- **A layout that fails to load can no longer be overwritten.** If the saved layout can't be read
  (no connection, a server error, or an answer that isn't a layout), the dashboard shows the
  default layout with a "Try again" banner, and nothing changed on it is saved.

## [0.15.3] — 2026-10-03

### Fixed
- **KPI tiles for counts-only rows show whole days.** A tile that can count return, game-start,
  completion, tutorial or tour-exit rows (Best Sudoku page views included) now shows yesterday's
  full-day total and the 7-day daily average instead of a same-time percent change, which could
  expose an hour-of-day split of those rows. Tiles that never count them keep their arrows.
- **The counts-only caption also shows on other sites.** A geo chart narrowed to a site other than
  Best Sudoku now carries the counts-only whole-days caption too.

## [0.15.2] — 2026-10-03

### Fixed
- **The default "Pageviews over time" and "Visits over time" charts no longer carry the counts-only
  caption.** They now count by Eastern-time day, so their totals include every row again, and
  clicking a day still opens a page for that Eastern day, which the footer and date pickers name as that one day; a saved layout moves its untouched copies
  once, wherever you placed them, and a chart you retitled or changed in any way is left as it is.

## [0.15.1] — 2026-10-03

### Fixed
- **Return and completion rows are counted over whole ET days when a date range isn't.** A range
  that does not start and end on ET midnights now moves each end to the nearest ET midnight
  (Mike's chosen rule) for return, game-start, completion, tutorial and tour-exit rows only, so
  short back-to-back ranges can no longer read those rows hour by hour; charts that can count
  such rows, completions and metric cards say so in a caption, and today's totals stay live.

## [0.15.0] — 2026-10-03

### Added
- **The page refetches its data when you come back to the tab.** Switching back to a tab that has
  been idle for a minute or more reloads its charts, cards and ads readings once, without a
  loading flash and without ever polling; the card's "Updated" time moves to the new load, and a
  refetch that fails keeps the numbers already on screen.

## [0.14.4] — 2026-10-03

### Added
- **Best Sudoku v1.98.0 is on the release timeline.** The organic baseline is tracked from v1.98.0 (Oct 3) and earlier ranges read "not yet tracking", ad click ids are documented as not organic, and the tour-exit tiles note that starting a real game during the first-run tour now ends it as a skip.

### Fixed
- **Best Sudoku v1.97.0 game starts no longer count as page views, and the first-session funnel
  shows the new first-run counters.** Counted game starts are now an event beacon like the tour
  exit and tutorial completion already are. The morning read and its report page list the tour
  skips by stage (the same rows as tour skip, split by where), game starts by difficulty and
  tutorial completions (first run vs replay) as plain counts, "not yet tracked" until the
  first v1.97.0 row.

## [0.14.3] — 2026-10-03

### Changed
- **The dashboard's own tests no longer reach for the network and no longer time out when run
  side by side.** Nothing changes in the app.

## [0.14.2] — 2026-10-03

### Changed
- **The icon library is updated to its latest release.** Every icon the dashboard uses looks the
  same as before; nothing else changes.

## [0.14.1] — 2026-10-03

### Changed
- **The layout-restore steps in the README now work in Windows PowerShell.** Each command is its
  own block, the downloads keep the file as plain UTF-8, the file check is a PowerShell one-liner,
  and a note warns that putting a backup back discards every layout edit made since it was taken.

## [0.14.0] — 2026-10-03

### Added
- **Count and money items can be drawn as a sparkline.** The card editor now offers "Sparkline"
  for a count or an amount over a date range or a campaign's window, and the card shows the
  number with a small per-day line beside it; a day not measured is a gap in the line, never a zero.
  A saved sparkline that cannot be drawn (for example over "today so far") shows as a plain number
  instead of hiding its card.

### Fixed
- **"Save failed" clears when the layout is back on what the server holds.** Reverting an edit
  that failed to save no longer leaves the failed label standing.
- **A layout edit is sent when you leave the page.** An edit still waiting out the save delay is
  sent as the page closes (a request the browser lets finish) instead of being dropped.

## [0.13.2] — 2026-10-03

### Fixed
- **The metric-card editor handles its edge cases.** A row stored as a sparkline can be switched
  back to after trying another display; percent decimals offer 0 to 4, matching what is accepted;
  turning off the day count on a date range removes the setting; a campaigns repeat has an
  "organic" row control and says when it clashes with "Flighting today only"; a repeat kind
  remembered by the editor no longer brings back an "empty" message you switched off elsewhere;
  badge colours flag a duplicate or empty text instead of silently merging it; and "Use a preset
  instead" asks before throwing away your edits.

## [0.13.1] — 2026-10-03

### Fixed
- **A date range wider than Cloudflare allows no longer breaks charts with a raw error.** The
  range is cut to the most recent 93 days (and no further back than 184 days) before querying,
  and the chart shows a small note saying which days it is showing and why; its date axis covers
  only those days, never a flat stretch of zeros for days that were not queried.

## [0.13.0] — 2026-10-03

### Added
- **The metric-card editor shows and edits every template setting.** Badge colours, the card's
  Google Ads refresh button, a note label's variables, the message shown when a repeat has nothing
  to show, before/after window and country picks, table column and row-label headings, "leave out
  a measured 0" and the column frame now have controls, and a preset card opens with its settings
  visible (read-only) until you choose Customize.
- **Pages belong to groups.** Every page is filed under a group — "All sites", "Best Sudoku", or
  "Mine" for your own pages unless their name starts with a group's name — and the Best Sudoku
  pages drop their "Best Sudoku · " prefix (Overview, Campaigns, Pop-ups, Traffic). Drill pages
  made before this can't be traced to the page they came from, so they stay ordinary pages under
  Mine.
- **Every page has an icon.** It comes from what the page's charts show (traffic, map, pop-ups,
  campaigns, completions, ads, overview) unless someone picks one; a drill page shows the icon of
  its top-level page with a small drill mark, and Traffic gets its own traffic-line icon.
- **A breadcrumb in the header switches pages.** Group / page / drill page / …, the whole path,
  each opening a list: every group (and ★ Overview), the pages in the group with their drill pages
  nested under them (and a new page there), or a drill page's siblings, its own drill pages and the
  way back. Picking a group opens the page you last viewed in it. Each group has a lettered,
  coloured badge. When the path is too long its middle folds into "…"; on a phone it always does,
  and the lists open from the bottom of the screen.
- **Every page is in a drawer behind ☰.** It opens over the charts on any screen: ★ Overview,
  then each group (collapsible) with its pages indented under it and each level of drill pages one
  step further in (foldable), a ⋯ menu on every page and every group, × on drill pages, and
  "+ New". The ☰ button shows the current group's badge.
- **Every page has a menu.** Rename, duplicate, change icon, move to another group (or a new one
  named right there), restore default charts, delete. Drill pages have the same menu; moving one
  makes it a page of its own. ★ Overview can't be moved or deleted.
- **Create pages and groups from the drawer.** "+ New" asks what to make and walks through a few
  steps: a page's name, group and starting charts (blank, a copy, or a built-in page's defaults)
  and icon; a group's name and which pages to move into it. A group can stay empty.
- **Rename anything where it is.** Page and group names turn into a text field in the drawer or
  the breadcrumb (from a menu, or by double-clicking a breadcrumb segment) — no pop-up prompts —
  and the new name shows everywhere at once, the browser tab's title included.
- **Groups can be renamed and deleted.** Renaming onto another group's name is refused rather than
  merged; deleting a group says how many pages it holds and moves them to the group you pick
  (Mine by default). ★ Overview never moves.
- **Pick a page's icon.** Search about forty icons in five groups, or choose Auto, which shows
  what the page would get on its own.
- **Press / to search every page.** Page names match first, then charts' titles, each result with
  its icon and group; arrow keys move, Enter opens, Esc closes.
- **Drill pages nest under the page they came from.** A drill opens its page straight away, in the
  same group, named by what it adds (for example "California" under "mobile"); a drill from a
  drill page nests under that drill page, up to eight levels deep. Deleting a page deletes every
  drill page under it, asked once; when the page you're on goes, you land on its parent, else the
  page before it in its group, else the group's first page, else ★ Overview.
- **Cards can fit their height to their content.** Tick "Fit height to content" in a card's
  editor and the panel grows or shrinks to what it shows, with no clipping or scrollbar; it is
  off by default, so every existing layout looks exactly as it did.
- **Return visits show an "Organic (web)" baseline row.** After the campaigns, the return-visits
  panel adds untagged web visitors' return buckets, so each campaign can be read against people
  who came on their own; the row stays hidden until the web site starts sending them.
- **Tutorial completions and tour exits (Best Sudoku v1.97.0).** The Overview "today" card now
  splits tutorial completions into first run and replay, and counts tour exits by step (preamble,
  hub, section), counted from 13:03 ET on 2026-10-03. The new rows never count as page views or
  real game completions. Note: from v1.97.0 the first-run tutorial win offers "Play a real game",
  which starts a counted Easy game, so first-run game completions may rise from 13:03 ET on 10-03.
- **v1.97.0 release marker and a go-live marker for the new beacons on the charts.**
- **Search campaigns read alongside Display ones.** A campaign can now be registered as a
  Search arm: its placement rules and lines read "n/a (search campaign)" instead of tripping on
  missing placements, while spend, clicks and every other rule read as before, and each of two
  arms running at once is read on its own `--campaign` (given twice, it is refused). A search
  arm's $100 decision is worded for search and compared against its sibling arm (if any), its
  morning read flags the closed day's spend on mobile, tablet or TV (the arm is desktop-only),
  and the readings widget counts rules on watch and draws them in the amber tone, apart from
  all-clear.
- **The retest read shows whether the first-50 offer is actually visible.** The Accounts line
  now reports the first-50 counter and the offer signed-out visitors really see side by side,
  flags when they disagree, and $50-and-later and post-flight reads note that the promo arm was
  absent until 16:11:29 ET on 09-28. Report text only: no kill rule, threshold or push changes.
- **New event-beacon family: deferred completions from EU visitors (best-sudoku card 125).**
  `/game/complete-deferred/<mode>/<difficulty>` — a game that finished while the EU consent
  modal was still unanswered, sent later at consent time — is excluded from page views and
  route counts everywhere the live completion family is, and is never counted as a live
  completion or a campaign funnel step (it is a sibling of `/game/complete/`, not a sub-path of
  it). (The dashboard tile that briefly showed it was removed again; see Removed.)
- **First-session funnel in the retest morning read and its report page.** Tagged arrivals,
  game views, tutorial tour start/complete/skip, first move and game completions, abandoned
  games by % filled, sign-in asks shown and the signed-in welcome card, each with its site-wide
  count alongside; steps the app does not send yet read "not yet tracked" rather than 0%.
  Informational only, never a kill rule.
- **The tutorial sign-in ask counts as a sign-in ask.** `/signin-prompt/tutorial` joins the
  campaign ask count and the site-wide shown count, and the new tour, first-move, abandon and
  welcome-card beacons are treated as events, never page views.
- **The retest morning read now publishes a rendered report page every run.** A build step turns
  the read's saved output and the daily narrative into one self-contained page (narrative, spend
  against the thresholds, release health, funnel, diagnostics, Play bulk reports, and the
  verbatim report and JSON), published to one fixed link; any sub-read that is missing or failed
  shows as a short "not read on this run" line instead of breaking the page. The routine's chat
  output shrinks to the narrative, the page link and a few status lines.
- **The retest ads routine's morning read now includes Play Console bulk reports (R4), read-only
  and informational only.** Installs by day, acquisition by source, and store listing
  visitors/acquisitions by country (all covering the campaign's own flight window), plus the
  $50/$75 cumulative-spend Play-install checkpoints as informational lines (never a kill rule).
  Reads Google Play's "bulk reports" CSVs directly from the developer account's private Cloud
  Storage bucket via the GCS JSON API (the only programmatic path, since Play has no REST API for
  install/acquisition statistics): no scraping, no browser, GET only. The bucket name
  (`pubsite_prod_6577064245925542510`) was settled by a live authenticated probe, not by memory
  or an old script's guess, which turned out to be wrong (404). The existing
  `play-publisher@best-sudoku-prod.iam.gserviceaccount.com` credential already has the needed
  permission: no new secret plumbing. Day-1/day-7 retention is explicitly reported as NOT
  available from bulk reports (confirmed by listing the bucket: only two report families exist,
  installs and store_performance). Every figure names the date it covers (bulk reports lag a day
  or more) and states that Play device/install counts include the developer's own household
  devices. Wired via a new optional `ReadDeps.playReports` source (`--play-sa <path>`, mirroring
  `--firebase-sa`), so every existing fixture and test keeps compiling untouched.
- **The retest ads routine's morning read regains full diagnostic depth for the closed day,
  informational only.** Hourly delivery (account time zone), geo (country/region plus a live
  location bid-modifier check), device split (computers/Connected TV flagged if nonzero for a
  mobile-app placement campaign), and ad-group targeting (optimized-targeting-off and placement
  count vs. the build spec) restore the old routine's Ads API read depth via read-only GAQL.
  Google Ads Recommendations and enabled auto-apply subscriptions are listed read-only alongside
  the carried standing verdicts (Maximize Conversions, conversion tracking, Customer Match,
  optimized targeting: all REJECT). A beacon country breakdown (aggregate counts only) runs
  alongside the existing funnel reads. A same-day cross-check compares Firestore's new-account
  count against the beacon's `/auth/success/*/new` count for the closed ET day, counts only,
  never joined to an individual. Every sub-read is independently best-effort: one failing is
  recorded and reported, never thrown, and never blocks the others or the spend/kill-rule read —
  none of this feeds a kill rule or an automatic action; it is report lines only.
- **Sign-ins now split by new vs. existing vs. unknown right next to the existing sign-in
  count** on "Today at a glance", with the split's own go-live called out so an early range
  reads as "counted from" a specific time rather than a false zero. Counts only.
- **Pop-up outcomes (signed in, returned, still playing) now show alongside the existing
  install rate** on the Pop-ups page, as counts.

### Changed
- **Game starts and tour exits are counts only too.** Hour, place and device charts (and the map)
  now leave out game-start and tour-exit rows, as they already did for return and completion
  rows, and a chart that leaves any out says so in a caption.
- **The campaign country table no longer splits completed games by country.** Completions, game
  starts, returns, tutorial completions and tour exits belong to no country column; they still
  count in every total that is not split by country, and a card can no longer put a country
  split over a completion count (a saved copy of the table loads without that row).
- **Pop-up and ads-read hourly and per-country reads leave the counts-only rows out.** No pop-up
  count changes, but the morning read's beacon-countries line and the read page's countries panel
  now count fewer rows, because return, game-start, completion and tour-exit rows are no longer
  counted by country.
- **Charts by UTC date leave the counts-only rows out.** A UTC day ends a few evening hours off
  the ET day, so the Beacon page's "Pageviews over time" and Best Sudoku · Traffic's "Visits over
  time" (and any chart by UTC date) no longer count return, game-start, completion,
  tutorial-completion or tour-exit rows and show the counts-only caption; charts by ET date are
  unchanged.
- **The morning read's Play line shows dates, not hours.** It names the ET day the first app
  return visit (or the latest web one) arrived on, never its time of day, and readings stored
  before this change show their Play line without the hour too.
- **The dashboard uses the full width of the window.** The header, the filter bar and the charts
  span the screen instead of a centred column, so wide screens show more; the pinned filter bar
  spans it too.
- **Deleting a page also deletes its drill pages.** You're asked once, with the count ("Delete
  Traffic and its 3 drill pages?").
- **The page you're on is yours alone.** It's remembered in your own browser instead of the shared
  dashboard, so switching pages no longer saves anything or moves anyone else, and a first-time
  visitor lands on ★ Overview.
- **Built-in pages are recognised by what they are, not their name.** Renaming a page no longer
  changes how it behaves (its notes, its filter bar, what "restore default charts" brings back).
- **Saved layouts move to version 13.** The first save keeps a backup of the previous layout
  (version 12), and a tab still running the previous version is told to reload instead of
  overwriting the new one.
- **Campaign return visits now include the installed app.** A campaign's return buckets count
  return visits from the Android app as well as the web site, still from its attribution start.
- **Return, game-completion and tutorial-completion rows can no longer be split by hour, place or device.**
  A map, or a chart grouped or filtered by hour of day, location or device, now leaves those rows
  out; as a result the "Arrivals by ET hour of day" chart no longer counts return and completion rows.
- **The retest ads routine's release-health check now runs every morning read, at any hour.**
  The 23:15 ET backstop entry is folded into the single daily morning read (moved 08:00 → 06:00
  ET); the clock-based "01:00-12:00 ET quiet window" that used to suppress the check is retired,
  since it would otherwise silently suppress release health forever at whatever hour the one
  remaining run is scheduled. Parent/child maturity is unaffected: it was already enforced by an
  independent 24h event-age cutoff, not the clock.
- **Sign-in failures and redirect fallbacks now show on the Best Sudoku dashboard**, next to
  the existing auth-success numbers on "Today at a glance". Both read a real zero (not a blank
  or a hidden tile) once tracking is live, so "no failures yet" reads differently from "not
  wired up".

### Removed
- **The page tab strip.** The breadcrumb, the page drawer and / search replace it; "+ Page" is
  "New page" in the drawer and in the breadcrumb's page list.
- **The "Deferred completions (EU consent)" tile is gone.** Best Sudoku now sends those games as
  ordinary completions, so the tile could only read 0; saved copies of it load without the tile, and a saved card whose only item was that
  tile now loads as an invalid card.

### Fixed
- **The metric-card editor no longer loses a template's settings.** Re-picking a row's current
  metric or note, switching the badge, a title or a repeat off and back on, or changing a repeat
  and back now leaves a customized card exactly as the preset had it; picking a different metric
  keeps the window and filters it still supports, the window picker says "Default" rather than
  showing a window the row doesn't store, and editing another chart while the editor is open
  shows that chart instead of the previous one. A row drawn as a sparkline also keeps it when
  you change its metric to one that can still draw one.
- **The header stays on one row on a tablet or foldable.** Between 701px and 1000px wide the
  search box shrinks to its icon and the account becomes an icon menu with your e-mail and Log out,
  so the bar no longer wraps onto a second row.
- **Undoing a change while it saves still saves the undo.** Reverting an edit before its save
  finished used to leave the stored dashboard on the edit while the screen showed the original.
- **The dashboard loads with browser storage blocked.** A private window or disabled site data no
  longer stops it loading; the dark-mode choice just isn't remembered.
- **The top-right corner of the header takes clicks again.** The hidden "show filters" button's
  box no longer sits invisibly over the account menu (and, on a phone, the page menu button).
- **The release before/after panel no longer goes blank on a release day.** It now compares the
  newest release whose first full ET day after the release date is complete (the release day
  itself is left out of the after side) and names it; a newer release still waiting shows as a
  one-line note beside the version.
- **Return visits now leave out pre-launch test visits, like the arrivals tile.** Returns from a
  campaign's tagged link count only from its attribution start (for the retest, 12:00 ET on its
  first day), so launch-day test rows no longer inflate the return buckets. The ads routine's
  return counts use the same start, so it and the page agree.
- **Chart release markers now include v1.95.4 to v1.96.1.** Seven more Best Sudoku releases
  (v1.95.4 to v1.95.8, v1.96.0, v1.96.1) show on the release timeline.
- **Sync all pages shows its real state.** The "Sync all pages" checkbox in the filter bar no
  longer always shows as on — it now genuinely reflects whether page date ranges are synced.
- **The Best Sudoku Overview page's content sits right under the filter bar again.** The small-sample
  note took a three-row grid cell for one line of text, leaving an empty band between the bar and
  the first card; it now takes one row and the cards below move up (layout version 12, saved
  layouts migrate once and a note you resized keeps its size). The "show filters" button also
  closes the pinned bar again: the open bar no longer covers it.
- **The funnel-reach kill rule no longer trips while sign-in prompts still fire site-wide.**
  Zero tagged asks now reads as WATCH when sign-in prompts were shown site-wide in the same
  window (the campaign tag only rides beacons for 30 minutes, so later-session streak prompts
  go untagged); it still trips when both are zero, and the rule always states the site-wide
  shown count.
- **The funnel-reach WATCH can no longer hide a broken campaign.** Zero tagged arrivals always
  trips; the WATCH downgrade applies only until the tutorial sign-in ask is seen site-wide, after
  which the rule reads tagged asks only; the detail line states which mode applied, the
  site-wide cross-check counts the same asks the rule does (first-50 promo included), and the
  threshold push names a rule on WATCH instead of saying no rule tripped.
- **First-session funnel figures are more faithful.** Arrivals count one per device (first
  tagged visit) instead of new-visitor page rows; a step whose sibling beacons are live reads
  a real 0 instead of "not yet tracked"; the site-wide column now stops at the same end as the
  tagged one; and no ratio divides by game views, which are page views.
- **Agent worktrees no longer leak into the test run.** The test suite skips copies of the
  repository under the agent worktree folder.
- **Two standing retest report notes corrected.** The upsell-near-zero-for-signed-out note
  wrongly called it a known bug (`useUpsellPrompt` returning early on `uid === null`); it is
  expected by design (a signed-out visitor is never walled — the trial starts only once a
  signed-in player plays a game), and the planned "fix" was cancelled. The sign-up note now
  names both segments — bounded before the new/existing sign-in split went live (v1.95.5,
  2026-09-26 19:43:02Z) and exact from `/auth/success/<provider>/new` after it — and the printed
  sign-up line (`at most N campaign sign-ups (at most B + exactly E)`) shows both parts instead
  of collapsing a mixed window to one bound.
- **Chart queries with many sites and pop-up filters no longer refuse to run.** The dashboard's
  documented maximums (50 sites, 16 path filters) work together again without hitting the
  underlying database's per-query parameter ceiling.

## [0.12.1] — 2026-09-27

### Fixed
- **A campaign with no confirmed start date now shows on the hour-of-day and flight-day charts.**
  It draws at zero, keeping its place in the legend, the same as it already did on the funnel and
  country cards — a campaign no longer disappears from two of the four campaign views just because
  its flight hasn't been scheduled yet.

### Changed
- **A newly added flight-day chart's date range stops growing once every campaign flight is
  over.** It still starts from the first campaign, same as the hour-of-day chart, but once every
  flight has run its course the range settles on a fixed end date instead of always reaching to
  "now" — so its cached data stays valid for longer once nothing is still active. An existing
  flight-day chart keeps its current range until you type "since first campaign until last
  campaign ends" into its own date range field.

## [0.12.0] — 2026-09-27

### Changed
- **The release panel is a metric card.** It shows the same four counts, with Before and After
  as the columns of one table, names the release and how many days each side covers, and keeps
  its "partially instrumented" note. Installs in the Before window read "not yet tracking"
  instead of a 0 nobody could have measured, and on the release day itself the card says there
  is no window yet instead of "No dated release yet".
- **The Pop-ups rate table and sign-in eligibility are metric cards.** The rate table lists the
  same valid rates with their counts ("36.4% (4/11)"), with the install-fix caveat in its Notes;
  the eligibility panel shows earned, capped and unearned as bars and adds the eligibility rate
  under them. Both still follow the page's range, sites and "hide my own visits".
- **The campaign cost panel is a metric card.** Each campaign keeps its spend, where the spend
  came from, how far it is stored and when it last synced ("stale — sync pending" when a day is
  missing), and its cost per arrival and per auth success; "Refresh data" is still above the
  cards. A cost over fewer than 5 arrivals or sign-ins now says "too few to report", and the
  spend-only Play-direct card no longer shows two costs it can never have.
- **The funnel per campaign is a metric card.** Each beacon-tracked campaign keeps its tagged
  hits against its arrivals, its raw install signals, every funnel step as a bar, and the two
  valid rates (accept of asks, install of prompts shown after the fix). The install-fix caveat
  moved into the card's Notes, and the bars use the cards' standard colour. The upsell-fix
  segment table (pre-fix and post-fix tagged upsell) now lives on this card and appears by
  itself once that fix ships.
- **Arrivals & funnel by country is a metric card**, with the same table as before: the funnel
  steps down the side, US, CA and Other across the top, the same counts in every cell.
- **An upcoming campaign has its funnel and country cards.** Before its flight starts (or while
  it has no start date yet) the funnel card shows Arrivals 0 and every other step "not started",
  and the country card lists every step as "not started", as the old panels did.
- **Return visits is a metric card.** Each campaign with return beacons shows its first tagged
  loads (d0) and the return rate of every later window as bars side by side, d1 to d31-60, each
  with its counts, where the line chart and its counts line were. Under 5 first loads, each bar
  says "too few to report" with its counts.
- **Arrivals by ET hour of day and daily arrivals by flight day are standard charts.** The hour
  chart is a breakdown bar (one bar per campaign in every hour, 0:00 to 23:00), and the flight-day
  chart is one line chart: each campaign's daily arrivals, and its running total dashed on a
  right-hand axis, where there used to be two charts side by side. Both count the same tagged
  arrivals, and both can be edited like any other chart. They read every arrival since the first
  campaign began (not a rolling year), and every tracked campaign keeps its series, at 0 when it
  has no arrivals yet.

### Removed
- **The old bespoke panels and their data endpoints.** Every Overview, Campaigns and Pop-ups
  panel is a metric card or a standard chart now, so the old panel code and the two endpoints
  only it used are gone; a saved layout's panels are swapped in place the first time it loads.
  The chart editor no longer offers the old rate-table chart type or the pop-up "sign-in
  eligibility" dimension (both are cards: "Pop-up rates" and "Sign-in eligibility").
- **Reload any dashboard tab that was open during this update.** A tab loaded before it still
  asks for the retired panels' data, so those panels show an error until the page is reloaded
  (the old rate table and sign-in eligibility name the card that replaced them) instead of
  quietly showing "No data".

### Added
- **A "Since first campaign" date range.** Type it in any range field, or pick the chip in a
  chart's own filter: from the first ad campaign's start to now, growing each day.
- **Two new beacon dimensions, "Hour of day (ET)" and "Campaign flight day"**, and line charts
  can now draw one line per value of a second dimension, with an optional running-total line for
  each.

### Fixed
- **The card builder names every preset row.** Customizing a preset no longer shows "Unknown
  note" for rows labelled with a step or title name (most of the funnel's), and their label
  pickers show the current name instead of coming up blank.
- **A card's Notes name each row once.** A table row repeated in several columns (a count under
  US, CA and Other, or under Before and After) is listed once in front of its note.
- **A campaign card keeps its chosen campaigns.** A card with one box per campaign (funnel,
  country, cost, returns, the scorecard) shows only the campaigns picked in its chart settings,
  as the old panels did, and the editor offers that picker for it.
- **A chart's own date range survives a reload.** A span picked in a chart's filter (a chip or a
  typed "2w") stays that rolling span after the page reloads, and a calendar range stays fixed,
  instead of reverting to the span the chart was saved with.

## [0.11.0] — 2026-09-27

### Added
- **Metric cards are now editable.** "Add chart" offers a metric card alongside the usual chart
  types, and editing an existing one — including "Today at a glance" and the campaign scorecard —
  opens a builder instead of the chart fields: start from a preset or a blank card, pick each
  row's label, its number, and how it displays, arrange sections, and see it update live before
  saving. A save that would produce an invalid card (an impossible percentage, a broken pick) is
  refused inline instead of being allowed onto the page.

### Fixed
- **The card builder opens at the top on a phone, not mid-scroll.** Its fields — title, then the
  card itself, then the live preview — are reachable from the top of the sheet, the way they're
  meant to be, instead of the sheet opening centered on whatever content happened to land in the
  middle.
- **A live 'bars' card's scale, and a section's show/hide, now follow an edit.** Editing a bars
  card's rows, or adding/removing a section's rows, used to leave the bar widths reading an old
  scale and could leave a section shown or hidden based on data from before the edit.
- **The card builder no longer leaves a gap between the fields and the preview on a phone**, and
  the "Start from" list shows each preset's plain name and a one-line description, never its raw
  id.
- **"Reset to preset" on a saved, customized card no longer risks swapping in the wrong preset.**
  It now always names — and asks to confirm before replacing your edits with — the actual preset
  the card was customized from, and the button no longer appears at all for a card where that
  isn't known.
- **The chart editor behaves like a proper dialog.** Opening it moves keyboard focus to the Title
  field, Tab stays inside it instead of leaking onto the page behind it, Escape closes it, and
  focus returns to whatever you clicked to open it. Saving a metric card is disabled, with a
  reason shown, until its errors are fixed. Every field in a card's item list now shows plain
  names — never a raw metric or ratio id.

## [0.10.0] — 2026-09-27

### Added
- **One batched metrics request.** A single request returns many dashboard numbers with their
  counts and measurement status, reads each underlying query once and caches it, and refuses any
  percentage whose two counts are not comparable. The Overview's cards use it.

### Changed
- **"Today at a glance" and the campaign scorecard are metric cards.** They show the same
  numbers, except where the rate audit changed them: game-screen views read against arrivals
  instead of alone, the install rate counts prompts from the install fix to the minute, and a
  closed or spend-only campaign drops what its flight could not measure. Each card keeps its
  caveats behind one "Notes" link, refreshes when the filter bar changes (the two cards always
  show today and the Best Sudoku sites), and says so with Retry when a number fails to load.
  Saved layouts are updated automatically, and the previous layout is backed up first. A tab
  left open on the previous version shows empty KPI and scorecard panels until it is reloaded.
- **"Games played" and "Played a game" are now "Game-screen views".** Both count visits to the
  game screen (page views, several per device), not games played; the Overview tile, the
  campaign funnel step and the ads-read report now say so.

### Fixed
- **The Overview "Tagged arrivals" tile now counts a campaign exactly like its scorecard card.**
  It uses the campaign's own attribution window, including a mid-day start, so the US+CA
  retest's pre-launch test rows (before 12:00 ET on its first day, and on 2026-09-23) no longer
  count on the tile or in its 7-day average. Its "vs yesterday" and "vs 7d avg" comparisons stay
  hidden until the flight has full days to compare against.

## [0.9.0] — 2026-09-27

### Added
- **A chart's own site pick.** "Site override" in the chart editor now really narrows that one
  chart to a site (e.g. Best Sudoku), leaving the page's site pick and dates alone; the Overall
  timeline uses it, wherever it sits.
- **A US-Eastern date axis for beacon trend charts.** "Date (trend, ET)" buckets by Eastern day,
  daylight saving included; the Overall timeline uses it, so its days line up with its flight
  bands and go-live markers.
- **Arrival and key-event dimensions for beacon charts,** and a per-chart option to hide known
  test and household traffic.
- **A breakdown bar chart for any two dimensions.** Put one dimension on the axis and another
  as the series, grouped side by side or stacked, from the normal chart editor; movable,
  zoomable and editable like every other chart.
- **Pop-up, completed-game and campaign-flight dimensions for beacon charts.** Chart or filter
  by which pop-up, what happened to it (shown, tapped, dismissed, or an outcome), a completed
  game's mode and difficulty, and which campaign flight a visit belongs to. Pop-up counts
  start the day tracking went live and skip installs from before the install fix.

### Changed
- **The Best Sudoku Pop-ups page is now one bar chart.** Every pop-up sits on the axis with
  shown, taps, dismissals and each outcome as the series. A small table below lists only the
  rates that are valid (taps over showings, and installs over install prompts since the
  install fix), each with its counts and "too few to report" under five. Sign-in eligibility
  stays; the other tiles are gone. Saved layouts are updated automatically; charts you added
  to the page are kept.
- **The campaign device mix uses the standard nested pie.** Campaign flight, then device, then
  operating system, on the same chart the other pages use for site and device, labelled as a
  share of tagged hits. Saved layouts keep its place, size, title and captions, and a chart
  scoped to one campaign keeps that scope. What changed: the browser and screen-width shares
  are gone (add them as extra rings from the chart editor), and an operating system's
  percentage is now its share within its device, not within the whole campaign.
- **The Overall timeline is a standard line chart.** Same look (page views and tagged arrivals
  on the left, sign-ins, installs and raw install signals on the right, campaign-flight bands,
  release and go-live markers), now edited in the normal chart editor. Hovering or tapping a
  marker or band shows its date and note, and a collapsed list under the chart has them all.
  Saved layouts keep its place, size and title.
- **Every line chart can show release markers, go-live markers and campaign-flight bands,** and
  a beacon line chart can draw several series on a left and right axis.
- **Overview tile labels are short and plain.** "Return visits (day 1+)" and "Installs", with the
  install-fix caveat under the label instead of in it.
- **A saved dashboard is backed up before a layout upgrade.** The first save after an upgrade
  keeps a copy of the previous layout, so an upgrade can be undone.

### Fixed
- **Chart captions stay inside their card on phones.** They used to sit flush against the
  card's edge and get clipped at narrow widths.
- **A chart with its own filter no longer fails to draw** when that filter was set up from the
  current site picker rather than the old single-site one.
- **Captions and notes read as plain language.** None of them names a source file any more.
- **Each note shows once per card.** The Campaigns cards no longer repeat a caveat at the top
  and again under the chart.
- **The Return visits chart fits its card.** Its plot used to stretch far below the card, so
  only the top of the axis showed.
- **The sign-in eligibility chart has a short title** that fits its card.
- **Timeline marker labels no longer collide,** on desktop or phone.
- **Chart editor checkboxes sit right next to their labels,** and clicking the label toggles them.
- **The timeline's tagged-arrivals line matches the campaign funnel.** It now counts a first
  visit even when that first beacon was a pop-up or install event.
- **A long trend chart keeps its most recent days** when the range has more days than the
  chart's limit, instead of the oldest ones.
- **Raw install signals skip installs from before the install fix,** like every other install
  count.
- **Pop-up charts read unusual beacon paths the same way the rest of the dashboard does**
  (a trailing or doubled slash, an extra segment).
- **An oversized chart request gets a clear error** instead of a database message: too many
  sites or filters, or a combination too large for one query, says what to cut back.
- **"Hide my visits" applies to the pop-up rate table and eligibility counts too,** so they
  agree with the pop-up bar chart.
- **A tab left open on older code can't overwrite a newer layout.** Its save is refused, so the
  layout is protected either way. A tab that loaded this version says "This tab is out of date,
  reload"; a tab still open on v0.8.x just shows "Save failed" (reload it).
- **The notes picker in the chart editor shows plain text,** without markup or placeholders.

## [0.8.1] — 2026-09-27

### Changed
- **The main filter bar is back**, always visible in normal flow under the page tabs, exactly
  as it was before it was hidden behind a top-right toggle. If it scrolls out of view, a small
  "show filters" button appears — always reachable from the keyboard — and pins the same bar at
  the top of the viewport until dismissed or scrolled back into view. Per-chart reveal + zoom
  (added earlier) remains the way to show a chart's own controls.

## [0.8.0] — 2026-09-26

### Added
- **Every stored geo-beacon field can now split or filter any beacon chart.** New dimensions:
  screen width (exact pixels, and a bucketed `<480`/`480-767`/`768-1023`/`1024-1439`/`1440+`
  view), and a "path family" dimension that groups pop-up/install/return/game-complete/
  auth-status event beacons apart from ordinary page views — all filterable, not just
  groupable. A new per-chart "Include event beacons" option (off by default, so every
  existing chart's numbers are unchanged) lets a chart include those event paths instead of
  excluding them. Drilling into an event family carries that option to the filtered page's
  other charts too, with a caption explaining why.
- **A raw-install de-dupe marker on the Overview timeline.** Marks when duplicate cross-tab
  `/install/*` rows stopped being sent — shown only on the raw install-signal line, never the
  primary (already deduplicated) install count.
- **A completions chart (mode × difficulty).** Shows distinct completed games broken down by
  normal/daily and difficulty, live from the game-complete beacon's go-live. Added to the
  Best Sudoku Overview page automatically for anyone who hasn't customised it; a configurable,
  movable chart like any other, buildable on any page from the chart menu.

### Changed
- **Two D1-heavy per-campaign checks are now cached at the edge**, cutting repeated database
  reads on every dashboard load: the campaigns/overview "which funnel steps has this flight
  actually seen" check (shared by both pages, keyed by campaign + flight window, long-lived
  once a flight is closed), and the new completions chart's own query.
- **Closed campaigns' scorecard no longer shows "not instrumented" chips.** A funnel step a
  closed flight's window never actually had a beacon for is left off the chip list entirely,
  instead of showing a misleading "not instrumented" label — derived from the same per-flight
  check the campaigns page already used, not a hand-written list.
- **Closed campaigns omit uninstrumented funnel/country steps instead of labeling them.** Same
  rule as the scorecard, applied to the campaigns page's own funnel and country-breakdown
  views.
- **Spend-only closed campaigns (e.g. Play-direct) no longer appear in beacon-based campaign
  charts.** Funnel, hour-of-day, country, flight-day, device-mix and return-visit charts never
  had real data for a campaign whose ads bypass the beacon entirely; it now shows only in the
  spend and cost views, where its numbers are real.

### Fixed
- **Removed funnel/scorecard percentages that mixed incompatible units.** "Played a game",
  "Completed a game", "Sign-in ask", "Auth success" and "Install prompt" showed a nonsense
  percentage (e.g. "314.7%") because their numerator counted event rows while their
  denominator counted arrivals or other rows, with no shared visitor id to make it a real
  rate. They now show a plain count. Accept/ask, install/install-prompt (denominator
  restricted to prompts shown after the install-outcome-gap fix), and return-visit rates are
  unaffected — those are real ratios.
- **Fixed the campaigns "Return visits" chart rendering broken/empty.** A campaign with zero
  `/return/` rows so far — not yet instrumented for its flight, or simply no rows yet — used to
  fall through to an empty, axis-only chart instead of being recognized as having no data. It's
  now omitted from the grid, and the whole chart shows one line ("No return visits recorded
  yet") when nothing has data at all.
- **The overview scorecard's "Completed a game" chip now shows a campaign's real count once
  it's live.** It used to always show "not instrumented", even for a campaign whose flight is
  well after the completed-game beacon went live, because it checked a permanent constant
  instead of that campaign's actual data. Closed campaigns whose flight predates the beacon
  still omit the chip.
- **The ads-read reports no longer show an "ask rate" percentage.** Like the funnel/scorecard
  fix above, it divided an event count by an arrivals count with no shared visitor id — not a
  real rate. Reports now show it as a count pair ("N asks · M arrivals"); accept rate is
  unaffected.
- **Widgets look like the old bespoke pages again, with customization tucked away.** Every
  chart's title bar is gone — just a plain heading, with two small icons in the corner: zoom
  (one tap) and reveal, which shows that chart's own filter/reload/menu controls until you tap
  it again, press Escape, or tap elsewhere. Desktop hover still reveals a chart's controls too,
  and the page's own edit-mode toggle reveals every chart at once. Double-tapping a chart also
  zooms it. A note widget shows only the reveal icon, since it has nothing to zoom.
- **Notes render as a plain caption line**, not a boxed card with its own title bar.
- **"Today at a glance" and other content-heavy widgets size to their content** instead of
  clipping their top row or scrolling inside a fixed box.
- **KPI comparisons show sensible precision** (whole numbers, not raw decimals), wrap their
  label instead of truncating it, and a metric with no valid comparison yet (just gone live)
  says "new today" instead of a nonsense percentage.
- **Overlapping release-marker labels on the Overall timeline** now stagger onto separate rows,
  or drop the label (keeping the tick) rather than run into each other — and are visible in dark
  theme, where they used to be unreadably dark-on-dark.
- **The Overall timeline's caption no longer repeats itself** — it rendered twice (once inline,
  once through the shared caption system).
- **The page-controls toggle could get stuck closed on a touchscreen** — a tap opened it and
  immediately closed it again on the same touch, so once it became the only way to reach edit
  mode on touch, the controls were unreachable there. One tap now reliably opens it, a second
  closes it.

## [0.7.0] — 2026-09-26

### Added
- **Campaign spend shows how fresh it is.** The campaigns page and the readings log show
  "Spend through &lt;date&gt; · synced &lt;time ago&gt;" for each campaign, and flag
  "stale — sync pending" when a flight day that should be stored by now is missing.
- **One shared Google Ads sync (`npm run ads:sync`).** Every ads routine now fills in every
  missing day, re-checks the last three days Google may still restate, and writes only what
  changed, so running it twice in a row changes nothing.
- **Ads data syncs on its own in Cloudflare.** A private sync worker runs the same sync every
  hour during a flight and once a day otherwise, so spend stays current even when the local
  routines don't run.
- **A "Refresh data" button on the campaigns page and the readings log** syncs stale Ads data
  on demand (at most once every 10 minutes) and updates the freshness line.
- **Reads split at the signed-out upsell fix.** Once its go-live time is set, the $100 read and
  the post-flight reads report spend, asks, accepts and sign-ups before and after the fix
  separately (two separate short tests), and the campaigns page marks the fix day and shows the
  campaign's upsell shown/accepted on each side.
- **Exact campaign sign-ups from the new/existing sign-in beacon.** Since that beacon went live
  (v1.95.5), the reads count sign-ups from new accounts exactly; earlier sign-ins and "unknown"
  answers stay an "at most" upper bound, and returning sign-ins never count.

### Changed
- **Ads readings are recorded once per day per entry.** Rerunning a read the same day no
  longer adds a duplicate row or repeats a push for the same threshold, cap trip or alert; a
  rerun is recorded only when it carries new information, and a failed read still pushes.
- **Stored spend covers closed days only.** Today's still-open numbers are no longer stored;
  flight days with no delivery are stored as zero so the stored days have no gaps, and an empty
  or incomplete answer from Google is treated as a failed read that never overwrites stored
  spend.
- **A day with no rows from Google is stored as $0 only when Google's range total agrees.**
  A partial answer can no longer record a real spend day as $0; the day it left out keeps its
  stored value and is reported, while the days around it are still stored.
- **The newest Ads days sync first.** The last three days are pulled before any older gap, so
  one day that keeps failing never holds back newer ones, and the restatement re-check only
  counts when all three days were pulled.
- **The morning read, backstop and post-flight read always re-check the last three days.**
  They no longer skip that re-check because the sync worker pulled a few hours earlier, so a
  read never decides on a yesterday pulled before Google's late data arrived.
- **A day counts as final from 03:00 ET the next day.** A pull just after midnight no longer
  marks yesterday as closed, so late clicks and cost that Google adds overnight are picked up;
  the sync worker pulls yesterday once, at 03:05 ET, instead of every hour after midnight.
- **Page views no longer count the new/existing sign-in beacon.** It fires alongside the
  ordinary sign-in beacon, so it is now excluded from page-view and visit totals like every
  other event beacon; the sign-in page view itself still counts.
- **A sync run that was cut off mid-run is reported.** The readings log shows a "Sync alert"
  and the morning, backstop and post-flight reports print it, instead of the run vanishing.
- **The Refresh warning about a mismatched sync Worker covers every campaign setting** (name,
  kind, budget, cap and measurement as well as the flight).

## [0.6.1] — 2026-09-26

### Fixed
- **Completed-game beacons no longer inflate page views.** Best Sudoku's new per-game
  completion beacon was being counted as an ordinary page view everywhere page views are
  totaled; it's now excluded the same way every other event beacon is, while the real
  "played a game" page view is unaffected.
- **Auth successes were being double-counted.** Best Sudoku's new sign-up/sign-in
  breakdown beacon fires alongside the existing auth-success beacon for the same event;
  every auth-success count in the dashboard and the scheduled ads-read routine now counts
  the event once, not twice.

### Added
- **"Completed a game" is now a real, live funnel step and overview tile** (previously
  always shown as not-yet-tracked), backed by Best Sudoku's new per-game completion
  beacon, with a go-live marker on the relevant charts. A mode/difficulty breakdown of
  completions is a planned follow-up.

## [0.6.0] — 2026-09-26

### Added
- **Best Sudoku release history, with real dates.** The overview timeline and the "Best
  Sudoku · Traffic" page's trend chart now mark every verified production release from
  v1.86.4 through v1.95.3 — major releases as labeled dashed lines, minor ones as short
  ticks — instead of a single hand-entered marker.
- **Every Best Sudoku overview and campaigns chart is now a real widget**: movable,
  resizable, removable, and editable from the chart menu, the same as every other chart
  in the dashboard. A non-destructive migration converts existing saved layouts once;
  any charts you've already customized are left exactly as they are.
- **A "note" chart type** for the small caveats (small-sample size, attribution scope)
  that used to be fixed page text — now their own movable/removable tile.
- **A hidden-by-default function bar** for filters and chart controls (range, sites,
  exclusions, add chart, theme) — hover a small top-right icon on desktop, or tap it on
  touch, to reveal it; Escape or tapping outside hides it again. Page tabs stay always
  visible. Every chart's zoom button is now a single click, always there, just
  low-contrast until you hover that chart; its edit/remove/drag/resize controls tuck
  away the same way as the filter bar.
- **A shared notes/text library.** Every caveat, definition, and explanatory paragraph
  the dashboard shows — small-sample warnings, attribution notes, "how to read this"
  captions, and more — now comes from one place, can be attached to any chart as a
  caption, and is editable from the chart menu (pick from the library or write your own).

### Changed
- **Best Sudoku tabs are grouped and reordered automatically**: your own tabs first,
  then Overview / Campaigns / Pop-ups / Traffic together in that order, then your other
  pages — applied non-destructively on load, every load, without touching any widgets.
- **The "Best Sudoku launch" page is now "Best Sudoku · Traffic"**, trimmed to what
  Overview and Campaigns don't already cover (per-site/geo/referrer/device detail), and
  its trend chart now carries release markers.
- Every Best Sudoku tab is renamed consistently (`Best Sudoku · <name>`).
- **Pop-up chart titles are plain names again.** The "no outcome tracking yet" and
  sign-in-eligibility caveats that used to be baked into a couple of pop-up chart titles
  are now default captions instead (via the notes library above) — applied
  non-destructively on load; a title you've already edited is left exactly as you left it.

### Fixed
- **Note/text links only ever render for `https:` and same-site targets** (an absolute
  path, an in-page anchor, or a plain relative path) — any other scheme, including
  `javascript:`, `data:`, `vbscript:`, plain `http:`, and a protocol-relative `//host`
  link, now renders as inert plain text instead of a clickable link. A link href is also
  fully stripped of control characters and whitespace from anywhere in it (not just the
  ends) before that check, so a disguised scheme like `java` + tab + `script:` can no
  longer slip past as "not javascript:" while still being one to the browser.
- **A data-driven value can no longer introduce markup of its own** — note/text templates
  are parsed for **bold**/[link](url) syntax before any `{variable}` is substituted, so a
  variable's value is always rendered as plain text, never as new markup.
- The always-visible zoom button's larger touch target now applies on any touch-capable
  device (`pointer: coarse`), not just narrow viewports.
- **A pop-up chart's data caveat (e.g. the known install-outcome measurement gap) now
  actually shows under the chart** — the API was already sending it, but nothing rendered
  it.

## [0.5.2] — 2026-09-26

### Changed
- **Far fewer D1 reads per dashboard load.** The site-filter list's traffic count now covers
  the last 90 days (labeled as such) instead of scanning the whole visit history on every
  load, each chart now reads the database once instead of twice for its total, and geo/stats
  chart responses are cached briefly (or, for date ranges that are already fully in the past,
  much longer) so repeat views of the same chart don't re-query at all. No numbers you rely on
  change — this only cuts the traffic-database work behind the scenes. See
  [docs/capacity.md](docs/capacity.md).

## [0.5.1] — 2026-09-26

### Fixed
- **First-50 promo outcome beacons were being dropped.** The promo's sign-in/install/
  return/still-playing outcomes use a different wire name than its shown/accept/dismiss
  beacons; the dashboard now recognizes both, so those outcomes count instead of vanishing.
  A congrats-popup beacon that has no outcome tracking is now surfaced as an "unexpected"
  count instead of disappearing silently.

## [0.5.0] — 2026-09-26

### Security
- **Sign in with Google.** The dashboard and every API call now need a signed-in Google
  account on an owner-set allowlist. The app enforces this itself, so Cloudflare Access can
  be removed once the new sign-in is verified live. If the sign-in settings are missing,
  it locks everyone out rather than opening up. The tests also run the sign-in inside
  Cloudflare's own runtime, so a request setting that runtime rejects can't ship.
- **Sign out.** The header shows who is signed in, with a Sign out button. An expired
  session brings up the re-sign-in banner on every page, the overview and campaign pages
  included, and no longer risks saving a fallback layout over your stored one.
- **Stricter sign-in checks.** Only an exact, plain-ASCII match on the allowlist gets in
  (look-alike addresses are refused), Google must mark the email verified with a real
  `true`, and sign-ins or sessions dated in the future are rejected.
- **A bad session-length setting locks sign-in instead of being guessed.** A session
  length that isn't a number of hours from 1 to 720 now shows "Sign-in not configured"
  rather than silently falling back or issuing sessions that end at once.
- **Back after Sign out no longer shows the dashboard.** Dashboard pages, files and data
  are never kept by the browser or a shared cache, Sign out also clears the site's
  cache, and no other site can embed the dashboard in a frame.
- **The local sign-in bypass is harder to switch on by accident.** It now needs the exact
  value `1` (not `true`, `0` or anything else), still only on the developer's own machine.

## [0.4.0] — 2026-09-26

### Added
- **Campaign spend now comes from the Google Ads API.** The campaigns page and the overview
  scorecard read daily spend stored in the dashboard's own database, and fall back to the
  hand-entered figures when nothing is stored.
- **A readings log on the campaigns page** shows each ads-routine read: spend, the
  thresholds reached, kill-rule results, the proposal and key counts. Sign-ups are shown as
  "at most N" (an upper bound), and a campaign that has already ended shows as ended rather
  than as a pause proposal.
- **Scheduled ads-read tooling for the US+CA web retest.** A daily morning read and the
  post-flight reads fetch spend from the Google Ads API, fire each spend threshold once, apply
  the pre-registered kill rules and decision table, and only ever propose. A failed read, a
  missed scheduled read and a real release-health alert are all surfaced rather than silent.

### Changed
- **The campaign funnel's Install step and the overview's Installs tile and timeline count
  each install once** (the pop-up outcome), with the raw install beacons, which can
  double-count, shown as a secondary tile and line.
- **The pop-ups page note now says outcomes and return visits may arrive up to 30 minutes
  late**, replacing the inaccurate "nothing is measured within 30 minutes after a sign-in".
- **Install outcomes are measured from Best Sudoku's install fix onward** (v1.95.4, 26 Sep
  12:26 ET): earlier install outcomes stay unmeasured, and ranges that span the fix say when it
  went live.

## [0.3.2] — 2026-09-26

### Added
- **Pop-up and campaign-return tracking is now live** for v1.95.3 (production web,
  2026-09-26): the "tracking not yet active" note is gone, rates and pop-up counts are
  measured, and the release timeline shows a "tracking starts" marker. Rows from before
  the release (including the 2026-09-19 sign-in-prompt spike) stay unmeasured and are
  never used as a baseline.
- **The Best Sudoku overview's release panel now shows v1.95.3** ("Pop-up +
  campaign-return tracking live on web") instead of the placeholder v1.90.0 entry.
- **Android/Play tracking now has its own config**, separate from the web release date.
  v1.95.3 was submitted to the Play production track the same day, but that's a
  review-then-staged-rollout process, not a single ship date — charts get their own
  "submitted, reaching devices from review onward" marker and a rollout caveat instead of
  being graphed as measured/unmeasured the way the web date is.
- **A standing small-sample note** on the pop-ups, campaigns and overview pages
  ("Very small numbers: rates are anecdotal. Always read the counts.") — production has
  only 14 registered users. Every computed rate on those pages, including the campaign
  page's device-mix breakdown, now shows its numerator/denominator next to the percentage
  and is gated the same way every other rate in this app is (a share computed over fewer
  than 5 devices reports "too few to report" instead of a bare, overconfident percentage).
- **The US+CA web retest campaign is now confirmed and serving** (2026-09-26 through
  2026-10-02, $13/day budget with a $100 hard stop). Its ad schedule starts at noon ET, so
  attribution now excludes same-day validation/QA traffic tagged before that time, not just
  traffic from earlier calendar days — campaign flights can optionally set a start TIME
  (not just a start date), converted DST-safely the same way every other ET boundary in
  this app is.

## [0.3.1] — 2026-09-25

### Fixed
- **Install pop-up outcomes now classify correctly.** The install-prompt outcome beacon
  previously failed to map to the install pop-up family at all.
- **Retired and unrecognized upsell reasons are grouped under "other"** instead of showing
  up as their own breakdown bucket or being silently dropped.
- **First-50 congrats no longer shows empty outcome-rate rows.** It has no outcome beacon,
  so it now shows a one-time "no outcome tracking" note instead.

### Added
- **New "still-playing" pop-up outcome rate**, covering days 14-21 after the pop-up was
  shown.
- **Sign-in-eligibility chart now carries a caveat** that its rows are measured at least 30
  minutes after finish, so they're never a valid hour-of-day signal; the pop-ups page also
  gets a standing note that sign-in-correlated rates are conservative for the same reason.

## [0.3.0] — 2026-09-25

### Fixed
- **The overview page's "same time of day" comparisons were off by an hour around DST
  transitions.** `vsYesterday`/`vsAvg7` used to reuse one elapsed-millisecond span computed
  from today's own midnight for every comparison day; it's now derived from each comparison
  day's own wall-clock time, correct on both sides of the spring-forward/fall-back
  transitions.
- **The overview page's KPI tiles, daily timeline, and release before/after panel now apply
  the same household/lifecycle exclusions as the campaign scorecard** — they'd been reading
  `hits` unfiltered, so Mike's own traffic and lifecycle-email sends could skew the numbers
  (previously up to ~4% of all-time rows). All three sections now share one WHERE-clause
  builder so this can't drift out of sync again.
- **The overview page's pop-up tap rate, campaign scorecard rates, and return rate now show
  "too few to report"** (instead of a bare "—") when they have some data but fewer than 5
  in their denominator, matching the campaign page.
- **Campaign definitions corrected against the Google Ads API.** The two closed campaigns
  weren't one flight split by date — they're two different campaigns with two different
  delivery paths: "Android launch" gets every tagged row for its uc family with no date
  split (including returners who come back after the ads stopped), while "Play-direct" sends
  ads straight to the Play Store listing and has no beacon rows at all, so it's now shown as
  spend-only ("not measurable in beacon — no Install Referrer reader") rather than an empty
  funnel. The retest campaign's start date is left unconfirmed (`null`) so its 9 existing
  rows — pre-launch validation traffic — don't count until a real flight date is set. Spend
  ($124.47 / $75.17) is now filled in from Google Ads' daily figures, so cost-per-arrival and
  cost-per-auth-success compute for the Android launch flight.
- **Flight 1's start date was off by one ET day.** It was derived from UTC-bucketed daily
  counts; re-derived from ET-bucketed ones (the campaign's real first hit is 2026-09-02
  ~22:56 ET, already 2026-09-03 in UTC), recovering ~150 tagged hits that fell outside every
  flight window.
- **Tagged hits** — every row carrying a campaign tag, as opposed to tagged *arrivals*
  (first-ever beacon only) — is now shown on the campaign page, labeled separately, next to
  the arrivals floor caveat.

### Added
- **"Best Sudoku overview" page** (first in the page list) answers "how's the release
  going, how's each campaign going, and what's happening right now": today-at-a-glance KPI
  tiles compared against the same time yesterday and the 7-day average, a daily timeline
  since the first Best Sudoku hit overlaid with campaign flights / release / tracking-
  activation markers, a campaign scorecard, and a release before/after panel. Uninstrumented
  metrics show "not yet tracking" instead of a fake 0.
- **"Best Sudoku campaigns" page** compares the three Google Ads campaigns (Android launch,
  Play-direct — spend-only, no beacon rows — and a new US+CA web retest) side by
  side: a funnel (arrivals → played → completed → sign-in ask → accept → auth success →
  install prompt → install, with "not instrumented" instead of a fake 0 for steps that
  never happened during a flight), arrivals by ET hour of day, arrivals and the funnel by
  country, daily + cumulative arrivals aligned by flight day so the flights overlay, cost
  per tagged arrival/auth success (once ad spend is filled in), device mix, and — once the
  new on-device return beacon starts reporting (v1.90.0) — a return-visit retention curve.
  Attribution is by the beacon's own campaign tag only, with a single swappable function
  deciding row membership; known verification/household traffic is excluded server-side.
- **Pop-up rates never report from a tiny sample.** Every rate (tap, outcome, eligibility)
  now needs at least 5 in its denominator — below that it shows "too few to report" instead
  of a real-looking but noisy percentage (e.g. 1/2 reading as an alarming 50%).

### Fixed
- **The on-device return beacon (`/return/...`) is now excluded from ordinary pageview/visit
  totals**, matching every other pop-up event path — it had been left off that exclusion list.

### Added
- **Pop-up tracking has a configurable activation date, so pre-release data can't read as
  a baseline.** Every pop-up rate (tap, outcome, eligibility) and count widget — other than
  the shown/day trend, which now marks the activation date with a "tracking starts" line and
  mutes the days before it — is gated to that date; a real pre-release denominator (like the
  22-event uncapped-placement-bug reproduction on 2026-09-19) can only ever show "—", never a
  misleading 0%. While the date is unset the "Best Sudoku pop-ups" page carries a note:
  "Tracking not yet active — numbers before release are not a baseline."
- **Best Sudoku pop-up tracking page.** A new "Best Sudoku pop-ups" dashboard page (next to
  the launch page) shows shown / accepted / dismissed counts, tap rates, outcome rates, the
  sign-in eligibility rate, and install's real-outcome counts for every pop-up (sign-in
  prompt, first-50 promo, upsell, install). Day trends bucket by US-Eastern calendar day
  (DST-safe), and a rate shows "—" instead of 0%/NaN until it has real data. Pop-up event
  beacons (`/signin-prompt`, `/signin-eligible`, `/promo-first50`, `/first50-congrats`,
  `/upsell`, `/install`, `/popup-outcome`) no longer count toward ordinary pageview/visit
  totals or the top-pages breakdown.
- **Best Sudoku launch page shows campaign source / medium.** A new "Campaign source /
  medium" chart on the Best Sudoku page groups by `utm_source` (e.g. `google`), alongside
  the existing campaign chart (now labeled "Campaign (utm_campaign)") — both now cover the
  Google Ads campaign traffic as well as tagged Reddit links.
- **Nested doughnuts can have any number of rings.** Add, remove, and reorder ring
  dimensions in the chart editor (e.g. site → device → OS → browser) — each becomes another
  ring outward. Beacon charts nest as deep as the data allows; Cloudflare-RUM charts cap at a
  few rings. Clicking any ring still drills to that ring's value.
- **Drill-down on more charts.** "Open as filtered page" now works from the **site × device**
  breakdown chart (drills to the clicked site or device) and from the **pageviews-over-time**
  chart (opens a page zoomed to that single day).

### Changed
- **Touch gestures on charts: tap to read, hold to drill.** On a touchscreen a short tap now
  just shows the datapoint's tooltip, and a half-second press-and-hold opens the "open as
  filtered page" menu (with a small haptic tick). Mouse behaviour is unchanged — a click still
  drills straight away.

### Fixed
- **You can scroll the dashboard by dragging anywhere on a chart again.** Cards that were
  draggable disabled touch-scrolling across the *whole* card on Android, so scrolling only
  worked from the page margin. Drag-to-rearrange is now switched off on touchscreens (it was
  only ever off on narrow ones, so large phones and tablets were affected); mouse users keep it.
- **Tapping a chart no longer flashes a blue highlight box** over it, and holding no longer pops
  the browser's own context menu on top of the drill menu.
- **On phones, the drill-down menu is now a bottom sheet and never covers the chart.** It was
  anchored at your fingertip, sitting right on top of the data (and its tooltip) you'd just
  tapped. On narrow screens it now slides up from the bottom with a dimming backdrop; on
  desktop it opens beside the point you clicked and stays fully on-screen near an edge.
- **Tapping a chart no longer leaves a tooltip stuck under the drill menu.** On touch, a
  browser's synthetic mouse event could re-show the tooltip in the instant between the tap and
  the menu opening; the tooltip is now switched off in the same moment the tap is handled.
- **Trend charts now show every day in the range.** Days with no traffic are plotted as zero
  instead of being left out, so a 4-day range no longer collapses into a 2-point line that
  looks like a 2-day range — gaps are visible as gaps.
- **"Hide my visits" and "Hide self-referrals" now apply to beacon charts too.** They were
  silently ignored on every beacon chart, so beacon and Cloudflare-RUM charts disagreed on the
  same traffic. Beacon numbers will read lower now — your own visits are finally excluded there
  as well.
- **The drill-down menu no longer overlaps the chart's hover tooltip — and hover stays
  smooth.** Only the chart you drilled hides its tooltip while its menu is open (other charts
  are untouched), and the hover state is cleared on every toggle, so a tooltip can never get
  stuck showing a stale value.
- **A stray drill can no longer silently blank the Overview, Beacon, or Best Sudoku launch
  pages.** Those canonical pages now drop any persistent page-level drill-down on load — so
  a filter written into the config by another tool can't quietly narrow a whole page to a
  value it has no data for (which was making the launch page show nothing).

### Added
- **Campaign / subreddit attribution.** New beacon dimensions — **Campaign** (utm), Source,
  and Medium — so links tagged per source (e.g. one `utm_campaign` per subreddit) are
  attributed even when the referrer is stripped. The Best Sudoku launch page gains a "By
  subreddit (tagged link)" chart; you can also group/drill any beacon chart by these.
  (Requires the companion gss-beacon campaign-tags update + its one-time DB migration.)
- **Zoom any chart.** An expand button grows the chart itself — same element, same aspect
  ratio — from its spot to a centered panel filling most of the screen, animated both ways.
  Close with the button (now a zoom-out), by clicking outside, or Esc.

### Fixed
- **"Sync all pages" no longer wipes a page's site filter.** It now shares only the date
  range across pages; each page keeps its own site selection. Previously it also synced the
  site filter, so changing a filter anywhere could overwrite a purpose-built page's sites
  (e.g. Best Sudoku's beacon filter) and leave it stuck showing no data at any date.
- **The drill-down menu stays with its chart.** "Open as filtered page" is now anchored to
  the page, so scrolling no longer leaves it stranded over a different chart.
- **Range slider is usable on touch.** The date-range slider now has − / + stepper buttons
  to nudge one step at a time, plus a taller slider and a larger thumb, so you can land on
  the exact span instead of fighting the tiny drag steps on a phone.
- **Consistent chart colors.** A value now keeps the same color across every chart and page
  — "desktop"/"mobile" and "new"/"returning" no longer swap colors based on sort order.
  Region and country charts switch to a single brand-hue gradient (most opaque = highest,
  fading down the list) instead of a rainbow.
- **Tooltips work on touch.** Tapping a data point on mobile now shows its tooltip: line
  charts get a much larger tap target, and a tap that doesn't drill keeps its tooltip up
  instead of clearing it.
- **RUM charts fail gracefully when the analytics API stalls.** The RUM endpoint now bounds
  the Cloudflare GraphQL call with a timeout and reports a clean, retryable error instead of
  hanging until the platform returns a raw 502 page.

## [0.2.0] — 2026-07-21

### Fixed
- **Drill-down menu no longer collides with the chart tooltip.** Clicking (or tapping) a
  chart value now dismisses the hover tooltip as the "Open as filtered page" menu opens, so
  the two no longer overlap — most noticeable on touch, where a tap triggered both at once.
- **Best Sudoku launch page is now fully beacon-backed.** When built by duplicating the
  RUM "Overview" page, half its charts queried Cloudflare RUM — which has almost no Best
  Sudoku data (the site is behind Access; the beacon is the real source) — and rendered
  empty. Every chart on the page now reads the bot-free beacon, filtered to the Best
  Sudoku beacon tags (web + app), and new charts added there default to the beacon too. A
  one-time migration repairs already-saved dashboards, and "Restore default charts" on that
  page re-switches every chart to the beacon (keeping your layout) rather than reverting to
  the RUM charts.
- **Beacon stat tiles no longer undercount.** A beacon stat / percentage now reflects the
  full matching set instead of only the top-N rows it charted, so its total is right even
  when there's a long tail of regions, cities, or referrers.
- **"Restore default charts" now respects the page.** It used to rebuild every page with the
  RUM "Overview" charts; a beacon page (or a drill-down off one) now comes back with beacon
  charts instead of empty Cloudflare ones, and each drill-down restores to the data source
  it was using.
- **Geo charts stay consistent with each other.** Referrer/subreddit/device/screen charts
  no longer drop visits with a blank value — they bucket them as "(direct)" / "(none)" — so
  a day of direct visits no longer shows a full map but an empty referrer chart. Every
  visit is now counted in every geo chart.
- **Your dashboard settings now actually persist.** A load-time bug discarded every saved
  configuration and silently reverted the dashboard to defaults on each visit — so filter,
  layout, and page changes never survived a reload. Your saved state is durable again.
- **First page load no longer shows briefly inflated numbers.** RUM charts now wait
  for the real-host allow-list before their first fetch, so dev/preview traffic is
  never counted — not even for the split second before the site list loads.

### Added
- **Pin your own default charts.** Each chart has a "Set as default" option (★) in its ⋯
  menu; "Restore default charts" then keeps the charts you've pinned and drops the rest,
  falling back to the factory set only when nothing is pinned.
- **Beacon charts can break down by a second dimension.** Nested-doughnut and stacked-bar
  charts now work on the beacon dataset (e.g. site × device), matching what RUM already
  offered — the chart editor exposes "Break down by" for beacon charts too.
- **Relative date ranges stay relative.** "Last 7d / 24h / …" now recomputes to a fresh
  window on every load instead of freezing to the moment you set it; exact calendar ranges
  are still kept as-is.
- **Range slider replaces the day chips.** One control opens a vertical slider spanning
  the whole window — hours (1h–23h) at the bottom, days (1d–30d) at the top — so you can
  dial in any span from "last hour" to "last month" without typing.
- **"Sync all pages" toggle.** When on, every page shares the same date range *and* site
  selection — change the filter on one page and they all match. Turn it off for independent
  per-page filters. (Drill-down pages keep their own drill constraints either way.)
- **"Best Sudoku launch" dashboard page** — a beacon page pre-filtered to Best Sudoku
  traffic (web + app) showing where visitors come from (referrers + subreddit), geo,
  device, web-vs-app, and new-vs-returning. Added automatically via a one-time migration.
- **"Referrer path" dimension** (beacon dataset) — chart the referrer's path, e.g. which
  subreddit sent a visit, alongside the referrer host; click-to-drill-down works on it too
  (drill a referrer, then see its subreddit breakdown).

## [0.1.0] — 2026-07-05

First public release — the dashboard as currently deployed at
`stats.goodstuff.software`.

### Added
- **Custom bot-free analytics dashboard.** A movable/resizable grid of charts over
  Cloudflare RUM (human-only) data, with the API token held server-side so it never
  reaches the browser.
- **Durable, multi-page dashboards.** Layout and chart definitions persist in
  Cloudflare KV (not `localStorage`), with multiple pages, per-page filters, and
  per-chart filter overrides.
- **Geo beacon dataset.** True sub-country region / city / ISP and a visitor map,
  sourced from the companion `gss-beacon` (Cloudflare RUM is country-only).
- **Auto-built site filter.** A single multi-select of sites and subdomains, built
  live from the data, that merges each site's RUM and beacon identifiers and folds
  alias hosts (HTTP redirect or `rel="canonical"`) into their canonical site.
- **Click-to-drill-down.** Clicking any chart value opens a new page filtered to it
  (device, referrer, location, and more), titled by the value.
- **Owner-visit exclusion.** Hide your own traffic by browser+OS, plus a per-device
  "exclude this device" opt-out that covers every site (first-party cookie for the
  same domain, server-side IP list for others).
- **Dev / preview traffic excluded** from both the site picker and every number.
- **Smart date range** — type spans like `7d` / `24h` / `2w` or pick exact dates.
- **Cloudflare Access lockdown** (owner-only) with a session-expiry re-sign-in prompt.
- **Light / dark theme** matching the Good Stuff Software brand.
