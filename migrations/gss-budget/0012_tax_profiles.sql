-- Database gss-budget, binding BUDGET_DB. Budget > Assets what-if: a person's tax profile, typed in from last year's W-2 (boxes only;
-- the W-2 itself is never uploaded, so no SSN reaches the site). Read by GET /api/budget/tax-profile and the Compare panel's estimate.
-- APPLY RULE: by hand at landing, never in CI, after a Time Travel bookmark (npx wrangler d1 time-travel info gss-budget) and one
-- `migrations list` read showing only 0012_tax_profiles.sql pending. If 0011_debt_type.sql is still pending, STOP (apply rides every
-- pending file; 0011 has its own landing). Apply BEFORE the merge that deploys code naming tax_profiles. gss-budget is shared by
-- Preview and Production. Additive only: one new table, no index, nothing existing changes, no seed rows. D1 cost: schema rows only.
-- Private: wages and withholding are private data; they never leave the Budget routes (private, no-store) and never enter git or KV.
CREATE TABLE tax_profiles (
  person_id         TEXT PRIMARY KEY REFERENCES people(id),            -- one profile per person; a person with a profile cannot be deleted
  w2_year           INTEGER NOT NULL CHECK (typeof(w2_year) = 'integer' AND w2_year BETWEEN 2020 AND 2100),
  filing_status     TEXT NOT NULL CHECK (filing_status IN ('single','mfj','mfs','hoh')),
  wages_cents       INTEGER NOT NULL CHECK (typeof(wages_cents) = 'integer' AND wages_cents BETWEEN 0 AND 10000000000),        -- W-2 Box 1
  state_wages_cents INTEGER CHECK (state_wages_cents IS NULL OR (typeof(state_wages_cents) = 'integer' AND state_wages_cents BETWEEN 1 AND 10000000000)), -- Box 16
  state_tax_cents   INTEGER CHECK (state_tax_cents IS NULL OR (typeof(state_tax_cents) = 'integer' AND state_tax_cents BETWEEN 0 AND 10000000000)),       -- Box 17
  spouse_id         TEXT REFERENCES people(id),                         -- the other person on a joint return; NULL = none named
  birth_year        INTEGER CHECK (birth_year IS NULL OR (typeof(birth_year) = 'integer' AND birth_year BETWEEN 1900 AND 2100)),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 254),
  CHECK ((state_wages_cents IS NULL) = (state_tax_cents IS NULL)),
  CHECK (state_tax_cents IS NULL OR state_tax_cents <= state_wages_cents),
  CHECK (spouse_id IS NULL OR filing_status = 'mfj'),
  CHECK (spouse_id IS NULL OR spouse_id <> person_id)
) WITHOUT ROWID;
-- ROLLBACK (not a second .sql file: wrangler applies every .sql in this directory). Revert the code that names tax_profiles first,
-- then as ONE batch:
--   DROP TABLE tax_profiles;
--   DELETE FROM d1_migrations WHERE name = '0012_tax_profiles.sql';
