# Production browser and API origin

Status: required deployment decision; no production domain or Cloudflare routing has been configured.

## Required origin model

The static ExamShield frontend and the control-plane API must be served from the **same HTTPS origin**. For example:

- Frontend: `https://examshield.example/`
- Control-plane API: `https://examshield.example/api/*`
- Google OAuth callback: `https://examshield.example/api/auth/google/callback`

The frontend can be built as a static Cloudflare Pages site and the control-plane Worker can own the `/api/*` route on that same hostname (or be reached through a same-origin Pages Function). The exact route mechanism is a deployment choice; the browser-visible origin must remain identical.

This is required by the current control-plane configuration checks: `APP_ORIGIN` is the browser origin, and the configured Google and Cloudflare OAuth redirect URIs are validated to have that exact origin. Login/session cookies are host-only `__Host-` cookies, Secure, HttpOnly and SameSite=Lax. Same-origin API calls can send them without making the session cookie a third-party cookie.

## Why GitHub Pages is not the production BYOC origin

The current GitHub Pages URL is a legacy static preview. It is on a different site from a `workers.dev` control-plane endpoint. Cross-site browser fetches do not reliably send SameSite=Lax cookies; weakening the cookie to support cross-site third-party usage would also run into browser third-party-cookie restrictions. Do not try to make the production login depend on third-party cookies or use a broad cookie Domain attribute.

The GitHub Pages build can remain useful for a public, non-authenticated preview, but the authenticated BYOC application must use the same-origin deployment described above.

## Required deployment variables

Set these consistently once the application origin is selected:

- `APP_ORIGIN`: exact HTTPS origin of the static frontend, with no trailing slash or path.
- `CLOUDFLARE_OAUTH_REDIRECT_URI`: `{APP_ORIGIN}/api/cloudflare/oauth/callback`.
- Google OAuth redirect URI: `{APP_ORIGIN}/api/auth/google/callback`.
- Browser API base: same origin; frontend requests use relative `/api/...` paths with credentials included.
- `GATEWAY_ISSUER`: exact issuer string also configured as `CONTROL_PLANE_ISSUER` in tenant Workers. This is a JWT issuer, not a browser-facing API origin alias.

## Still required before launch

1. Select and verify the ExamShield application domain.
2. Deploy the static frontend to Cloudflare Pages and bind the control-plane Worker to `/api/*` on the same origin (or implement and test the same-origin Pages Function proxy).
3. Set production `APP_ORIGIN` and both OAuth callback URLs exactly; update Google and Cloudflare OAuth client registrations.
4. Test login, logout, refresh, and third-device rejection in current Chrome, Firefox and Safari privacy settings.
5. Keep the legacy GitHub Pages frontend separate from the authenticated production environment until that end-to-end test passes.

No production hostname, DNS record, OAuth redirect registration, Cloudflare route, cookie setting or production secret is configured by this change.
