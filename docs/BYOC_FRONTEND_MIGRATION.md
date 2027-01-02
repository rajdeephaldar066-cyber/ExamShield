# BYOC frontend migration plan

## Objective

Replace the current teacher-hosted-server workflow with the BYOC platform
already implemented in the control plane and tenant Worker.

The frontend is a static Next.js export on GitHub Pages. It must not require a
teacher to run FastAPI, open a tunnel, enter a server URL, or keep a personal
computer online during an exam. The browser communicates with the central
control-plane API at https://api.examshield.run.place; the control plane
authorizes and routes tenant operations to each tenant's isolated Worker.

This document is an implementation plan, not a claim that the BYOC UI already
exists.

## Shared API client

The shared API client is frontend/src/lib/control-plane.ts.

- Use controlPlaneApiUrl(path) for absolute API URLs.
- Use controlPlaneFetch(path, init) for requests that need the API-host-only
  ExamShield session cookie. It sets credentials=include and defaults to
  cache=no-store.
- Production origin defaults to https://api.examshield.run.place.
- Local development defaults to http://localhost:8787. The optional public
  NEXT_PUBLIC_API_ORIGIN build value can override it.
- Never store session tokens, Google tokens, Cloudflare tokens or gateway
  assertions in localStorage, URLs or JavaScript state.

The frontend origin is https://app.examshield.run.place; the API origin is
https://api.examshield.run.place. The API cookie is host-only and is sent only
to the API hostname. Every authenticated request must include credentials.
CORS and Origin validation remain enforced by the control-plane Worker.

## Target user journey

### 1. Authentication

Routes: /login, then authenticated app routes.

1. On the client, request GET /api/auth/me through controlPlaneFetch.
2. If a valid session exists, route to the workspace dashboard.
3. If unauthenticated, show the login page.
4. Login navigates the whole browser to GET
   https://api.examshield.run.place/api/auth/google/start?return_to=%2F.
   Do not fetch this endpoint with JavaScript; it is an OAuth redirect.
5. The control plane handles Google OIDC and sends the browser back to the
   frontend. The API host retains its own HttpOnly session and device cookies.
6. Display the existing device_limit_reached, google_auth_failed and
   session_expired outcomes clearly.
7. Logout posts to /api/auth/logout with credentials and the frontend Origin;
   on success, return to /login.

### 2. Workspace dashboard

Route: /workspaces (or the authenticated root dashboard).

- List workspaces using GET /api/tenants.
- A personal teacher creates a personal workspace using POST /api/tenants
  with JSON { type: "personal", name: "..." }.
- An institution administrator creates an institution workspace using POST
  /api/tenants with JSON { type: "institution", name: "..." }.
- Display workspace type, name, membership role, connection state and
  provisioning state returned by the API.
- One identity may belong to multiple workspaces. The user explicitly selects
  a workspace before teacher actions.
- A workspace without a connected Cloudflare account offers account
  connection, not exam creation.

### 3. Cloudflare account connection

Route: /settings/cloudflare?tenant_id=... (the OAuth callback returns here).

1. An owner or institution administrator calls POST
   /api/cloudflare/oauth/start with JSON body
   { tenantId: "<workspace UUID>" } using controlPlaneFetch.
2. The endpoint returns JSON containing authorizationUrl. Validate that it
   is an HTTPS URL on dash.cloudflare.com, then navigate the whole browser
   to that URL. Do not treat the POST response itself as an HTTP redirect.
3. After Cloudflare authorization, the control plane returns to the settings
   route.
4. Load available accounts using GET
   /api/cloudflare/accounts/pending?tenant_id=<workspace UUID>.
5. Display only accounts returned by that endpoint.
6. The administrator chooses one account and posts
   { tenantId: "...", accountId: "..." } to
   /api/cloudflare/accounts/select.
7. Show the connected state and offer provisioning.

The browser never receives OAuth access or refresh tokens. The pending
account handoff expires; handle a missing/expired response by asking the
administrator to reconnect.

### 4. Tenant provisioning

Workspace administrators trigger POST
/api/tenants/{tenant_id}/provision after account connection.

- Display a provisioning state and poll
  GET /api/tenants/{tenant_id}/provisioning while it runs.
- Display meaningful retryable/non-retryable errors returned by the API.
- Do not allow exam publishing until the workspace is active and the tenant
  Worker health check has succeeded.
- Provisioning creates tenant D1 and Worker resources in the selected customer
  Cloudflare account. Never route tenant data into the central metadata D1.
- Do not expose the Worker URL as an editable server setting.

### 5. Institution invitations

Institution administrators need a member-management view.

- Create: POST /api/tenants/{tenant_id}/invitations with JSON
  { expiresInDays: 7, intendedEmail: "optional@example.com" }.
- List: GET /api/tenants/{tenant_id}/invitations.
- Revoke: POST
  /api/tenants/{tenant_id}/invitations/{invitation_id}/revoke.
- Redeem: POST /api/invitations/redeem with the one-time invitation code.

The raw invitation code is returned only once at creation. Display a copy
action and warn the administrator to share it privately. Invited teachers
sign in with Google and redeem the code; they must not be asked to connect a
Cloudflare account. Email binding and the teacher role are enforced by the
control plane.

### 6. Teacher exam workflow

Reuse the existing question-authoring experience where possible, but replace
the publish target. Never use a teacher-entered server URL.

- Create: POST /api/tenants/{tenant_id}/proxy/api/v1/exam/create.
- List: GET /api/tenants/{tenant_id}/proxy/api/v1/exams.
- Results: GET
  /api/tenants/{tenant_id}/proxy/api/v1/exam/{exam_id}/results.
- End: POST
  /api/tenants/{tenant_id}/proxy/api/v1/exam/{exam_id}/end.

The control plane validates membership, signs a short-lived tenant-scoped
assertion and forwards the request. The browser must not send a teacher token
or gateway assertion to the tenant Worker.

The current tenant gateway rejects query parameters; use path and JSON body
parameters only. Keep answer keys exclusively in the tenant Worker and
teacher-authenticated APIs.

### 7. Student exam workflow

Student links identify the workspace and exam, not an arbitrary API server:

/exam/?tenant_id=<workspace UUID>&id=<exam ID>

The student enters a one-time access code on the exam page. Route through:

- Safe exam read:
  GET /api/tenants/{tenant_id}/proxy/api/v1/exam/{exam_id}.
- Redeem code and start/resume:
  POST /api/tenants/{tenant_id}/proxy/api/v1/exam/{exam_id}/start.
- Save answers and violations:
  POST /api/tenants/{tenant_id}/proxy/api/v1/exam/{exam_id}/attempt/{attempt_id}/heartbeat.
- Submit:
  POST /api/tenants/{tenant_id}/proxy/api/v1/exam/{exam_id}/attempt/{attempt_id}/submit.

Student gateway routes are intentionally callable without teacher credentials;
the tenant Worker remains authoritative for single-use access codes, browser
resume, capacity, expiry, final submission and server-side grading. Student
exam responses must never include answer keys or teacher metadata.

The tenant proxy rejects query parameters on these gateway requests. Do not
add query strings; put data in the JSON body where the API expects a body.

## UI page map

| Route | Purpose |
| --- | --- |
| /login | Google sign-in and authentication errors |
| /workspaces | Workspace list, selection and creation |
| /workspaces/[id] | Workspace overview, state and exam list |
| /settings/cloudflare | OAuth start, account selection and connection state |
| /settings/members | Institution invitations and members |
| /exam | Student entry, access-code redemption and exam attempt |
| /tracking | Teacher-only live attempts, results and exam closure |

Next.js is statically exported. Dynamic route parameters must use query
parameters or statically exported route shells; do not introduce server-only
route handlers or components that require a Node server.

## Migration boundaries

Keep and reuse:

- Existing question editor and local document parsing where appropriate.
- Tenant Worker exam behaviour, access-code logic, heartbeat, expiry and
  server-side grading.
- Teacher live-results display after it is changed to use the authenticated
  tenant gateway.

Remove from the final BYOC user journey:

- Teacher Server HTTPS URL field and health-check against a teacher's server.
- NEXT_PUBLIC_API_URL as a per-deployment teacher API address.
- Manual FastAPI installation, Cloudflare Tunnel and teacher-computer uptime.
- Browser-stored teacher bearer token and teacher token in result URLs.
- Student api= URL query parameter and arbitrary API base URL from links.
- Copy that implies student exams are stored on a teacher's laptop.

The Gemini document-parsing key is a separate feature from tenant hosting.
Review its handling independently; do not move it into the Cloudflare gateway
or expose it to students.

## Security and acceptance tests

The BYOC UI is ready for production review only when:

1. Signed-out users are sent to Google at the API hostname; successful login
   returns to the app, establishes API-host-only cookies and loads /api/auth/me.
2. Unauthenticated or non-member teachers cannot read or mutate a tenant.
3. Institution invitation codes are one-time, expire, can be revoked and
   respect email binding.
4. Cloudflare account selection only permits accounts in the signed-in
   administrator's pending handoff.
5. Provisioning is idempotent; the UI handles progress, failure and retry
   states without duplicate customer resources.
6. Teacher gateway requests carry no browser-supplied bearer credential and
   are scoped to the selected workspace.
7. Student reads never expose answer keys; invalid/reused codes and capacity
   overflow are rejected by the tenant Worker.
8. Heartbeat, expiry, submit, manual close and results work without a teacher
   server or tunnel.
9. A link cannot redirect the browser to an arbitrary API hostname.
10. CORS, cookie round-trip, Google redirects and Cloudflare OAuth callbacks
    work in Brave and other supported browsers.

## Implementation order

1. Finish and publish the corrected frontend asset-path build.
2. Activate the Pages API hostname and deploy the central control plane.
3. Wire login and session-aware navigation to the shared API client.
4. Implement workspace list/create/switch screens.
5. Implement Cloudflare OAuth, account selection and provisioning screens.
6. Implement institution invitations and redemption.
7. Migrate teacher exam creation/results and student entry to tenant gateway.
8. Remove teacher-server/tunnel workflow and update README/product copy.
9. Run browser end-to-end tests with a disposable Cloudflare tenant account.
