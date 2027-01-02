-- Database gss-budget, binding BUDGET_DB. Business categories (docs/adr/0015-business-accounts.md), and the banks Worker's synced
-- candidate read by account (docs/adr/0009-bank-links-plaid.md).
-- Categories: two levels. A parent is a federal Schedule C expense line (id 'sc-...', seeded here, tax_line = the line as printed on
-- the 2026 form, Part II and line 30); a child is a finer category a person adds (id 'bu-...', parent_id = an 'sc-' row). The id
-- prefix is the purpose (src/lib/budget/business.ts); 'u-' and the seeded household ids are personal. parent_id has no REFERENCES
-- clause on purpose: SQLite cannot DROP COLUMN a foreign-key column, so the API checks the parent and the CHECK pins the prefixes.
-- idx_txn_recat_sync_acct: idx_txn_recat_sync (0010) led by account_id. The synced candidate read (workers/banks/src/recategorize.ts
-- CANDIDATES) walks it for personal accounts only, so uncategorized business rows cost that read nothing. Same WHERE text as
-- idx_txn_recat_sync (a test pins it): change one, change both.
-- APPLY RULE: by hand at landing, never in CI, while nobody edits Budget: a Time Travel bookmark first
-- (npx wrangler d1 time-travel info gss-budget, saved outside git), one `migrations list` read showing only 0018_business_categories.sql
-- pending (anything else pending: stop), one read of `SELECT COUNT(*) FROM transactions`, then apply IMMEDIATELY before the merge to
-- main: the live code lists every category, so the Schedule C lines show in household pickers until the merge deploys, and the new
-- Worker names idx_txn_recat_sync_acct (without it the synced part fails and logs). Never a probe sweep over production.
-- gss-budget is shared by Preview and Production.
-- Additive: two nullable columns, one small index on categories, one index on transactions, 26 seed rows. No row rewritten.
-- idx_txn_recat_sync stays: a Worker rolled back to 0.107.x names it in INDEXED BY. A later release drops it.
-- D1 budget: the transactions index build reads every transactions row once (about COUNT rows) and writes one entry per unsettled
-- synced row; go ahead only when COUNT is well under what is left of the day's 5,000,000 row reads. The seed writes 26 rows.
ALTER TABLE categories ADD COLUMN parent_id TEXT CHECK (parent_id IS NULL OR (parent_id GLOB 'sc-*' AND id GLOB 'bu-*'));
ALTER TABLE categories ADD COLUMN tax_line TEXT CHECK (tax_line IS NULL OR (id GLOB 'sc-*' AND length(tax_line) BETWEEN 1 AND 4 AND tax_line GLOB '[0-9]*'));
CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_txn_recat_sync_acct ON transactions (account_id, posted_date)
  WHERE statement_end IS NULL AND kind IN ('spend','refund','fee')
    AND (category_id IS NULL OR (needs_review = 1 AND review_reason IN ('low_confidence','hidden_merchant')));
INSERT INTO categories (id, label, sort, tax_line) VALUES
 ('sc-advertising','Advertising',2008,'8'),('sc-car','Car and truck expenses',2009,'9'),
 ('sc-commissions','Commissions and fees',2010,'10'),('sc-contract','Contract labor',2011,'11'),
 ('sc-depletion','Depletion',2012,'12'),('sc-depreciation','Depreciation and section 179',2013,'13'),
 ('sc-benefits','Employee benefit programs',2014,'14'),('sc-insurance','Insurance (other than health)',2015,'15'),
 ('sc-int-mortgage','Interest: mortgage',2016,'16a'),('sc-int-vehicle','Interest: vehicle loan',2017,'16b'),
 ('sc-int-other','Interest: other',2018,'16c'),('sc-legal','Legal and professional services',2019,'17'),
 ('sc-office','Office expense',2020,'18'),('sc-pension','Pension and profit-sharing plans',2021,'19'),
 ('sc-rent-equip','Rent or lease: vehicles, equipment',2022,'20a'),('sc-rent-other','Rent or lease: other property',2023,'20b'),
 ('sc-repairs','Repairs and maintenance',2024,'21'),('sc-supplies','Supplies',2025,'22'),('sc-taxes','Taxes and licenses',2026,'23'),
 ('sc-travel','Travel',2027,'24a'),('sc-meals','Deductible meals',2028,'24b'),('sc-utilities','Utilities',2029,'25'),
 ('sc-wages','Wages',2030,'26'),('sc-energy','Energy efficient buildings',2031,'27a'),('sc-other','Other expenses',2032,'27b'),
 ('sc-home','Business use of home',2033,'30');
--
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Deploy the banks Worker on 0.107.x first (this
-- release's synced read names idx_txn_recat_sync_acct), then Pages on 0.107.x. Export first, outside the repo:
--   SELECT id, category_id FROM transactions WHERE category_id GLOB 'sc-*' OR category_id GLOB 'bu-*';
--   SELECT id, set_category_id FROM merchant_rules WHERE set_category_id GLOB 'sc-*' OR set_category_id GLOB 'bu-*';
--   SELECT * FROM categories WHERE id GLOB 'bu-*';
-- Then as ONE batch:
--   UPDATE transactions SET category_id = NULL WHERE category_id GLOB 'sc-*' OR category_id GLOB 'bu-*';
--   UPDATE merchant_rules SET set_category_id = NULL, review = 1, active = 0 WHERE set_category_id GLOB 'sc-*' OR set_category_id GLOB 'bu-*';
--   DELETE FROM categories WHERE id GLOB 'bu-*'; DELETE FROM categories WHERE id GLOB 'sc-*';
--   DROP INDEX idx_categories_parent; DROP INDEX idx_txn_recat_sync_acct;
--   ALTER TABLE categories DROP COLUMN tax_line; ALTER TABLE categories DROP COLUMN parent_id;
--   DELETE FROM d1_migrations WHERE name = '0018_business_categories.sql';
-- receipt_items.category_hint and receipt proposals are ON DELETE SET NULL, so they clear themselves.
