# ADR 0002: Google sign-in in the app, replacing Cloudflare Access

- **Status:** Accepted (shipped in v0.5.0). The rollout is manual; see README "Auth".
- **Amended 2026-10-14 (v0.36.0): one role added.** "No roles" below no longer holds: besides
  the owner (`ALLOWED_EMAILS`), a **viewer** list in KV can sign in and read everything, and the
  gate refuses every write a viewer sends. Both lists are still re-checked on every request, and
  the role is never stored in the cookie. Details: README "Auth → View-only access".
- **Amended 2026-09-30: one hosted preview host** (see the end).
- **Amended 2026-11-27: one more unauthenticated path.** `POST /hooks/plaid` (Plaid's webhook) skips the session
  gate and is checked by Plaid's signature instead; see [ADR 0009](0009-bank-links-plaid.md) decision 3.
- **Date:** 2026-09-25
- **Code:** `functions/_middleware.ts` (host guard, then the auth gate),
  `functions/_lib/auth.ts` (gate and OAuth flow), `functions/_lib/auth.test.ts`,
  `functions/_lib/auth.workerd.test.mjs` with `auth.workerd-harness.ts` (checks run in workerd)

## Context

The dashboard and its API (RUM via `CF_ANALYTICS_TOKEN`, beacon geo from D1 `gss_geo`,
layout in KV) were protected only by a Cloudflare Access application on
`stats.goodstuff.software`. Nothing in the app checked identity: there was no
`Cf-Access-Jwt-Assertion` validation. A host-guard middleware 404'd every other hostname,
because a self-hosted Access app does not cover the project's `*.pages.dev` URL. The
owner wants to remove Access and sign in with Google "like deckhand".

**Nothing here needs to be public.** gss-beacon is a separate Pages project. It shares
only the D1 database with this app and makes no HTTP calls here, so every route can
require sign-in.

## The precedent: deckhand

Deckhand is an Express server on Hetzner behind cloudflared. Its sign-in code is
`core/oauth-google.mjs`, `routes/auth.mjs`, `core/session-auth.mjs`,
`docs/google-oauth-setup.md`, and decision D74/D76. How it works:

- Google's OAuth 2.0 authorization-code flow, as a confidential client. It asks for
  `openid email profile` with `access_type=online` and `prompt=select_account`.
- The anti-CSRF `state` is 24 random bytes, kept in a 10-minute HttpOnly `SameSite=Lax`
  cookie. That cookie is cleared on every callback outcome.
- Identity comes from the **userinfo** endpoint, and the email must be
  `email_verified`.
- Sessions are server-side rows in **SQLite**, stored as the hash of the session id,
  with a 7-day TTL (`DECKHAND_SESSION_TTL_HOURS`).
- The allowlist is `DECKHAND_ADMIN_EMAILS`: comma-separated, case-insensitive, exact
  match, no wildcards. It is applied on first login only and grants a role. Accounts
  that aren't on it are still created, with no role.
- Without config, login is disabled (503), never open.
- Rollout, from its decision log: the app-side gate came first, verified, and only
  then was the edge (Access) removed.

## Decision

The app enforces Google sign-in itself, in the Pages middleware that already runs on
every request (static assets, `/api/*`, `/auth/*`).

What we reused from deckhand:

- The OAuth flow shape, including `access_type=online` and `prompt=select_account`.
- The state cookie: 10 minutes, HttpOnly, Lax, cleared on every outcome.
- Requiring `email_verified`.
- The allowlist convention: comma-separated, case-insensitive, exact, no wildcards.
- The 7-day default TTL.
- Fail-closed behaviour when config is missing.
- The rollout order: app first, edge second.

What we changed, and why:

| Deckhand | gss-stats | Why |
|---|---|---|
| Sessions in SQLite, keyed by the session id's hash | **Stateless HMAC-SHA256-signed cookie** (`__Host-gss_session`) holding `{email, sub, iat, exp}` | Pages has no SQLite. There is one allowlisted owner, so a session table would only add storage and a revocation list for no benefit. |
| Allowlist checked on first login only, and grants a role | **Allowlist re-checked on every request.** No roles: you are on the list or you are refused. | This is a single-purpose owner dashboard, not multi-user RBAC. Re-checking means that taking an email off the list locks it out immediately, even with a live cookie. |
| Identity from userinfo, using the access token | **Identity from the ID token** returned by the token endpoint. We check `iss`, `aud`, `azp` (required to be ours when `aud` lists more than one client), `exp`, `iat` (not in the future beyond 5 minutes of skew), `nonce` and `email_verified` (only the JSON boolean `true` counts). | Saves a network round trip. It also lets us bind the login to our client (`aud`/`azp`) and to this attempt (`nonce`). |
| No PKCE, no nonce | **PKCE S256 plus an OIDC nonce.** The PKCE verifier is derived from `state` with HMAC, so it is never stored. | Current OAuth best practice (RFC 9700), and cheap. |
| Scope `openid email profile` | Scope **`openid email`** | We never use the profile. |
| Redirect URI from env or loopback | **Derived from the request origin** | The host guard lets only the canonical domain and loopback reach this code, so the value is fixed, and local dev works on any port. |
| `DECKHAND_*` variable names | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET`, `ALLOWED_EMAILS`, `SESSION_TTL_HOURS` | Pages variables are already scoped per project, and the one existing variable (`CF_ANALYTICS_TOKEN`) has no prefix. |
| Logout: POST with a custom-header CSRF guard | Logout: POST with an **`Origin` check applied to every non-GET request**, `/api/*` included | SameSite=Lax already stops cross-*site* posts. The Origin check also stops cross-*origin*, same-site posts from sibling `*.goodstuff.software` sites. |

Other rules:

- **Fail closed.** If `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET`
  (32 characters or more) or a non-empty `ALLOWED_EMAILS` is missing, everything gets
  a 503: JSON for the API, a page otherwise. The response names the missing variable,
  never a value.
- **Unauthenticated requests.** `/api/*` and `/auth/me` get `401` JSON. A `GET` page
  load or asset gets a `302` to `/auth/google/login?next=<path>`. `next` must be a
  same-origin path, so it can't be used as an open redirect.
- **Cookies.** Both cookies are HttpOnly, SameSite=Lax, Path=/, and carry the
  `__Host-` prefix and `Secure` on HTTPS. The prefix means a sibling subdomain can't
  plant or overwrite them. Plain-http requests off loopback are redirected to HTTPS
  before any cookie is set.
- **Signing.** Session and state cookies are signed with the same secret but with
  different purpose prefixes, so one can't be replayed as the other. Verification
  uses `crypto.subtle.verify`, which is constant-time.
- **Allowlist matching.** Exact and case-insensitive, never a substring or domain match.
  An email that isn't printable ASCII is refused before it is lower-cased, because
  lower-casing folds some non-ASCII letters onto ASCII ones (U+212A KELVIN SIGN becomes
  `k`). An `ALLOWED_EMAILS` entry that isn't plain ASCII is a configuration error.
- **Sessions.** Default length is 7 days. `SESSION_TTL_HOURS` must be a plain number
  from 1 to 720 (30 days); anything else is a configuration error (503), not a silent
  fallback. Lowering the setting also shortens sessions already issued. A session
  dated in the future (beyond 5 minutes of skew) is refused. Rotating `SESSION_SECRET`
  signs everyone out.
- **Local dev.** With `AUTH_DEV_BYPASS` set to exactly `1`, the gate is skipped only
  when the request host is `localhost` or `127.0.0.1`. On the deployed hostname the
  flag does nothing, so it can never open production. It is off by default, and the
  local server without it (or without Google config) returns 503.
- **Host guard.** Kept, so there is one origin for the cookie and the redirect URI,
  and `*.pages.dev` and preview URLs stay unreachable.
- **Response headers.** Every response that passed the gate gets `Cache-Control:
  private, no-store` (replacing Pages' `public, max-age=0, must-revalidate`), so no
  shared cache can hold the app shell and Back after sign-out can't show it from the
  browser's cache. It also gets `Content-Security-Policy: frame-ancestors 'none'` and
  `X-Frame-Options: DENY`. The gate's own HTML pages are unframeable too. Sign-out adds
  `Clear-Site-Data: "cache"`. Hashed assets are re-downloaded on each visit as a
  result; for one owner that cost is accepted.

### Why the ID token signature is not checked

The ID token comes straight from `https://oauth2.googleapis.com/token`, over TLS, in
reply to a request that we authenticated with our client secret and PKCE verifier.
OIDC Core §3.1.3.7(6) allows TLS server validation to stand in for signature
checking in this case, and Google's OpenID Connect guide says the same for the
server-side flow. Checking against JWKS would mean fetching and caching Google's
keys and handling key rotation, with no extra security on this channel. All the
claim checks are still done. If identity is ever taken from a token that did **not**
come straight from the token endpoint (implicit flow, a token passed in by the client,
etc.), the signature must be verified first. To keep this ruling valid:

- The token endpoint stays a constant in the code, never a setting.
- The token request is sent with `redirect: 'manual'`. A 3xx is not ok, so it is
  refused (502, no session), and the TLS argument can't silently extend to a redirect
  target. Not `'error'`: the Workers runtime rejects that value before sending anything,
  so every sign-in would fail, while Node accepts it. `functions/_lib/auth.workerd.test.mjs`
  checks the real request settings inside workerd.
- The unverified decoder is private to the callback and named for the token-endpoint
  response only (`unverifiedClaimsFromTokenEndpoint`).

## Alternatives considered

1. **Keep Cloudflare Access and add Google as its identity provider.** This needs no
   code and is the smallest change. But the owner explicitly wants Access removed,
   and it keeps the Zero Trust dependency and the edge-only gate (the app itself
   still trusts every request). Rejected because it doesn't meet the goal. It is
   still the fallback if this change has to be rolled back (see README "Auth").
2. **Keep Access and validate `Cf-Access-Jwt-Assertion` in the app**, as defence in
   depth. It hardens today's setup but still needs Access. Rejected for the same
   reason.
3. **Server-side sessions in KV, as deckhand does with SQLite.** This would allow
   revoking one session at a time. But every request would pay a KV read, KV is only
   eventually consistent, and with one owner, "revoke" already works through the
   allowlist or by rotating the secret. Rejected. It can be revisited if there are
   ever multiple users.
4. **Sessions in D1.** `gss_geo` is the beacon's shared database, which this app
   treats as read-only. Adding auth tables there couples two projects. Rejected.
5. **A library** such as Auth.js or `@hono/oauth-providers`. That means an extra
   runtime framework and dependency surface for about 300 lines of standard,
   fully tested code. Deckhand made the same call and hand-rolled its version.
   Rejected.
6. **Google Identity Services (the browser-side One Tap / Sign-In button) posting an
   ID token to us.** That token arrives through the browser, so it would need JWKS
   signature verification and a different CSRF model. The server-side code flow is
   simpler to get right. Rejected.
7. **Reuse deckhand's OAuth client** instead of creating a new one. It would work: add
   a second redirect URI. But both deployments would then share one client secret, so
   a leak or rotation in one affects the other. Rejected in favour of a **new OAuth
   client in the same Google Cloud project**, which reuses the consent screen and
   test users. See README "Auth".
8. **Encrypted cookies (JWE) instead of signed ones.** The session payload is only
   the owner's own email plus timestamps, which is not secret from its owner, and
   the cookie is HttpOnly. Signing gives the integrity we need. Rejected as
   unnecessary complexity.

## Consequences

- The app becomes the only gate once Access is removed. Removing Access **after** the
  gate is live and verified is required. Doing it in the other order would leave the
  dashboard open between those two steps. README "Auth" gives the order.
- Every new `/api/*` route (for example `/api/popups` on `feat/popup-tracking`) is
  covered automatically, because the gate works by path prefix.
- There is no way to revoke one session on its own. The levers are removing the
  email from `ALLOWED_EMAILS` or rotating `SESSION_SECRET`. Both need a redeploy,
  because Pages variables take effect on the next deployment.
- The Google consent screen's publishing status and test users (Google's own gate)
  apply in addition to `ALLOWED_EMAILS`.
- Identity is the verified email alone: there is no `sub` pinning and no `hd` check.
  Google's `email_verified` is only authoritative over time for `gmail.com` and Google
  Workspace addresses, so `ALLOWED_EMAILS` must hold only those (README "Auth" →
  Settings). Pinning `sub` is the upgrade if that ever has to change.
- Unauthenticated callers can make the callback call Google's token endpoint (with a
  junk code). The owner adds a Cloudflare rate-limiting rule on
  `/auth/google/callback` (README rollout step 5, before Access is removed) so a flood
  can't get the OAuth client throttled.

## Amendment 2026-09-30: one hosted preview host

A hosted preview at `https://dev.gss-stats.pages.dev` (a Pages preview deployment of
branch `dev`) is now served, so changes can be checked on real infrastructure before they
reach production. Everything above still holds for production.

- **One extra host, preview-only.** The host guard also serves the hostname in the
  `PREVIEW_HOST` variable when, and only when, it is set and the request host equals it
  exactly (no case folding, suffix or wildcard match). `PREVIEW_HOST` is defined only in
  `wrangler.toml`'s `[env.preview.vars]`, which Pages applies to preview deployments.
  Production has no `[env.production]` section, so it keeps the unchanged top-level config
  and never has `PREVIEW_HOST`; its host set is still the canonical domain plus loopback.
  Every other `*.pages.dev` host (the production `gss-stats.pages.dev`, other branch aliases,
  per-deployment hash URLs) still gets the 404, preview deployments included.
- **Its own origin, its own OAuth redirect.** The redirect URI is still derived from the
  request origin, so on the preview it is `https://dev.gss-stats.pages.dev/auth/google/callback`,
  which the owner registers on the OAuth client. The session cookie is `__Host-` scoped to
  that origin, so a preview session never works on production or the other way round.
- **Separate config store.** The preview binds `STATS_CONFIG` to its own KV namespace
  (`gss-stats-config-preview`), seeded once with a copy of production's `dashboard:default`,
  so saving a layout on the preview never writes production's layout or its backups.
- **Shared data.** The preview binds the same D1 databases and the same `ADS_SYNC` Worker
  as production (and the `gss-live` Worker): it reads real data, and an ads refresh there runs a real sync.
- **Its own secrets.** Pages keeps secrets per environment, so the preview is fail-closed
  (503) until the owner sets its sign-in secrets under Preview. README "Deploy" →
  "Preview (dev)" lists them.

## Amendment 2026-11-20: a separate list for the Budget section

`/api/budget/*` (the Budget section, [ADR 0007](0007-budget-section.md)) has its own allowlist,
the secret `BUDGET_ALLOWED_EMAILS` (comma-separated, exact and case-insensitive like
`ALLOWED_EMAILS`). Everything above still holds; budget adds a second condition.

- **Both are required.** An account must have a session (owner or viewer, as above) AND be on the
  budget list. The list narrows access and never grants it: a listed address that is neither an
  owner nor a view-only account gets 401 like any stranger.
- **Every method.** GET, HEAD and OPTIONS need the list as well as writes, for owner and viewer
  alike. An owner who is not listed gets 403 `budget_denied`; a viewer who is not listed gets 403
  `budget_denied` (not `view_only`).
- **Fail closed.** An unset, empty or blank list admits nobody, in both layers.
- **Listed viewers may write, here only.** The view-only rule (every write is 403) is lifted for a
  listed viewer on paths under `/api/budget/*`, and nowhere else. `VIEWER_READ_POSTS` is untouched.
  The Origin check for writes still runs first.
- **Path matching denies by default.** `isBudgetPath` reads the path decoded (up to three rounds),
  with backslashes as slashes, slashes collapsed, lower-cased, and with dot segments both as written
  and resolved; a path that will not decode counts as budget. So `/api/Budget`, `//`, `%62udget`,
  `budget%2Fmeta` and the bare `/api/budget` are all gated. The write lift for a listed viewer asks
  for the opposite: `isResolvedBudgetPath` needs the path to decode and BOTH readings (dot segments
  as written, and resolved) to sit under `/api/budget`, for the fully decoded path and for every
  earlier decode step that has no `%` left in it, so `/api/budget/..%2fconfig` and
  `/api/budget%252fx%2f..%2fconfig` are gated but get no write. A spelling that is under budget
  only once decoded (`%62udget`) still lifts.
- **Two layers.** The root gate (`functions/_lib/auth.ts`) and a scoped middleware
  (`functions/api/budget/_middleware.ts`, via `functions/_lib/budgetAccess.ts`) each check the list
  from the request; a catch-all `functions/api/budget/[[path]].ts` answers 404 for unknown budget
  paths so the middleware runs for every one. The middleware sets `context.data.budgetEmail`, the
  only identity a budget route reads (missing: 403), answers 503 `budget_db_missing` when
  `BUDGET_DB` is absent, and stamps every response `Cache-Control: private, no-store` and
  `Vary: Cookie`. The dev bypass counts only for a listed dev email. Order and `context.data`
  were checked on a local `wrangler pages dev` (the Pages docs do not state them): the root
  middleware wraps the scoped one, and `context.data` set there reaches the handler.
- **Operator note.** Pages secrets are per environment: set `BUDGET_ALLOWED_EMAILS` on Preview first;
  Production's stays unset (budget locked) until a production go. Removing an address takes effect
  on the next deployment, as for `ALLOWED_EMAILS`.

## Amendment 2026-11-26: one public page, /privacy

The gate has one exemption: GET and HEAD of exactly `/privacy` (case-sensitive; `/privacy/`,
`/privacy.html` and every other method stay gated). It serves the static `public/privacy.html`, never a
Function or D1, and is checked in `functions/_lib/auth.ts` after the https redirect and CSRF check. It reads
no session and sets no cookie. Why: publishing the Gmail receipts app through Google OAuth verification
requires a publicly reachable privacy policy. Everything else still needs a signed-in account.

## Amendment 2026-12-06: a second, opt-in sign-in path (A/B)

Stats now runs a second sign-in path as an A/B, behind the KV flag `signin:ab` in `STATS_CONFIG` (on only
when the value is exactly `on`). It serves the shared sign-in panel at `/signin-ab` with `/auth/v2/*`,
offering a Google bridge and passkeys, and keeps its sessions and credentials in its own D1 database. The
legacy Google flow in this ADR is unchanged and remains the default: with the flag off the new routes fall
through to the existing gate, and nothing links to the new page. The allowlist stays the single authority
for who may sign in. Rollback is deleting the flag (about 60 s). Design of the panel: platform ADR 0008.
README "Auth" → "Sign-in A/B" has the operator steps.

Accepted risks of the A/B, both consistent with the legacy trust in a verified email: a second Google account
with the same email address links to the existing user, and a refused bridge sign-in is audited with the
attempted `google:<sub>` in the internal audit table (no email is written).
