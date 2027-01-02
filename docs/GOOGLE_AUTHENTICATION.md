# Google authentication and control-plane sessions

This document describes the first implemented identity slice for the ExamShield BYOC control plane.

## Flow

ExamShield uses Google's server-side OpenID Connect authorization-code flow. The control plane, not browser JavaScript, exchanges the authorization code and verifies the ID token.

1. The browser navigates to `GET /api/auth/google/start`. An optional `return_to` must be a same-origin path.
2. The control plane creates cryptographically random state, nonce, browser-binding and PKCE verifier values. Only SHA-256 hashes are stored in the metadata D1 database. The authorization request uses the S256 PKCE challenge method.
3. A short-lived, HttpOnly, Secure, SameSite=Lax browser-binding cookie binds the callback to the browser that initiated login.
4. The user authorizes ExamShield at Google's authorization endpoint.
5. Google redirects to `GET /api/auth/google/callback`. The control plane atomically consumes the one-time state record and checks the browser-binding cookie before exchanging the code with the PKCE verifier.
6. The control plane verifies the ID-token RS256 signature using Google's published JWKS, then validates issuer, audience/authorized party, expiry, issued-at time, not-before time when present, nonce and verified email.
7. The stable Google `sub` identifies the user. Email is mutable profile information, not the identity key.
8. The control plane creates a cryptographically random opaque ExamShield session. Only its SHA-256 hash is stored in `app_sessions`; the raw value is issued in an HttpOnly, Secure, SameSite=Lax cookie.
9. The browser also receives a long-lived opaque device cookie. Its SHA-256 hash is stored with the session, so a repeat login from the same browser replaces that browser's session instead of consuming another device slot.

The control plane never returns Google's ID token, access token, client secret or the raw ExamShield session token in a JSON response.

## Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/auth/google/start` | Begin Google authorization; accepts optional `return_to` path |
| GET | `/api/auth/google/callback` | Validate callback, establish user and session |
| GET | `/api/auth/me` | Return the current authenticated user's public profile |
| POST | `/api/auth/logout` | Revoke the current server-side session and clear its cookie |
| GET | `/api/tenants` | List the authenticated user's active workspaces and connection/provisioning state |
| POST | `/api/tenants` | Create a personal or institution workspace and its owner/admin membership |

Unauthenticated `/api/auth/me` requests return HTTP 401. Logout requires the configured application Origin. Unknown routes remain HTTP 404.

## Required Worker configuration

Configure these values for the control-plane Worker:

- `APP_ORIGIN`: exact canonical frontend origin, with no trailing slash.
- `API_ORIGIN`: exact public control-plane API origin, with no trailing slash.
- `GOOGLE_CLIENT_ID`: OAuth client ID created in Google Cloud Console.
- `GOOGLE_CLIENT_SECRET`: OAuth client secret, configured as a Worker secret and never committed.
- `GOOGLE_REDIRECT_URI`: exact registered callback URL ending in `/api/auth/google/callback`. It must share the exact origin in `API_ORIGIN`; both public origins must use HTTPS in production (HTTP localhost is allowed for local development).

For local development, use an untracked `.dev.vars` file. Never commit it. For a deployed Worker, use Wrangler secrets for `GOOGLE_CLIENT_SECRET`; configure the client ID and redirect URI as Worker variables or secrets according to the deployment policy.

The redirect URI configured in Google Cloud Console must exactly match `GOOGLE_REDIRECT_URI`. In production the browser starts login at `API_ORIGIN`; the Vercel proxy forwards the callback to the control-plane Worker, which redirects successful sign-in back to `APP_ORIGIN`. The frontend and API origins must be HTTPS sibling subdomains so the API's host-only SameSite cookies work with credentialed requests. The OAuth consent screen and authorized domains must also be configured before a real login can work.

No production credentials are included in this repository. No live Google login or production deployment has been performed as part of this implementation.

## Session and state lifecycle

- OIDC state and browser binding expire after 10 minutes and are consumed once.
- The browser-binding cookie is HttpOnly, Secure, SameSite=Lax and scoped to the host. It carries the short-lived PKCE verifier; only its hash is stored in D1.
- Sessions expire after 7 days. The server checks expiry on every authenticated request.
- A Google identity may have at most **two active browser-device sessions** at once. A third browser login is denied with the `device_limit_reached` login error; existing sessions are not silently displaced. The user must log out from one of the already-authorized browsers before another browser can sign in.
- Each browser installation receives a random 256-bit device cookie with a 1-year lifetime. The cookie is HttpOnly, Secure and SameSite=Lax; only its SHA-256 hash is stored in D1. A same-browser re-login rotates its session token and invalidates the previous session for that browser.
- Device slots are enforced by one conditional SQLite insert/upsert, backed by a unique index on `(user_id, device_hash)`. The check and write are one database statement, avoiding a check-then-insert race between simultaneous callbacks.
- Migration `0005_google_device_limit.sql` invalidates pre-migration sessions because they have no reliable browser-device identifier. Everyone signs in once after rollout; from then on every active session is device-bound and the two-device cap is strict.
- Session identifiers are 256-bit random values; only SHA-256 hashes are stored.
- Logout deletes the server-side session, so a copied old cookie no longer authenticates. The device cookie remains so that signing in again from the same browser does not consume an additional slot.
- The limit identifies browser installations, not physical hardware. A separate browser profile or private-browsing session may count as another device; clearing the device cookie also makes that browser appear new.
- State and session cookies use the `__Host-` prefix, Secure and Path=/, with no Domain attribute.
- State-changing logout requests require an exact Origin match. Credentialed CORS responses are restricted to `APP_ORIGIN`.

## Remaining work

This slice provides the server-side identity/session foundation, initial workspace APIs and institution invitation endpoints. It does not yet implement frontend sign-in/onboarding UI, workspace switching and invitation management UI, complete membership administration, Cloudflare token refresh/revocation lifecycle or tenant provisioning. See [institution workspaces and teacher invitations](INSTITUTION_INVITATIONS.md).

The current automated tests use generated signing keys and mocked Google discovery/token/JWKS responses. They exercise the cryptographic verification path without real Google credentials. Production OAuth configuration and a real-browser login test remain deployment gates.

## Google references

- [OpenID Connect API reference and discovery document](https://developers.google.com/identity/openid-connect/reference)
- [Google server-side OpenID Connect flow](https://developers.google.com/identity/openid-connect/openid-connect)
- [Verify Google ID tokens on your server](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)
