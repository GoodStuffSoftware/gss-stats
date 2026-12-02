-- Database gss-budget, binding BUDGET_DB. Bounds the banks Worker's hourly statement-row re-categorize pass (docs/adr/0009-bank-links-plaid.md,
-- "Amended 0.94.0 (capped statement pass)"): a one-row cursor table, two partial indexes that split the unsettled rows by kind of source, and two partial
-- indexes of history evidence (the manual- and rule-filed spending rows) by merchant key and by shown name.
--
-- APPLY RULE: whoever lands 0.94.0 applies it, after a Time Travel bookmark (npx wrangler d1 time-travel info gss-budget), one
-- `migrations list` read (it must list only 0010_recat_state.sql as pending; if anything else is pending, stop: `migrations apply`
-- applies every pending file) and one read of `SELECT COUNT(*) FROM transactions`, and BEFORE the merge that deploys the Worker (a merge to
-- main deploys it); never CI, and while nobody edits Budget. Numbers 0008 and 0009 belong to other branches; wrangler applies pending
-- files by name, so the gap on this branch is harmless.
--
-- Additive only: one new table, four new indexes. No existing table, column, constraint or index changes (idx_txn_recat stays: a Worker
-- rolled back to an earlier release names it in INDEXED BY).
-- D1 budget: each index build reads every transactions row once (four builds: about 4 x COUNT rows read) and writes one entry per indexed
-- row; take the COUNT first and go ahead only when four times that count is well under what is left of the day's 5,000,000 row reads.
-- Never a probe sweep over production.
-- Ongoing writes: every unsettled row also keeps an entry in idx_txn_recat and in one of idx_txn_recat_sync / idx_txn_recat_stmt; every
-- evidence row keeps one entry in each idx_txn_evid_* (written on insert and delete, and on an update that changes category_id,
-- category_source, kind, merchant_key or merchant_name). A later release drops idx_txn_recat.
--
-- recat_state: where the statement pass resumes (one row, name 'statements'). posted_date + rid = the last statement row it handled
-- (rid = the transactions rowid); both NULL = start from the newest. The pass reads it, handles one window of rows older than that, and
-- writes it back once; when the window comes back short it writes NULL, NULL so the next run wraps to the newest. Dates and a number only.
CREATE TABLE IF NOT EXISTS recat_state (
  name        TEXT PRIMARY KEY CHECK (name IN ('statements')),
  posted_date TEXT CHECK (posted_date IS NULL OR posted_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  rid         INTEGER CHECK (rid IS NULL OR rid > 0),
  updated_at  TEXT NOT NULL,
  CHECK ((posted_date IS NULL) = (rid IS NULL))
);

-- idx_txn_recat_sync: idx_txn_recat (0007) restricted to the rows the Worker's own sync inserted (statement_end IS NULL; INSERT_TXN
-- hardcodes it, only the statement import ever sets it). The synced candidate read (workers/banks/src/recategorize.ts CANDIDATES)
-- names it, so a synced pass never walks statement rows. Same columns and same unsettled-row terms as idx_txn_recat: change one, change both.
CREATE INDEX IF NOT EXISTS idx_txn_recat_sync ON transactions (posted_date)
  WHERE statement_end IS NULL AND kind IN ('spend','refund','fee')
    AND (category_id IS NULL OR (needs_review = 1 AND review_reason IN ('low_confidence','hidden_merchant')));

-- idx_txn_recat_stmt: the same for statement-imported rows (statement_end IS NOT NULL). The statement pass walks a window of it from the
-- cursor, newest first, in (posted_date, rowid) order.
CREATE INDEX IF NOT EXISTS idx_txn_recat_stmt ON transactions (posted_date)
  WHERE statement_end IS NOT NULL AND kind IN ('spend','refund','fee')
    AND (category_id IS NULL OR (needs_review = 1 AND review_reason IN ('low_confidence','hidden_merchant')));

-- idx_txn_evid_key / idx_txn_evid_name: the history evidence (src/lib/budget/history.ts: a spending row a person or a rule filed), by
-- merchant key and by shown name (lower(merchant_name), spelled as HISTORY_SQL spells it). The statement pass (STMT_EVIDENCE_SQL) reads
-- only the first and last STMT_EVIDENCE_ENDS entries of a lookup, in this column order, so its cost does not grow with the merchant.
-- The WHERE text must equal the query's terms exactly (same order inside each IN list), else INDEXED BY fails. HISTORY_SQL spells
-- +kind, so it never uses these. Change one, change both (EVIDENCE in workers/banks/src/recategorize.ts).
CREATE INDEX IF NOT EXISTS idx_txn_evid_key ON transactions (merchant_key, category_id, category_source, kind)
  WHERE category_source IN ('manual','rule') AND category_id IS NOT NULL AND kind IN ('spend','refund','fee');
CREATE INDEX IF NOT EXISTS idx_txn_evid_name ON transactions (lower(merchant_name), category_id, category_source, kind)
  WHERE category_source IN ('manual','rule') AND category_id IS NOT NULL AND kind IN ('spend','refund','fee');
--
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Additive, so earlier code runs unchanged against either
-- state; roll back only after a Worker on 0.93.x is deployed (0.94.0's synced read names idx_txn_recat_sync and its statement part names
-- the rest; dropping them under it fails both parts). Run as ONE batch, in this order (the last statement un-records the migration):
--   DROP INDEX idx_txn_evid_name;
--   DROP INDEX idx_txn_evid_key;
--   DROP INDEX idx_txn_recat_stmt;
--   DROP INDEX idx_txn_recat_sync;
--   DROP TABLE recat_state;
--   DELETE FROM d1_migrations WHERE name = '0010_recat_state.sql';
