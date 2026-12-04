-- 0013: related-email lookup state, per-day lookup spend, the undo stash for review rows a receipt settled, the per-rule opt-in, and
-- the lookup heartbeat (docs/adr/0013-receipts-settle-review.md). Additive only: six new tables, no change to an existing table, so
-- code from before 0013 runs unchanged on it. Every index is built on an empty table, so the migration reads and writes almost nothing.
-- ORDER: apply BEFORE the Pages deploy whose budgetDb hold predicate reads txn_email_lookups and receipt_lookup_beat (a missing
-- table fails the summary read), and before the receipts Worker that writes them.
-- Note: gss-budget is shared by Preview and Production, so applying this for the preview touches production's file.
-- REBUILD HAZARD: txn_email_lookups and receipt_review_applies are FK children of transactions (and receipts, receipt_matches,
-- email_connections); receipt_settle_rules is a child of merchant_rules. A future table rebuild of any parent (drop and recreate, the
-- way 0008 rebuilt receipt_matches) cascades these rows away. Losing the lookup state re-searches the whole backlog and re-pays for
-- it; losing the stash loses Undo; losing the opt-in stops settling for those rules. Any such rebuild must copy these tables out and
-- restore them. receipt_lookup_spend has no FK on purpose, so its cost history survives a connection or a rebuild.
-- receipt_lookup_seen is a child of email_connections; losing it lets the lookup re-send mail it already sent to the model (breaks the
-- at-most-once rule): copy it out and restore it in any rebuild of email_connections.

CREATE TABLE txn_email_lookups (
  txn_id         TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  connection_id  TEXT NOT NULL REFERENCES email_connections(id) ON DELETE CASCADE,
  state          TEXT NOT NULL CHECK (state IN ('pending','found','none','ambiguous','closed')),
  tries          INTEGER NOT NULL DEFAULT 0 CHECK (tries BETWEEN 0 AND 10),
  strikes        INTEGER NOT NULL DEFAULT 0 CHECK (strikes BETWEEN 0 AND 10),
  next_at        TEXT,                                  -- ISO; due when <= now (state 'pending' only)
  first_done_at  TEXT,                                  -- ISO; the first completed search (ends the review hold)
  last_code      TEXT CHECK (last_code IS NULL OR (length(last_code) BETWEEN 1 AND 40 AND last_code GLOB '[a-z_]*' AND last_code NOT GLOB '*[^a-z0-9_]*')),
  listed         INTEGER NOT NULL DEFAULT 0 CHECK (listed >= 0),
  ingested       INTEGER NOT NULL DEFAULT 0 CHECK (ingested >= 0),
  model_calls    INTEGER NOT NULL DEFAULT 0 CHECK (model_calls >= 0),   -- this row's model spend, all tries
  in_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (in_tokens >= 0),
  out_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (out_tokens >= 0),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  CHECK (state <> 'pending' OR next_at IS NOT NULL),
  PRIMARY KEY (txn_id, connection_id)                   -- the hold's NOT EXISTS seeks by txn_id (prefix)
) WITHOUT ROWID;

CREATE TABLE receipt_lookup_spend (
  day            TEXT NOT NULL CHECK (length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),   -- UTC date
  connection_id  TEXT NOT NULL,                         -- no FK: the spend history outlives a connection
  tier           TEXT NOT NULL CHECK (tier IN ('backlog','fresh')),
  rows_searched  INTEGER NOT NULL DEFAULT 0 CHECK (rows_searched >= 0),
  model_calls    INTEGER NOT NULL DEFAULT 0 CHECK (model_calls >= 0),
  in_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (in_tokens >= 0),
  out_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (out_tokens >= 0),
  usd_micros     INTEGER NOT NULL DEFAULT 0 CHECK (usd_micros >= 0),   -- priced with the LOOKUP_USD_PER_MTOK_* vars when written
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (day, connection_id, tier)
) WITHOUT ROWID;

CREATE TABLE receipt_review_applies (
  match_id             INTEGER PRIMARY KEY REFERENCES receipt_matches(id) ON DELETE CASCADE,
  txn_id               TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  receipt_id           TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  prev_category_id     TEXT,                            -- no FK: undo re-checks categories and restores NULL if it is gone
  prev_category_source TEXT NOT NULL CHECK (prev_category_source IN ('rule','auto','none')),
  prev_rule_id         TEXT,                            -- no FK: undo re-checks merchant_rules
  prev_confidence      INTEGER CHECK (prev_confidence IS NULL OR prev_confidence BETWEEN 0 AND 100),
  prev_review_reason   TEXT,
  new_category_id      TEXT NOT NULL,                   -- undo restores only while the row still carries it
  category_basis       TEXT NOT NULL CHECK (category_basis IN ('seller_rule','seller_history','receipt_hint','broad','kept')),
  applied_stamp        TEXT NOT NULL,                   -- transactions.updated_at the settle wrote (informational; undo tests updated_by, see the plan review B1)
  applied_at           TEXT NOT NULL,
  undone_at            TEXT,
  undone_by            TEXT,
  CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
CREATE INDEX idx_rra_txn ON receipt_review_applies (txn_id);          -- "undone before" test and the discover guard
CREATE INDEX idx_rra_receipt ON receipt_review_applies (receipt_id);  -- the FK cascade when a receipt is deleted

CREATE TABLE receipt_settle_rules (
  rule_id   TEXT PRIMARY KEY REFERENCES merchant_rules(id) ON DELETE CASCADE,
  added_at  TEXT NOT NULL,
  added_by  TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE receipt_lookup_beat (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  beat_at  TEXT NOT NULL
);

-- One row per message the lookup sent to the model, written BEFORE the call (Mike 2026-12-04: a message id goes to the model at
-- most once, ever). The live scan, history pass and retry list all skip these ids. Deleted by a purge on disconnect, or with its connection row (FK cascade).
CREATE TABLE receipt_lookup_seen (
  connection_id  TEXT NOT NULL REFERENCES email_connections(id) ON DELETE CASCADE,
  gmail_msg_id   TEXT NOT NULL CHECK (length(gmail_msg_id) BETWEEN 8 AND 32 AND gmail_msg_id NOT GLOB '*[^0-9a-f]*'),
  seen_at        TEXT NOT NULL,                         -- ISO, when the claim was written
  PRIMARY KEY (connection_id, gmail_msg_id)             -- the claim, the dedupe seeks and the cascade all use it
) WITHOUT ROWID;

-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Revert the Pages code (hold predicate) and the
-- receipts Worker code FIRST, take a Time Travel bookmark, then run the SQL between the markers (leading "-- " removed) as ONE
-- batch. Settled rows stay settled (their category and applied link remain; only the undo stash is lost). A test runs it.
-- ROLLBACK-SQL-BEGIN
-- DROP TABLE IF EXISTS receipt_lookup_seen;
-- DROP TABLE IF EXISTS receipt_lookup_beat;
-- DROP TABLE IF EXISTS receipt_settle_rules;
-- DROP TABLE IF EXISTS receipt_review_applies;
-- DROP TABLE IF EXISTS receipt_lookup_spend;
-- DROP TABLE IF EXISTS txn_email_lookups;
-- DELETE FROM d1_migrations WHERE name = '0013_receipt_email_lookup.sql';
-- ROLLBACK-SQL-END
