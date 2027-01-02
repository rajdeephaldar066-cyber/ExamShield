# Production browser and API origins

Status: target architecture selected; no production domain, DNS delegation or Cloudflare routing has been configured.

## Chosen zero-cost deployment model

Use two HTTPS sibling subdomains under one domain:

- Frontend: `https://app.<examshield-domain>/` — GitHub Pages with a custom domain.
- Control-plane API: `https://api.<examshield-domain>/api/*` — our Cloudflare Worker custom domain.
- Google OAuth callback: `https://api.<examshield-domain>/api/auth/google/callback`.
- Cloudflare OAuth callback: `https://api.<examshield-domain>/api/cloudflare/oauth/callback`.

The frontend and API are different **origins**, but they are the same **site** because they share the same HTTPS scheme and registrable domain. This is intentional: it keeps the public frontend on GitHub Pages while avoiding a cross-site, third-party-cookie dependency.

The domain is intended to be obtained through DNS Exit's free-domain programme and delegated to our Cloudflare account. The organisation's tenant Workers remain under each organisation's own Cloudflare account and continue to use their account-specific `workers.dev` URLs for server-to-server gateway traffic.

## Cookie and browser request rules

- The API owns the host-only `__Host-examshield_session`, `__Host-examshield_device` and OAuth state cookies. They remain scoped to the API hostname; do not add a `Domain` attribute.
- Keep cookies `Secure; HttpOnly; SameSite=Lax; Path=/`.
- Frontend requests to the API must use `credentials: "include"`.
- API CORS must allow only the exact configured frontend origin, include `Access-Control-Allow-Credentials: true`, and return `Vary: Origin`. Never combine credentialed requests with wildcard `Access-Control-Allow-Origin: *`.
- Every state-changing browser API route must enforce the exact expected `Origin`; CORS alone is not a CSRF defence.
- Both hosts must be HTTPS. A different scheme or a different registrable domain would make the request cross-site and reintroduce the SameSite/third-party-cookie problem.

A host-only cookie is not shared with the frontend hostname. That is correct: the browser sends the API's cookie to the API hostname when the frontend makes a same-site credentialed request.

## Configuration changes required before production

The current Worker code uses `APP_ORIGIN` both as the frontend/CORS origin and as the expected origin of the OAuth callback URLs. That exact-origin assumption must be split before production:

- `APP_ORIGIN`: exact frontend origin, e.g. `https://app.<examshield-domain>`. Keep using it for CORS allowlisting, browser Origin checks, and redirects back to the frontend.
- `API_ORIGIN`: exact control-plane Worker origin, e.g. `https://api.<examshield-domain>`. Validate both OAuth callback URLs against this origin.
- `GOOGLE_REDIRECT_URI`: `{API_ORIGIN}/api/auth/google/callback`.
- `CLOUDFLARE_OAUTH_REDIRECT_URI`: `{API_ORIGIN}/api/cloudflare/oauth/callback`.
- Frontend API base: `API_ORIGIN`; use absolute API URLs and `credentials: "include"`.

The current frontend's GitHub Pages build also uses `basePath: "/ExamShield"` and an `assetPrefix` for the default `github.io/ExamShield/` project URL. For the custom app hostname, those path prefixes must be disabled so the app is served from `/`. Preserve the existing path-prefixed build for the default GitHub Pages preview if it is still used.

## DNS and hosting arrangement

Once a free DNS Exit domain is registered and its zone is active in our Cloudflare account:

1. Configure `app` as a GitHub Pages custom domain and create the matching Cloudflare DNS CNAME to `rajdeephaldar066-cyber.github.io`. Keep the GitHub Pages record DNS-only while validating the custom domain and certificate.
2. Configure `api` as a custom domain on our control-plane Worker in the same Cloudflare zone. Cloudflare manages the required Worker DNS and certificate configuration.
3. Set the production `APP_ORIGIN`, `API_ORIGIN`, OAuth callback URLs and frontend API base consistently.
4. Register the exact API callback URLs in Google and Cloudflare OAuth clients.
5. Test login, logout, session expiry, the two-device limit and credentialed API requests in Chrome, Firefox and Safari privacy settings.

Do not point the API hostname at an organisation's tenant Worker. The control-plane Worker remains ours; it proxies to each tenant's separate `workers.dev` Worker after membership checks and signs the gateway assertion.

## Migration and operational caveats

A later paid-domain migration changes the frontend custom domain, API Worker custom domain, DNS, frontend/API environment variables and OAuth callback registrations. Tenant Worker URLs and tenant D1 databases do not move.

DNS Exit's free domain is a temporary dependency, not permanent domain ownership. Keep the default GitHub Pages preview available as a fallback, and do not treat a free-domain name as guaranteed forever.

No production hostname, DNS record, OAuth redirect registration, Cloudflare route, cookie setting or production secret is configured by this change.
