// PATCH /api/budget/assets/linked/:id on the node:sqlite D1 fake. Made-up data: "Example Brokerage", people Alex / Sam.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { callRoute, createBudgetDb, json, TEST_EMAIL, type FakeBudgetDb } from '../../../../_lib/testing/budgetDb'
import { createFakeBanks, seedBankAccount, seedBankItem } from '../../../../_lib/testing/banksFake'
import { onRequest as banksAccount } from '../../banks/accounts/[id]'
import { onRequest } from './[id]'

const HERE = dirname(fileURLToPath(import.meta.url))
const ME = TEST_EMAIL
const OTHER = 'user-b@example.com'
const ITEM = 'i000000000000a001'
const THEIR_ITEM = 'i000000000000a002'
const BRK = 'b000000000000c001'
const CHK = 'b000000000000c002'
const THEIRS = 'b000000000000c003'

let db: FakeBudgetDb
beforeEach(async () => {
  db = await createBudgetDb({ seed: false })
  db.exec(`INSERT INTO people (id, label, sort) VALUES ('alex', 'Alex', 1), ('sam', 'Sam', 2)`)
  seedBankItem(db, { id: ITEM, owner: ME, institutionName: 'Example Brokerage' })
  seedBankItem(db, { id: THEIR_ITEM, owner: OTHER, institutionName: 'Example Brokerage', plaidItemId: 'plaid-item-other-002' })
  seedBankAccount(db, { id: BRK, itemId: ITEM, type: 'investment', subtype: 'brokerage', name: 'Example Brokerage', mask: '0000' })
  seedBankAccount(db, { id: CHK, itemId: ITEM, type: 'depository', subtype: 'checking', name: 'Example Checking', mask: '1111' })
  seedBankAccount(db, { id: THEIRS, itemId: THEIR_ITEM, type: 'investment', subtype: 'ira', name: 'Example IRA', mask: '2222' })
})

const patch = (id: string, body: unknown, o: { email?: string | null; rawBody?: string } = {}) =>
  callRoute(onRequest as never, db, `/api/budget/assets/linked/${id}`, { method: 'PATCH', params: { id }, body, rawBody: o.rawBody, email: o.email })
const row = (id: string) => db.get<Record<string, unknown>>('SELECT * FROM bank_account_assets WHERE bank_account_id = ?', id)
const accountsCount = () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM accounts')!.n

describe('PATCH /assets/linked/:id', () => {
  it('the owner sets the classification: 200 {ok:true}, stamped, no-store', async () => {
    const res = await patch(BRK, { assetType: 'retirement', taxType: 'retirement', personId: 'sam', counted: false })
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await json(res)).toEqual({ ok: true })
    expect(row(BRK)).toMatchObject({ asset_type: 'retirement', tax_type: 'retirement', person_id: 'sam', counted: 0, updated_by: ME })
    expect(row(BRK)!.updated_at).toBeTruthy()
  })

  it('a partial patch keeps the other fields; a second patch updates the same row', async () => {
    await patch(BRK, { assetType: 'cash' })
    expect(row(BRK)).toMatchObject({ asset_type: 'cash', tax_type: null, person_id: null, counted: 1 })
    await patch(BRK, { counted: false })
    await patch(BRK, { taxType: 'taxable' })
    expect(row(BRK)).toMatchObject({ asset_type: 'cash', tax_type: 'taxable', counted: 0 })
    expect(db.all('SELECT * FROM bank_account_assets')).toHaveLength(1)
  })

  it('null returns a field to its default: NULL, and counted back to 1', async () => {
    await patch(BRK, { assetType: 'cash', taxType: 'taxable', personId: 'alex', counted: false })
    expect((await patch(BRK, { assetType: null, taxType: null, personId: null, counted: null })).status).toBe(200)
    expect(row(BRK)).toMatchObject({ asset_type: null, tax_type: null, person_id: null, counted: 1 })
  })

  it('withdrawable then rateBp keep each other and the classification', async () => {
    await patch(BRK, { assetType: 'retirement', taxType: 'retirement', personId: 'sam', counted: false })
    expect((await patch(BRK, { withdrawable: false })).status).toBe(200)
    expect(row(BRK)).toMatchObject({ withdrawable: 0, rate_bp: null, asset_type: 'retirement', tax_type: 'retirement', person_id: 'sam', counted: 0 })
    expect((await patch(BRK, { rateBp: 425 })).status).toBe(200)
    expect(row(BRK)).toMatchObject({ withdrawable: 0, rate_bp: 425, asset_type: 'retirement', tax_type: 'retirement', person_id: 'sam', counted: 0 })
    expect((await patch(BRK, { withdrawable: true, rateBp: -250 })).status).toBe(200)
    expect(row(BRK)).toMatchObject({ withdrawable: 1, rate_bp: -250 })
  })

  it('counted false keeps a saved rate and a can\'t-withdraw mark; null resets each', async () => {
    await patch(BRK, { withdrawable: false, rateBp: 500 })
    await patch(BRK, { counted: false })
    expect(row(BRK)).toMatchObject({ counted: 0, withdrawable: 0, rate_bp: 500 })
    await patch(BRK, { withdrawable: null })
    expect(row(BRK)).toMatchObject({ withdrawable: null, rate_bp: 500 })
    await patch(BRK, { rateBp: null })
    expect(row(BRK)).toMatchObject({ withdrawable: null, rate_bp: null, counted: 0 })
  })

  it('a patch that races another keeps the column it did not send (the rate saved in between survives)', async () => {
    await patch(BRK, { counted: false })
    const d1 = db.d1
    const racing = {
      ...d1,
      prepare: (sql: string) => {
        // The other request's write lands after this one has read the row and before it writes.
        if (sql.includes('INSERT INTO bank_account_assets')) db.exec(`UPDATE bank_account_assets SET rate_bp = 777, withdrawable = 0 WHERE bank_account_id = '${BRK}'`)
        return d1.prepare(sql)
      },
    } as unknown as D1Database
    const res = await callRoute(onRequest as never, db, `/api/budget/assets/linked/${BRK}`, { method: 'PATCH', params: { id: BRK }, body: { counted: true }, env: { BUDGET_DB: racing } })
    expect(res.status).toBe(200)
    expect(row(BRK)).toMatchObject({ counted: 1, rate_bp: 777, withdrawable: 0 })
  })

  it('a bad withdrawable or rateBp is a 400 and stores nothing; the edges are accepted', async () => {
    const bodies: unknown[] = [{ rateBp: 'x' }, { rateBp: 3001 }, { rateBp: -2001 }, { rateBp: 1.5 }, { rateBp: '425' }, { withdrawable: 'true' }, { withdrawable: 0 }, { withdrawable: 'x' }]
    for (const b of bodies) expect((await patch(BRK, b)).status, JSON.stringify(b)).toBe(400)
    expect(row(BRK)).toBeUndefined()
    expect((await patch(BRK, { rateBp: -2000 })).status).toBe(200)
    expect((await patch(BRK, { rateBp: 3000 })).status).toBe(200)
    expect(row(BRK)!.rate_bp).toBe(3000)
  })

  it('the other owner cannot set withdrawable or rateBp: 403 not_owner and nothing is written', async () => {
    const res = await patch(THEIRS, { withdrawable: false, rateBp: 500 })
    expect(res.status).toBe(403)
    expect((await json(res)).error).toBe('not_owner')
    expect(row(THEIRS)).toBeUndefined()
  })

  it('a caller the Budget allowlist did not stamp gets 403 on a rateBp PATCH and nothing is written', async () => {
    const res = await patch(BRK, { rateBp: 425 }, { email: null })
    expect(res.status).toBe(403)
    expect(row(BRK)).toBeUndefined()
    expect((await patch(BRK, { withdrawable: false }, { email: null })).status).toBe(403)
  })

  it('the other person is 403 not_owner and nothing is written', async () => {
    const res = await patch(THEIRS, { counted: false })
    expect(res.status).toBe(403)
    expect((await json(res)).error).toBe('not_owner')
    expect(row(THEIRS)).toBeUndefined()
    expect((await patch(BRK, { counted: false }, { email: OTHER })).status).toBe(403)
  })

  it.each([['credit', 'credit card'], ['loan', 'mortgage'], ['other', null]])('a %s account is 400', async (type, subtype) => {
    seedBankAccount(db, { id: 'b000000000000c010', itemId: ITEM, type, subtype })
    const res = await patch('b000000000000c010', { counted: false })
    expect(res.status).toBe(400)
    expect(row('b000000000000c010')).toBeUndefined()
  })

  it('personId on a mapped account is 400; null is allowed; an unmapped one takes it', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, sort) VALUES ('chk-a', 'Example Checking', 'checking', 1)`)
    db.exec(`UPDATE bank_accounts SET account_id = 'chk-a', sync = 'on' WHERE id = '${CHK}'`)
    const res = await patch(CHK, { personId: 'alex' })
    expect(res.status).toBe(400)
    expect(row(CHK)).toBeUndefined()
    expect((await patch(CHK, { personId: null })).status).toBe(200)
    expect((await patch(BRK, { personId: 'alex' })).status).toBe(200)
    expect(row(BRK)!.person_id).toBe('alex')
  })

  it('every bad body is a 400 and stores nothing', async () => {
    const bodies: unknown[] = [
      {}, { assetType: 'property' }, { assetType: 'boat' }, { assetType: 5 }, { taxType: 'exempt' },
      { personId: 'nobody' }, { personId: 5 }, { counted: 'no' }, { counted: 0 },
    ]
    for (const b of bodies) expect((await patch(BRK, b)).status, JSON.stringify(b)).toBe(400)
    expect((await patch(BRK, null, { rawBody: '[1]' })).status).toBe(400)
    expect((await patch(BRK, null, { rawBody: '{nope' })).status).toBe(400)
    expect(row(BRK)).toBeUndefined()
  })

  it('an oversized body is rejected', async () => {
    const res = await patch(BRK, null, { rawBody: JSON.stringify({ assetType: 'cash', pad: 'x'.repeat(2000) }) })
    expect(res.status).toBe(413)
    expect(row(BRK)).toBeUndefined()
  })

  it('bad ids: malformed and unknown are 404; a manual id is 404', async () => {
    for (const id of ['x', 'b123', 'B000000000000C001', 'b000000000000c00g', 'm0123456789abcdef', 'b000000000000c999']) {
      expect((await patch(id, { counted: false })).status, id).toBe(404)
    }
  })
})

describe('spending isolation', () => {
  it('turning sync on for an investment account stays 400 kind_mismatch', async () => {
    db.exec(`INSERT INTO accounts (id, label, kind, sort) VALUES ('chk-a', 'Example Checking', 'checking', 1)`)
    const res = await callRoute(banksAccount as never, db, `/api/budget/banks/accounts/${BRK}`, {
      method: 'PATCH', params: { id: BRK }, body: { sync: 'on', accountId: 'chk-a' }, env: { BANKS: createFakeBanks().binding },
    })
    expect(res.status).toBe(400)
    expect((await json(res)).error).toBe('kind_mismatch')
  })

  it('a linked PATCH adds no accounts row, and no Assets route source inserts into accounts', async () => {
    const before = accountsCount()
    await patch(BRK, { assetType: 'cash', personId: 'alex' })
    expect(accountsCount()).toBe(before)
    const files: string[] = []
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.ts$/.test(n) && !/\.test\.ts$/.test(n)) files.push(p)
      }
    }
    walk(join(HERE, '..'))
    files.push(join(HERE, '../../../../_lib/assetsDb.ts'), join(HERE, '../../../../_lib/assetsValidate.ts'))
    expect(files.length).toBeGreaterThan(6)
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/(INSERT\s+(OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+accounts\b/i)
  })
})
