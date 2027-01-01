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
- `CLOUDFLARE_OAUTH_REDIRECT_URI`: exact callback URL registered with Cloudflare. It must share the configured `APP_ORIGIN` and use HTTPS in production.
- `CLOUDFLARE_OAUTH_SCOPES`: space-separated, exact scope IDs that were enabled on the registered client.
- `CLOUDFLARE_TOKEN_ENCRYPTION_KEY`: base64url-encoded 32-byte random key used for AES-256-GCM at rest. Generate and store it in Cloudflare Worker secret storage. Never commit it, send it to the browser, or reuse the Google client secret as this key.

The Cloudflare OAuth flow is disabled unless all required values are valid. No production secrets are configured in this repository.

## Current endpoints

- `POST /api/cloudflare/oauth/start` — requires an ExamShield session, a workspace ID, and owner/institution-admin membership. Generates one-time state and an S256 PKCE verifier, encrypts the verifier, stores only the state hash, and redirects to Cloudflare.
- `GET /api/cloudflare/oauth/callback` — binds the callback to the same signed-in ExamShield user, atomically consumes the state, exchanges the code server-side, and fetches the accounts visible to the granted token.
- `GET /api/cloudflare/accounts/pending?tenant_id=...` — returns only the account IDs/names from the short-lived account-selection handoff to an authorized workspace administrator.
- `POST /api/cloudflare/accounts/select` — validates the selected account against that handoff, stores encrypted access/refresh tokens in the metadata database, records the granted scopes and account ID, and writes an audit event.

The OAuth callback does not create a Worker or D1 database. Provisioning is a later phase. A workspace must already exist and have an active owner/admin membership. The control plane now exposes initial `GET/POST /api/tenants` APIs for workspace discovery/creation; the frontend workspace and account-selection UI is not yet implemented.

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
