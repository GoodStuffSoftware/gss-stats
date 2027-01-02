// The one reader of the category purpose rule (ADR 0015): `sc-` (a Schedule C line) and `bu-` (a child a person added) ids are
// business categories, every other id is personal. An account's rows only take categories of its own purpose.
import type { AccountPurpose } from './types'

export const isBusinessCategory = (id: string | null | undefined): boolean => !!id && (id.startsWith('sc-') || id.startsWith('bu-'))

/** The same test in SQL, over a column or a bound parameter. NULL stays NULL: a caller that means "none" says so. */
export const BUSINESS_CAT_SQL = (col: string): string => `(${col} GLOB 'sc-*' OR ${col} GLOB 'bu-*')`

/** No category fits either purpose. */
export const purposeFits = (categoryId: string | null, purpose: AccountPurpose): boolean =>
  categoryId === null || isBusinessCategory(categoryId) === (purpose === 'business')
