-- Database gss-budget, binding BUDGET_DB. Plaid's own category on synced rows (docs/adr/0009-bank-links-plaid.md, stage 2 of the
-- bank-sync categorization fix), plus the index the history read needs to match a synced row to past purchases by shown name.
--
-- APPLY RULE: by the Budget lead, by hand (never an agent or CI), AFTER a Time Travel bookmark
-- (npx wrangler d1 time-travel info gss-budget), and while nobody edits Budget. gss-budget is shared by Preview and Production,
-- so applying this for the preview touches production's file.
--
-- Additive only: five new nullable columns (four on bank_txns, one on bank_items) and one index. No table is rebuilt, no
-- row changes, no existing constraint, index or trigger changes. Code from before 0007 never names the new columns, so it runs
-- unchanged against either state; the 0.93.0 Worker names them on every bank_txns read and write, so apply 0007 BEFORE
-- the Worker deploys (a merge to main deploys it).
-- D1 budget: ADD COLUMN touches no rows (SQLite stores the NULL default in the schema). The index build reads every transactions
-- row once and writes one index entry per row: take one `SELECT COUNT(*) FROM transactions` first and go ahead only when that
-- count is well under what is left of the day's 100,000 row writes. Never a probe sweep over production.
--
-- bank_txns.pfc_*: Plaid's personal_finance_category for the transaction, as Plaid sent it (the Worker stores nothing it
-- cannot shape-check, else NULL): primary (e.g. FOOD_AND_DRINK), detailed (e.g. FOOD_AND_DRINK_GROCERIES), confidence_level
-- (VERY_HIGH, HIGH, MEDIUM, LOW, UNKNOWN; the shape is checked, not the list, so a value Plaid adds later cannot abort a sync
-- batch) and the taxonomy version (v1 or v2). NULL = Plaid sent none, or the row was synced before 0007 (stage 2b backfills
-- those). These are category names, never a merchant, an amount or an account number.
-- bank_items.pfc_backfilled_at: when this Item's rows synced before 0007 got their Plaid category fetched; NULL = not yet.
ALTER TABLE bank_txns ADD COLUMN pfc_primary TEXT CHECK (pfc_primary IS NULL OR (length(pfc_primary) BETWEEN 1 AND 60 AND pfc_primary NOT GLOB '*[^A-Z_]*'));
ALTER TABLE bank_txns ADD COLUMN pfc_detailed TEXT CHECK (pfc_detailed IS NULL OR (length(pfc_detailed) BETWEEN 1 AND 90 AND pfc_detailed NOT GLOB '*[^A-Z0-9_]*'));
ALTER TABLE bank_txns ADD COLUMN pfc_confidence TEXT CHECK (pfc_confidence IS NULL OR (length(pfc_confidence) BETWEEN 1 AND 20 AND pfc_confidence NOT GLOB '*[^A-Z_]*'));
ALTER TABLE bank_txns ADD COLUMN pfc_version TEXT CHECK (pfc_version IS NULL OR (length(pfc_version) BETWEEN 2 AND 3 AND pfc_version GLOB 'v[0-9]*' AND pfc_version NOT GLOB 'v*[^0-9]*'));
ALTER TABLE bank_items ADD COLUMN pfc_backfilled_at TEXT;

-- The history read (workers/banks/src/apply.ts SQL.history) matches past purchases by merchant_key (idx_txn_merchant) and now also
-- by the shown name, as lower(merchant_name), so a synced row finds purchases filed under the same name with a different key.
-- The query must spell the expression exactly as below for SQLite to use this index.
CREATE INDEX IF NOT EXISTS idx_txn_mname ON transactions (lower(merchant_name));
--
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Additive, so code from before 0007 runs
-- unchanged against either state; roll back only after the code that names these objects is reverted (it would answer 500).
-- Run as ONE batch, in this order (the last statement un-records the migration):
--   DROP INDEX idx_txn_mname;
--   ALTER TABLE bank_items DROP COLUMN pfc_backfilled_at;
--   ALTER TABLE bank_txns DROP COLUMN pfc_version;
--   ALTER TABLE bank_txns DROP COLUMN pfc_confidence;
--   ALTER TABLE bank_txns DROP COLUMN pfc_detailed;
--   ALTER TABLE bank_txns DROP COLUMN pfc_primary;
--   DELETE FROM d1_migrations WHERE name = '0007_bank_txn_category.sql';
-- Last resort: wrangler d1 time-travel restore gss-budget --bookmark <bookmark taken before 0007> (loses every write after it).
