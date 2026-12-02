// The one place this Worker writes a log line: an event name, counts and one code, nothing else.
// No names, amounts, descriptions, tokens, cursors or Plaid ids ever reach a log: callers pass numbers and a fixed
// code, and this helper drops anything that is not a short [a-z0-9_] name or a finite number.
// A test fails on any other console.* in workers/banks/src (workers/banks/test/index.test.ts).

const NAME = /^[a-z0-9_]{1,40}$/

const PLAID_CODE = /^[A-Z0-9_]{1,64}$/

/** `plaid`: Plaid's own error_type and error_code (fixed upper-case names; never its message or request id). */
export function log(event: string, counts: Record<string, number> = {}, code?: string | null, plaid?: { type: string; code: string }): void {
  const line: Record<string, string | number> = { event: NAME.test(event) ? event : 'invalid_event' }
  for (const [k, v] of Object.entries(counts)) {
    if (NAME.test(k) && typeof v === 'number' && Number.isFinite(v)) line[k] = Math.trunc(v)
  }
  if (code && NAME.test(code)) line.code = code
  if (plaid && PLAID_CODE.test(plaid.type) && PLAID_CODE.test(plaid.code)) {
    line.error_type = plaid.type
    line.error_code = plaid.code
  }
  console.log(JSON.stringify(line))
}
