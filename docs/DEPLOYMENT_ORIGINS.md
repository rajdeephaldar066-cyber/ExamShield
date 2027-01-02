# Production browser and API origins

Status: the frontend custom hostname is configured on GitHub Pages, but its
currently served HTML still needs the corrected PR #3 build. The selected API
hostname implementation is a Cloudflare Pages Function gateway at
`https://api.examshield.run.place`. The project and DNS record are not yet
deployed.

## Domain and DNS ownership

The registered free domain is `examshield.run.place`, delegated under
`run.place`. DNS Exit currently provides its authoritative nameservers and
DNS record editor.

Keep DNS Exit as the DNS provider. Do not replace its nameservers with
Cloudflare nameservers. Although this delegated subdomain cannot be onboarded
as an ordinary standalone Cloudflare zone on the Free plan, Cloudflare Pages
supports custom **subdomains** on externally managed DNS without adding the
parent domain as a Cloudflare zone.

DNS Exit calls its CNAME editor **Alias Records**.

| Hostname | DNS Exit host | Target |
| --- | --- | --- |
| `app.examshield.run.place` | `app` | `rajdeephaldar066-cyber.github.io` |
| `api.examshield.run.place` | `api` | Exact Pages project hostname, e.g. `examshield-api-gateway.pages.dev` |

For the API hostname, first add `api.examshield.run.place` under the Pages
project's **Custom domains** settings. Then add the DNS Exit Alias/CNAME using
the exact `.pages.dev` hostname assigned by Cloudflare. Do not guess it.
Keep the existing `app` record and DNS Exit nameservers unchanged.

## GitHub Pages frontend

The GitHub Pages custom domain is `app.examshield.run.place`. The deployment
workflow on PR #3 runs `actions/configure-pages@v4` before building and passes
its `base_path` output to Next.js:

- Default project URL: `/ExamShield`.
- Custom hostname: empty base path, so assets are served from `/_next/`.

The public HTML was last checked and still referenced
`/ExamShield/_next/...`. That is evidence the old `main` build is still
published. The corrected workflow must be manually run from
`feat/cloudflare-byoc-platform`; do not merge either draft PR merely to deploy
the corrected static build. Verify the live HTML and the actual CSS/JS asset
responses after the workflow completes.

## Cloudflare Pages API hostname

The public API origin will be:

`https://api.examshield.run.place`

This repository uses 64-character SHA-256 Git commit IDs. Cloudflare
documents that Pages Git integration supports SHA-1 repositories only, so the
API gateway must use a **Direct Upload** Pages project deployed through
Wrangler from GitHub Actions. Do not connect it through Pages Git integration.

Create the Direct Upload project once with Wrangler, then deploy using
`.github/workflows/deploy-api-gateway.yml`:

- Project name: `examshield-api-gateway`.
- Production branch: `main`.
- Wrangler working directory: `api-proxy/`.
- Static output: `public/`.
- Pages Function source: `functions/api/[[path]].js`.
- Production variable: `CONTROL_PLANE_ORIGIN`, the exact HTTPS
  `.workers.dev` origin of the central control-plane Worker.

The workflow deploys with Wrangler from the project directory so the
`functions/` directory is included. Dashboard drag-and-drop does not compile
the Functions directory; use the Wrangler workflow for every deployment.
The Function forwards only `/api/*` requests to the configured control-plane
origin. It does not accept a target host from the browser. The outgoing fetch
uses manual redirect handling for OAuth `302 Location` responses and returns
the upstream response directly so `Set-Cookie`, multiple cookies, status and
CORS headers remain intact. The output directory contains `_routes.json` so
static assets do not invoke the Function.

Cloudflare Pages custom subdomains do not require the parent domain to be an
active Cloudflare zone. Add `api.examshield.run.place` in Pages → Custom
domains before creating the external DNS record, then create the exact
CNAME/Alias in DNS Exit pointing to the project's `.pages.dev` hostname.
Cloudflare provisions HTTPS after the hostname is activated. Do not use
Workers Custom Domains for this delegated subdomain; that feature has a
separate active-zone/zone-ownership requirement.

See [the Cloudflare Pages API gateway deployment guide](../api-proxy/README.md)
and [the central control-plane deployment guide](CONTROL_PLANE_DEPLOYMENT.md).

## Separate application and API origins

The control plane uses two distinct public origins:

- `APP_ORIGIN=https://app.examshield.run.place`: exact browser frontend origin.
  It controls credentialed CORS, browser Origin checks and post-login redirects.
- `API_ORIGIN=https://api.examshield.run.place`: exact public API origin
  exposed by Cloudflare Pages. It owns the host-only session and OAuth state
  cookies and is the origin of both OAuth callback URLs.

Production OAuth callbacks:

- `GOOGLE_REDIRECT_URI=https://api.examshield.run.place/api/auth/google/callback`
- `CLOUDFLARE_OAUTH_REDIRECT_URI=https://api.examshield.run.place/api/cloudflare/oauth/callback`

The Worker validates callback URLs against `API_ORIGIN`, not
`APP_ORIGIN`. The OAuth providers redirect the browser to the public API
hostname; the Pages Function forwards the callback to the Worker. The Worker
redirects successful sign-in back to `APP_ORIGIN`.

The two public origins must both use HTTPS and share the same site
(`examshield.run.place`) so the host-only `SameSite=Lax` cookies work with
credentialed requests from the frontend. A host-only cookie is not shared with
the frontend hostname; the browser sends it to the API hostname when the
frontend uses `credentials: "include"`.

Cookie and request rules:

- Keep `__Host-examshield_session`, `__Host-examshield_device` and OAuth
  state cookies host-only. Do not add a `Domain` attribute.
- Keep cookies `Secure; HttpOnly; SameSite=Lax; Path=/`.
- CORS must allow only the exact `APP_ORIGIN`, with
  `Access-Control-Allow-Credentials: true` and `Vary: Origin`.
- Never combine credentialed requests with `Access-Control-Allow-Origin: *`.
- State-changing browser API routes must enforce the exact expected Origin;
  CORS alone is not a CSRF defence.
- The frontend must call the API using absolute URLs under `API_ORIGIN` and
  `credentials: "include"`.

The Pages Function is only a transport gateway. It does not become the
control plane and must not receive Google or Cloudflare OAuth client secrets,
D1 credentials, token-encryption keys or gateway signing keys. Those remain
Cloudflare Worker secrets.

## Tenant infrastructure remains separate

The central control-plane Worker and its metadata D1 remain in the
ExamShield operator's Cloudflare account. Each personal teacher or institution
connects its own Cloudflare account for its tenant Worker + D1. Tenant Workers
continue to use their account-specific `workers.dev` URLs for server-to-server
gateway traffic.

Do not point the public API hostname at an organisation's tenant Worker. The
control-plane Worker remains ours; it proxies to each tenant's isolated Worker
after membership checks and signs the gateway assertion.

## Free-plan limits

Cloudflare Pages Functions are billed as Workers requests. The Workers Free
plan currently allows 100,000 requests per day across Pages Functions and
Workers in the account. Static assets excluded by `_routes.json` are free and
unlimited. The gateway uses one Function invocation per API request, in
addition to the control-plane Worker request. Monitor usage as traffic grows.

## Deployment gates

Before enabling real sign-in:

1. Publish the corrected GitHub Pages frontend build and verify root asset paths.
2. Create the Cloudflare Pages project from `api-proxy/`, add
   `api.examshield.run.place` as a custom subdomain and configure the DNS Exit
   CNAME to the exact `.pages.dev` hostname.
3. Create the central control-plane D1 database, replace the placeholder
   database ID, and apply migrations.
4. Deploy the control-plane Worker and set `CONTROL_PLANE_ORIGIN` in the
   Pages project's Production environment.
5. Configure `APP_ORIGIN`, `API_ORIGIN`, `GATEWAY_ISSUER`, Google OAuth,
   Cloudflare OAuth, AES token-encryption and Ed25519 gateway keys as Worker
   vars/secrets. Verify exact Cloudflare OAuth scopes from the authenticated
   scope catalogue; do not guess them.
6. Register the exact API-host OAuth callback URLs with Google and Cloudflare.
7. Test health, CORS preflight, session-cookie round-trip, logout, both OAuth
   callbacks, and redirects through the public API hostname.
8. Only then test BYOC account authorization and provisioning against a
   disposable Cloudflare account.

The control-plane deployment is separate from tenant provisioning. Each tenant
Worker + D1 is created later inside the respective teacher's or institution's
Cloudflare account.

A later paid-domain migration changes DNS, the frontend/API origins and OAuth
callback registrations. Tenant Worker URLs and tenant D1 databases do not move.
