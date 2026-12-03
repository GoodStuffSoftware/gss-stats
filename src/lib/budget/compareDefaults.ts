// What the Assets what-if starts each field with, and the plain note that says where it came from (the cp-note under the
// field). Pure: no I/O. Only facts the data already holds (the asset's type and tax type, the debt's payment source); a
// field that needs a tax rate or a return we do not have returns null and stays blank. See ComparePanel.vue.

import type { AssetRow, MinPaymentSource } from './types'

export interface AutoValue { text: string; label: string }

const isCashLike = (a: AssetRow) => a.assetType === 'cash' || a.assetType === 'savings'
const isRetirement = (a: AssetRow) => a.taxType === 'retirement'

/** The early-withdrawal penalty: 10 for a retirement tax type, otherwise 0. */
export function penaltyAuto(a: AssetRow): AutoValue {
  if (isRetirement(a)) return { text: '10', label: 'retirement account: 10% early-withdrawal penalty' }
  if (isCashLike(a)) return { text: '0', label: 'no penalty on cash or savings' }
  if (a.assetType === 'property') return { text: '0', label: 'no penalty on property' }
  return { text: '0', label: 'no penalty on a taxable account' }
}

/** Federal and state tax now: 0 only for taxable cash or savings (the money is already after tax); every other asset waits for a typed rate. */
export function taxNowAuto(a: AssetRow): AutoValue | null {
  if (a.taxType === 'taxable' && isCashLike(a)) return { text: '0', label: 'cash or savings: no income tax to take it out' }
  return null
}

/** Tax rate later: blank for a retirement tax type (a typed rate); 0 for the rest, with the reason. */
export function taxLaterAuto(a: AssetRow): AutoValue | null {
  if (isRetirement(a)) return null
  if (isCashLike(a)) return { text: '0', label: 'cash or savings: no tax later' }
  if (a.assetType === 'property') return { text: '0', label: 'tax on a sale is not counted' }
  return { text: '0', label: 'tax on gains is not counted' }
}

/** The note under a prefilled payment, by where the server took it from (budgetDb.ts mapMinPayment). */
export const PAY_LABEL: Record<MinPaymentSource, string> = {
  payments: 'from your last 3 months of payments',
  bank_min: 'minimum payment from the bank',
  bank_monthly: 'monthly payment from the bank',
  statement: 'minimum due on your last statement',
  terms: 'from loan terms',
  bank_last: 'your last payment, from the bank',
}

/** The note under an amount to withdraw the panel worked out itself. */
export const withdrawAutoLabel = (): string => 'covers the ticked debts after tax and penalty, up to the balance'
