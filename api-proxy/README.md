# ExamShield API hostname gateway

This is a Cloudflare Pages project whose only dynamic route is a fixed-purpose
reverse proxy from the public API hostname to the central ExamShield
control-plane Worker.

It contains no authentication logic, tenant data, OAuth credentials, D1
credentials, token-encryption keys or gateway signing keys. Those remain in
the central Cloudflare control-plane Worker.

## Public hostname

`https://api.examshield.run.place`

The project uses Cloudflare Pages, not Cloudflare Workers Custom Domains.
Cloudflare Pages supports a custom **subdomain** with an external DNS provider;
the parent domain does not need to be onboarded as a Cloudflare zone. DNS Exit
remains authoritative.

## Create the Pages project

1. In Cloudflare Dashboard, open **Workers & Pages** and create a Pages
   application connected to this GitHub repository.
2. Use the repository root directory `api-proxy`.
3. Set the production branch to `feat/vercel-api-proxy` while PR #4 remains
   under review. After the PR is merged, switch to the stable branch.
4. Set the build command to empty / no build command.
5. Set the build output directory to `public`.
6. Deploy the project. The `functions/api/[[path]].js` file is detected by
   Pages Functions; the `public/_routes.json` file restricts invocation to
   `/api/*`, leaving the static landing page on the unlimited static asset
   path.
7. Choose a project name such as `examshield-api-gateway`. Cloudflare will
   provide a hostname ending in `.pages.dev`.

## Attach the real hostname

1. In the Pages project, open **Custom domains** and add
   `api.examshield.run.place`.
2. Follow the Pages dashboard's domain activation flow. Because this is a
   subdomain, you do not need to add `examshield.run.place` as a Cloudflare
   zone or change DNS Exit nameservers.
3. In DNS Exit, create an Alias/CNAME record:
   - Host: `api`
   - Points to: the exact Pages hostname shown by Cloudflare, for example
     `examshield-api-gateway.pages.dev`
4. Keep the existing `app` record and DNS Exit nameservers unchanged.
5. Wait until the Pages Custom Domains screen reports the hostname active and
   HTTPS is available.

Do not guess the Pages project name or CNAME target. Use the actual hostname
shown by your Cloudflare Pages project.

## Configure the upstream Worker

After the central control-plane Worker has been deployed, open the Pages
project's **Settings → Variables and Secrets** and add this Production
environment variable:

`CONTROL_PLANE_ORIGIN`

Set its value to the exact HTTPS origin printed by Wrangler, for example:

`https://examshield-control-plane.<account-subdomain>.workers.dev`

Do not include a path, query, fragment or trailing slash. The Function rejects
non-HTTPS origins, arbitrary hosts and any value that is not a plain
`.workers.dev` origin. This prevents the endpoint from becoming an open
proxy.

Redeploy the Pages project after setting or changing the variable so the
Production Function receives the updated environment.

## Request behavior and security

- Only `/api/*` invokes the Function; static paths are not sent through the
  proxy.
- The upstream destination is selected only by the Pages environment variable,
  never by a query parameter, request header or browser-supplied URL.
- Request method, path, query string, body, cookies and browser `Origin`
  are forwarded to the central Worker.
- Redirects are not followed inside the Function. This is required so Google
  and Cloudflare OAuth `302 Location` responses reach the browser unchanged.
- Upstream responses are returned directly, preserving status, CORS headers,
  `Location` and multiple `Set-Cookie` headers.
- The Function disables caching on its upstream fetch. The central Worker
  supplies its own response cache policy.

## Free-plan limits

Pages Functions use the Cloudflare Workers request quota. On Workers Free,
the account has 100,000 Worker requests per day, shared between Pages
Functions and other Workers in the account. Static asset requests are free and
unlimited when excluded by `_routes.json`. Monitor account usage as ExamShield
traffic grows.

## Verification after the control plane is deployed

```bash
curl -i https://api.examshield.run.place/api/health
```

Expected response from a configured control plane:

- HTTP 200
- `service: examshield-control-plane`
- `database: reachable`

Then test in a real browser that:

1. A credentialed request from `https://app.examshield.run.place` reaches the
   control plane and passes exact-origin CORS.
2. The API-host-only `__Host-examshield_session` and device cookies are set
   and sent on later API calls.
3. Logout clears the server-side session.
4. Google OAuth and Cloudflare OAuth redirects and callbacks return through
   the public API hostname with cookies preserved.
5. A non-allowed Origin is still rejected by the control plane.

A successful health request alone is not sufficient to declare authentication
production-ready.
