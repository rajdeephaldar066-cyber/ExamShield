# Tenant Worker implementation contract

Status: first tenant data-plane slice and control-plane gateway implemented. Student attempt lifecycle is ported and covered by Worker tests. Provisioning and end-to-end browser integration remain in progress.

## Isolation model

Each personal or institution tenant receives one instance of this Worker and one D1 database in the Cloudflare account selected by that tenant's owner/admin. The Worker does not accept a tenant identifier from the browser as an authority selector. Its configured `TENANT_ID` is the tenant boundary.

Exam records, question answer keys, student-code hashes, attempts and results belong in this tenant-local D1 database. The central control plane must not proxy or persist those records.

## Gateway assertion contract

Teacher/admin routes require `Authorization: Bearer <JWT>`. The Worker validates an Ed25519-signed assertion using the tenant's configured `GATEWAY_PUBLIC_KEY` (raw 32-byte public key encoded as base64url).

Required claims:

| Claim | Rule |
|---|---|
| `iss` | Exact match for `CONTROL_PLANE_ISSUER` |
| `aud` | `examshield-tenant:<TENANT_ID>` |
| `tenant_id` | Exact match for the Worker configuration |
| `sub` | Stable ExamShield user ID |
| `role` | `owner`, `institution_admin` or `teacher` |
| `iat` | Integer, no more than 30 seconds in the future and no older than 90 seconds |
| `exp` | Integer, unexpired, and no more than 90 seconds after `iat` |
| `jti` | Unique random identifier, at least 192 bits of entropy |

Every accepted `jti` hash is inserted into `gateway_assertion_uses`. Reuse is rejected, and expired identifiers are pruned. The control plane exposes a same-origin route at `/api/tenants/{tenant_id}/proxy/{tenant_api_path}`. It resolves `worker_url` from tenant deployment metadata, checks active workspace membership for teacher routes, and mints a fresh assertion for each forwarded teacher request. Student routes are restricted to public exam read, start, heartbeat and submit paths; no teacher assertion is required for those student-code-protected operations. The proxy forwards only JSON request bodies and safe response headers, never forwards browser cookies or browser-supplied Authorization headers, disallows query parameters and redirects, and only connects to HTTPS `workers.dev` URLs recorded in deployment metadata. The gateway signing private key must remain only in control-plane secret storage; tenant Workers receive only the public key.

The assertion authenticates a membership/role decision made by the control plane. It is not a long-lived API token and must never reach browser JavaScript. The tenant Worker independently checks that the assertion is valid for itself and applies resource-level authorization (for example, teachers may manage only exams they created, while institution admins and owners may manage tenant-wide exams).

## Implemented routes

| Method | Route | Access | Behaviour |
|---|---|---|---|
| GET | `/api/health` | Public | Tenant Worker and D1 health |
| POST | `/api/v1/exam/create` | Gateway assertion | Create an exam, question answer keys and single-use student codes |
| GET | `/api/v1/exams` | Gateway assertion | List exams; teachers see their own, tenant owners/admins see all |
| GET | `/api/v1/exam/{exam_id}/results` | Gateway assertion | Return teacher results for an owned exam or tenant-wide admin access; finalize overdue attempts first |
| POST | `/api/v1/exam/{exam_id}/end` | Gateway assertion | Close the exam, reject further writes, and auto-finalize active attempts from last server-saved answers |
| GET | `/api/v1/exam/{exam_id}` | Public | Return student-safe exam data without answer keys or teacher metadata |
| POST | `/api/v1/exam/{exam_id}/start` | Student access code | Atomically redeem one code, enforce capacity, and create or resume the browser attempt |
| POST | `/api/v1/exam/{exam_id}/attempt/{attempt_id}/heartbeat` | Attempt ID | Synchronize answers and monotonic violation count; server expiry is authoritative |
| POST | `/api/v1/exam/{exam_id}/attempt/{attempt_id}/submit` | Attempt ID | Finalize idempotently using the tenant-side answer key; ignores client-supplied scores |

At creation, raw student codes are returned to the authorized teacher once. Only SHA-256 hashes are stored. Question payloads returned to students are built from an explicit column allowlist; `correct_answer` is never selected.

The tenant D1 migration defines the attempt and student-code redemption tables. Admission uses a D1 batch: a code is claimed only while the exam remains open and has capacity, then the matching attempt row is inserted in the same transaction. Same-browser resume is keyed by a hash of the browser client ID plus the previously redeemed code hash. Client IDs, student-code hashes and answer records remain tenant-local.

## Configuration

`wrangler.toml` contains non-production placeholders only. A provisioned tenant Worker needs:

- `TENANT_ID`: tenant UUID from the control-plane metadata.
- `CONTROL_PLANE_ISSUER`: exact match for the control plane's `GATEWAY_ISSUER`.
- `GATEWAY_PUBLIC_KEY`: base64url encoding of the 32-byte raw Ed25519 public key.
- Control-plane Worker secrets: `GATEWAY_PRIVATE_KEY`, base64url-encoded Ed25519 PKCS#8 private key, and `GATEWAY_ISSUER`, the exact assertion issuer.
- A tenant-owned D1 database bound as `DB`.

No real Cloudflare account, gateway signing key, OAuth secret or production database has been configured or deployed.

## Remaining implementation gates

1. Add real-D1 concurrency tests for competing code redemptions, the last available student seat, heartbeat-versus-submit races and repeated submissions. Current Vitest tests use a D1-compatible mock; CI separately applies the real SQL migration with Wrangler.
2. Add end-to-end browser tests for teacher exam publication, student admission/resume, answer synchronization, results and explicit closure.
3. Implement the idempotent Cloudflare provisioning state machine: create/adopt the tenant D1 database, apply migrations, deploy the tenant Worker, configure TENANT_ID, CONTROL_PLANE_ISSUER and GATEWAY_PUBLIC_KEY, save the Worker URL and mark the tenant active only after health verification.
4. Generate and store the gateway signing key as a control-plane secret. The tenant public key must be distributed during provisioning; no signing key is committed or sent to a browser.
5. Wire the frontend to /api/tenants/{tenant_id}/proxy/..., persist student browser IDs locally, handle expired/ended states and display the one-time student codes securely.
6. Run 15-student load tests on an isolated test tenant and record latency, errors, answer-sync durability and tenant resource consumption.

The original teacher-hosted FastAPI implementation remains the source for exam behaviour. The separate `feature/tracker-with-limits` branch is not used because its client-side score trust and answer-key exposure are unsafe.
