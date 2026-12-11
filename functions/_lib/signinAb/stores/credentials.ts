// D1 adapter for the signin-server CredentialStore port (T8 plan, Decision 3).
// `update` is a compare-and-set in one statement, so concurrent assertions from a cloned
// passkey (same sign_count) cannot both win.

import type { CredentialStore, PasskeyRecord, PasskeyRevokeReason, PasskeyStatus } from '@platform/signin-server'
import type { D1Like } from '../testing/sqliteD1'

interface PasskeyRow {
  id: string
  user_id: string
  rp_id: string
  // What D1 returns for a BLOB: a number[] in workerd/miniflare, a Uint8Array in the node:sqlite test harness.
  public_key: number[] | ArrayBuffer | Uint8Array
  sign_count: number
  transports: string | null
  backup_eligible: number
  backup_state: number
  uv_at_registration: number
  aaguid: string | null
  label: string | null
  created_at: number
  last_used_at: number | null
  status: PasskeyStatus
  revoked_at: number | null
  revoked_by: string | null
  revoked_reason: string | null
}

const iso = (ms: number): string => new Date(ms).toISOString()
const ms = (s: string): number => {
  const n = Date.parse(s)
  return Number.isNaN(n) ? Date.now() : n
}

function toRecord(row: PasskeyRow): PasskeyRecord {
  const key = row.public_key instanceof Uint8Array ? row.public_key : new Uint8Array(row.public_key)
  return {
    id: row.id,
    userId: row.user_id,
    rpId: row.rp_id,
    publicKey: new Uint8Array(key),
    signCount: row.sign_count,
    transports: row.transports === null ? [] : (JSON.parse(row.transports) as string[]),
    backupEligible: row.backup_eligible === 1,
    backupState: row.backup_state === 1,
    uvAtRegistration: row.uv_at_registration === 1,
    ...(row.aaguid === null ? {} : { aaguid: row.aaguid }),
    label: row.label ?? '',
    createdAt: iso(row.created_at),
    ...(row.last_used_at === null ? {} : { lastUsedAt: iso(row.last_used_at) }),
    status: row.status,
    ...(row.revoked_at === null
      ? {}
      : {
          revoked: {
            at: iso(row.revoked_at),
            by: row.revoked_by ?? '',
            reason: (row.revoked_reason ?? 'user') as PasskeyRevokeReason,
          },
        }),
  }
}

export function createD1CredentialStore(db: D1Like): CredentialStore {
  return {
    async listByUser(userId, options) {
      const sql =
        options?.includeRevoked === true
          ? 'SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at, id'
          : "SELECT * FROM passkeys WHERE user_id = ? AND status <> 'revoked' ORDER BY created_at, id"
      const res = await db.prepare(sql).bind(userId).all<PasskeyRow>()
      return res.results.map(toRecord)
    },
    async get(id) {
      const row = await db.prepare('SELECT * FROM passkeys WHERE id = ?').bind(id).first<PasskeyRow>()
      return row ? toRecord(row) : null
    },
    async create(record) {
      const res = await db
        .prepare(
          `INSERT INTO passkeys (id, user_id, rp_id, public_key, sign_count, transports, backup_eligible, backup_state,
             uv_at_registration, aaguid, label, created_at, last_used_at, status, revoked_at, revoked_by, revoked_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        )
        .bind(
          record.id,
          record.userId,
          record.rpId,
          new Uint8Array(record.publicKey),
          record.signCount,
          JSON.stringify(record.transports),
          record.backupEligible ? 1 : 0,
          record.backupState ? 1 : 0,
          record.uvAtRegistration ? 1 : 0,
          record.aaguid ?? null,
          record.label,
          ms(record.createdAt),
          record.lastUsedAt === undefined ? null : ms(record.lastUsedAt),
          record.status,
          record.revoked ? ms(record.revoked.at) : null,
          record.revoked?.by ?? null,
          record.revoked?.reason ?? null,
        )
        .run()
      return res.meta.changes === 1 ? 'created' : 'duplicate'
    },
    async update(id, expected, patch) {
      // Only the fields PasskeyPatch names; a runtime 'revoked' status is ignored (revoke owns that).
      const status = (patch.status as PasskeyStatus | undefined) === 'revoked' ? undefined : patch.status
      const res = await db
        .prepare(
          `UPDATE passkeys SET
             sign_count = COALESCE(?, sign_count),
             backup_state = COALESCE(?, backup_state),
             last_used_at = COALESCE(?, last_used_at),
             label = COALESCE(?, label),
             status = COALESCE(?, status)
           WHERE id = ? AND sign_count = ? AND status = ? AND status <> 'revoked'`,
        )
        .bind(
          patch.signCount ?? null,
          patch.backupState === undefined ? null : patch.backupState ? 1 : 0,
          patch.lastUsedAt === undefined ? null : ms(patch.lastUsedAt),
          patch.label ?? null,
          status ?? null,
          id,
          expected.signCount,
          expected.status,
        )
        .run()
      return res.meta.changes === 1
    },
    async revoke(id, revoked) {
      const res = await db
        .prepare(
          "UPDATE passkeys SET status = 'revoked', revoked_at = ?, revoked_by = ?, revoked_reason = ? WHERE id = ? AND status <> 'revoked'",
        )
        .bind(ms(revoked.at), revoked.by, revoked.reason, id)
        .run()
      return res.meta.changes === 1
    },
  }
}
