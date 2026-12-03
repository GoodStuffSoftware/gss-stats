-- Database gss-budget, binding BUDGET_DB. A person's choice of a debt's type (Assets: Debts table, interest chart).
-- NULL = derived at read time (src/lib/budget/debtType.ts debtTypeOf: bank subtype, account kind, name). Only PATCH /api/budget/debts/:id
-- writes these columns; the statement load (sqlFile.ts) and the banks Worker never name them, so a re-import or re-sync never overwrites the choice.
-- APPLY RULE: by hand at landing, after a Time Travel bookmark and one `migrations list` read showing only 0011 pending; BEFORE the merge that
-- deploys code reading debt_type (the debts read names the column; a missing column fails every debts read). gss-budget is shared by Preview and Production.
-- Additive: three nullable columns, no rebuild, no row rewrite. D1 cost: schema rows only.
ALTER TABLE accounts ADD COLUMN debt_type TEXT CHECK (debt_type IS NULL OR debt_type IN
  ('mortgage','home_equity','auto','student','card','line_of_credit','personal','loan','other'));
ALTER TABLE accounts ADD COLUMN debt_type_by TEXT CHECK (debt_type_by IS NULL OR length(debt_type_by) BETWEEN 1 AND 254);
ALTER TABLE accounts ADD COLUMN debt_type_at TEXT;
-- ROLLBACK (not a second .sql file): revert the code that names these columns first, then as ONE batch:
--   ALTER TABLE accounts DROP COLUMN debt_type_at; ALTER TABLE accounts DROP COLUMN debt_type_by; ALTER TABLE accounts DROP COLUMN debt_type;
--   DELETE FROM d1_migrations WHERE name = '0011_debt_type.sql';
