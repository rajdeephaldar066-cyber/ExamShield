# Cloudflare OAuth account linking (control-plane implementation)

This document describes the current server-side integration. It is not a claim that a production OAuth client has been registered or that live Cloudflare authorization has been tested.

## OAuth client registration (later, by the ExamShield operator)

ExamShield is a third-party SaaS, so its Cloudflare OAuth client must be owned by the ExamShield operator account and made **public** before unrelated teachers and school administrators can authorize it. Cloudflare documents that new clients are private by default, public clients require verified publisher-domain ownership, and promoting a client to public is permanent.

Register a server-side OAuth client with:

- Grant types: `authorization_code` and `refresh_token`.
- Response type: `code`.
- Token endpoint authentication: `client_secret_post`.
- Redirect URI: the exact production URL ending in `/api/cloudflare/oauth/callback`.
- Scopes: only the minimum account discovery, Workers deployment and D1 management scopes required by the implementation.

Do not guess scope identifiers. Cloudflare's authenticated `GET https://api.cloudflare.com/client/v4/oauth/scopes` catalogue is the source of truth. The endpoint requires a Cloudflare API token to inspect the catalogue; no operator token has been supplied or used in this development work. Confirm the exact scope IDs and their endpoint coverage before registering the production client. The client must be configured to allow every scope passed in `CLOUDFLARE_OAUTH_SCOPES`.

Official docs:
- https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/
- https://developers.cloudflare.com/fundamentals/oauth/integrate-with-cloudflare/
- https://developers.cloudflare.com/fundamentals/oauth/authorizing-an-application/
- https://developers.cloudflare.com/api/iam/oauth-scopes/methods/list/

## Runtime configuration

Set these as **Worker secrets/vars**, never in Git:

- `CLOUDFLARE_OAUTH_CLIENT_ID`: client ID from the operator-owned OAuth client.
- `CLOUDFLARE_OAUTH_CLIENT_SECRET`: server-side client secret.
- `CLOUDFLARE_OAUTH_REDIRECT_URI`: exact callback URL registered with Cloudflare. It must share the configured `API_ORIGIN`; both public origins use HTTPS in production.
- `CLOUDFLARE_OAUTH_SCOPES`: space-separated, exact scope IDs that were enabled on the registered client.
- `CLOUDFLARE_TOKEN_ENCRYPTION_KEY`: base64url-encoded 32-byte random key used for AES-256-GCM at rest. Generate and store it in Cloudflare Worker secret storage. Never commit it, send it to the browser, or reuse the Google client secret as this key.

The Cloudflare OAuth flow is disabled unless all required values are valid. No production secrets are configured in this repository.

## Current endpoints

- `POST /api/cloudflare/oauth/start` — requires an ExamShield session, a workspace ID, and owner/institution-admin membership. Generates one-time state and an S256 PKCE verifier, encrypts the verifier, stores only the state hash, and returns an authorizationUrl for the frontend to navigate to Cloudflare.
- `GET /api/cloudflare/oauth/callback` — binds the callback to the same signed-in ExamShield user, atomically consumes the state, exchanges the code server-side, and fetches the accounts visible to the granted token.
- `GET /api/cloudflare/accounts/pending?tenant_id=...` — returns only the account IDs/names from the short-lived account-selection handoff to an authorized workspace administrator.
- `POST /api/cloudflare/accounts/select` — validates the selected account against that handoff, stores encrypted access/refresh tokens in the metadata database, records the granted scopes and account ID, and writes an audit event.

The OAuth start endpoint returns an authorizationUrl to the frontend; the frontend then navigates the browser to Cloudflare. The OAuth callback uses `API_ORIGIN`; the browser reaches it through the Cloudflare Pages API gateway, while successful and failed flows redirect back to `APP_ORIGIN`. This keeps the API host's host-only session cookie on the API hostname. The OAuth callback does not create a Worker or D1 database. Provisioning is a later phase. A workspace must already exist and have an active owner/admin membership. The control plane now exposes initial `GET/POST /api/tenants` APIs for workspace discovery/creation; the frontend workspace and account-selection UI is not yet implemented.

## Security properties and current limits

- Cloudflare tokens are encrypted with AES-GCM before being written to D1. The browser receives neither token.
- The PKCE verifier is encrypted at rest and state is stored as a SHA-256 digest with user, tenant and expiry binding.
- State is one-time and callback processing is bound to the initiating ExamShield user session.
- Account selection is restricted to the accounts returned by Cloudflare for that authorization.
- A Cloudflare account ID is unique across connected tenants in the control-plane schema, enforcing the current one-account-per-tenant design.
- The pending account-selection handoff expires after ten minutes.
- No Cloudflare token refresh worker, revocation webhook/polling, disconnect UI, key rotation workflow, or provisioning API calls have been implemented yet. The stored refresh token is not yet used. Do not treat a connected account as deploy-ready until those lifecycle and provisioning steps are complete.
- The production OAuth client must be public for arbitrary teachers/schools to authorize it. Domain verification and the irreversible public-visibility promotion require operator action and are intentionally not performed here.

## Development validation

Unit tests mock external services. A successful CI run can validate request construction, state handling, encryption boundaries and database behavior, but cannot prove the real Cloudflare consent screen, live scope grants, token exchange or account listing until a production OAuth client is deliberately configured.


## Tenant provisioning permissions and lifecycle

After account selection, the owner/admin can request provisioning with
`POST /api/tenants/{tenant_id}/provision`. The endpoint is idempotent and guarded
by a D1 lease so concurrent requests cannot provision the same tenant at once.
It creates or reuses the deterministic D1 database, applies the tenant schema
once using a tenant-local migration ledger, creates or verifies the tagged Worker,
uploads a version, and activates the tenant only after its health endpoint returns
the expected tenant ID and database status.

The operator must configure these control-plane secrets:

- `GATEWAY_PRIVATE_KEY`: Ed25519 PKCS#8 private key used to sign gateway assertions.
- `GATEWAY_PUBLIC_KEY`: base64url-encoded raw 32-byte public key delivered to tenant Workers.
- Existing Cloudflare OAuth client and token-encryption secrets described above.

The public key must correspond to the private key. Never store the private key in
a tenant account or send it to a browser.

The Cloudflare OAuth client needs account discovery, D1 database write/query, and
Workers Scripts write permissions. Confirm the exact OAuth scope identifiers from
Cloudflare's authenticated OAuth scope catalogue before registering the client;
do not infer scope IDs from display labels. The implementation reports a safe
permission error if the selected grant cannot perform an API operation.

Cloudflare OAuth access tokens are refreshed server-side before provisioning when
their expiry is near. A rotated refresh token is encrypted and persisted. If a
refresh token is unavailable or revoked, the user must reconnect the account.

The tenant Worker is compiled from the repository source by
`scripts/build-tenant-worker.mjs`. The generated bundle is an ephemeral build
artifact under `src/generated`, not a hand-maintained copy. CI, tests, local
development and control-plane deploy commands generate it before use.

Before any resources are created, the control plane imports the configured
Ed25519 private and public keys and signs/verifies a random challenge to ensure
they are a matching pair. This prevents deploying a tenant Worker with a public
key that cannot verify the assertions minted by the control plane.

Provisioning requires the organisation's Cloudflare account to have a
`workers.dev` subdomain configured. If it does not, the account administrator
must enable that hostname in Cloudflare before retrying. ExamShield does not
register a domain or add a custom domain to the organisation's account.
