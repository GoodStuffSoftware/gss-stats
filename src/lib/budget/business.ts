// The one reader of the category purpose rule (ADR 0015): `sc-` (a Schedule C line) and `bu-` (a child a person added) ids are
// business categories, every other id is personal. An account's rows only take categories of its own purpose.
import type { AccountPurpose } from './types'

export const isBusinessCategory = (id: string | null | undefined): boolean => !!id && (id.startsWith('sc-') || id.startsWith('bu-'))

/** The same test in SQL, over a column or a bound parameter. NULL stays NULL: a caller that means "none" says so. */
export const BUSINESS_CAT_SQL = (col: string): string => `(${col} GLOB 'sc-*' OR ${col} GLOB 'bu-*')`

/** A Schedule C line (a top level business category): the Business pie and list count its children with it. */
export const isLineId = (id: string): boolean => id.startsWith('sc-')

/** A Schedule C line as the picker and the pie show it, with the line number printed on the form. */
export const lineLabel = (label: string, taxLine: string | null): string => (taxLine ? `Line ${taxLine} · ${label}` : label)

/** The slice (under a line) of the rows filed on the line itself rather than a category under it. */
export const ON_LINE_LABEL = 'Filed on the line itself'

/** No category fits either purpose. */
export const purposeFits = (categoryId: string | null, purpose: AccountPurpose): boolean =>
  categoryId === null || isBusinessCategory(categoryId) === (purpose === 'business')
