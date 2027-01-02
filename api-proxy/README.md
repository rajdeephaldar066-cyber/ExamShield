# ExamShield API hostname gateway

This Cloudflare Pages Direct Upload project provides the public API hostname:

`https://api.examshield.run.place`

Its Pages Function forwards only `/api/*` requests to the central ExamShield
control-plane Worker. The Worker continues to own authentication, OAuth,
sessions, tenant memberships, invitations and provisioning. Tenant exam data
remains in each teacher's or institution's own Worker + D1.

## Why Direct Upload, not Pages Git integration

This repository uses 64-character SHA-256 Git commit IDs. Cloudflare currently
documents that Pages Git integration supports SHA-1 repositories only and
fails while cloning SHA-256 repositories. Direct Upload through Wrangler is
the documented workaround; it leaves the Git repository unchanged.

Do not connect this project using Pages → Connect to Git. A Git-integrated
Pages project cannot later be converted to a Direct Upload project.

## 1. Create the Direct Upload Pages project

From the repository root:

```bash
npx wrangler@4 login
npx wrangler@4 pages project create
```

Complete the interactive prompts:

- Project name: `examshield-api-gateway`
- Production branch: `main`

This creates the Direct Upload project and its `.pages.dev` hostname. It
does not connect Cloudflare Pages to the Git repository. Do not choose Git
integration.

The gateway source is under this directory:

- Pages Function: `functions/api/[[path]].js`
- Static output: `public/`
- Function routing: `public/_routes.json`

## 2. Attach the actual public hostname

In Cloudflare Dashboard → Workers & Pages → `examshield-api-gateway` →
Custom domains:

1. Choose **Set up a custom domain**.
2. Enter `api.examshield.run.place`.
3. Complete the Pages domain association before creating the external DNS
   record. Cloudflare requires this association; a CNAME alone is insufficient.
4. In DNS Exit, add an Alias/CNAME record:
   - Host: `api`
   - Points to: the exact `.pages.dev` hostname shown for this Pages project.
5. Keep DNS Exit authoritative nameservers and the existing `app` record.
   Do not add `examshield.run.place` as a Cloudflare zone or change
   nameservers.

This is a Pages custom **subdomain**, not a Workers Custom Domain. Cloudflare
Pages supports subdomains with external DNS; the parent domain does not need
to be a Cloudflare zone. Cloudflare provisions HTTPS after the custom hostname
is activated. Do not guess the CNAME target.

The hostname is reserved as `api.examshield.run.place`, but is not live until
the Pages project, custom-domain association, DNS record and first deployment
are complete.

## 3. Add the deployment credentials to GitHub

Create a Cloudflare API token for **Account → Cloudflare Pages → Edit** only.
Do not use the Global API Key. The token is used by GitHub Actions to upload
the Pages project; it is not exposed to browsers or the Pages Function.

In GitHub repository Settings → Secrets and variables → Actions, add:

- `CLOUDFLARE_API_TOKEN`: the Pages deployment token.
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account ID that owns the Pages
  project.

Do not paste the token into chat, code, Wrangler configuration or a committed
file. Keep this token separate from the later control-plane deployment token,
which will need different Cloudflare permissions.

## 4. Deploy through GitHub Actions

The workflow is `.github/workflows/deploy-api-gateway.yml`.

- It runs `npm test` from `api-proxy/`.
- It deploys from the `api-proxy/` working directory so Wrangler discovers
  the Pages `functions/` directory.
- It uses Wrangler Direct Upload; it does not use Pages Git integration.
- Manual runs are available through Actions → **Deploy ExamShield API
  Gateway** → Run workflow. Select `feat/vercel-api-proxy` for the current
  draft PR branch.
- The workflow explicitly deploys to the Pages production branch `main`.
- After the PRs land on `main`, pushes that modify `api-proxy/**` will
  deploy automatically.

The first deploy can serve the landing page and Function, but API requests
return HTTP 503 until the central control-plane Worker is deployed and
configured. That is an intentional fail-closed state.

## 5. Connect the central control-plane Worker

After the control-plane Worker has been deployed, open Cloudflare Dashboard →
Workers & Pages → `examshield-api-gateway` → Settings → Variables and Secrets.
Set this Production variable:

`CONTROL_PLANE_ORIGIN`

Use the exact bare HTTPS `.workers.dev` origin printed by Wrangler, such as:

`https://examshield-control-plane.<account-subdomain>.workers.dev`

Do not include a path, query, fragment or trailing slash. The Function rejects
non-HTTPS origins, arbitrary hosts, and any value that is not a plain
`.workers.dev` origin. This prevents it from becoming an open proxy.

Redeploy the Pages project after setting or changing the variable by running
the GitHub Actions workflow.

## Request behavior and security

- Only `/api/*` invokes the Function; the static landing page is served as an
  ordinary Pages asset.
- The upstream destination comes only from the Pages environment variable,
  never from a query parameter, request header or browser-supplied URL.
- Method, path, query string, body, cookies and browser `Origin` are forwarded
  to the control-plane Worker.
- Redirects are not followed inside the Function. This lets Google and
  Cloudflare OAuth `302 Location` responses reach the browser.
- The upstream response is returned directly, preserving status, Location,
  CORS and multiple Set-Cookie headers.
- The gateway uses a no-store upstream fetch. The control plane owns the
  response cache policy.

## Free-plan limits

Pages Function requests count against the Cloudflare Workers Free quota:
100,000 Worker requests per day across the account. Static asset requests
excluded from Functions by `_routes.json` are free and unlimited. Each API
request invokes both the Pages gateway and the central control-plane Worker,
so monitor request usage as traffic grows.

## Verification after the control plane is deployed

```bash
curl -i https://api.examshield.run.place/api/health
```

Expected response:

- HTTP 200
- `service: examshield-control-plane`
- `database: reachable`

Then test in a real browser that:

1. Credentialed requests from `https://app.examshield.run.place` reach the
   control plane and pass exact-origin CORS.
2. The API-host-only `__Host-examshield_session` and device cookies are set
   and sent on later API calls.
3. Logout clears the server-side session.
4. Google OAuth and Cloudflare OAuth redirects and callbacks return through
   the public API hostname with cookies preserved.
5. Untrusted Origin headers are still rejected by the control plane.

A successful health request alone is not sufficient to declare
authentication production-ready.
