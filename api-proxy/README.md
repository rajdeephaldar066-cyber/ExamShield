# ExamShield API gateway

This is a small Vercel project whose only job is to provide the public API
hostname and reverse-proxy `/api/*` requests to the central Cloudflare
control-plane Worker.

It does not contain authentication logic, tenant data, OAuth credentials or
Cloudflare API tokens. Those remain in the Cloudflare control plane.

## Public hostname

The intended production URL is:

`https://api.examshield.run.place`

DNS Exit remains authoritative for `examshield.run.place`. Do not change its
nameservers.

## Vercel project setup

1. Import this repository as a **separate Vercel project**.
2. Set the project Root Directory to `api-proxy`.
3. Select the **Other** framework preset; no build command or dependencies are
   required.
4. Set the project's Production Branch to `feat/vercel-api-proxy` while this
   work remains in draft PRs. After the backend changes are reviewed and merged,
   change the Production Branch to the chosen stable branch.
5. In Project Settings → Environment Variables, add
   `CONTROL_PLANE_ORIGIN` for the Production environment. Its value must be
   the exact HTTPS origin of the deployed control-plane Worker, for example
   `https://examshield-control-plane.<account-subdomain>.workers.dev`.
   Do not add a path, trailing slash, query string or secret to this variable.
6. Add `api.examshield.run.place` under Project Settings → Domains.
7. Copy the exact DNS record Vercel displays for that hostname. In DNS Exit,
   create an Alias/CNAME record with host `api` and that exact target. Keep the
   existing DNS Exit nameservers and all existing records unchanged.
8. Wait for Vercel to verify the domain and provision HTTPS. The public API
   origin is then `https://api.examshield.run.place`.

Vercel may also request a TXT ownership-verification record. Add it exactly as
shown in the Vercel dashboard if required. Do not guess a generic CNAME target;
use the project-specific value Vercel displays.

## Routing and request handling

The Vercel route forwards the original `/api/<path>` and query string to
`CONTROL_PLANE_ORIGIN/api/<path>`. It is an external-origin reverse proxy,
not a redirect, so the browser continues to use `api.examshield.run.place`.

The route allows browser request headers and upstream response headers to pass
through; this is required for the control plane's Origin checks, session
cookies, OAuth redirects and credentialed CORS. API responses are marked
`Cache-Control: no-store` so session and OAuth responses are not cached.

The Cloudflare Worker must still be configured with:

- `APP_ORIGIN=https://app.examshield.run.place`
- `API_ORIGIN=https://api.examshield.run.place`
- `GOOGLE_REDIRECT_URI=https://api.examshield.run.place/api/auth/google/callback`
- `CLOUDFLARE_OAUTH_REDIRECT_URI=https://api.examshield.run.place/api/cloudflare/oauth/callback`
- `GATEWAY_ISSUER=https://api.examshield.run.place`

The two browser origins must both use HTTPS and share the same site so the
control plane's host-only `__Host-` cookies work with credentialed browser
requests. Keep `APP_ORIGIN` as the exact frontend origin; it controls CORS and
post-login redirects. Keep `API_ORIGIN` as the exact public API origin; OAuth
callback URLs belong to it.

## Verification gate

After the control-plane Worker is deployed and
`CONTROL_PLANE_ORIGIN` is set, verify:

```bash
curl -i https://api.examshield.run.place/api/health
```

Expected response from a correctly configured control plane:

- HTTP 200
- JSON service name `examshield-control-plane`
- `database: reachable`

Before enabling real sign-in, test the browser cookie round-trip, Google OAuth
callback, Cloudflare OAuth callback, CORS preflight and redirect handling through
the public hostname. A successful `/api/health` response alone is not enough
to declare authentication production-ready.
