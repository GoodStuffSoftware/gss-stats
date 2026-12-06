// D1 ChallengeStore (T8 plan, Decision 3). `take` is ONE atomic UPDATE ... RETURNING, so of any number of
// concurrent takes of an id at most one gets the row. Reference semantics: the platform's memory adapter.
import { CHALLENGE_TTL_MS, base64urlDecode } from '@platform/signin-server'
import type { ChallengePurpose, ChallengeRecord, ChallengeStore, Clock } from '@platform/signin-server'
import type { D1Like } from '../testing/sqliteD1'

const CHALLENGE_BYTES = 32

interface ChallengeRow {
  id: string
  challenge: string
  purpose: string
  user_id: string | null
  session_id_hash: string | null
  rp_id: string | null
  origin: string | null
  expires_at: number
}

function toRecord(row: ChallengeRow): ChallengeRecord {
  const record: ChallengeRecord = {
    id: row.id,
    challenge: row.challenge,
    purpose: row.purpose as ChallengePurpose,
    rpId: row.rp_id ?? '',
    origin: row.origin ?? '',
    expiresAt: row.expires_at,
  }
  if (row.user_id !== null) record.userId = row.user_id
  if (row.session_id_hash !== null) record.sessionIdHash = row.session_id_hash
  return record
}

export function createD1ChallengeStore(options: { db: D1Like; clock: Clock }): ChallengeStore {
  const { db, clock } = options
  return {
    async put(record) {
      const now = clock.now()
      if (!(record.expiresAt > now && record.expiresAt <= now + CHALLENGE_TTL_MS)) throw new Error('challenge expiry must lie within the 5-minute lifetime')
      if (base64urlDecode(record.challenge).length !== CHALLENGE_BYTES) throw new Error('challenge must be 32 bytes')
      // A plain INSERT: a duplicate id violates the primary key and throws.
      await db
        .prepare('INSERT INTO challenges (id, challenge, purpose, user_id, session_id_hash, rp_id, origin, expires_at, used) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)')
        .bind(record.id, record.challenge, record.purpose, record.userId ?? null, record.sessionIdHash ?? null, record.rpId, record.origin, record.expiresAt)
        .run()
    },
    async take(id) {
      const now = clock.now()
      const row = await db.prepare('UPDATE challenges SET used = 1 WHERE id = ? AND used = 0 RETURNING *').bind(id).first<ChallengeRow>()
      if (!row) {
        const seen = await db.prepare('SELECT used FROM challenges WHERE id = ?').bind(id).first<{ used: number }>()
        return { ok: false, reason: seen ? 'used' : 'missing' }
      }
      // The take above already spent it, whatever the clock says.
      if (now >= row.expires_at) return { ok: false, reason: 'expired' }
      return { ok: true, record: toRecord(row) }
    },
  }
}
