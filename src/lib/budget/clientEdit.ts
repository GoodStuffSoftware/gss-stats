// Browser calls behind the Budget table (docs/adr/0007-budget-section.md): a page of transactions, the
// PATCH of one row, a new category, and the rule made from an edit. Every route answers JSON; an error body is
// { error, message?, current? }. A failure is thrown as BudgetApiError, whose message reads "budget <status>: ..."
// so the app's 401 handling (session.ts isAuthError) recognises it. A 401 or a network failure runs the
// confirming session probe (the same one src/api.ts runs) before the error is rethrown.
import { checkSessionExpired, isAuthError, isNetworkError } from '../../session'
import type { DebtType } from './debtType'
import type { ApiError, AssetRow, AssetType, BudgetErrorCode, CategoryCreateRequest, CategoryCreateResponse, RuleFromEdit, RuleResponse, SimilarApply, TaxProfile, TaxProfileInput, SimilarApplyResponse, SimilarResponse, Txn, TxnPage, TxnPatch, TxnPatchResponse, TaxType, TxnQuery } from './types'

export class BudgetApiError extends Error {
  readonly status: number
  readonly code: BudgetErrorCode | null
  /** The row as the server has it now (409 only). */
  readonly current: Txn | null
  constructor(status: number, code: BudgetErrorCode | null, message: string, current: Txn | null = null) {
    super(`budget ${status}: ${message}`)
    this.name = 'BudgetApiError'
    this.status = status
    this.code = code
    this.current = current
  }
}

/** TxnQuery as a query string. Only values that are set go in; `review` is sent as `review=1`. */
export function txnQueryString(q: TxnQuery): string {
  const p = new URLSearchParams()
  p.set('from', q.from)
  p.set('to', q.to)
  p.set('person', q.person)
  p.set('scope', q.scope)
  if (q.category) p.set('category', q.category)
  if (q.merchant) p.set('merchant', q.merchant)
  if (q.account) p.set('account', q.account)
  if (q.purpose) p.set('purpose', q.purpose)
  if (q.sub) p.set('sub', q.sub)
  if (q.review) p.set('review', '1')
  if (q.cursor) p.set('cursor', q.cursor)
  if (q.limit) p.set('limit', String(q.limit))
  if (q.facets && !q.cursor) p.set('facets', '1')
  return p.toString()
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    const res = await fetch(`/api/budget${path}`, {
      cache: 'no-store',
      ...init,
      headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as Partial<ApiError> | null
      throw new BudgetApiError(res.status, body?.error ?? null, body?.message ?? body?.error ?? res.statusText, body?.current ?? null)
    }
    return (await res.json()) as T
  } catch (e) {
    if (isNetworkError(e) || isAuthError(e)) await checkSessionExpired()
    throw e
  }
}

export function fetchTxnPage(q: TxnQuery): Promise<TxnPage> {
  return call<TxnPage>(`/transactions?${txnQueryString(q)}`)
}

export function patchTxn(id: string, patch: TxnPatch): Promise<TxnPatchResponse> {
  return call<TxnPatchResponse>(`/transactions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
}

/** POST /categories: make a category (or get the one of that name, any letter case: `created` is false). `parentId` (a
 *  Schedule C line) makes a business category under it. */
export function createCategory(name: string, parentId?: string): Promise<CategoryCreateResponse> {
  return call<CategoryCreateResponse>('/categories', { method: 'POST', body: JSON.stringify({ name, ...(parentId ? { parentId } : {}) } satisfies CategoryCreateRequest) })
}

export function createRule(req: RuleFromEdit): Promise<RuleResponse> {
  return call<RuleResponse>('/rules', { method: 'POST', body: JSON.stringify(req) })
}

/** GET /transactions/similar: only the opaque id goes in the URL (never a merchant, category or search text). */
export function fetchSimilar(id: string): Promise<SimilarResponse> {
  return call<SimilarResponse>(`/transactions/similar?id=${encodeURIComponent(id)}`)
}

export function applySimilar(req: SimilarApply): Promise<SimilarApplyResponse> {
  return call<SimilarApplyResponse>('/transactions/similar', { method: 'POST', body: JSON.stringify(req) })
}

// Assets writes (assets plan section 3). Only ids and dates go in a URL; everything else is the JSON body.

export interface ManualAssetCreate {
  label: string
  assetType: AssetType
  propertyKind?: 'home' | 'vehicle' | 'other'
  taxType?: TaxType
  personId?: string | null
  withdrawable?: boolean | null
  rateBp?: number | null
  valueCents: number
  asOf: string
}
export interface ManualAssetPatch {
  label?: string
  propertyKind?: 'home' | 'vehicle' | 'other' | null
  taxType?: TaxType | null
  personId?: string | null
  archived?: boolean
  withdrawable?: boolean | null
  rateBp?: number | null
}
export interface ManualAssetValue { asOf: string; valueCents: number }
export interface LinkedAssetPatch {
  assetType?: AssetType | null
  taxType?: TaxType | null
  personId?: string | null
  counted?: boolean | null
  withdrawable?: boolean | null
  rateBp?: number | null
}

/** GET /assets/manual?archived=1: the archived manual assets (the summary hides them), for a person or 'all'. */
export function fetchArchivedAssets(person: string): Promise<{ assets: AssetRow[] }> {
  return call<{ assets: AssetRow[] }>(`/assets/manual?archived=1&person=${encodeURIComponent(person)}`)
}
/** POST /assets/manual: creates the asset and its first value; answers the new id. */
export function createManualAsset(req: ManualAssetCreate): Promise<{ id: string }> {
  return call<{ id: string }>('/assets/manual', { method: 'POST', body: JSON.stringify(req) })
}
export function patchManualAsset(id: string, patch: ManualAssetPatch): Promise<unknown> {
  return call<unknown>(`/assets/manual/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
}
/** DELETE /assets/manual/:id: a hard delete (the values go too). For mistakes; the UI offers Archive first. */
export function deleteManualAsset(id: string): Promise<unknown> {
  return call<unknown>(`/assets/manual/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
/** GET /assets/manual/:id/values: the value history, newest first. */
export function fetchManualAssetValues(id: string): Promise<{ values: ManualAssetValue[] }> {
  return call<{ values: ManualAssetValue[] }>(`/assets/manual/${encodeURIComponent(id)}/values`)
}
/** PUT /assets/manual/:id/values: add or replace the value on a date. */
export function putManualAssetValue(id: string, value: ManualAssetValue): Promise<unknown> {
  return call<unknown>(`/assets/manual/${encodeURIComponent(id)}/values`, { method: 'PUT', body: JSON.stringify(value) })
}
/** DELETE /assets/manual/:id/values?asOf=: removes one entry (409 when it is the last one). */
export function deleteManualAssetValue(id: string, asOf: string): Promise<unknown> {
  return call<unknown>(`/assets/manual/${encodeURIComponent(id)}/values?asOf=${encodeURIComponent(asOf)}`, { method: 'DELETE' })
}
/** PATCH /assets/linked/:bankAccountId: how a linked bank account counts in Assets (null resets a field). */
export function patchLinkedAsset(bankAccountId: string, patch: LinkedAssetPatch): Promise<unknown> {
  return call<unknown>(`/assets/linked/${encodeURIComponent(bankAccountId)}`, { method: 'PATCH', body: JSON.stringify(patch) })
}

/** PATCH /debts/:id: a person's choice of the debt's type (null returns to the type derived from the bank, the account kind or the name). */
export function setDebtType(id: string, debtType: DebtType | null): Promise<unknown> {
  return call<unknown>(`/debts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ debtType }) })
}
/** POST /debts/:copyId/merge: count one real account once (the bank-fed copy joins keepId, the statement side). Owner of the bank link only. */
export function mergeDebt(copyId: string, keepId: string): Promise<unknown> {
  return call<unknown>(`/debts/${encodeURIComponent(copyId)}/merge`, { method: 'POST', body: JSON.stringify({ keepId }) })
}

// Tax profile (Assets what-if): last year's W-2 boxes, typed in. Private; only the person id goes in a URL.
export function fetchTaxProfiles(person: string): Promise<{ profiles: TaxProfile[] }> {
  return call<{ profiles: TaxProfile[] }>(`/tax-profile?person=${encodeURIComponent(person)}`)
}
export function putTaxProfile(p: TaxProfileInput): Promise<unknown> {
  return call<unknown>('/tax-profile', { method: 'PUT', body: JSON.stringify(p) })
}
export function deleteTaxProfile(personId: string): Promise<unknown> {
  return call<unknown>(`/tax-profile?person=${encodeURIComponent(personId)}`, { method: 'DELETE' })
}
