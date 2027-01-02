# Production browser and API origins

Status: the frontend custom hostname is configured on GitHub Pages, but its
currently served HTML still needs the corrected PR #3 build. The production
API hostname has a selected implementation: a Vercel reverse-proxy project
that will expose `https://api.examshield.run.place` and forward requests to
the central Cloudflare control-plane Worker. The Vercel project, DNS record,
Worker and OAuth registrations are not deployed yet.

## Domain and DNS ownership

The registered free domain is `examshield.run.place`, delegated under
`run.place`. DNS Exit currently provides its authoritative nameservers and
DNS record editor.

Keep DNS Exit as the DNS provider. Do not replace its nameservers with
Cloudflare nameservers. The delegated subdomain cannot be onboarded as an
ordinary standalone Cloudflare zone on the Free plan, and a DNS CNAME alone
does not create a Cloudflare Worker Custom Domain.

DNS Exit calls its CNAME editor **Alias Records**.

| Hostname | DNS Exit host | Target |
| --- | --- | --- |
| `app.examshield.run.place` | `app` | `rajdeephaldar066-cyber.github.io` |
| `api.examshield.run.place` | `api` | The exact CNAME target shown by the Vercel project |

Do not include `https://`, a URL path or an IP address in a CNAME target.
Do not guess Vercel's target; copy the value shown in Project Settings →
Domains. Add any requested Vercel TXT verification record exactly as shown.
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

## Vercel API hostname

The public API origin will be:

`https://api.examshield.run.place`

The Vercel project is configured from the repository's `api-proxy/` directory.
Its Vercel route forwards every `/api/<path>` request to
`${CONTROL_PLANE_ORIGIN}/api/<path>`. It is an external-origin reverse proxy,
not a browser redirect. The browser keeps using `api.examshield.run.place`.

The Vercel project uses one environment variable:

- `CONTROL_PLANE_ORIGIN`: the exact HTTPS origin of the deployed central
  control-plane Worker, e.g.
  `https://examshield-control-plane.<account-subdomain>.workers.dev`.
  It is configured in Vercel Project Settings, not committed to Git.

Set the Vercel project's Root Directory to `api-proxy`, framework preset to
Other, and Production Branch to `feat/vercel-api-proxy` while this work
remains in draft PRs. After the proxy work is reviewed and merged, move the
Production Branch to the stable branch. Add `api.examshield.run.place` in
Vercel Project Settings → Domains, then create the exact CNAME/TXT records
Vercel requests in DNS Exit. Vercel provisions HTTPS after domain verification.

The proxy must pass through the original browser `Origin`, cookies, response
`Set-Cookie` headers and OAuth `Location` redirects. API responses are
marked `Cache-Control: no-store`. These behaviors still require a real
browser integration test before authentication can be considered production
ready.

See [the Vercel API gateway deployment guide](../api-proxy/README.md) and [the central control-plane deployment guide](CONTROL_PLANE_DEPLOYMENT.md).

## Separate application and API origins

The control plane uses two distinct public origins:

- `APP_ORIGIN=https://app.examshield.run.place`: exact browser frontend origin.
  It controls credentialed CORS, browser Origin checks and post-login redirects.
- `API_ORIGIN=https://api.examshield.run.place`: exact public API origin
  exposed by Vercel. It owns the host-only session and OAuth state cookies and
  is the origin of both OAuth callback URLs.

Production OAuth callbacks:

- `GOOGLE_REDIRECT_URI=https://api.examshield.run.place/api/auth/google/callback`
- `CLOUDFLARE_OAUTH_REDIRECT_URI=https://api.examshield.run.place/api/cloudflare/oauth/callback`

The Worker validates callback URLs against `API_ORIGIN`, not
`APP_ORIGIN`. The OAuth providers redirect the browser to the public API
hostname; Vercel forwards the callback to the Worker. The Worker redirects
successful sign-in back to `APP_ORIGIN`.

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
- Never combine credentialed requests with
  `Access-Control-Allow-Origin: *`.
- State-changing browser API routes must enforce the exact expected Origin;
  CORS alone is not a CSRF defence.
- The frontend must call the API using absolute URLs under
  `API_ORIGIN` and `credentials: "include"`.

The Vercel proxy does not become the control plane and must not receive Google
or Cloudflare OAuth client secrets, D1 credentials, token-encryption keys or
gateway signing keys. Those remain Cloudflare Worker secrets.

## Tenant infrastructure remains separate

The central control-plane Worker and its metadata D1 remain in the
ExamShield operator's Cloudflare account. Each personal teacher or institution
connects its own Cloudflare account for its tenant Worker + D1. Tenant Workers
continue to use their account-specific `workers.dev` URLs for server-to-server
gateway traffic.

Do not point the public API hostname at an organisation's tenant Worker. The
control-plane Worker remains ours; it proxies to each tenant's isolated Worker
after membership checks and signs the gateway assertion.

## Deployment gates

Before enabling real sign-in:

1. Publish the corrected GitHub Pages frontend build and verify root asset paths.
2. Deploy the Vercel `api-proxy/` project, attach
   `api.examshield.run.place`, configure its CNAME/TXT DNS records and TLS.
3. Create the central control-plane D1 database, replace the placeholder
   database ID, and apply migrations.
4. Deploy the control-plane Worker and set `CONTROL_PLANE_ORIGIN` in Vercel.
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
