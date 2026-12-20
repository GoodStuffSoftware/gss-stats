import { describe, expect, it } from 'vitest'
import { CRON_MINUTE, MAIL_READ_HOURS_UTC, MAX_MAIL_GAP_HOURS, isMailTick, nextMailRunAt } from './receiptsSchedule'

const at = (iso: string): Date => new Date(iso)

describe('receiptsSchedule', () => {
  it('reads Gmail on the 11:23 UTC tick only', () => {
    const reads = Array.from({ length: 24 }, (_, h) => h).filter((h) => isMailTick(new Date(Date.UTC(2026, 11, 5, h, CRON_MINUTE))))
    expect(reads).toEqual([11])
    expect(MAIL_READ_HOURS_UTC).toEqual([11])
  })

  it('the next read is the next 11:23 UTC, strictly after now', () => {
    expect(nextMailRunAt(at('2026-12-05T01:10:30Z'))).toBe('2026-12-05T11:23:00.000Z')
    expect(nextMailRunAt(at('2026-12-05T11:22:59Z'))).toBe('2026-12-05T11:23:00.000Z')
    expect(nextMailRunAt(at('2026-12-05T11:23:00Z'))).toBe('2026-12-06T11:23:00.000Z')
    expect(nextMailRunAt(at('2026-12-05T23:59:59Z'))).toBe('2026-12-06T11:23:00.000Z')
  })

  it('crosses midnight, a month end and a year end', () => {
    expect(nextMailRunAt(at('2026-12-31T20:00:00Z'))).toBe('2027-01-01T11:23:00.000Z')
    expect(nextMailRunAt(at('2026-11-30T12:00:00Z'))).toBe('2026-12-01T11:23:00.000Z')
    expect(nextMailRunAt(at('2026-12-06T00:00:00Z'))).toBe('2026-12-06T11:23:00.000Z')
  })

  it('the longest gap between reads is the 24 hours MAX_MAIL_GAP_HOURS states', () => {
    const first = at(nextMailRunAt(at('2026-12-05T11:23:00Z')))
    const second = at(nextMailRunAt(first))
    expect((second.getTime() - first.getTime()) / 3_600_000).toBe(MAX_MAIL_GAP_HOURS)
  })
})
