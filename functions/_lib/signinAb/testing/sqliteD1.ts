// Tests only: a D1-shaped binding (prepare/bind/first/all/run, meta.changes) over node:sqlite,
// lifted from functions/_lib/testing/hitsDb.ts and extended with run() and the write surface the
// sign-in adapters need. The SQL runs unmodified on real SQLite, so nothing about it is mocked.

import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

type SqlValue = string | number | bigint | null | Uint8Array

export interface D1Meta {
  changes: number
  last_row_id: number
}
export interface D1RunResult {
  success: true
  meta: D1Meta
}
export interface D1AllResult<T> extends D1RunResult {
  results: T[]
}
/** The narrow D1 surface the sign-in adapters take. */
export interface D1Like {
  prepare(sql: string): D1StatementLike
}
export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<D1AllResult<T>>
  run(): Promise<D1RunResult>
}

const MIGRATION = new URL('../../../../migrations/gss-stats-signin/0001_init.sql', import.meta.url)

/** A fresh in-memory database with the 0001 migration applied. */
export function openSigninDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(fileURLToPath(MIGRATION.href), 'utf8'))
  return db
}

/** A D1Like over `db`. `statements` records every prepared query run. */
export function sqliteD1(db: DatabaseSync = openSigninDb()): D1Like & { db: DatabaseSync; statements: string[] } {
  const statements: string[] = []
  const statement = (sql: string, values: unknown[]): D1StatementLike => {
    const args = values as SqlValue[]
    const meta = (r: { changes: number | bigint; lastInsertRowid: number | bigint }): D1Meta => ({
      changes: Number(r.changes),
      last_row_id: Number(r.lastInsertRowid),
    })
    return {
      bind: (...more) => statement(sql, more),
      async first<T>() {
        statements.push(sql)
        return ((db.prepare(sql).get(...args) as T | undefined) ?? null) as T | null
      },
      async all<T>() {
        statements.push(sql)
        // A RETURNING write must run once, through .all(); a plain SELECT is the same call.
        const results = db.prepare(sql).all(...args) as T[]
        const changes = /^\s*select/i.test(sql) ? 0 : results.length
        return { results, success: true, meta: { changes, last_row_id: 0 } }
      },
      async run() {
        statements.push(sql)
        return { success: true as const, meta: meta(db.prepare(sql).run(...args) as { changes: number | bigint; lastInsertRowid: number | bigint }) }
      },
    }
  }
  return { db, statements, prepare: (sql) => statement(sql, []) }
}
