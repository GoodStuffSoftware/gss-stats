// D1 adapter for the signin-server UserDirectory port (T8 plan, Decision 3).
// Semantics mirror the in-memory adapter: never merges by email, create({id}) honours the id.

import type { CreateUserResult, LinkSubjectResult, LocalUser, UserDirectory } from '@platform/signin-server'
import type { D1Like } from '../testing/sqliteD1'

interface UserRow {
  id: string
  email: string | null
  email_verified: number
  display_name: string | null
}

const COLUMNS = 'u.id, u.email, u.email_verified, u.display_name'

function toUser(row: UserRow | null): LocalUser | null {
  if (!row) return null
  return {
    id: row.id,
    emailVerified: row.email_verified === 1,
    ...(row.email === null ? {} : { email: row.email }),
    ...(row.display_name === null ? {} : { displayName: row.display_name }),
  }
}

export function createD1UserDirectory(db: D1Like): UserDirectory {
  const get = async (userId: string): Promise<LocalUser | null> =>
    toUser(await db.prepare(`SELECT ${COLUMNS} FROM users u WHERE u.id = ?`).bind(userId).first<UserRow>())
  // The email column is COLLATE NOCASE, so the comparison is case-insensitive.
  const findByEmail = async (email: string): Promise<LocalUser | null> =>
    toUser(await db.prepare(`SELECT ${COLUMNS} FROM users u WHERE u.email = ?`).bind(email.toLowerCase()).first<UserRow>())

  return {
    get,
    findByEmail,
    async findBySubject(provider, subject) {
      return toUser(
        await db
          .prepare(
            `SELECT ${COLUMNS} FROM user_subjects s JOIN users u ON u.id = s.user_id WHERE s.provider = ? AND s.subject = ?`,
          )
          .bind(provider, subject)
          .first<UserRow>(),
      )
    },
    async create(input): Promise<CreateUserResult> {
      const email = input.email?.toLowerCase()
      const id = input.id ?? crypto.randomUUID()
      const res = await db
        .prepare(
          'INSERT INTO users (id, email, email_verified, display_name, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
        )
        .bind(id, email ?? null, input.emailVerified === true ? 1 : 0, input.displayName ?? null, Date.now())
        .run()
      if (res.meta.changes === 1) {
        const user = await get(id)
        if (user) return { status: 'created', user }
      }
      // Not inserted: probe which constraint held. Email first, as the memory adapter checks it first.
      if (email !== undefined && (await findByEmail(email))) return { status: 'email-in-use' }
      return { status: 'id-in-use' }
    },
    async linkSubject(provider, subject, userId): Promise<LinkSubjectResult> {
      if (!(await get(userId))) return 'no-user'
      const res = await db
        .prepare('INSERT INTO user_subjects (provider, subject, user_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
        .bind(provider, subject, userId)
        .run()
      if (res.meta.changes === 1) return 'linked'
      const row = await db
        .prepare('SELECT user_id FROM user_subjects WHERE provider = ? AND subject = ?')
        .bind(provider, subject)
        .first<{ user_id: string }>()
      return row?.user_id === userId ? 'already-linked' : 'conflict'
    },
    async unlinkSubject(provider, subject, userId) {
      const res = await db
        .prepare('DELETE FROM user_subjects WHERE provider = ? AND subject = ? AND user_id = ?')
        .bind(provider, subject, userId)
        .run()
      return res.meta.changes === 1
    },
  }
}
