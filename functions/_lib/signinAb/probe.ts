// Typecheck probe for the @platform/signin-* packages (T8 sign-in A/B). Nothing imports this file and
// nothing calls its function: `npm run typecheck` resolving every import below is the whole point. It
// proves the published dist `.d.ts` files (which use `./x.ts` specifiers) resolve under this repo's
// TypeScript, and that every export the A/B work builds on exists under the name used here.
// Delete it once the real modules under this folder use the same imports.
import {
  CHALLENGE_TTL_MS,
  checkSession,
  createAddressLimiter,
  createAuthHandler,
  createLockout,
  hashId,
  isLocked,
  normalizeEmail,
  resolveRelyingParty,
  systemClock,
  Refusal,
} from '@platform/signin-server'
import type {
  AuditPort,
  AuthHandlerDeps,
  ChallengeStore,
  CredentialStore,
  OrgLookup,
  RateLimitStore,
  SessionPort,
  SignInProvider,
  UserDirectory,
} from '@platform/signin-server'
import { defineHandlerConformance, defineProviderConformance } from '@platform/signin-server/conformance'
import { createMemoryChallengeStore, createMemorySessionPort, SoftAuthenticator } from '@platform/signin-server/testing'
import { defineSigninPanel } from '@platform/signin-element'
import type { SigninPanelConfig } from '@platform/signin-element'
import type { SignInConfig } from '@platform/signin-core'

export interface ProbePorts {
  audit: AuditPort
  challenges: ChallengeStore
  credentials: CredentialStore
  rateLimits: RateLimitStore
  sessions: SessionPort
  users: UserDirectory
}

export function probe(deps: AuthHandlerDeps, provider: SignInProvider, org: OrgLookup, install: SignInConfig) {
  const config: SigninPanelConfig = { install, environment: 'probe' }
  return {
    handler: createAuthHandler(deps),
    checkSession,
    isLocked,
    resolveRelyingParty,
    createAddressLimiter,
    createLockout,
    hashId,
    normalizeEmail,
    Refusal,
    CHALLENGE_TTL_MS,
    clock: systemClock,
    provider,
    org,
    config,
    defineSigninPanel,
    defineHandlerConformance,
    defineProviderConformance,
    createMemoryChallengeStore,
    createMemorySessionPort,
    SoftAuthenticator,
  }
}
