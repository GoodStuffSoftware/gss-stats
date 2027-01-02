import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { insideGitWorkTree, parseArgs, run, wranglerRead, type ReadDb } from './build-load-sql'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))
import { LITERAL_READ_MAX, RULES_SQL, historySqlLiteral, windowsArgLength } from '../../src/lib/budget/historyRead'
import { CARD_ROWS, CHECKING_ROWS, SAVINGS_ROWS, SEED, row, withoutBankGuard } from '../../src/lib/budget/__fixtures__/synthetic'

const MIGRATION = readFileSync('migrations/gss-budget/0001_init.sql', 'utf8')
// Every migration in order: the stand-in for the target D1 that the injected readDb reads (never wrangler, never a real database).
const ALL_MIGRATIONS = readdirSync('migrations/gss-budget').filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(`migrations/gss-budget/${f}`, 'utf8')).join('\n')

let root: string
let seedFile: string
let reqDir: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'budget-tool-'))
  seedFile = join(root, 'seed.json')
  reqDir = join(root, 'requests')
  mkdirSync(reqDir)
  writeFileSync(seedFile, JSON.stringify(SEED))
  // Two requests that overlap in time; the second repeats a statement of the first.
  const chk = { accountId: 'chk-a', periodStart: '2026-11-01', periodEnd: '2026-11-30', rows: CHECKING_ROWS }
  writeFileSync(join(reqDir, 'a.json'), JSON.stringify({ importId: 'imp-a', sourceLabel: 'a', statements: [chk, { accountId: 'sav-a', periodStart: '2026-11-01', periodEnd: '2026-11-30', rows: SAVINGS_ROWS }] }))
  writeFileSync(join(reqDir, 'b.json'), JSON.stringify({ importId: 'imp-b', sourceLabel: 'b', statements: [chk, { accountId: 'card-a', periodStart: '2026-11-01', periodEnd: '2026-11-30', rows: CARD_ROWS }] }))
})
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

describe('parseArgs', () => {
  it('needs all four flags with values', () => {
    expect(parseArgs(['--seed', 's', '--requests', 'r', '--out', 'o', '--context', 'none'])).toEqual({ seed: 's', requests: 'r', out: 'o', context: 'none' })
    expect(() => parseArgs(['--seed', 's', '--requests', 'r', '--context', 'none'])).toThrow(/missing --out/)
    expect(() => parseArgs(['--seed', '--requests', 'r', '--out', 'o', '--context', 'none'])).toThrow(/needs a value/)
    expect(() => parseArgs(['--bogus'])).toThrow(/unknown argument/)
  })

  it('--context is required and must be remote, local or none', () => {
    expect(() => parseArgs(['--seed', 's', '--requests', 'r', '--out', 'o'])).toThrow(/missing --context/)
    expect(() => parseArgs(['--seed', 's', '--requests', 'r', '--out', 'o', '--context'])).toThrow(/--context needs a value/)
    expect(() => parseArgs(['--seed', 's', '--requests', 'r', '--out', 'o', '--context', 'prod'])).toThrow(/--context must be remote, local or none/)
    expect(() => parseArgs(['--seed', 's', '--requests', 'r', '--out', 'o', '--context', 'REMOTE'])).toThrow(/--context must be/)
    for (const c of ['remote', 'local', 'none']) expect(parseArgs(['--seed', 's', '--requests', 'r', '--out', 'o', '--context', c]).context).toBe(c)
  })
})

describe('wranglerRead (spawnSync injected)', () => {
  const spawn = vi.mocked(spawnSync)
  const ok = (stdout: string, status = 0) => spawn.mockReturnValueOnce({ status, stdout, error: undefined } as never)
  it('runs node on wrangler with no shell and no window, as one argv element for the SQL, and returns the rows', () => {
    ok(JSON.stringify([{ success: true, results: [{ a: 1 }] }]))
    expect(wranglerRead('local', 'SELECT 1')).toEqual([{ a: 1 }])
    const [cmd, args, opts] = spawn.mock.calls.at(-1)! as unknown as [string, string[], Record<string, unknown>]
    expect(cmd).toBe(process.execPath)
    expect(args.slice(-5)).toEqual(['gss-budget', '--local', '--json', '--command', 'SELECT 1'])
    expect(opts).toMatchObject({ shell: false, windowsHide: true })
  })
  it.each([
    ['a non-zero exit', () => ok('[]', 1)],
    ['output that is not JSON', () => ok('MADE UP not json')],
    ['success: false', () => ok(JSON.stringify([{ success: false, results: [] }]))],
    ['a result that is not a list', () => ok(JSON.stringify([{ success: true, results: 'x' }]))],
    ['a spawn error', () => spawn.mockReturnValueOnce({ status: null, stdout: null, error: new Error('MADE UP boom') } as never)],
  ])('fails closed on %s with the fixed message', (_w, arrange) => {
    arrange()
    expect(() => wranglerRead('remote', 'SELECT 1')).toThrow(/^context read failed$/)
  })
})

describe('insideGitWorkTree', () => {
  it('is true under a folder holding .git, even for a path that does not exist yet', () => {
    const repo = join(root, 'fake-repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    expect(insideGitWorkTree(join(repo, 'out.sql'))).toBe(true)
    expect(insideGitWorkTree(join(repo, 'a', 'b', 'out.sql'))).toBe(true)
  })
  it('is true for a .git file, as a linked worktree has', () => {
    const wt = join(root, 'fake-worktree')
    mkdirSync(wt)
    writeFileSync(join(wt, '.git'), 'gitdir: elsewhere')
    expect(insideGitWorkTree(join(wt, 'out.sql'))).toBe(true)
  })
  it('is false outside any repo', () => {
    expect(insideGitWorkTree(join(root, 'plain', 'out.sql'))).toBe(false)
  })
})

describe('run', () => {
  it('refuses an --out inside a git work tree and writes nothing', async () => {
    const repo = join(root, 'refuse-repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    const out = join(repo, 'load.sql')
    await expect(run(['--seed', seedFile, '--requests', reqDir, '--out', out, '--context', 'none'], () => {})).rejects.toThrow(/inside a git work tree/)
    expect(() => readFileSync(out)).toThrow()
  })

  it('refuses this repository too', async () => {
    const out = join(process.cwd(), 'tmp-load.budget.sql')
    await expect(run(['--seed', seedFile, '--requests', reqDir, '--out', out, '--context', 'none'], () => {})).rejects.toThrow(/inside a git work tree/)
  })

  it('writes SQL that applies to the real migration, prints counts only, and a second apply adds nothing', async () => {
    const out = join(root, 'out', 'load.sql')
    const lines: string[] = []
    const sum = await run(['--seed', seedFile, '--requests', reqDir, '--out', out, '--context', 'none'], (l) => lines.push(l))
    const sql = readFileSync(out, 'utf8')

    const db = new DatabaseSync(':memory:')
    db.exec(MIGRATION)
    db.exec(withoutBankGuard(sql)) // the real migration here is 0001 alone: no bank_accounts table for the guard
    const n = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n
    expect(sum.reads).toBe(0) // --context none reads nothing
    expect(lines[0]).toBe('context: none (no purchase history)')
    expect(n('transactions')).toBe(sum.inserted)
    expect(sum.duplicates).toBeGreaterThan(0) // the repeated checking statement
    expect(sum.inserted).toBe(CHECKING_ROWS.length + SAVINGS_ROWS.length + CARD_ROWS.length)
    expect(n('imports')).toBe(2) // the two requests; the seed carries no rows, so it writes no imports row
    expect(n('merchant_rules')).toBe(SEED.rules!.length)
    expect((db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE pair_id IS NOT NULL').get() as { n: number }).n).toBe(sum.paired * 2)
    const before = n('transactions')
    db.exec(withoutBankGuard(sql))
    expect(n('transactions')).toBe(before)

    const printed = lines.join('\n')
    expect(printed).toMatch(/rows in: \d+, inserted: \d+/)
    for (const t of [...CHECKING_ROWS, ...CARD_ROWS]) expect(printed).not.toContain(t.description.slice(0, 8))
    expect(printed).not.toMatch(/-?\d{3,},\d\d|\$\d/)
  })

  it('reports an unreadable request by file name only', async () => {
    const bad = join(root, 'bad-requests')
    mkdirSync(bad)
    writeFileSync(join(bad, 'broken.json'), '{ not json SECRET')
    const err = await run(['--seed', seedFile, '--requests', bad, '--out', join(root, 'x', 'o.sql'), '--context', 'none'], () => {}).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('broken.json')
    expect((err as Error).message).not.toContain('SECRET')
  })
})

// ---- --context: rules and past purchases read once from the target database (made-up merchants; readDb is injected, wrangler never runs) ----
describe('run with --context remote|local', () => {
  const GROCER = 'MADE UP GROCER #4417' // no keyword the keyword map knows: a category can only come from history
  let ctxRoot: string
  let histDb: DatabaseSync
  let newDir: string
  let emptyDir: string
  const baseArgs = (dir: string, out: string, context: string): string[] => ['--seed', seedFile, '--requests', dir, '--out', out, '--context', context]

  /** A readDb over the stand-in database: records every call, runs the SQL for real. */
  const reader = (db: DatabaseSync): { readDb: ReadDb; calls: Array<{ target: string; sql: string }> } => {
    const calls: Array<{ target: string; sql: string }> = []
    return { calls, readDb: (target, sql) => { calls.push({ target, sql }); return db.prepare(sql).all() as Array<Record<string, unknown>> } }
  }
  const request = (importId: string, rows: Array<ReturnType<typeof row>>) =>
    JSON.stringify({ importId, sourceLabel: importId, statements: [{ accountId: 'chk-a', periodStart: '2026-11-01', periodEnd: '2026-11-30', rows }] })
  const loaded = (sqlFile: string): DatabaseSync => {
    const db = new DatabaseSync(':memory:')
    db.exec(ALL_MIGRATIONS)
    db.exec(readFileSync(sqlFile, 'utf8'))
    return db
  }
  const filed = (db: DatabaseSync) => db.prepare("SELECT category_id AS c, category_source AS s, confidence AS conf FROM transactions WHERE amount_cents = -1234 AND account_id = 'chk-a'").get()

  beforeAll(async () => {
    ctxRoot = mkdtempSync(join(tmpdir(), 'budget-ctx-'))
    // A stand-in target database: an earlier load of two rows of the made-up merchant, filed by hand under 'shopping'.
    const pastDir = join(ctxRoot, 'past')
    mkdirSync(pastDir)
    writeFileSync(join(pastDir, 'past.json'), request('imp-past', [row('2026-10-04', -1111, GROCER), row('2026-10-18', -2222, GROCER)]))
    await run(baseArgs(pastDir, join(ctxRoot, 'past.sql'), 'none'), () => {})
    histDb = loaded(join(ctxRoot, 'past.sql'))
    histDb.exec("UPDATE transactions SET category_id = 'shopping', category_source = 'manual' WHERE merchant_name <> ''")
    // The load under test: one new row of the same merchant, and a folder with no row text at all.
    newDir = join(ctxRoot, 'new')
    mkdirSync(newDir)
    writeFileSync(join(newDir, 'n.json'), request('imp-new', [row('2026-11-12', -1234, GROCER)]))
    emptyDir = join(ctxRoot, 'empty')
    mkdirSync(emptyDir)
    writeFileSync(join(emptyDir, 'e.json'), JSON.stringify({ importId: 'imp-empty', sourceLabel: 'e', statements: [] }))
  })
  afterAll(() => { rmSync(ctxRoot, { recursive: true, force: true }) })

  it('--context none: the keyword map and seed rules only, 0 reads; the same row stays uncategorized', async () => {
    const { readDb, calls } = reader(histDb)
    const out = join(ctxRoot, 'none.sql')
    const sum = await run(baseArgs(newDir, out, 'none'), () => {}, { readDb })
    expect(calls).toHaveLength(0)
    expect(sum.reads).toBe(0)
    expect(filed(loaded(out))).toMatchObject({ c: null, s: 'none' })
  })

  it('a load with text makes exactly 3 reads: rules, the business accounts, then one keyed history read, and files the row from past purchases', async () => {
    const { readDb, calls } = reader(histDb)
    const out = join(ctxRoot, 'remote.sql')
    const lines: string[] = []
    const sum = await run(baseArgs(newDir, out, 'remote'), (l) => lines.push(l), { readDb })
    expect(sum.reads).toBe(3)
    expect(calls).toHaveLength(3)
    expect(calls.map((c) => c.target)).toEqual(['remote', 'remote', 'remote'])
    expect(calls[0].sql).toBe(RULES_SQL)
    expect(calls[2].sql).toContain('json_each(') // the keyed history read, with its two arrays spliced in
    expect(calls[2].sql).not.toMatch(/\?[12]/)
    expect(calls[2].sql).toContain('made-up-grocer') // the keys are in the SQL sent to the database ...
    expect(filed(loaded(out))).toEqual({ c: 'shopping', s: 'auto', conf: 55 })
    // ... but never in what the tool prints.
    const rules = (histDb.prepare('SELECT COUNT(*) AS n FROM merchant_rules WHERE active = 1').get() as { n: number }).n
    expect(lines).toContain(`context: remote, rules ${rules}, history merchants 1`)
  })

  it('an account the target database marks business takes no household history on its statement rows', async () => {
    const businessDb = loaded(join(ctxRoot, 'past.sql'))
    businessDb.exec("UPDATE transactions SET category_id = 'shopping', category_source = 'manual' WHERE merchant_name <> ''")
    businessDb.exec("UPDATE accounts SET purpose = 'business' WHERE id = 'chk-a'")
    const out = join(ctxRoot, 'business.sql')
    await run(baseArgs(newDir, out, 'remote'), () => {}, { readDb: reader(businessDb).readDb })
    expect(filed(loaded(out))).toMatchObject({ c: null, s: 'none' })
  })

  it('--context local reads the local target', async () => {
    const { readDb, calls } = reader(histDb)
    await run(baseArgs(newDir, join(ctxRoot, 'local.sql'), 'local'), () => {}, { readDb })
    expect(calls.map((c) => c.target)).toEqual(['local', 'local', 'local'])
  })

  it('a load with no row text makes 2 reads (the rules, the business accounts) and no history read', async () => {
    const { readDb, calls } = reader(histDb)
    const lines: string[] = []
    const sum = await run(baseArgs(emptyDir, join(ctxRoot, 'empty.sql'), 'local'), (l) => lines.push(l), { readDb })
    expect(sum.reads).toBe(2)
    expect(calls).toHaveLength(2)
    expect(calls[0].sql).toBe(RULES_SQL)
    expect(lines.find((l) => l.startsWith('context:'))).toMatch(/^context: local, rules \d+, history merchants 0$/)
  })

  it('logs carry counts only: no merchant text, key, amount or path of the data', async () => {
    const { readDb } = reader(histDb)
    const lines: string[] = []
    await run(baseArgs(newDir, join(ctxRoot, 'logs.sql'), 'local'), (l) => lines.push(l), { readDb })
    const printed = lines.join('\n')
    for (const bad of [/grocer/i, /made.?up/i, /4417/, /1234/, /shopping/i, /mk-test/i]) expect(printed).not.toMatch(bad)
    expect(printed).toMatch(/context: local, rules \d+, history merchants 1/)
  })

  it.each([
    ['the rules read', 1],
    ['the history read', 2],
  ])('a failed %s throws a fixed message with nothing the read returned, and writes no SQL file', async (_what, failAt) => {
    let n = 0
    const readDb: ReadDb = (_t, sql) => { if (++n === failAt) throw new Error('boom MADE UP GROCER -1234 secret@example.com ' + sql.slice(0, 40)); return histDb.prepare(sql).all() as Array<Record<string, unknown>> }
    const out = join(ctxRoot, `fail-${failAt}.sql`)
    const lines: string[] = []
    const err = await run(baseArgs(newDir, out, 'remote'), (l) => lines.push(l), { readDb }).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('context read failed')
    expect(existsSync(out)).toBe(false)
    expect(lines).toEqual([])
  })

  it('a history row missing an expected column fails closed: fixed message, no SQL file, nothing printed', async () => {
    const out = join(ctxRoot, 'nocol.sql')
    const lines: string[] = []
    const readDb: ReadDb = (_t, sql) => {
      const rows = histDb.prepare(sql).all() as Array<Record<string, unknown>>
      return sql.includes('json_each') ? rows.map(({ n: _n, ...rest }) => rest) : rows // the history rows lose their count column
    }
    const err = await run(baseArgs(newDir, out, 'remote'), (l) => lines.push(l), { readDb }).catch((e: Error) => e)
    expect((err as Error).message).toBe('context read failed')
    expect(existsSync(out)).toBe(false)
    expect(lines).toEqual([])
  })

  it('an async readDb that rejects fails closed the same way', async () => {
    const readDb: ReadDb = () => Promise.reject(new Error('rows: MADE UP GROCER'))
    const out = join(ctxRoot, 'reject.sql')
    const err = await run(baseArgs(newDir, out, 'remote'), () => {}, { readDb }).catch((e: Error) => e)
    expect((err as Error).message).toBe('context read failed')
    expect(existsSync(out)).toBe(false)
  })

  it('too many merchants for one literal read: names the cause, no file, and only the rules and business accounts reads were made', async () => {
    const letters = (i: number) => String.fromCharCode(97 + (i % 26), 97 + (Math.floor(i / 26) % 26), 97 + (Math.floor(i / 676) % 26))
    const rows = Array.from({ length: 1000 }, (_, i) => row('2026-11-12', -1234, `MKTEST${letters(i).toUpperCase()} STORE${letters(i).toUpperCase()} SHOP${letters(i).toUpperCase()}`))
    const bigDir = join(ctxRoot, 'big')
    mkdirSync(bigDir)
    writeFileSync(join(bigDir, 'b.json'), request('imp-big', rows))
    const { readDb, calls } = reader(histDb)
    const out = join(ctxRoot, 'big.sql')
    const err = await run(baseArgs(bigDir, out, 'remote'), () => {}, { readDb }).catch((e: Error) => e)
    expect((err as Error).message).toMatch(/too many merchants for one context read/)
    expect(calls).toHaveLength(2)
    expect(existsSync(out)).toBe(false)
  })
})
