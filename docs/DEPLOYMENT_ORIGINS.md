# Production browser and API origins

Status: the GitHub Pages frontend can use a DNS Exit-managed custom subdomain. The API hostname and production OAuth origins are **not configured**. Do not change nameservers or treat the API hostname as solved.

## Current domain and DNS ownership

The registered free domain is `examshield.run.place`. It is a subdomain under `run.place`, and DNS Exit currently provides its authoritative nameservers and DNS record editor.

Keep DNS Exit as the DNS provider. Do not replace its nameservers with Cloudflare nameservers: Cloudflare's ordinary zone onboarding expects a root/registrable domain, while this registration is a delegated subdomain. Cloudflare's Workers Custom Domains feature also requires an active Cloudflare zone and does not allow attaching a hostname in a zone the account does not own.

DNS Exit calls its CNAME editor **Alias Records**. For the frontend, create:

| DNS Exit field | Value |
| --- | --- |
| Record type | Alias / CNAME |
| Alias / host | `app` |
| Points to host | `rajdeephaldar066-cyber.github.io` |
| TTL | Default |

Do not include `https://`, a repository path, or an IP address. This record is for `app.examshield.run.place`, not the bare `examshield.run.place`.

## GitHub Pages frontend

Configure the repository's Pages custom domain as `app.examshield.run.place` in **Settings → Pages → Custom domain**. The site uses a custom GitHub Actions workflow, so GitHub does not need a committed `CNAME` file; the custom domain is stored in Pages settings.

The deployment workflow now runs `actions/configure-pages@v4` before building and passes its `base_path` output to Next.js:

- Default project URL (`rajdeephaldar066-cyber.github.io/ExamShield/`): base path is `/ExamShield`.
- Custom hostname (`app.examshield.run.place`): base path is empty and the app is built at `/`.

This preserves the existing project-site URL when no custom domain is configured, while automatically switching to root paths after GitHub Pages reports the custom hostname. No manual repository variable or build-mode change is required.

Keep the DNS record DNS-only/direct at DNS Exit; do not put a third-party proxy in front of GitHub Pages. After the CNAME resolves and GitHub provisions its certificate, enable **Enforce HTTPS** in Settings → Pages.

## Control-plane API hostname: unresolved

The target architecture would use:

- Frontend: `https://app.<examshield-domain>/` — GitHub Pages.
- Control-plane API: `https://api.<examshield-domain>/api/*` — our central Cloudflare Worker.
- Google OAuth callback: `https://api.<examshield-domain>/api/auth/google/callback`.
- Cloudflare OAuth callback: `https://api.<examshield-domain>/api/cloudflare/oauth/callback`.

However, the DNS Exit subdomain cannot simply be added as a normal Cloudflare zone on a Free plan, and a CNAME record alone does not create a Cloudflare Worker Custom Domain or provision its certificate. Do not create an `api` Alias record pointing at a `workers.dev` hostname and assume it will work.

The API hostname therefore remains unconfigured. Before production login is enabled, evaluate a supported custom-hostname/proxy arrangement (including Cloudflare for SaaS eligibility and its domain requirements) or select an API hosting/proxy option that supports this externally managed domain. Any solution must be tested for TLS, host routing, OAuth callbacks, cookies and CORS before it is adopted.

Using the control-plane Worker's `workers.dev` address directly is possible for API reachability, but it is a **different site** from `app.examshield.run.place`. The current host-only `SameSite=Lax` session-cookie design must not be assumed to work reliably for cross-site credentialed fetches, particularly under third-party-cookie restrictions. Do not switch production authentication to that arrangement without an explicit, tested authentication design.

## Cookie and browser request rules for the intended sibling-subdomain design

If a same-site API hostname is established:

- `APP_ORIGIN`: exact frontend origin, e.g. `https://app.examshield.run.place`. Use it for CORS allowlisting, browser Origin checks, and redirects back to the frontend.
- `API_ORIGIN`: exact control-plane API origin, e.g. `https://api.examshield.run.place`.
- `GOOGLE_REDIRECT_URI`: `${API_ORIGIN}/api/auth/google/callback`.
- `CLOUDFLARE_OAUTH_REDIRECT_URI`: `${API_ORIGIN}/api/cloudflare/oauth/callback`.
- Frontend API base: `API_ORIGIN`; use absolute API URLs and `credentials: "include"`.
- The API owns the host-only `__Host-examshield_session`, `__Host-examshield_device` and OAuth state cookies. Do not add a `Domain` attribute.
- Keep cookies `Secure; HttpOnly; SameSite=Lax; Path=/`.
- API CORS must allow only the exact configured frontend origin, include `Access-Control-Allow-Credentials: true`, and return `Vary: Origin`. Never combine credentialed requests with wildcard `Access-Control-Allow-Origin: *`.
- Every state-changing browser API route must enforce the exact expected `Origin`; CORS alone is not a CSRF defence.
- Both hosts must be HTTPS and share the same registrable domain for this same-site cookie design.

A host-only cookie is not shared with the frontend hostname. That is correct: the browser sends the API's cookie to the API hostname when the frontend makes a same-site credentialed request.

## Tenant infrastructure remains separate

The central control-plane Worker and its metadata D1 remain in the ExamShield operator's Cloudflare account. Each personal teacher or institution connects its own Cloudflare account for its tenant Worker + D1. Tenant Workers continue to use their account-specific `workers.dev` URLs for server-to-server gateway traffic.

Do not point the public API hostname at an organisation's tenant Worker. The control-plane Worker remains ours; it proxies to each tenant's separate Worker after membership checks and signs the gateway assertion.

## Migration and operational caveats

A later paid-domain migration changes the frontend custom domain, DNS, API hosting/proxy arrangement, frontend/API environment variables and OAuth callback registrations. Tenant Worker URLs and tenant D1 databases do not move.

DNS Exit's free domain is a temporary dependency, not permanent domain ownership. The build retains support for the default GitHub Pages project path; if the custom domain is later removed in Pages settings, redeploy so the workflow picks up the restored project-site base path. Do not assume the default `github.io` URL remains a separate canonical fallback while a custom domain is configured.

This change only prepares the static frontend's GitHub Pages path handling and documents the remaining deployment boundary. It does not configure a production hostname, DNS record, OAuth redirect registration, Cloudflare route, cookie setting or production secret. The full BYOC frontend workflow remains unimplemented.
