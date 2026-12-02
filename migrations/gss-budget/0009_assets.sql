-- Database gss-budget, binding BUDGET_DB. Budget > Assets: a daily balance history for linked accounts (written by the banks Worker's
-- refresh), a person's classification of a linked non-debt account, and manual assets (home, vehicle, other, or a holding no bank link
-- covers) with a dated value history.
--
-- APPLY RULE: the release writer applies it at landing, by hand, never in CI, after a Time Travel bookmark
-- (npx wrangler d1 time-travel info gss-budget) and one `migrations list` read that shows only 0009_assets.sql as pending. If
-- 0008_receipt_match_near.sql is still pending, STOP: `migrations apply` applies every pending file, so it would run 0008 too
-- (coordinate with the receipts session). Apply BEFORE the merge that deploys the banks Worker: its refresh batch names
-- bank_balance_days, and a missing table fails the whole batch, which stops balance and liabilities updates. While nobody edits Budget.
-- gss-budget is shared by Preview and Production, so applying this for the preview touches production's file.
--
-- Additive only: four new tables and one index. No existing table, column, index, trigger or row changes, and nothing is rebuilt,
-- so 0005's cascade warning does not apply. Schema only: no seed rows, and private data never lives in this file.
-- D1 budget: the tables start empty, so applying reads and writes about 0 rows (a few schema rows). Afterwards: about 50 rows written
-- per day by the refresh (about 20 accounts x about 1.2 refreshes x 2 b-trees), plus a handful of person edits. Never a probe sweep.
--
-- Access: the Budget allowlist (BUDGET_ALLOWED_EMAILS) is the only gate; these tables hold balances and typed values, so they are
-- private data and never leave the Budget routes (functions/api/budget/, private, no-store).

-- bank_balance_days: one balance per linked account per UTC day (the debt_balances convention), written only by the banks
-- Worker's refresh in the same batch as the bank_accounts balance UPDATE. Every account in Plaid's answer, debts too (the debt rows
-- are kept for a later trend; today the trend's debts come from statements and typed balances). source = the Plaid call the number came from ('balance' is reserved
-- for the paid /accounts/balance/get, which needs Mike's approval and is not called). Retention: kept (~20 rows/day, ~7k/year);
-- thin rows older than 400 days to the last day of each month once the table passes 50k rows (a later leg).
CREATE TABLE bank_balance_days (
  bank_account_id TEXT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  day             TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(day) IS day),
  balance_cents   INTEGER NOT NULL CHECK (typeof(balance_cents) = 'integer' AND balance_cents BETWEEN -10000000000 AND 10000000000),
  source          TEXT NOT NULL CHECK (source IN ('accounts','liabilities','balance')),
  recorded_at     TEXT NOT NULL,
  PRIMARY KEY (bank_account_id, day)          -- one account's history; the upsert target; leads with the CASCADE child column
) WITHOUT ROWID;
-- The trend read: a day range over every account, answered from the index alone (EXPLAIN-tested).
CREATE INDEX idx_bank_bal_day ON bank_balance_days (day, bank_account_id, balance_cents);

-- bank_account_assets: a person's choices for one linked non-debt account. No row = the defaults (src/lib/budget/assets.ts
-- assetDefaults: Plaid type/subtype -> asset type and tax type; counted). Never a Budget `accounts` row, so it never feeds spending.
-- person_id is read only when the bank account has no Budget account (a mapped account's person is its Budget account's);
-- NULL = shared, as accounts.person_id.
CREATE TABLE bank_account_assets (
  bank_account_id TEXT PRIMARY KEY REFERENCES bank_accounts(id) ON DELETE CASCADE,
  asset_type TEXT CHECK (asset_type IS NULL OR asset_type IN ('cash','savings','investment','retirement')),  -- NULL = default
  tax_type   TEXT CHECK (tax_type IS NULL OR tax_type IN ('taxable','retirement')),                         -- NULL = default
  person_id  TEXT REFERENCES people(id),
  counted    INTEGER NOT NULL DEFAULT 1 CHECK (counted IN (0,1)),   -- 0 = left out of Assets and net worth (the "excluded" flag)
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 254)
) WITHOUT ROWID;

-- manual_assets: what a person types in. Property (home, vehicle, other) is the main use; the four money types are allowed for
-- a holding no bank link covers. Property has no tax type; every money type has one.
CREATE TABLE manual_assets (
  id            TEXT PRIMARY KEY CHECK (id GLOB 'm[0-9a-f]*' AND length(id) = 17 AND substr(id, 2) NOT GLOB '*[^0-9a-f]*'),
  label         TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
  asset_type    TEXT NOT NULL CHECK (asset_type IN ('cash','savings','investment','retirement','property')),
  property_kind TEXT CHECK (property_kind IS NULL OR property_kind IN ('home','vehicle','other')),
  tax_type      TEXT CHECK (tax_type IS NULL OR tax_type IN ('taxable','retirement')),
  person_id     TEXT REFERENCES people(id),                          -- NULL = shared
  archived      INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  sort          INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
  CHECK ((asset_type = 'property') = (property_kind IS NOT NULL)),
  CHECK ((asset_type = 'property') = (tax_type IS NULL))
);
-- manual_asset_values: the edit history. Each dated value is a row; the same day again replaces that day (stamped who/when).
CREATE TABLE manual_asset_values (
  asset_id    TEXT NOT NULL REFERENCES manual_assets(id) ON DELETE CASCADE,
  as_of       TEXT NOT NULL CHECK (as_of GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(as_of) IS as_of),
  value_cents INTEGER NOT NULL CHECK (typeof(value_cents) = 'integer' AND value_cents BETWEEN 0 AND 10000000000),
  entered_at  TEXT NOT NULL,
  entered_by  TEXT NOT NULL CHECK (length(entered_by) BETWEEN 1 AND 254),
  PRIMARY KEY (asset_id, as_of)
) WITHOUT ROWID;
--
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Revert the code that names these tables first,
-- BANKS WORKER FIRST: its refresh batch names bank_balance_days, and a missing table fails the whole batch (balance and liabilities
-- updates stop). Then run as ONE batch, in this order (the last statement un-records the migration):
--   DROP TABLE manual_asset_values;
--   DROP TABLE manual_assets;
--   DROP TABLE bank_account_assets;
--   DROP TABLE bank_balance_days;
--   DELETE FROM d1_migrations WHERE name = '0009_assets.sql';
-- Dropping a table drops its index too. Cost: about the rows held (small). Balance history and typed values are lost, so export
-- them first (SELECT *, kept outside the repo).
-- Last resort: wrangler d1 time-travel restore gss-budget --bookmark <bookmark taken before 0009> (it covers the WHOLE database,
-- Preview and Production share it: every write after the bookmark is lost, not just 0009's objects; use it only inside D1's retention window).
