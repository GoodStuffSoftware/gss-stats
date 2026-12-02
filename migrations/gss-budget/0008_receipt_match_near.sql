-- Database gss-budget, binding BUDGET_DB. The receipt matcher gains a suggestion-only rule, 'near' (a same-family bank row whose amount
-- is off by at most the receipt's tax plus shipping, or 15% of its total: docs/adr/0008-email-receipts.md). receipt_matches.rule has a
-- CHECK that lists the allowed rules, and SQLite cannot change a CHECK with ALTER, so receipt_matches is rebuilt with 'near' added to the
-- list. It also appends one partial index on receipts, idx_rcpt_open_age (connection_id, status, created_at) for the stale sweep and the
-- open-receipts read; no other table changes.
--
-- APPLY RULE: by the Budget lead, by hand (never an agent or CI), AFTER a Time Travel bookmark
-- (npx wrangler d1 time-travel info gss-budget), away from the receipts Worker cron (it runs at :23 past every hour, UTC) and the banks
-- Worker's sync, and while nobody edits Budget. ORDER: apply this BEFORE the code that writes rule 'near' deploys (the receipts Worker
-- would otherwise fail its match upsert on the CHECK). Old code keeps working on the new schema: it never writes 'near'.
-- Private data never lives in this file; schema only.
-- D1 budget: 5M rows read and 100,000 rows written per day (UTC), shared with the live site. The file reads each match row about five
-- times (count, copy, restore, two guard compares) and writes each one up to 5 times (copy, table row, the UNIQUE (receipt_id, txn_id) index, idx_match_txn,
-- idx_match_applied for an applied one), so about 5M and 5M row operations for M match rows plus a few schema rows; the rollback block costs the same.
-- The idx_rcpt_open_age build adds one read of every receipts row and one write per open (unmatched or suggested) receipt.
-- Take one count of receipt_matches first (SELECT count(*) FROM receipt_matches) and go ahead only if 5M is well under what is left
-- of the day's writes. Never a probe sweep over production. gss-budget is shared by Preview and Production.
--
-- Facts the order below relies on (the 0006 header explains them for D1; restated for this one table):
--   * receipt_matches is a CHILD table only: REFERENCES receipts(id) ON DELETE CASCADE and REFERENCES transactions(id) ON DELETE CASCADE,
--     and no table, view or trigger elsewhere refers to it (a test checks the stored DDL of every object). Dropping a child fires no
--     foreign key action and no trigger, so no receipt, receipt_item or transaction is touched and nothing cascades.
--   * Dropping the table drops idx_match_txn, idx_match_applied and trg_match_applied_gone; all three are re-created BYTE-IDENTICAL to
--     0006 (same names, same columns). The banks Worker's recategorize guard reads receipt_matches by txn_id through idx_match_txn
--     (SEARCH m USING COVERING INDEX idx_match_txn (txn_id=?)); a test pins that plan after this file.
--   * Foreign keys are on in D1 and a script cannot turn them off; no rename is used (the table is re-created under its own name),
--     so no legacy_alter_table or trigger-rewrite questions arise.
--   * The table is created column-for-column as in 0006: only the rule CHECK differs (it also allows 'near'). Rows keep their ids
--     (id INTEGER PRIMARY KEY, copied explicitly) and every value.
--   * Restoring uses INSERT, which fires no AFTER DELETE trigger. categories is never touched, so the SET NULL column
--     (proposed_category_id) is copied and restored with its value.
--
-- Safety nets in this file, in order: (1) a precheck that fails the file, before anything changes, if receipt_matches already allows
-- 'near' (so a second run cannot copy and restore for nothing); (2) row counts and a full-content EXCEPT compare of the restored table
-- against its copy, written into a CHECK table whose failed INSERT aborts the file; (3) the copy (_m8_matches) is dropped only AFTER
-- that guard, so a guard failure leaves every original row in _m8_matches. A failed statement fails the whole file (local D1 applies a
-- migration file atomically, see the 0006 header; production cannot be rehearsed, hence the bookmark).

-- 1. Precheck (fails the file before any change) and the guard table.
CREATE TABLE _m8_check (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO _m8_check (ok)
  SELECT NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'receipt_matches' AND sql LIKE '%''near''%');

-- 2. Counts for the guard, then the rows copied aside.
CREATE TABLE _m8_counts AS SELECT
  (SELECT count(*) FROM receipt_matches) AS m,
  (SELECT count(*) FROM receipt_matches WHERE status = 'applied') AS a;
CREATE TABLE _m8_matches AS SELECT id, receipt_id, txn_id, group_key, rule, share_cents, score, status, proposed_category_id, txn_updated_at,
  created_at, decided_at, decided_by FROM receipt_matches;

-- 3. Drop it (with idx_match_txn, idx_match_applied and trg_match_applied_gone).
DROP TABLE receipt_matches;

-- 4. receipt_matches, its two indexes and the trigger: verbatim from 0006, except the rule list gains 'near'.
CREATE TABLE receipt_matches (
  id             INTEGER PRIMARY KEY,
  receipt_id     TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  txn_id         TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,                     -- a deleted load row drops its matches
  group_key      TEXT NOT NULL CHECK (length(group_key) BETWEEN 1 AND 40),                        -- rows of one split proposal share it
  rule           TEXT NOT NULL CHECK (rule IN ('exact','split_charges','split_receipts','refund','decline_retry','near')),
  share_cents    INTEGER NOT NULL CHECK (typeof(share_cents) = 'integer' AND share_cents BETWEEN -100000000 AND 100000000),
  score          INTEGER NOT NULL CHECK (typeof(score) = 'integer' AND score BETWEEN 0 AND 100),
  status         TEXT NOT NULL CHECK (status IN ('suggested','applied','rejected','superseded')),
  proposed_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  txn_updated_at TEXT NOT NULL,                                                                   -- the row's updated_at when proposed
  created_at     TEXT NOT NULL,
  decided_at     TEXT,
  decided_by     TEXT,
  UNIQUE (receipt_id, txn_id)
);
CREATE INDEX idx_match_txn     ON receipt_matches (txn_id, status);
CREATE UNIQUE INDEX idx_match_applied ON receipt_matches (txn_id) WHERE status = 'applied';
CREATE TRIGGER trg_match_applied_gone AFTER DELETE ON receipt_matches
WHEN OLD.status = 'applied'
BEGIN
  UPDATE receipts SET status = 'unmatched', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'db:match_deleted'
   WHERE id = OLD.receipt_id AND status = 'applied'
     AND NOT EXISTS (SELECT 1 FROM receipt_matches m WHERE m.receipt_id = OLD.receipt_id AND m.status = 'applied');
END;

-- 5. Restore.
INSERT INTO receipt_matches (id, receipt_id, txn_id, group_key, rule, share_cents, score, status, proposed_category_id, txn_updated_at,
  created_at, decided_at, decided_by)
  SELECT id, receipt_id, txn_id, group_key, rule, share_cents, score, status, proposed_category_id, txn_updated_at,
  created_at, decided_at, decided_by FROM _m8_matches;

-- 6. Guard: same counts as before the drop, and no copied row missing or different. A failed CHECK fails the INSERT and so the file.
INSERT INTO _m8_check (ok)
  SELECT (SELECT count(*) FROM _m8_matches) = c.m AND (SELECT count(*) FROM receipt_matches) = c.m
     AND (SELECT count(*) FROM receipt_matches WHERE status = 'applied') = c.a
     AND (SELECT count(*) FROM (SELECT * FROM _m8_matches EXCEPT SELECT id, receipt_id, txn_id, group_key, rule, share_cents, score, status, proposed_category_id, txn_updated_at,
            created_at, decided_at, decided_by FROM receipt_matches)) = 0
  FROM _m8_counts c;

-- 7. Clean up (only reached when the guard passed).
DROP TABLE _m8_check;
DROP TABLE _m8_counts;
DROP TABLE _m8_matches;
-- 8. Additive (after the reviewed DDL above): the re-match reads must not touch suggested receipts that wait for review. This index lets
-- the stale sweep and the grace branch of the open-receipts read seek by (status, created_at), so a waiting suggestion costs no reads.
CREATE INDEX idx_rcpt_open_age ON receipts (connection_id, status, created_at) WHERE status IN ('unmatched','suggested');

--
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Code from before 0008 runs unchanged on 0008, so
-- reverting code needs no schema rollback. Roll back only after the code that writes 'near' is reverted, with a Time Travel bookmark
-- first. The SQL between the two markers (leading "-- " removed) is ONE batch: it deletes the 'near' rows (suggestions only; a near
-- match a person applied is unlinked, and the trigger sets its receipt back to unmatched), then does the same copy aside / drop /
-- re-create dance back to 0006's DDL text and un-records the migration so a later `migrations apply` runs 0008 again. A test runs it.
-- Last resort: wrangler d1 time-travel restore gss-budget --bookmark <bookmark taken before 0008> (loses every write after it).
-- ROLLBACK-SQL-BEGIN
-- DELETE FROM receipt_matches WHERE rule = 'near';
-- CREATE TABLE _m8_matches AS SELECT id, receipt_id, txn_id, group_key, rule, share_cents, score, status, proposed_category_id, txn_updated_at,
--   created_at, decided_at, decided_by FROM receipt_matches;
-- DROP TABLE receipt_matches;
-- CREATE TABLE receipt_matches (
--   id             INTEGER PRIMARY KEY,
--   receipt_id     TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
--   txn_id         TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,                     -- a deleted load row drops its matches
--   group_key      TEXT NOT NULL CHECK (length(group_key) BETWEEN 1 AND 40),                        -- rows of one split proposal share it
--   rule           TEXT NOT NULL CHECK (rule IN ('exact','split_charges','split_receipts','refund','decline_retry')),
--   share_cents    INTEGER NOT NULL CHECK (typeof(share_cents) = 'integer' AND share_cents BETWEEN -100000000 AND 100000000),
--   score          INTEGER NOT NULL CHECK (typeof(score) = 'integer' AND score BETWEEN 0 AND 100),
--   status         TEXT NOT NULL CHECK (status IN ('suggested','applied','rejected','superseded')),
--   proposed_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
--   txn_updated_at TEXT NOT NULL,                                                                   -- the row's updated_at when proposed
--   created_at     TEXT NOT NULL,
--   decided_at     TEXT,
--   decided_by     TEXT,
--   UNIQUE (receipt_id, txn_id)
-- );
-- CREATE INDEX idx_match_txn     ON receipt_matches (txn_id, status);
-- CREATE UNIQUE INDEX idx_match_applied ON receipt_matches (txn_id) WHERE status = 'applied';
-- CREATE TRIGGER trg_match_applied_gone AFTER DELETE ON receipt_matches
-- WHEN OLD.status = 'applied'
-- BEGIN
--   UPDATE receipts SET status = 'unmatched', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'db:match_deleted'
--    WHERE id = OLD.receipt_id AND status = 'applied'
--      AND NOT EXISTS (SELECT 1 FROM receipt_matches m WHERE m.receipt_id = OLD.receipt_id AND m.status = 'applied');
-- END;
-- INSERT INTO receipt_matches SELECT * FROM _m8_matches;
-- DROP TABLE _m8_matches;
-- DROP INDEX IF EXISTS idx_rcpt_open_age;
-- DELETE FROM d1_migrations WHERE name = '0008_receipt_match_near.sql';
-- ROLLBACK-SQL-END
