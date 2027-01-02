# ExamShield Bring Your Own Cloudflare Account (BYOC) Architecture

Status: approved product direction; implementation is being built in phases. No external account connection or production deployment is performed by this document.

## 1. Product contract

ExamShield is a public examination platform. Every tenant owns and pays for (or uses the free tier of) its own Cloudflare account and runs its own ExamShield data plane there.

There are two tenant types:

- **Personal tenant:** a teacher signs in with Google, connects their own Cloudflare account through Cloudflare's official OAuth authorization flow, and ExamShield provisions that teacher's isolated resources in that account.
- **Institution tenant:** an institution administrator signs in with Google and connects the institution's Cloudflare account. The administrator provisions the institution tenant and issues invitation codes to teachers. An invited teacher signs in with Google and redeems their code. They become a member of the institution tenant and use its already-provisioned resources. They do not need a Cloudflare account and are never asked to connect one.

A Google identity may belong to more than one tenant. The teacher chooses an active tenant when they have multiple memberships. Tenant membership and role—not possession of a Cloudflare credential—determine what the teacher may do.

## 2. Non-negotiable boundaries

1. Exam content, answer keys, student identities, attempts, answers, grading records and results belong in the tenant's own Cloudflare account (tenant data plane).
2. The ExamShield operator runs a small central control plane for sign-in, tenant discovery, membership, invitations, Cloudflare OAuth callbacks, provisioning orchestration and routing. It must not become the shared database for exam/student records.
3. The control plane may retain Cloudflare OAuth credentials only as encrypted server-side secrets needed to manage the tenant's resources. It stores tenant/account/resource identifiers and operational state, not exam records.
4. The browser never receives Cloudflare access/refresh tokens, API tokens, global API keys, signing keys, or tenant Worker deployment secrets.
5. Never ask a teacher to type a Cloudflare password or paste a Global API Key. Use the official Cloudflare OAuth consent flow. If Cloudflare OAuth cannot grant a required capability, stop and document the exact limitation; do not silently fall back to broad credentials.
6. A teacher invited into an institution does not need a Cloudflare account. Only the institution administrator authorizes the institution's Cloudflare account.
7. Disconnecting/revoking a Cloudflare connection must stop future control-plane management, but must not silently delete the tenant's Worker, D1 database or records. Resource deletion/export is a separate, explicit owner/admin action.
8. Never merge the old centrally-hosted tenant-data model into this architecture.

## 3. Logical architecture

### Control plane (ExamShield operator account)

Responsibilities:

- Google OpenID Connect authentication and ExamShield browser sessions.
- User identity keyed by Google's stable `sub`, not email address.
- Personal/institution tenant creation and membership/role management.
- Institution invitation creation, redemption, expiry and revocation.
- Cloudflare OAuth authorization state, callback validation, token encryption, refresh/revocation handling where supported.
- Provisioning orchestration for tenant Workers, D1 databases, bindings, migrations and deployment status.
- Tenant routing metadata and short-lived, tenant-scoped gateway assertions.
- Audit trail for account connection, invitation, membership, provisioning and disconnect actions.

The control plane's database is metadata-only. It must not contain exam questions, answer keys, student attempts or results.

### Tenant data plane (one deployment per tenant)

Each personal or institution tenant receives its own Worker and D1 database in the Cloudflare account connected by that tenant's owner/admin.

Responsibilities:

- Exam CRUD and publication.
- Student admission and attempt limits.
- Server-side answer-key storage and grading.
- Answer synchronization, heartbeats, violations, submission and result persistence.
- Teacher tracking/results and explicit exam closure.
- Tenant-local authorization for every teacher operation.

A personal tenant has one owner/teacher initially. An institution tenant has one or more teachers with roles such as `institution_admin` and `teacher`. The tenant Worker must enforce membership and role checks; the frontend is not an authorization boundary.

### Request routing

The browser talks to the ExamShield application origin. The control-plane gateway resolves the active tenant and forwards tenant API traffic to that tenant's Worker. The gateway passes a short-lived signed assertion scoped to the tenant, user, role, audience and expiry. The tenant Worker validates the assertion and independently enforces its own tenant-local authorization rules.

The assertion must not be a long-lived bearer credential. It must be audience-bound, short-lived, replay-resistant where practical, and signed with a control-plane key that is never exposed to the browser. Tenant Workers receive only the public verification key. Student endpoints remain code-based and expose no teacher-only data.

The gateway is a routing/security boundary, not a shared exam-data store. It must not log request bodies, answer payloads, access codes, session cookies or authorization headers.

## 4. Onboarding journeys

### Personal teacher

1. Open ExamShield on a phone or desktop browser.
2. Choose **Continue with Google**.
3. On first sign-in, choose **Personal workspace**.
4. Choose **Connect my Cloudflare account**. The user is redirected to Cloudflare's official OAuth consent screen and sees the requested permissions.
5. On successful callback, ExamShield verifies state and the OAuth response, records the Cloudflare account identity, and encrypts credentials server-side.
6. The control plane provisions a tenant Worker and D1 database in that Cloudflare account, applies migrations, deploys the Worker and performs a health check.
7. The browser is redirected to the teacher dashboard. On later visits, Google session + tenant membership restore the workspace; no repeated setup prompt is shown unless the connection is revoked, expired or unhealthy.
8. The teacher can explicitly switch Google identity, switch tenant, reconnect Cloudflare, export data or disconnect.

### Institution administrator

1. Sign in with Google and choose **Create institution workspace**.
2. Enter the institution name and connect the institution's Cloudflare account through official OAuth.
3. ExamShield provisions exactly one institution tenant Worker and D1 database in that account.
4. The administrator creates individual invitation codes for teachers, assigning the intended role and expiry. Codes are shown once and stored only as hashes.
5. The administrator shares each code privately with its intended teacher.

### Invited institution teacher

1. Sign in with any supported Google account.
2. Enter the invitation code supplied by the institution administrator.
3. The control plane validates the code, binds it to the authenticated Google identity, creates the institution membership and consumes the invitation atomically.
4. The teacher lands in the institution workspace. The institution's connected Cloudflare account and tenant infrastructure are used automatically.
5. The teacher is not asked to connect Cloudflare or supply Cloudflare credentials.
6. On later visits, the saved membership is discovered automatically. The teacher may belong to multiple institutions/personal workspaces and can switch between them according to membership.

## 5. Identity, sessions and invitations

- Google `sub` is the stable external identity key; email is mutable profile data.
- Use authorization-code OIDC with state, nonce, PKCE where supported, strict issuer/audience/signature/expiry validation and verified email.
- ExamShield sessions are opaque, random, server-side sessions. Store only a cryptographic hash in the control-plane database and issue Secure, HttpOnly, SameSite cookies.
- Protect all state-changing endpoints against CSRF and enforce same-origin policy.
- Invitation codes are high entropy, single-use, stored as hashes, bound to a tenant and intended role, and have explicit expiry/revocation state. Redemption must be atomic to prevent two users claiming one code.
- A code is not a Cloudflare credential and must never grant access to the Cloudflare dashboard or OAuth token.
- Removing a teacher revokes their tenant membership and active tenant sessions/assertions without deleting the institution's data.

## 6. Cloudflare OAuth and provisioning

- Use Cloudflare's official self-managed OAuth authorization flow. The application must be registered/configured as a public or private OAuth client according to Cloudflare's current product rules and the intended user population.
- Request only the minimum scopes needed to create/update the tenant Worker, create/manage its D1 database, upload assets/bindings and read deployment health. Verify the exact current scope names and endpoint requirements before implementing provisioning.
- Validate OAuth state, redirect URI, issuer/authorization response and token audience/expiry as required by Cloudflare's documented flow.
- Encrypt access/refresh credentials at rest using authenticated encryption and a server-held encryption key. Include key versioning and a rotation plan. Never log tokens.
- Keep the OAuth client secret (if the selected client type requires one), token-encryption key, gateway signing key and Google OIDC secret in control-plane secret storage—not in source control or browser bundles.
- Provisioning is an idempotent state machine: `pending_authorization` → `authorized` → `creating_database` → `applying_migrations` → `deploying_worker` → `healthy`. Failures retain a safe error code and retry point; do not create duplicate resources on retry.
- Store Cloudflare account ID, tenant Worker name/URL, D1 database ID, schema version and deployment status. Never assume a resource exists because an API request was attempted; verify it.
- Disconnect/revocation disables future management and marks the tenant connection unhealthy. It must not delete tenant resources. Reconnect should rediscover and adopt existing resources safely.

## 7. Tenant isolation and application security

- Every tenant data-plane request is scoped to the tenant ID resolved by the gateway and verified by the tenant Worker.
- Every database query includes tenant ownership/membership constraints. Never trust a tenant ID or teacher role supplied only by the browser.
- A teacher in institution A cannot read or mutate institution B or personal tenant data.
- A teacher removed from an institution loses access even if they retain an old URL or cached page.
- Student-facing payloads never include correct answers, accepted-answer lists, grading rubrics, teacher tokens, other students' records or internal IDs that enable enumeration.
- Student access codes are high entropy, hashed, single-use and atomically redeemed.
- Final submission is idempotent; server-issued expiry timestamps remain authoritative.
- Tenant data-plane logs must redact personal data and secrets. Provide export and explicit deletion controls to the tenant owner/admin.
- Exam closure affects only the selected exam; it never shuts down a tenant Worker or shared control plane.

## 8. Existing exam behaviour to preserve

- Teacher can create, edit and review exams.
- Maximum student attempts and unique access codes.
- Answer keys remain server-side; grading is performed by the tenant Worker.
- Student identity/admission, same-browser resume and server-issued expiry.
- Save every answer locally immediately; track local and server-acknowledged revisions.
- Retry failed sync with bounded exponential backoff and jitter.
- Idempotent final submissions and reconnect recovery.
- Clear distinction between locally saved, server-synced and submission-confirmed states.
- Student receives a detailed final result only after server confirmation.
- Teacher receives a concise copyable/printable results table with student identity and exam outcome.
- Teacher can manually close an exam; student pages observe closure and reject further attempts/submissions.
- Closing an exam leaves all tenant infrastructure online.

## 9. Testing gates

No live Cloudflare or Google credentials are required for unit/integration tests. Use mocked Cloudflare API responses and a local D1-compatible runtime. Before production, require:

1. Control-plane identity/session tests including state, nonce, PKCE, expiry, account switching and logout.
2. Invitation tests: invalid/expired/revoked/consumed code, role assignment, atomic concurrent redemption and duplicate identity.
3. Tenant isolation tests across personal and institution tenants, including removed members and guessed IDs.
4. OAuth token encryption/decryption, key rotation, redaction and revocation tests.
5. Provisioning state-machine tests for every failure/retry point; idempotent creation and resource adoption.
6. Worker deployment, D1 migration and health-check tests using a mocked Cloudflare API.
7. Student privacy tests proving answer keys never leave the tenant Worker.
8. Grading, answer sync, offline recovery, idempotent submission and exam-close tests.
9. Browser tests for personal onboarding, institution admin onboarding, invite redemption, returning teacher detection, tenant switching and phone-sized layouts.
10. Load test 15 simultaneous students per tenant with heartbeats, answer updates and final submissions; record latency, errors and tenant resource consumption.

## 10. Explicitly out of scope for the first implementation

- Central storage of tenant exam/student data.
- Requiring invited institution teachers to own Cloudflare accounts.
- Asking teachers for Cloudflare passwords or Global API Keys.
- Automatically deleting tenant resources when an OAuth connection is removed.
- Production deployment or real OAuth login before credentials are deliberately configured.
- Treating GitHub Pages as a trusted backend or secret store.
