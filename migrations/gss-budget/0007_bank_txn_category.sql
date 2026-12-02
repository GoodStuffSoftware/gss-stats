-- Database gss-budget, binding BUDGET_DB. Plaid's own category on synced rows (docs/adr/0009-bank-links-plaid.md, stage 2 of the
-- bank-sync categorization fix), plus two indexes: one for the history read (match a synced row to past purchases by shown name),
-- one for the re-categorize pass (find the rows still waiting for a category without reading the whole table).
--
-- APPLY RULE: the release writer of 0.93.0 applies it at landing, delegated by the Budget lead on 2026-12-02 (README, Migrations
-- delegation), after a Time Travel bookmark (npx wrangler d1 time-travel info gss-budget), one `migrations list` read (it must
-- list only 0007_bank_txn_category.sql as pending; if anything else is pending, stop: `migrations apply` applies every pending
-- file) and one `SELECT COUNT(*) FROM transactions` read, and BEFORE the merge that deploys the Worker; never CI, and while nobody edits Budget.
-- gss-budget is shared by Preview and Production, so applying this for the preview touches production's file.
--
-- Additive only: six new nullable columns (four on bank_txns, two on bank_items) and two indexes. No table is rebuilt, no
-- row changes, no existing constraint, index or trigger changes. Code from before 0007 never names the new columns, so it runs
-- unchanged against either state; the 0.93.0 Worker names them on every bank_txns read and write, so apply 0007 BEFORE
-- the Worker deploys (a merge to main deploys it).
-- D1 budget: ADD COLUMN writes no rows (SQLite stores the NULL default in the schema), but each of the four bank_txns ADD COLUMNs
-- with a CHECK reads every existing bank_txns row once (SQLite 3.37+ tests the new constraint against existing rows; NULL passes,
-- so no write). The index builds read every transactions row (once per index) and write one entry per row for idx_txn_mname, only
-- one per unsettled row for the partial idx_txn_recat: take one `SELECT COUNT(*) FROM transactions` first and go ahead only when
-- that count is well under what is left of the day's 100,000 row writes and 5,000,000 row reads. Never a probe sweep over production.
--
-- bank_txns.pfc_*: Plaid's personal_finance_category for the transaction, as Plaid sent it (the Worker stores nothing it
-- cannot shape-check, else NULL): primary (e.g. FOOD_AND_DRINK), detailed (e.g. FOOD_AND_DRINK_GROCERIES), confidence_level
-- (VERY_HIGH, HIGH, MEDIUM, LOW, UNKNOWN; the shape is checked, not the list, so a value Plaid adds later cannot abort a sync
-- batch) and the taxonomy version (v1 or v2). NULL = Plaid sent none, or the row was synced before 0007 (stage 2b backfills
-- those). These are category names, never a merchant, an amount or an account number.
-- bank_items.pfc_backfilled_at: when this Item's rows synced before 0007 got their Plaid category fetched; NULL = not yet.
-- bank_items.pfc_backfill_tried_at: when the last backfill attempt for the Item failed or stalled; the Worker waits PFC_RETRY_MS
-- (workers/banks/src/pfcBackfill.ts) before trying it again, which bounds the daily D1 reads of an Item that keeps failing.
ALTER TABLE bank_txns ADD COLUMN pfc_primary TEXT CHECK (pfc_primary IS NULL OR (length(pfc_primary) BETWEEN 1 AND 60 AND pfc_primary NOT GLOB '*[^A-Z_]*'));
ALTER TABLE bank_txns ADD COLUMN pfc_detailed TEXT CHECK (pfc_detailed IS NULL OR (length(pfc_detailed) BETWEEN 1 AND 90 AND pfc_detailed NOT GLOB '*[^A-Z0-9_]*'));
ALTER TABLE bank_txns ADD COLUMN pfc_confidence TEXT CHECK (pfc_confidence IS NULL OR (length(pfc_confidence) BETWEEN 1 AND 20 AND pfc_confidence NOT GLOB '*[^A-Z_]*'));
ALTER TABLE bank_txns ADD COLUMN pfc_version TEXT CHECK (pfc_version IS NULL OR (length(pfc_version) BETWEEN 2 AND 3 AND pfc_version GLOB 'v[0-9]*' AND pfc_version NOT GLOB 'v*[^0-9]*'));
ALTER TABLE bank_items ADD COLUMN pfc_backfilled_at TEXT;
ALTER TABLE bank_items ADD COLUMN pfc_backfill_tried_at TEXT;

-- The history read (workers/banks/src/apply.ts SQL.history) matches past purchases by merchant_key (idx_txn_merchant) and now also
-- by the shown name, as lower(merchant_name), so a synced row finds purchases filed under the same name with a different key.
-- The query must spell the expression exactly as below for SQLite to use this index.
CREATE INDEX IF NOT EXISTS idx_txn_mname ON transactions (lower(merchant_name));

-- The re-categorize pass (workers/banks/src/recategorize.ts CANDIDATES) reads the rows still waiting for a category: spending kinds
-- with no category, or in review for low_confidence or hidden_merchant. This partial index holds exactly those, so the pass reads
-- rows in proportion to them, not to the whole table (without it the planner scans every spending-kind row, every pass; D1 bills
-- rows read). The query spells the same WHERE terms and names the index (INDEXED BY): change one, change both.
CREATE INDEX IF NOT EXISTS idx_txn_recat ON transactions (posted_date)
  WHERE kind IN ('spend','refund','fee') AND (category_id IS NULL OR (needs_review = 1 AND review_reason IN ('low_confidence','hidden_merchant')));
--
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Additive, so code from before 0007 runs
-- unchanged against either state; roll back only after the code that names these objects is reverted (it would answer 500).
-- Cost: SQLite DROP COLUMN rewrites the table to purge the column, so the block costs about 4 x bank_txns + 2 x bank_items rows
-- written (about 11k at today's size, of the 100,000/day limit); check the day's writes first.
-- Run as ONE batch, in this order (the last statement un-records the migration):
--   DROP INDEX idx_txn_recat;
--   DROP INDEX idx_txn_mname;
--   ALTER TABLE bank_items DROP COLUMN pfc_backfill_tried_at;
--   ALTER TABLE bank_items DROP COLUMN pfc_backfilled_at;
--   ALTER TABLE bank_txns DROP COLUMN pfc_version;
--   ALTER TABLE bank_txns DROP COLUMN pfc_confidence;
--   ALTER TABLE bank_txns DROP COLUMN pfc_detailed;
--   ALTER TABLE bank_txns DROP COLUMN pfc_primary;
--   DELETE FROM d1_migrations WHERE name = '0007_bank_txn_category.sql';
-- Last resort: wrangler d1 time-travel restore gss-budget --bookmark <bookmark taken before 0007> (loses every write after it).
