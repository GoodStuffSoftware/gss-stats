// Local tool: turn a private seed and a folder of ImportRequest JSON files into one SQL file for
//   npx wrangler d1 execute gss-budget --local --file <out.sql>      (or --remote, by the lead only)
// Usage: npx tsx scripts/budget/build-load-sql.ts --seed <seed.json> --requests <dir> --out <file.sql> --context remote|local|none
// The packages are planned in date order with ONE shared context, so rows that appear in two overlapping
// statements are written once and transfers pair across accounts. The output holds private data: it is
// refused inside any git work tree (this repo is public). Prints counts only, never text or amounts.
//
// --context says where the rules and past purchases come from, so a statement row is categorized like a bank-synced one
// (rules made in the app, then how the same merchant was filed before, then the keyword map, then Needs review):
//   remote  read them from the production D1 (read-only, 2 queries per load)    local  same, from the local D1
//   none    no read: the seed's rules and the keyword map only
// A failed read stops the tool before any SQL file is written (fail closed), and never prints what the read returned.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ImportRequest, ImportSeed, MerchantRule, PlanContext } from '../../src/lib/budget/types'
import { emptyHistory } from '../../src/lib/budget/history'
import { RULES_SQL, historyArgs, historyFromRows, historySqlLiteral, rulesOf } from '../../src/lib/budget/historyRead'
import { extendContext, planImportDetailed } from '../../src/lib/budget/import'
import { ruleIdFor } from '../../src/lib/budget/rules'
import { renderPlanSql } from '../../src/lib/budget/sqlFile'

export const CONTEXTS = ['remote', 'local', 'none'] as const
export type ContextMode = (typeof CONTEXTS)[number]
export interface Args { seed: string; requests: string; out: string; context: ContextMode }

export function parseArgs(argv: readonly string[]): Args {
  const got: Partial<Record<'seed' | 'requests' | 'out' | 'context', string>> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--seed' || a === '--requests' || a === '--out' || a === '--context') {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value`)
      got[a.slice(2) as 'seed' | 'requests' | 'out' | 'context'] = v
    } else throw new Error(`unknown argument ${a}`)
  }
  for (const k of ['seed', 'requests', 'out', 'context'] as const) if (!got[k]) throw new Error(`missing --${k}`)
  if (!(CONTEXTS as readonly string[]).includes(got.context!)) throw new Error('--context must be remote, local or none')
  return got as Args
}

/** One read-only query against the budget D1 (`target` remote or local); the rows, or a throw. Injected so tests never call wrangler. */
export type ReadDb = (target: 'remote' | 'local', sql: string) => Promise<Array<Record<string, unknown>>> | Array<Record<string, unknown>>
export interface Deps { readDb: ReadDb }

const FAILED = 'context read failed'

/** The columns each context read must return. A row missing one (a changed wrangler output) fails the read closed instead of filing rows under "undefined". */
const RULE_COLUMNS = ['id', 'merchant_key', 'confidence', 'review', 'source', 'active']
const HISTORY_COLUMNS = ['merchant_key', 'merchant_name', 'category_id', 'category_source', 'purpose', 'by_key', 'n']
/** The accounts the app marked business (ADR 0015): their statement rows take business rules and categories only, as synced rows do. */
export const BUSINESS_ACCOUNTS_SQL = `SELECT id FROM accounts WHERE purpose = 'business'`
function checked(rows: Array<Record<string, unknown>>, columns: readonly string[]): Array<Record<string, unknown>> {
  if (!Array.isArray(rows) || rows.some((r) => r === null || typeof r !== 'object' || columns.some((c) => !(c in r)))) throw new Error(FAILED)
  return rows
}

/** wrangler's own entry file, so it can run under this Node with no shell (no cmd.exe command-line limit, no window). */
function wranglerBin(): string {
  const req = createRequire(import.meta.url)
  const pkgPath = req.resolve('wrangler/package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin?: string | Record<string, string> }
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.wrangler
  if (!bin) throw new Error(FAILED)
  return join(dirname(pkgPath), bin)
}

/** The real reader. Fails closed: any non-zero exit, unparsable output or `success: false` throws a fixed message, never the output (it can hold private rows). */
export const wranglerRead: ReadDb = (target, sql) => {
  let stdout: string
  try {
    const r = spawnSync(process.execPath, [wranglerBin(), 'd1', 'execute', 'gss-budget', `--${target}`, '--json', '--command', sql],
      { windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: false })
    if (r.error || r.status !== 0 || typeof r.stdout !== 'string') throw new Error(FAILED)
    stdout = r.stdout
  } catch { throw new Error(FAILED) }
  try {
    const parsed: unknown = JSON.parse(stdout)
    const first = Array.isArray(parsed) ? (parsed[0] as { success?: unknown; results?: unknown } | undefined) : undefined
    if (!first || first.success !== true || !Array.isArray(first.results)) throw new Error(FAILED)
    return first.results as Array<Record<string, unknown>>
  } catch { throw new Error(FAILED) }
}

/** True when `path` (which need not exist yet) lies inside a git work tree: any ancestor holds a `.git`. */
export function insideGitWorkTree(path: string): boolean {
  let dir = resolve(dirname(path))
  while (!existsSync(dir)) {
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  try { dir = realpathSync(dir) } catch { /* keep the lexical path */ }
  for (;;) {
    if (existsSync(join(dir, '.git'))) return true
    const up = dirname(dir)
    if (up === dir) return false
    dir = up
  }
}

function readJson<T>(file: string, what: string): T {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T } catch { throw new Error(`${what}: not readable JSON (${basename(file)})`) }
}

function sortKey(r: ImportRequest, file: string): string {
  const starts = r.statements?.map((s) => s.periodStart).sort() ?? []
  const ends = r.statements?.map((s) => s.periodEnd).sort() ?? []
  return `${starts[0] ?? '9999-99-99'}|${ends[0] ?? '9999-99-99'}|${file}`
}

export interface RunSummary {
  requests: number; rowsIn: number; inserted: number; duplicates: number; paired: number; needsReview: number
  perAccount: Record<string, number>
  /** Database reads made for the context (0 for --context none, at most 3). */
  reads: number
}

/**
 * The rules and past purchases the load plans with, read once from the database the load targets. The rules the plan will use are
 * the database's rules, with the seeds' rules added (a rule made in the app keeps its place over a seed rule with the same id),
 * because the history read must cover the merchants those rules' display names reach.
 */
async function readContext(target: 'remote' | 'local', readDb: ReadDb, seeds: ImportSeed[], texts: string[]): Promise<{ ctx: PlanContext; reads: number; ruleCount: number; merchants: number }> {
  let reads = 0
  let dbRules: MerchantRule[]
  try {
    dbRules = rulesOf(checked(await readDb(target, RULES_SQL), RULE_COLUMNS))
    reads++
  } catch { throw new Error(FAILED) }

  let businessAccountIds: Set<string>
  try {
    businessAccountIds = new Set(checked(await readDb(target, BUSINESS_ACCOUNTS_SQL), ['id']).map((r) => String(r.id)))
    reads++
  } catch { throw new Error(FAILED) }

  const seedRules: MerchantRule[] = []
  for (const sd of seeds) for (const r of sd.rules ?? []) seedRules.push({ ...r, id: await ruleIdFor(r), source: 'seed', active: true })
  const edit = new Set(dbRules.filter((r) => r.source === 'edit').map((r) => r.id))
  const planning = new Map<string, MerchantRule>()
  for (const r of dbRules) planning.set(r.id, r)
  for (const r of seedRules) if (!edit.has(r.id)) planning.set(r.id, r)

  let history = emptyHistory()
  let businessHistory = emptyHistory()
  const args = historyArgs(texts, [...planning.values()])
  if (args) {
    let sql: string
    try { sql = historySqlLiteral(args.keys, args.names) } catch { throw new Error('too many merchants for one context read: split the requests folder') }
    try {
      const evidence = checked(await readDb(target, sql), HISTORY_COLUMNS)
      history = historyFromRows(evidence)
      businessHistory = historyFromRows(evidence, 'business')
      reads++
    } catch { throw new Error(FAILED) }
  }
  return { ctx: { accounts: [], rules: dbRules, pairCandidates: [], existingIds: new Set(), history, businessHistory, businessAccountIds }, reads, ruleCount: dbRules.length, merchants: history.byKey.size }
}

export async function run(argv: readonly string[], log: (line: string) => void = console.log, deps: Deps = { readDb: wranglerRead }): Promise<RunSummary> {
  const args = parseArgs(argv)
  const out = resolve(args.out)
  if (insideGitWorkTree(out)) throw new Error('refusing --out inside a git work tree: the load file holds private data. Use a folder outside every repo.')

  const seed = readJson<ImportSeed>(resolve(args.seed), 'seed')
  const dir = resolve(args.requests)
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.json')).sort()
  const requests = files.map((f) => ({ file: f, req: readJson<ImportRequest>(join(dir, f), 'request') }))
  requests.sort((a, b) => (sortKey(a.req, a.file) < sortKey(b.req, b.file) ? -1 : 1))

  const nowIso = new Date().toISOString()
  const who = 'tool:build-load-sql'
  const chunks: string[] = []
  const sum: RunSummary = { requests: requests.length, rowsIn: 0, inserted: 0, duplicates: 0, paired: 0, needsReview: 0, perAccount: {}, reads: 0 }

  // The context reads come first and all of them before anything is written: a failed read stops the tool with no file.
  let ctx: PlanContext = { accounts: [], rules: [], pairCandidates: [], existingIds: new Set() }
  let contextLine = 'context: none (no purchase history)'
  if (args.context !== 'none') {
    const texts = requests.flatMap(({ req }) => (Array.isArray(req.statements) ? req.statements : []).flatMap((s) => (Array.isArray(s.rows) ? s.rows : []).map((r) => r.description)))
      .filter((t): t is string => typeof t === 'string')
    const read = await readContext(args.context, deps.readDb, [seed, ...requests.map(({ req }) => req.seed ?? {})], texts)
    ctx = read.ctx
    sum.reads = read.reads
    contextLine = `context: ${args.context}, rules ${read.ruleCount}, history merchants ${read.merchants}`
  }

  // The seed goes first, as a request with no statements, so every later row sees its accounts and rules.
  const seedPlan = (await planImportDetailed({ importId: `seed-${nowIso.slice(0, 10)}`, sourceLabel: 'seed', seed, statements: [] }, ctx, who, nowIso)).plan
  chunks.push(renderPlanSql(seedPlan))
  ctx = extendContext(ctx, seedPlan)

  for (const { req } of requests) {
    const { plan, duplicates } = await planImportDetailed(req, ctx, who, nowIso)
    chunks.push(renderPlanSql(plan))
    ctx = extendContext(ctx, plan)
    sum.rowsIn += plan.rowsIn
    sum.inserted += plan.txns.length
    sum.duplicates += duplicates
    sum.paired += plan.pairs.length
    sum.needsReview += plan.txns.filter((t) => t.needsReview).length
    for (const t of plan.txns) sum.perAccount[t.accountId] = (sum.perAccount[t.accountId] ?? 0) + 1
  }

  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, chunks.join(''), 'utf8')

  log(contextLine)
  log(`requests: ${sum.requests}`)
  for (const id of Object.keys(sum.perAccount).sort()) log(`account ${id}: ${sum.perAccount[id]} rows`)
  log(`rows in: ${sum.rowsIn}, inserted: ${sum.inserted}, deduped: ${sum.duplicates}, paired: ${sum.paired}, needs_review: ${sum.needsReview}`)
  log(`wrote ${basename(out)}`)
  return sum
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : 'failed')
    process.exit(1)
  })
}
