/// <reference types="@cloudflare/workers-types" />
//
// The Assets summary read (GET /api/budget/assets): linked bank accounts that are assets, typed-in (manual) assets, and the
// debts, in one db.batch plus one separate read (the saved returns). The model (defaults, person rule, totals) is src/lib/budget/assets.ts; the shapes are in types.ts.

import { LOOKBACK_DAYS, assetDefaults, computeTotals, filterByPerson, noWithdrawDefault, resolvePerson, shapeTrend, type TrendSeries } from '../../src/lib/budget/assets'
import type { AccountKind, AssetReturn, AssetRow, AssetTrendResponse, AssetsResponse, AssetType, TaxType } from '../../src/lib/budget/types'
import { findDebtDuplicates } from '../../src/lib/budget/debtType'
import { MAX_RANGE_DAYS } from '../../src/lib/budget/viewState'
import { DEBT_SCOPE_SQL, LOAN_PAYMENTS_SQL, assertPerson, debtsStatements, lastFullMonths, mapDebts } from './budgetDb'

type Row = Record<string, unknown>
const str = (v: unknown): string => String(v)
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const setOrNull = (v: unknown): boolean | null => (v === null || v === undefined ? null : Number(v) === 1)

/**
 * Linked non-debt accounts with the person's choices (bank_account_assets) and the Budget account they map to. Never returns
 * owner_email: `mine` (0/1) says whether the asking user owns the Item. ?1 = the asking user's email, lower-cased.
 */
export const LINKED_SQL = `SELECT b.id, b.name, b.mask, b.type, b.subtype, b.balance_cents, b.balance_as_of, b.account_id,
       a.kind AS budget_kind, a.person_id AS budget_person, a.label AS budget_label, a.purpose AS budget_purpose,
       x.asset_type, x.tax_type, x.person_id AS asset_person, x.counted, x.withdrawable, x.rate_bp, b.apy_bp, i.status, (i.owner_email = ?1) AS mine
FROM bank_accounts b JOIN bank_items i ON i.id = b.item_id
LEFT JOIN accounts a ON a.id = b.account_id LEFT JOIN bank_account_assets x ON x.bank_account_id = b.id
WHERE i.status IN ('active','needs_reconnect','pending_disconnect') AND b.type IN ('depository','investment')`

/** Every live manual asset with its newest value (a PK search on manual_asset_values); an asset with no value yet has NULLs. */
export const MANUAL_LATEST_SQL = `SELECT m.id, m.label, m.asset_type, m.property_kind, m.tax_type, m.person_id, m.withdrawable, m.rate_bp, v.as_of, v.value_cents
FROM manual_assets m
LEFT JOIN manual_asset_values v ON v.asset_id = m.id AND v.as_of = (SELECT MAX(v2.as_of) FROM manual_asset_values v2 WHERE v2.asset_id = m.id)
WHERE m.archived = 0 ORDER BY m.sort, m.created_at, m.id`

/** The Budget accounts a bank link feeds (sync on) whose link the asking user owns. ?1 = their email, lower-cased. */
export const OWNED_SYNC_SQL = `SELECT a.account_id FROM bank_accounts a JOIN bank_items i ON i.id = a.item_id
  WHERE a.sync = 'on' AND a.account_id IS NOT NULL AND i.owner_email = ?1`

/** How far back the trend can reach: its longest range plus the carry-forward lookback. Every history read is bounded by this. */
const WINDOW_DAYS = MAX_RANGE_DAYS + LOOKBACK_DAYS

/**
 * The first day any balance was recorded (a daily snapshot or a typed value) within the trend's window: the trend's start.
 * ?1 = the reference day (today for the summary, `to` for the trend). The typed half is one primary-key probe per asset.
 */
export const FIRST_DAY_SQL = `SELECT MIN(d) AS d FROM (
  SELECT MIN(day) AS d FROM bank_balance_days WHERE day >= date(?1, '-${WINDOW_DAYS} days')
  UNION ALL
  SELECT MIN((SELECT MIN(v.as_of) FROM manual_asset_values v WHERE v.asset_id = m.id AND v.as_of >= date(?1, '-${WINDOW_DAYS} days'))) AS d FROM manual_assets m)`

/** A linked balance older than this many days is stale. */
export const STALE_DAYS = 3
const DAY_MS = 86_400_000

function mapLinked(r: Row, now: Date): AssetRow | null {
  const budgetKind = strOrNull(r.budget_kind) as AccountKind | null
  const d = assetDefaults(strOrNull(r.type), strOrNull(r.subtype), budgetKind)
  if (!d) return null
  const assetType = (strOrNull(r.asset_type) as AssetType | null) ?? d.assetType
  const taxType = (strOrNull(r.tax_type) as TaxType | null) ?? d.taxType
  const asOf = strOrNull(r.balance_as_of)
  const t = asOf ? Date.parse(asOf) : NaN
  const old = Number.isFinite(t) && now.getTime() - t > STALE_DAYS * DAY_MS
  const auto = noWithdrawDefault(strOrNull(r.subtype), [strOrNull(r.name), strOrNull(r.budget_label)])
  const set = setOrNull(r.withdrawable)
  return {
    ref: { kind: 'bank', id: str(r.id) },
    label: strOrNull(r.budget_label) ?? str(r.name),
    mask: strOrNull(r.mask),
    assetType, taxType,
    business: r.budget_purpose === 'business',
    propertyKind: null,
    personId: resolvePerson({ mapped: r.account_id != null, budgetPerson: strOrNull(r.budget_person), assetPerson: strOrNull(r.asset_person) }),
    balanceCents: numOrNull(r.balance_cents),
    asOf,
    stale: old || r.status === 'needs_reconnect',
    counted: r.counted == null ? true : Number(r.counted) === 1,
    canEdit: Number(r.mine) === 1,
    overridden: r.asset_type != null || r.tax_type != null || (r.counted != null && Number(r.counted) === 0),
    canWithdraw: set ?? auto === null, withdrawSet: set, withdrawAutoWhy: auto,
    rateBp: numOrNull(r.rate_bp), apyBp: numOrNull(r.apy_bp),
  }
}

/** Also the archived list's mapper (no value or date there: pass `archived`). */
export function mapManual(r: Row, archived = false): AssetRow {
  const assetType = str(r.asset_type) as AssetType
  const auto = noWithdrawDefault(null, [str(r.label)])
  const set = setOrNull(r.withdrawable)
  return {
    ref: { kind: 'manual', id: str(r.id) },
    label: str(r.label), mask: null, assetType, business: false,
    taxType: strOrNull(r.tax_type) as TaxType | null,
    propertyKind: strOrNull(r.property_kind) as AssetRow['propertyKind'],
    personId: strOrNull(r.person_id),
    balanceCents: archived ? null : numOrNull(r.value_cents),
    asOf: archived ? null : strOrNull(r.as_of),
    stale: false, counted: !archived, canEdit: true, overridden: false,
    canWithdraw: assetType === 'property' ? false : (set ?? auto === null), withdrawSet: set, withdrawAutoWhy: auto,
    rateBp: numOrNull(r.rate_bp), apyBp: null,
  }
}

/** Saved past returns (migration 0015), newest read first. Shown beside the what-if's rate, never read by the math. */
export const RETURNS_SQL = `SELECT bank_account_id, return_bp, basis, period, from_on, to_on, as_of, method, source_label, read_on
FROM asset_returns ORDER BY read_on DESC, id`

/** Returns by bank account id. A database without the 0015 table ("no such table") has none; any other error is thrown. Not in the batch: one missing table would fail it all. */
async function loadReturns(db: D1Database): Promise<Map<string, AssetReturn[]>> {
  const by = new Map<string, AssetReturn[]>()
  let rows: Row[]
  try {
    rows = (await db.prepare(RETURNS_SQL).all<Row>()).results
  } catch (e) {
    if (/no such table/i.test(String(e))) return by
    throw e
  }
  for (const r of rows) {
    const id = str(r.bank_account_id)
    const l = by.get(id) ?? []
    l.push({
      bp: Number(r.return_bp), basis: str(r.basis) as AssetReturn['basis'], period: str(r.period) as AssetReturn['period'],
      from: strOrNull(r.from_on), to: strOrNull(r.to_on), asOf: strOrNull(r.as_of), method: str(r.method) as AssetReturn['method'],
      source: str(r.source_label), readOn: str(r.read_on),
    })
    by.set(id, l)
  }
  return by
}

/** The summary for `person` ('all' or a person id): assets (linked + manual), debts, totals and net worth. One batch plus one separate read. */
export async function loadAssets(db: D1Database, email: string, person: string, now: Date = new Date()): Promise<AssetsResponse> {
  await assertPerson(db, person)
  const { months, from, to } = lastFullMonths(now)
  const results = await db.batch<Row>([
    db.prepare(LINKED_SQL).bind(email.trim().toLowerCase()),
    db.prepare(MANUAL_LATEST_SQL),
    db.prepare(FIRST_DAY_SQL).bind(now.toISOString().slice(0, 10)),
    ...debtsStatements(db, person, true),
    // The debts' payments in the last 3 full months (the what-if's first payment source); the same reads as /loans.
    db.prepare(LOAN_PAYMENTS_SQL.external).bind(person, from, to),
    db.prepare(LOAN_PAYMENTS_SQL.account).bind(person, from, to),
    // The bank-fed accounts the asking user owns the link of (the join button's rule; merge.ts OWNER_SQL checks the same thing).
    db.prepare(OWNED_SYNC_SQL).bind(email.trim().toLowerCase()),
  ])
  const [linked, manual, first, ...rest] = results
  const debtResults = rest.slice(0, 4)
  const paid = new Map<string, number[]>()
  for (const r of [...rest[4].results, ...rest[5].results]) {
    const i = months.indexOf(str(r.month))
    if (i < 0) continue
    const id = str(r.account_id)
    const m = paid.get(id) ?? months.map(() => 0)
    m[i] += Number(r.cents)
    paid.set(id, m)
  }
  const rows: AssetRow[] = []
  for (const r of linked.results) { const a = mapLinked(r, now); if (a) rows.push(a) }
  for (const r of manual.results) rows.push(mapManual(r))
  const assets = filterByPerson(rows, person === 'all' ? null : person)
  const returns = await loadReturns(db)
  for (const a of assets) {
    const some = a.ref.kind === 'bank' ? returns.get(a.ref.id) : undefined
    if (some?.length) a.returns = some
  }
  const mapped = mapDebts(debtResults, paid)
  const owned = new Set(rest[6].results.map((r) => str(r.account_id)))
  const possibleDuplicates = findDebtDuplicates(mapped.map((d) => ({ accountId: d.accountId, last4: d.last4, debtType: d.debtType, cosigned: d.cosigned, bankFed: d.bankFed, hasStatements: d.hasStatements })))
    .map((p) => ({ ...p, canMerge: owned.has(p.copyId) }))
  const debts = mapped.map(({ bankFed: _f, hasStatements: _c, ...d }) => d)
  return {
    ...computeTotals(assets, debts),
    assets, debts,
    firstDay: strOrNull(first.results[0]?.d),
    possibleDuplicates,
  }
}

// ---------- the trend (GET /api/budget/assets/trend) -------------------------------------------------

/** Every live manual asset, shaped like MANUAL_LATEST_SQL's rows but with no value (the values come from MANUAL_VALUES_SQL). */
export const MANUAL_LIST_SQL = `SELECT id, label, asset_type, property_kind, tax_type, person_id, withdrawable, rate_bp, NULL AS as_of, NULL AS value_cents
FROM manual_assets WHERE archived = 0 ORDER BY sort, created_at, id`

/** The day range over every account, answered from the covering index alone. ?1 = from, ?2 = to; reads LOOKBACK_DAYS before `from` to seed carry-forward. */
export const TREND_DAYS_SQL = `SELECT bank_account_id, day, balance_cents FROM bank_balance_days WHERE day >= date(?1, '-${LOOKBACK_DAYS} days') AND day <= ?2`

/**
 * Typed values of the live manual assets for the trend window, ?1 = from, ?2 = to: each asset's values from LOOKBACK_DAYS before
 * `from` up to `to`, plus its newest older value (the carry-in). Primary-key searches per asset, so the read stays bounded.
 */
export const MANUAL_VALUES_SQL = `SELECT v.asset_id, v.as_of, v.value_cents FROM manual_assets m
JOIN manual_asset_values v ON v.asset_id = m.id AND v.as_of >= date(?1, '-${LOOKBACK_DAYS} days') AND v.as_of <= ?2
WHERE m.archived = 0
UNION ALL
SELECT v.asset_id, v.as_of, v.value_cents FROM manual_assets m
JOIN manual_asset_values v ON v.asset_id = m.id
  AND v.as_of = (SELECT MAX(v2.as_of) FROM manual_asset_values v2 WHERE v2.asset_id = m.id AND v2.as_of < date(?1, '-${LOOKBACK_DAYS} days'))
WHERE m.archived = 0`

/** How far before `from` the debt range reads, so a monthly statement or typed balance can carry in. */
const DEBT_LOOKBACK_DAYS = 92

/** Statement closing balances in range for the person's debts. ?1 = person, ?2 = from, ?3 = to. Primary-key search on (account_id, period_end). */
export const DEBT_STMT_RANGE_SQL = `SELECT account_id, period_end, closing_balance_cents FROM statements
WHERE account_id IN (${DEBT_SCOPE_SQL}) AND closing_balance_cents IS NOT NULL
  AND period_end BETWEEN date(?2, '-${DEBT_LOOKBACK_DAYS} days') AND ?3`

/** Typed or bank-synced debt balances in range for the person's debts. ?1 = person, ?2 = from, ?3 = to. Primary-key search on (account_id, as_of). */
export const DEBT_BAL_RANGE_SQL = `SELECT account_id, as_of, balance_cents FROM debt_balances
WHERE account_id IN (${DEBT_SCOPE_SQL}) AND as_of BETWEEN date(?2, '-${DEBT_LOOKBACK_DAYS} days') AND ?3`

type Point = { day: string; cents: number }
const dayAdd = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/**
 * shapeTrend only carries a value dated within LOOKBACK_DAYS of `from`. A typed value or a monthly debt statement can be
 * older, so the newest point before the lookback is re-dated to the lookback's first day: it still seeds the window.
 */
function carryIn(points: Point[], from: string): Point[] {
  const lookFrom = dayAdd(from, -LOOKBACK_DAYS)
  const old = points.filter((p) => p.day < lookFrom)
  if (old.length === 0) return points
  const newest = old.reduce((a, b) => (b.day >= a.day ? b : a))
  return [{ day: lookFrom, cents: newest.cents }, ...points.filter((p) => p.day >= lookFrom)]
}

/** Net worth, assets and debts per day for from..to (inclusive ISO dates) for `person`. One batch; shaping is shapeTrend's. */
export async function loadAssetTrend(db: D1Database, email: string, person: string, from: string, to: string, now: Date = new Date()): Promise<AssetTrendResponse> {
  await assertPerson(db, person)
  const results = await db.batch<Row>([
    db.prepare(LINKED_SQL).bind(email.trim().toLowerCase()),
    db.prepare(MANUAL_LIST_SQL),
    db.prepare(TREND_DAYS_SQL).bind(from, to),
    db.prepare(MANUAL_VALUES_SQL).bind(from, to),
    db.prepare(FIRST_DAY_SQL).bind(to),
    db.prepare(DEBT_STMT_RANGE_SQL).bind(person, from, to),
    db.prepare(DEBT_BAL_RANGE_SQL).bind(person, from, to),
    ...debtsStatements(db, person),
  ])
  const [linked, manual, days, values, first, stmts, bals, ...debtResults] = results
  const rows: AssetRow[] = []
  for (const r of linked.results) { const a = mapLinked(r, now); if (a) rows.push(a) }
  for (const r of manual.results) rows.push(mapManual(r))
  // Only counted assets in the person's scope; counted = 0 stays out of every total, as in the summary.
  const kept = new Map<string, AssetType>()
  for (const a of filterByPerson(rows, person === 'all' ? null : person)) if (a.counted) kept.set(`${a.ref.kind}:${a.ref.id}`, a.assetType)

  const pts = new Map<string, Point[]>()
  const push = (key: string, day: string, cents: number) => { const l = pts.get(key); if (l) l.push({ day, cents }); else pts.set(key, [{ day, cents }]) }
  for (const r of days.results) if (r.balance_cents != null) push(`bank:${str(r.bank_account_id)}`, str(r.day), Number(r.balance_cents))
  for (const r of values.results) push(`manual:${str(r.asset_id)}`, str(r.as_of), Number(r.value_cents))

  const series: TrendSeries[] = []
  for (const [key, kind] of kept) series.push({ kind, points: carryIn(pts.get(key) ?? [], from) })

  // Debts: typed balances, then statements (a statement wins a same-day tie, as in the list), then the newest known point of
  // each debt (loadDebts' reads), which carries in when it is older than the range.
  const debtPts = new Map<string, Point[]>()
  const pushDebt = (id: string, day: string, cents: number) => { const l = debtPts.get(id); if (l) l.push({ day, cents }); else debtPts.set(id, [{ day, cents }]) }
  for (const r of bals.results) pushDebt(str(r.account_id), str(r.as_of), Number(r.balance_cents))
  for (const r of stmts.results) pushDebt(str(r.account_id), str(r.period_end), Number(r.closing_balance_cents))
  let debtFirst: string | null = null
  for (const d of mapDebts(debtResults)) {
    const own = debtPts.get(d.accountId) ?? []
    if (d.balanceCents != null && d.asOf != null && d.asOf <= to && !own.some((p) => p.day === d.asOf)) own.push({ day: d.asOf, cents: d.balanceCents })
    for (const p of own) if (debtFirst == null || p.day < debtFirst) debtFirst = p.day
    if (!d.cosigned) series.push({ kind: 'debt', points: carryIn(own, from) })
  }

  const shaped = shapeTrend(series, from, to)
  const known = [strOrNull(first.results[0]?.d), debtFirst].filter((x): x is string => x != null).sort()
  return { ...shaped, firstDay: known[0] ?? null }
}
