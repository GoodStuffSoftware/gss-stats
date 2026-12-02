/// <reference types="@cloudflare/workers-types" />
//
// The Assets summary read (GET /api/budget/assets): linked bank accounts that are assets, typed-in (manual) assets, and the
// debts, in ONE db.batch. The model (defaults, person rule, totals) is src/lib/budget/assets.ts; the shapes are in types.ts.

import { assetDefaults, computeTotals, filterByPerson, resolvePerson } from '../../src/lib/budget/assets'
import type { AccountKind, AssetRow, AssetsResponse, AssetType, TaxType } from '../../src/lib/budget/types'
import { assertPerson, debtsStatements, mapDebts } from './budgetDb'

type Row = Record<string, unknown>
const str = (v: unknown): string => String(v)
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

/**
 * Linked non-debt accounts with the person's choices (bank_account_assets) and the Budget account they map to. Never returns
 * owner_email: `mine` (0/1) says whether the asking user owns the Item. ?1 = the asking user's email, lower-cased.
 */
export const LINKED_SQL = `SELECT b.id, b.name, b.mask, b.type, b.subtype, b.balance_cents, b.balance_as_of, b.account_id,
       a.kind AS budget_kind, a.person_id AS budget_person, a.label AS budget_label,
       x.asset_type, x.tax_type, x.person_id AS asset_person, x.counted, i.status, (i.owner_email = ?1) AS mine
FROM bank_accounts b JOIN bank_items i ON i.id = b.item_id
LEFT JOIN accounts a ON a.id = b.account_id LEFT JOIN bank_account_assets x ON x.bank_account_id = b.id
WHERE i.status IN ('active','needs_reconnect','pending_disconnect') AND b.type IN ('depository','investment')`

/** Every live manual asset with its newest value (a PK search on manual_asset_values); an asset with no value yet has NULLs. */
export const MANUAL_LATEST_SQL = `SELECT m.id, m.label, m.asset_type, m.property_kind, m.tax_type, m.person_id, v.as_of, v.value_cents
FROM manual_assets m
LEFT JOIN manual_asset_values v ON v.asset_id = m.id AND v.as_of = (SELECT MAX(v2.as_of) FROM manual_asset_values v2 WHERE v2.asset_id = m.id)
WHERE m.archived = 0 ORDER BY m.sort, m.created_at, m.id`

/** The first day any balance was recorded (a daily snapshot or a typed value): the trend's start. */
export const FIRST_DAY_SQL = `SELECT MIN(d) AS d FROM (SELECT MIN(day) AS d FROM bank_balance_days UNION ALL SELECT MIN(as_of) AS d FROM manual_asset_values)`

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
  return {
    ref: { kind: 'bank', id: str(r.id) },
    label: strOrNull(r.budget_label) ?? str(r.name),
    mask: strOrNull(r.mask),
    assetType, taxType,
    propertyKind: null,
    personId: resolvePerson({ mapped: r.account_id != null, budgetPerson: strOrNull(r.budget_person), assetPerson: strOrNull(r.asset_person) }),
    balanceCents: numOrNull(r.balance_cents),
    asOf,
    stale: old || r.status === 'needs_reconnect',
    counted: r.counted == null ? true : Number(r.counted) === 1,
    canEdit: Number(r.mine) === 1,
    overridden: r.asset_type != null || r.tax_type != null || (r.counted != null && Number(r.counted) === 0),
  }
}

function mapManual(r: Row): AssetRow {
  const assetType = str(r.asset_type) as AssetType
  return {
    ref: { kind: 'manual', id: str(r.id) },
    label: str(r.label), mask: null, assetType,
    taxType: strOrNull(r.tax_type) as TaxType | null,
    propertyKind: strOrNull(r.property_kind) as AssetRow['propertyKind'],
    personId: strOrNull(r.person_id),
    balanceCents: numOrNull(r.value_cents),
    asOf: strOrNull(r.as_of),
    stale: false, counted: true, canEdit: true, overridden: false,
  }
}

/** The summary for `person` ('all' or a person id): assets (linked + manual), debts, totals and net worth. One batch. */
export async function loadAssets(db: D1Database, email: string, person: string, now: Date = new Date()): Promise<AssetsResponse> {
  await assertPerson(db, person)
  const results = await db.batch<Row>([
    db.prepare(LINKED_SQL).bind(email.trim().toLowerCase()),
    db.prepare(MANUAL_LATEST_SQL),
    db.prepare(FIRST_DAY_SQL),
    ...debtsStatements(db, person),
  ])
  const [linked, manual, first, ...debtResults] = results
  const rows: AssetRow[] = []
  for (const r of linked.results) { const a = mapLinked(r, now); if (a) rows.push(a) }
  for (const r of manual.results) rows.push(mapManual(r))
  const assets = filterByPerson(rows, person === 'all' ? null : person)
  const debts = mapDebts(debtResults)
  return {
    ...computeTotals(assets, debts),
    assets, debts,
    firstDay: strOrNull(first.results[0]?.d),
  }
}
