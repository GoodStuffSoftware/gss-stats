-- Database gss-budget, binding BUDGET_DB. Budget > Assets: the bank's APY on a linked deposit account (written only by the banks Worker,
-- from accounts[].apy on /accounts/get and /liabilities/get), and a person's saved yearly rate and can't-withdraw choice per asset.
-- withdrawable: NULL = automatic (src/lib/budget/assets.ts noWithdrawDefault), 1 = can withdraw, 0 = can't withdraw. rate_bp: NULL = none
-- saved; basis points, -2000..3000 (whatIf.ts RETURN_MIN..RETURN_MAX). Only the Assets PATCH and POST routes write withdrawable and
-- rate_bp; the banks Worker and the statement load never name them, so a re-sync or re-import never overwrites them.
-- APPLY RULE: by hand at landing, never in CI, after a Time Travel bookmark (npx wrangler d1 time-travel info gss-budget) and one
-- `migrations list` read showing only 0014_asset_rates.sql pending. Apply BEFORE the merge to main: that merge deploys the banks Worker
-- (its refresh UPDATE names apy_bp; a missing column fails the whole batch and stops balance and liabilities updates) and then Pages
-- (the assets read names all five columns). gss-budget is shared by Preview and Production.
-- Additive: five nullable columns, no rebuild, no row rewrite, no seed rows. D1 cost: schema rows only.
ALTER TABLE bank_accounts ADD COLUMN apy_bp INTEGER CHECK (apy_bp IS NULL OR (typeof(apy_bp) = 'integer' AND apy_bp BETWEEN 0 AND 10000));
ALTER TABLE bank_account_assets ADD COLUMN withdrawable INTEGER CHECK (withdrawable IS NULL OR withdrawable IN (0,1));
ALTER TABLE bank_account_assets ADD COLUMN rate_bp INTEGER CHECK (rate_bp IS NULL OR (typeof(rate_bp) = 'integer' AND rate_bp BETWEEN -2000 AND 3000));
ALTER TABLE manual_assets ADD COLUMN withdrawable INTEGER CHECK (withdrawable IS NULL OR withdrawable IN (0,1));
ALTER TABLE manual_assets ADD COLUMN rate_bp INTEGER CHECK (rate_bp IS NULL OR (typeof(rate_bp) = 'integer' AND rate_bp BETWEEN -2000 AND 3000));
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Revert the code that names these columns first,
-- BANKS WORKER FIRST (its refresh UPDATE names apy_bp), then as ONE batch:
--   ALTER TABLE manual_assets DROP COLUMN rate_bp; ALTER TABLE manual_assets DROP COLUMN withdrawable;
--   ALTER TABLE bank_account_assets DROP COLUMN rate_bp; ALTER TABLE bank_account_assets DROP COLUMN withdrawable;
--   ALTER TABLE bank_accounts DROP COLUMN apy_bp;
--   DELETE FROM d1_migrations WHERE name = '0014_asset_rates.sql';
-- Saved rates and choices are lost; export them first (SELECT, kept outside the repo). Last resort: wrangler d1 time-travel restore
-- gss-budget --bookmark <bookmark taken before 0014> (WHOLE database, Preview and Production share it: every later write is lost).
