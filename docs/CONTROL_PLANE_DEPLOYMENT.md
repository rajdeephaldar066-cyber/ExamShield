# Central control-plane deployment

This guide deploys only ExamShield's central control-plane Worker and its
metadata D1 database in the ExamShield operator's Cloudflare account. It does
not create tenant Workers or tenant databases. Those are provisioned later
inside each teacher's or institution's own Cloudflare account.

Public origins:

- Frontend: `https://app.examshield.run.place`
- API proxy hostname: `https://api.examshield.run.place`
- Control-plane origin: the `workers.dev` URL printed by Wrangler after deploy

The Cloudflare Pages project at `api-proxy/` forwards the public API hostname to the
control-plane Worker. See [the API gateway guide](../api-proxy/README.md) and
[deployment origins](DEPLOYMENT_ORIGINS.md).

## 0. Preconditions

Before creating the backend resources:

1. Confirm the corrected GitHub Pages build is deployed and serves
   `/_next/...` asset URLs rather than `/ExamShield/_next/...`.
2. Create a Direct Upload Pages project (not Git integration) using
   `npx wrangler@4 pages project create`, with project name
   `examshield-api-gateway` and production branch `main`. Add
   `api.examshield.run.place` under Pages → Custom domains, then create the
   exact `api` Alias/CNAME to the project's `.pages.dev` hostname in DNS Exit.
   Add the Pages-only Cloudflare API token and account ID as GitHub Actions
   secrets before running the deployment workflow. The API hostname must have
   valid HTTPS before production OAuth is enabled.
3. Sign in to the Cloudflare account that will own the central control plane.
   This is the ExamShield operator account, not a teacher/institution tenant
   account. Install/use the Wrangler version in
   `cloudflare/control-plane/package.json`.

Do not change DNS Exit nameservers. Do not point the API hostname directly at
`workers.dev`; Cloudflare Pages is the public gateway. This is a Pages custom
subdomain, not a Workers Custom Domain, so the delegated parent domain does not
need to be an active Cloudflare zone.

## 1. Create the central metadata database

From the repository root:

```bash
cd cloudflare/control-plane
npx wrangler login
npx wrangler d1 create examshield-control-plane --update-config
```

Wrangler creates the **remote** D1 database and prints its UUID. The
`--update-config` flag updates this Worker's `wrangler.toml` binding with the
new database ID. Check that:

- binding is `DB`;
- database name is `examshield-control-plane`;
- `database_id` is the newly created UUID, not the all-zero placeholder;
- `migrations_dir` remains `migrations`.

Commit the resulting non-secret database ID in the deployment branch so the
Worker and migration commands use the same database. Do not create a second
database if the first command already succeeded; inspect Wrangler config and
`npx wrangler d1 list` first.

## 2. Configure non-secret Worker variables

The tracked `wrangler.toml` now contains the intended production values:

| Variable | Production value |
| --- | --- |
| `APP_ORIGIN` | `https://app.examshield.run.place` |
| `API_ORIGIN` | `https://api.examshield.run.place` |
| `GOOGLE_REDIRECT_URI` | `https://api.examshield.run.place/api/auth/google/callback` |
| `CLOUDFLARE_OAUTH_REDIRECT_URI` | `https://api.examshield.run.place/api/cloudflare/oauth/callback` |
| `GATEWAY_ISSUER` | `https://api.examshield.run.place` |

The API hostname can be pointed at Cloudflare Pages before the control plane exists; its
health route will become useful after the Worker is deployed and
`CONTROL_PLANE_ORIGIN` is configured in the Cloudflare Pages project's Production variables.

For local development, copy the template:

```bash
cp .dev.vars.example .dev.vars
```

Then keep local `APP_ORIGIN`, `API_ORIGIN` and redirect URIs on the same
localhost origin. The actual `.dev.vars` file is ignored by Git. Do not put
production secrets in this file or commit it.

## 3. Register and configure identity providers

### Google

Create a server-side OAuth client in Google Cloud Console. Register this
exact authorized redirect URI:

`https://api.examshield.run.place/api/auth/google/callback`

Configure the OAuth consent screen and authorized domain as required by
Google. The client ID is a Worker variable; its client secret is a Worker
secret. Keep the client secret out of Git and out of the Pages project.

### Cloudflare OAuth

Create the operator-owned Cloudflare OAuth client only after confirming the
exact required permission identifiers from the authenticated
`GET /client/v4/oauth/scopes` catalogue. The production redirect URI is:

`https://api.examshield.run.place/api/cloudflare/oauth/callback`

Use the authorization-code and refresh-token grant types required by the
implementation. The client must be public before unrelated teachers or
institutions can authorize it. Cloudflare's public-publisher verification and
public visibility promotion require deliberate operator action; promotion is
irreversible. Do not guess scope IDs or promote the client before domain
verification and scope review.

Cloudflare OAuth is intentionally disabled until all required values are
configured, including the minimum `account.read` scope and the exact additional
Workers/D1 permissions needed for tenant provisioning.

## 4. Generate and configure cryptographic material

The control plane requires:

- `CLOUDFLARE_TOKEN_ENCRYPTION_KEY`: base64url encoding of exactly 32 random
  bytes, used for AES-256-GCM encryption of stored OAuth tokens and PKCE data.
- `GATEWAY_PRIVATE_KEY`: base64url-encoded Ed25519 PKCS#8 private key.
- `GATEWAY_PUBLIC_KEY`: base64url-encoded raw 32-byte Ed25519 public key that
  matches that private key.

Generate the encryption key and matching Ed25519 gateway pair locally
from `cloudflare/control-plane`:

```bash
npm run generate:secrets
```

The script writes `.secrets.generated.json` with file permissions set to
`0600`, refuses to overwrite an existing key set, and verifies the Ed25519
pair before writing. The file is ignored by Git. Copy the values to the
matching Cloudflare Worker variables/secrets, store them securely, and delete
the local file afterward. Never paste them into chat, GitHub issues, commits,
Pages variables, or a public log. The public key is not secret, but keep it
paired with the private key.

## 5. Add Worker variables and secrets

Prepare the following values. The Worker does not exist until the initial
deployment in Step 6, so add them in the Dashboard only after that first
deployment. Keep production sign-in disabled until every value is configured.

**Non-secret variables**

- `GOOGLE_CLIENT_ID`
- `CLOUDFLARE_OAUTH_CLIENT_ID`
- `CLOUDFLARE_OAUTH_SCOPES` (the exact scope IDs granted to the registered
  Cloudflare OAuth client; space-separated)
- `GATEWAY_PUBLIC_KEY`

**Secrets**

- `GOOGLE_CLIENT_SECRET`
- `CLOUDFLARE_OAUTH_CLIENT_SECRET`
- `CLOUDFLARE_TOKEN_ENCRYPTION_KEY`
- `GATEWAY_PRIVATE_KEY`

The `APP_ORIGIN`, `API_ORIGIN`, callback URI and gateway issuer values are
already in `wrangler.toml`. Do not put secrets in `[vars]`. The initial
deployment can safely run without the OAuth credentials and gateway signing
keys; authentication and provisioning must remain disabled until they are
added.

You can also set secrets through `npx wrangler secret put KEY` from this
directory after the first deployment. Wrangler's `secret put` command creates
a new Worker version and deploys it immediately, so avoid treating it as a
staging-only operation. The Cloudflare Dashboard can be used to add the set of
variables/secrets after the Worker exists.

## 6. Apply migrations and deploy the Worker

First confirm the D1 ID is no longer the placeholder, then run:

```bash
npm install
npm run build:tenant-worker
npx wrangler d1 migrations apply examshield-control-plane --remote
npm run deploy
```

The deploy script builds the tenant Worker bundle and deploys the control-plane
Worker. Control-plane migrations `0001` through `0006` create the operator's
metadata schema, including identities, sessions, workspaces, OAuth connection
metadata, invitations and provisioning checkpoints.

At this stage the health endpoint can run, but Google sign-in, Cloudflare
account linking and provisioning must remain disabled until Step 7. Do not
manually create or migrate a shared tenant D1 database here. Tenant D1
databases are created independently in each connected customer Cloudflare
account by the BYOC provisioning flow.

## 7. Configure runtime variables and secrets

Now that the Worker exists, open Cloudflare Dashboard → Workers & Pages →
`examshield-control-plane` → Settings → Variables and Secrets. Add the
non-secret variables and secrets prepared in Step 5. Confirm the deployed
Worker has the exact values before starting real OAuth flows.

Adding or changing a secret creates a new Worker version. After configuring
the required variables/secrets, verify the latest deployment is healthy.

## 8. Connect Cloudflare Pages to the deployed Worker

Wrangler prints the central Worker URL, usually:

`https://examshield-control-plane.<account-subdomain>.workers.dev`

In the Pages project, open Settings → Variables and Secrets and set the
Production `CONTROL_PLANE_ORIGIN` variable to that exact HTTPS origin,
without a path or trailing slash. Redeploy the Pages project after adding the
variable.

Then test:

```bash
curl -i https://api.examshield.run.place/api/health
```

Expected healthy response:

```json
{
  "status": "ok",
  "service": "examshield-control-plane",
  "database": "reachable"
}
```

Also test that a preflight from the frontend origin is allowed and an unrelated
origin is rejected. Health alone does not verify session cookies or OAuth.

## 9. Production authentication acceptance tests

Before public login is enabled, test in a real browser:

1. `GET /api/auth/me` without a session returns HTTP 401.
2. Google start redirects to Google with the exact API callback URI.
3. Google callback returns the browser to `APP_ORIGIN` and the browser stores
   the API-host-only `__Host-examshield_session` and device cookies.
4. A credentialed frontend call to `API_ORIGIN/api/auth/me` returns the signed
   in user.
5. Logout removes the server-side session and clears its cookie.
6. CORS preflight from `APP_ORIGIN` succeeds with credentials; an untrusted
   origin is rejected.
7. Cloudflare OAuth round-trip stores encrypted tokens and lists only accounts
   visible to the authorizing user.
8. Provisioning succeeds against a disposable Cloudflare account, including
   tenant D1 creation, migration, Worker upload/deploy and health verification.

Use a separate disposable Cloudflare account for provisioning tests. Do not
test by creating a real customer tenant in the operator's production account.

## 10. Explicitly not part of this deployment

- No tenant Worker or tenant D1 is deployed centrally.
- No teacher/institution Cloudflare account is connected yet.
- The complete BYOC workspace and invitation frontend is still a separate
  implementation milestone.
- The legacy teacher-hosted FastAPI page is not the final BYOC experience.
- Production OAuth must remain disabled until the API hostname, cookies,
  frontend UI and provider callbacks pass the acceptance tests.
