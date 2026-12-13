-- Database gss-budget, binding BUDGET_DB. Budget > Assets: past returns a linked account's own statement or performance page printed,
-- kept as printed. Evidence to read beside the what-if's rate, never an input to it (src/lib/budget/returnEvidence.ts shows them;
-- compareDefaults.ts returnAuto never reads them). Written only by the private load, like debt_terms; no route and no Worker writes here.
-- per_year = the source printed a yearly rate; total = it printed one figure for the whole period. Never converted.
-- as_of NULL = the source printed no date. A range carries its own dates, so its as_of is always NULL.
-- bank_account_id has no cascade, so besides keeping the rows tidy it stops a delete of a bank item whose accounts have saved returns
-- (the delete reaches the account through the cascade in 0005): delete that account's saved returns first.
-- APPLY RULE: by hand at landing, never in CI, after a Time Travel bookmark (npx wrangler d1 time-travel info gss-budget) and one
-- `migrations list` read showing only 0015_asset_returns.sql pending. Apply AFTER the merge is live: the assets read treats a missing
-- table as "no returns". Additive: one table, one index, no rebuild, no seed rows. gss-budget is shared by Preview and Production.
CREATE TABLE asset_returns (
  id              INTEGER PRIMARY KEY,
  bank_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  return_bp       INTEGER NOT NULL CHECK (typeof(return_bp) = 'integer' AND return_bp BETWEEN -10000 AND 100000),
  basis           TEXT NOT NULL CHECK (basis IN ('per_year','total')),
  period          TEXT NOT NULL CHECK (period IN ('1y','3y','5y','10y','since_inception','month','quarter','ytd','range')),
  from_on         TEXT CHECK (from_on IS NULL OR (from_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(from_on) IS from_on)),
  to_on           TEXT CHECK (to_on IS NULL OR (to_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(to_on) IS to_on)),
  as_of           TEXT CHECK (as_of IS NULL OR (as_of GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(as_of) IS as_of)),
  method          TEXT NOT NULL CHECK (method IN ('time_weighted','money_weighted','not_stated')),
  source_label    TEXT NOT NULL CHECK (length(source_label) BETWEEN 1 AND 80),
  read_on         TEXT NOT NULL CHECK (read_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(read_on) IS read_on),
  loaded_at       TEXT NOT NULL,
  loaded_by       TEXT NOT NULL CHECK (length(loaded_by) BETWEEN 1 AND 254),
  CHECK ((period = 'range' AND from_on IS NOT NULL AND to_on IS NOT NULL AND from_on <= to_on AND as_of IS NULL)
      OR (period <> 'range' AND from_on IS NULL AND to_on IS NULL))
);
CREATE UNIQUE INDEX idx_asset_returns_once ON asset_returns
  (bank_account_id, source_label, basis, period, COALESCE(from_on, ''), COALESCE(as_of, to_on, 'read ' || read_on));
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). The code works without the table, so no code
-- revert is needed first. Export the rows (SELECT, kept outside the repo), then as ONE batch:
--   DROP TABLE asset_returns;
--   DELETE FROM d1_migrations WHERE name = '0015_asset_returns.sql';
-- Last resort: wrangler d1 time-travel restore gss-budget --bookmark <bookmark taken before 0015> (WHOLE database: later writes are lost).
