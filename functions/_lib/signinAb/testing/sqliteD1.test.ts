import { describe, expect, it } from 'vitest'
import { openSigninDb, sqliteD1 } from './sqliteD1'

describe('sqliteD1 shim + 0001_init migration', () => {
  it('applies the migration: every table exists', async () => {
    const d1 = sqliteD1()
    const rows = await d1.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all<{ name: string }>()
    const names = rows.results.map((r) => r.name)
    for (const t of ['audit', 'challenges', 'passkeys', 'rate_windows', 'sessions', 'user_subjects', 'users']) expect(names).toContain(t)
  })

  it('reports meta.changes from run and first/all with bind', async () => {
    const d1 = sqliteD1()
    const ins = await d1.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').bind('u1', 'a@example.com', 1).run()
    expect(ins.meta.changes).toBe(1)
    const row = await d1.prepare('SELECT id FROM users WHERE id = ?').bind('u1').first<{ id: string }>()
    expect(row?.id).toBe('u1')
    expect(await d1.prepare('SELECT id FROM users WHERE id = ?').bind('nope').first()).toBeNull()
    const upd = await d1.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind('x', 'zzz').run()
    expect(upd.meta.changes).toBe(0)
  })

  it('treats email as unique case-insensitively', async () => {
    const d1 = sqliteD1()
    const ins = (id: string, email: string) => d1.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').bind(id, email, 1).run()
    await ins('u1', 'A@example.com')
    await expect(ins('u2', 'a@example.com')).rejects.toThrow(/UNIQUE/i)
  })

  it('enforces PRIMARY KEY (provider, subject)', async () => {
    const d1 = sqliteD1()
    const link = (provider: string, subject: string, user: string) =>
      d1.prepare('INSERT INTO user_subjects (provider, subject, user_id) VALUES (?, ?, ?)').bind(provider, subject, user).run()
    await link('google', 's1', 'u1')
    await expect(link('google', 's1', 'u2')).rejects.toThrow(/UNIQUE|PRIMARY/i)
    await expect(link('other', 's1', 'u2')).resolves.toBeTruthy()
  })

  it('takes a challenge atomically: UPDATE ... RETURNING yields one row for ten takes', async () => {
    const db = openSigninDb()
    db.prepare("INSERT INTO challenges (id, challenge, purpose, expires_at) VALUES ('c1','x','login',9)").run()
    const d1 = sqliteD1(db)
    const takes = await Promise.all(
      Array.from({ length: 10 }, () => d1.prepare('UPDATE challenges SET used=1 WHERE id=? AND used=0 RETURNING *').bind('c1').all()),
    )
    expect(takes.filter((t) => t.results.length === 1)).toHaveLength(1)
  })
})
