// The long-run US stock average the Assets what-if fills in as "Expected yearly return %" for an investment or retirement asset.
// Public data, cited. It is a historical average, not a forecast and not the person's own account.
//
// Derivation (the geometric average, i.e. the CAGR, of Damodaran's own series): per the page below (updated January 5, 2026),
// $100 invested in the S&P 500 including dividends at the start of 1928 grows to $1,157,598.95 at the end of 2025, which is
// 98 years. (1,157,598.95 / 100)^(1/98) - 1 = 0.10018, printed here as 10.02 (2 decimals).
// Geometric, not arithmetic: the what-if compounds monthly from a yearly rate, so the compounded figure is the matching one.
// Source: https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/histretSP.html

export const LONG_RUN_RETURN = {
  pct: 10.02,
  kind: 'geometric (compounded yearly)',
  span: '1928-2025',
  source: 'Damodaran, NYU Stern, Historical Returns on Stocks, Bonds and Bills (S&P 500 incl. dividends)',
  url: 'https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/histretSP.html',
  asOf: '2026-01-05',
} as const
