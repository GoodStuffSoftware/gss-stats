-- Database gss-budget, binding BUDGET_DB. Widens recat_state (0010) so the banks Worker's one-time business backlog walk
-- (docs/adr/0009-bank-links-plaid.md, docs/adr/0015-business-accounts.md) keeps one cursor row per business account beside the
-- statement pass's 'statements' row. 0010 pinned name IN ('statements') and SQLite cannot change a CHECK with ALTER, so the table is
-- rebuilt: rows copied aside, table dropped, re-created under its own name (no rename, as in 0006), rows restored and compared, copy
-- dropped. Every column, type, default and column CHECK is 0010's verbatim, except that name gains NOT NULL (a TEXT PRIMARY KEY lets
-- NULL in, and a CHECK that gives NULL passes). recat_state has no index but its primary key's, and no trigger, view or foreign key
-- in or out, so nothing else is dropped and nothing cascades.
-- Names: 'statements' (the statement pass, unchanged), or 'business_backlog:' + an accounts.id held to accounts.id's own CHECK
-- (0001: first character [a-z0-9-], 1 to 32 characters), so every account's name fits and nothing else does. A backlog row always
-- holds a position: posted_date + rid = the last row the walk handled in that account (rid = the transactions rowid), or
-- '0000-00-00' + 1 = that account is done (BACKLOG_DONE). Never NULL: a missing row means not started (the walk reads STMT_START);
-- a NULL one would restart the walk from the newest. Dates and numbers only.
-- APPLY RULE: by hand at landing, never in CI, while nobody edits Budget, outside UTC minutes :00-:10 (the statement pass writes its
-- cursor then): a Time Travel bookmark first (npx wrangler d1 time-travel info gss-budget, saved outside git), one `migrations list`
-- read showing only 0019_recat_state_backlog.sql pending (anything else pending: stop, `migrations apply` applies every pending file),
-- one read of `SELECT COUNT(*) FROM recat_state`, then apply, BEFORE the merge to main (the new Worker's walk writes business_backlog
-- names; without 0019 its cursor write fails the CHECK, it logs recategorize_backlog and reads the same window again each day).
-- Code from before 0019 runs unchanged between apply and deploy: it only reads and upserts the 'statements' row (STMT_CURSOR_SQL,
-- STMT_CURSOR_WRITE) by the same primary key, and that row keeps its values. gss-budget is shared by Preview and Production.
-- D1 runs the file and its d1_migrations row as one request (docs/adr/0001-ads-read-store.md). Were it not atomic, a failed guard
-- stops the file with the rows still in _m19_recat; restore the bookmark.
-- D1 budget: recat_state holds one row today (at most 1 + the business accounts later): a few dozen rows read and written in all,
-- schema rows included. transactions is not touched. Never a probe sweep over production.
CREATE TABLE _m19_check (ok INTEGER NOT NULL CHECK (ok = 1));
CREATE TABLE _m19_recat AS SELECT name, posted_date, rid, updated_at FROM recat_state;
DROP TABLE recat_state;
CREATE TABLE recat_state (
  name        TEXT NOT NULL PRIMARY KEY CHECK (name = 'statements' OR (name GLOB 'business_backlog:[a-z0-9-]*' AND length(name) BETWEEN 18 AND 49)),
  posted_date TEXT CHECK (posted_date IS NULL OR posted_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  rid         INTEGER CHECK (rid IS NULL OR rid > 0),
  updated_at  TEXT NOT NULL,
  CHECK ((posted_date IS NULL) = (rid IS NULL)),
  CHECK (name = 'statements' OR rid IS NOT NULL)
);
INSERT INTO recat_state (name, posted_date, rid, updated_at) SELECT name, posted_date, rid, updated_at FROM _m19_recat;
INSERT INTO _m19_check (ok)
  SELECT (SELECT count(*) FROM recat_state) = (SELECT count(*) FROM _m19_recat)
     AND (SELECT count(*) FROM (SELECT name, posted_date, rid, updated_at FROM _m19_recat
            EXCEPT SELECT name, posted_date, rid, updated_at FROM recat_state)) = 0;
DROP TABLE _m19_recat;
DROP TABLE _m19_check;
--
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Deploy a banks Worker without the walk first
-- (0.108.x): this release's walk writes business_backlog names, which 0010 refuses. Export the cursor rows first, outside the repo:
--   SELECT name, posted_date, rid, updated_at FROM recat_state WHERE name <> 'statements';
-- The SQL between the two markers (leading "-- " removed) is ONE batch; a test runs it. It keeps the 'statements' row, drops the
-- cursor rows (0010's CHECK refuses them; re-applying 0019 and re-inserting the export restores them, else each walk restarts from the
-- newest and re-reads only rows still waiting), re-creates 0010's DDL text and un-records 0019 so `migrations apply` runs it again.
-- ROLLBACK-SQL-BEGIN
-- CREATE TABLE _m19_recat AS SELECT name, posted_date, rid, updated_at FROM recat_state WHERE name = 'statements';
-- DROP TABLE recat_state;
-- CREATE TABLE IF NOT EXISTS recat_state (
--   name        TEXT PRIMARY KEY CHECK (name IN ('statements')),
--   posted_date TEXT CHECK (posted_date IS NULL OR posted_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
--   rid         INTEGER CHECK (rid IS NULL OR rid > 0),
--   updated_at  TEXT NOT NULL,
--   CHECK ((posted_date IS NULL) = (rid IS NULL))
-- );
-- INSERT INTO recat_state (name, posted_date, rid, updated_at) SELECT name, posted_date, rid, updated_at FROM _m19_recat;
-- DROP TABLE _m19_recat;
-- DELETE FROM d1_migrations WHERE name = '0019_recat_state_backlog.sql';
-- ROLLBACK-SQL-END
