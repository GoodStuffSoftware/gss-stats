-- Database gss-budget, binding BUDGET_DB. Account purpose (docs/adr/0015-business-accounts.md): personal (household) or business.
-- Household spending, pies, the transactions list and the review count read personal accounts only (budgetDb.ts accountIdsFor);
-- Assets counts business balances in a Business group. Only PATCH /api/budget/banks/accounts/:id writes these columns (the link
-- owner); the statement load and the banks Worker never write them, so a re-import or re-sync never resets a purpose.
-- APPLY RULE: by hand at landing, never in CI, after a Time Travel bookmark and one `migrations list` read showing only
-- 0016_account_purpose.sql pending. Apply BEFORE the merge to main: the banks Worker's accounts read and the Pages reads name purpose.
-- Code from before 0016 never names these columns and runs unchanged. gss-budget is shared by Preview and Production.
-- Additive: three columns (one NOT NULL with a constant default, so no row is rewritten) and one index over the small accounts table.
ALTER TABLE accounts ADD COLUMN purpose TEXT NOT NULL DEFAULT 'personal' CHECK (purpose IN ('personal','business'));
ALTER TABLE accounts ADD COLUMN purpose_by TEXT CHECK (purpose_by IS NULL OR length(purpose_by) BETWEEN 1 AND 254);
ALTER TABLE accounts ADD COLUMN purpose_at TEXT;
CREATE INDEX idx_accounts_purpose ON accounts (purpose, archived, person_id);
-- ROLLBACK (not a second .sql file): revert the code that names these columns first (banks Worker first), then as ONE batch:
--   DROP INDEX idx_accounts_purpose;
--   ALTER TABLE accounts DROP COLUMN purpose_at;
--   ALTER TABLE accounts DROP COLUMN purpose_by;
--   ALTER TABLE accounts DROP COLUMN purpose;
--   DELETE FROM d1_migrations WHERE name = '0016_account_purpose.sql';
-- Purposes are lost; export them first (SELECT id, purpose FROM accounts WHERE purpose <> 'personal', kept outside the repo).
