// Public US federal income tax figures the Assets what-if uses for its tax estimate: per tax year, the bracket thresholds and the
// standard deduction for each filing status. Cited, keyed by year; the table for the next year is added each January (the IRS
// publishes the Revenue Procedure in October or November). Dollars in the source, stored here as cents. No state figures live in
// the repo: the state rate comes from the person's own W-2 withholding (taxEstimate.ts stateRatePct).
// Not used (out of scope, said in the panel's label): the age-65 or blind extra deduction, itemizing, credits, other income,
// the 0.9% Medicare surtax, the net investment income tax.

export type FilingStatus = 'single' | 'mfj' | 'mfs' | 'hoh'
/** Tax rate on taxable income above `overCents`. */
export interface Bracket { overCents: number; ratePct: number }
export interface YearTable {
  year: number
  source: string
  url: string
  /** The date these figures were read from the source. */
  asOf: string
  stdDeductionCents: Record<FilingStatus, number>
  brackets: Record<FilingStatus, Bracket[]>
}

const RATES = [10, 12, 22, 24, 32, 35, 37]
/** Seven thresholds in dollars (the first is 0) -> brackets in cents. */
const ladder = (overDollars: number[]): Bracket[] => overDollars.map((d, i) => ({ overCents: d * 100, ratePct: RATES[i] }))

export const TAX_TABLES: YearTable[] = [
  {
    year: 2026,
    source: 'IRS Rev. Proc. 2025-32, section 4.01 (Tables 1-4) and 4.14',
    url: 'https://www.irs.gov/pub/irs-drop/rp-25-32.pdf',
    asOf: '2026-12-02',
    stdDeductionCents: { single: 16_100_00, mfj: 32_200_00, mfs: 16_100_00, hoh: 24_150_00 },
    brackets: {
      mfj: ladder([0, 24_800, 100_800, 211_400, 403_550, 512_450, 768_700]),
      hoh: ladder([0, 17_700, 67_450, 105_700, 201_750, 256_200, 640_600]),
      single: ladder([0, 12_400, 50_400, 105_700, 201_775, 256_225, 640_600]),
      mfs: ladder([0, 12_400, 50_400, 105_700, 201_775, 256_225, 384_350]),
    },
  },
  {
    year: 2027,
    source: 'IRS Rev. Proc. 2026-35, section 4.01 (Tables 1-4) and 4.15',
    url: 'https://www.irs.gov/pub/irs-drop/rp-26-35.pdf',
    asOf: '2026-12-02',
    stdDeductionCents: { single: 16_600_00, mfj: 33_200_00, mfs: 16_600_00, hoh: 24_925_00 },
    brackets: {
      mfj: ladder([0, 25_600, 104_050, 218_250, 416_650, 529_100, 793_650]),
      hoh: ladder([0, 18_250, 69_650, 109_100, 208_300, 264_550, 661_350]),
      single: ladder([0, 12_800, 52_025, 109_125, 208_325, 264_550, 661_375]),
      mfs: ladder([0, 12_800, 52_025, 109_125, 208_325, 264_550, 396_825]),
    },
  },
]

/** The highest federal rate in any table (37 today); bounds how much of a withdrawal federal tax can take. */
export const topRatePct = (): number => Math.max(...TAX_TABLES.flatMap((t) => Object.values(t.brackets).flatMap((b) => b.map((x) => x.ratePct))))

/** That year's table; else the newest year below it (exact false); else the oldest. */
export function tableFor(year: number): { table: YearTable; exact: boolean } {
  const exact = TAX_TABLES.find((t) => t.year === year)
  if (exact) return { table: exact, exact: true }
  const below = [...TAX_TABLES].reverse().find((t) => t.year < year)
  return { table: below ?? TAX_TABLES[0], exact: false }
}
