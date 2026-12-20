// When the receipts Worker reads Gmail: ONE place, shared by the Worker (workers/receipts/src/index.ts), the status route's
// `nextRunAt` (functions/api/budget/email/status.ts) and the Receipts page text. The cron itself still ticks hourly at minute 23 UTC
// (workers/receipts/wrangler.toml) because the photo retries, the review settle pass, the re-match and the purge keep that cadence;
// only the Gmail work is gated to these hours. The gaps are 8 hours (03:23 to 11:23) and 16 hours (11:23 to 03:23 next day).

/** Minute of the hour the cron fires (UTC): `crons = ["23 * * * *"]` in workers/receipts/wrangler.toml. */
export const CRON_MINUTE = 23

/** UTC hours whose tick reads Gmail (03:23 and 11:23 UTC: late evening and early morning Eastern), ascending. */
export const MAIL_READ_HOURS_UTC: readonly number[] = [3, 11]

/** Longest gap between two mail reads, in hours (11:23 to 03:23 the next day). Sizes the review hold's heartbeat window. */
export const MAX_MAIL_GAP_HOURS = 16

/** True when a cron tick at `now` reads Gmail. */
export function isMailTick(now: Date): boolean {
  return MAIL_READ_HOURS_UTC.includes(now.getUTCHours())
}

/** The next mail read strictly after `now`, as an ISO string. */
export function nextMailRunAt(now: Date): string {
  for (let add = 0; add <= 24; add++) {
    const t = new Date(now)
    t.setUTCHours(t.getUTCHours() + add, CRON_MINUTE, 0, 0)
    if (t.getTime() > now.getTime() && MAIL_READ_HOURS_UTC.includes(t.getUTCHours())) return t.toISOString()
  }
  /* c8 ignore next */
  throw new Error('no mail hour configured')
}
