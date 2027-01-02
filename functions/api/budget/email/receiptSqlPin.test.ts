// The two receipt reads gained one column for business rows (ADR 0015). Without it, each is the text household rows were read
// with before, byte for byte. The hashes are of that earlier text.
import { describe, expect, it } from 'vitest'
import { LIST_MATCHES_SQL } from '../../../_lib/receiptsDb'
import { SUGGESTIONS_SQL } from './links'

const LIST_ADDED = ', a.purpose AS account_purpose'
const SUGGESTIONS_ADDED = ',\n       (SELECT a.purpose FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.id = m.txn_id) AS account_purpose'
const hash = async (sql: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sql)))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16)

describe('receipt reads for household rows', () => {
  it('differ from before by the purpose column only', async () => {
    expect(LIST_MATCHES_SQL.split(LIST_ADDED)).toHaveLength(2)
    expect(SUGGESTIONS_SQL.split(SUGGESTIONS_ADDED)).toHaveLength(2)
    expect(await hash(LIST_MATCHES_SQL.replace(LIST_ADDED, ''))).toBe('51cfa33449d3595d')
    expect(await hash(SUGGESTIONS_SQL.replace(SUGGESTIONS_ADDED, ''))).toBe('54bec0162e2a875b')
  })
})
