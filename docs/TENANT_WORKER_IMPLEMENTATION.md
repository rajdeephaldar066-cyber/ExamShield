# Tenant Worker implementation contract

Status: first tenant data-plane slice implemented; end-to-end gateway routing and student attempt lifecycle remain in progress.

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

Every accepted `jti` hash is inserted into `gateway_assertion_uses`. Reuse is rejected, and expired identifiers are pruned. The control plane must mint a fresh assertion for every forwarded teacher request. The gateway signing private key must remain only in control-plane secret storage; tenant Workers receive only the public key.

The assertion authenticates a membership/role decision made by the control plane. It is not a long-lived API token and must never reach browser JavaScript. The tenant Worker independently checks that the assertion is valid for itself and applies resource-level authorization (for example, teachers may manage only exams they created, while institution admins and owners may manage tenant-wide exams).

## Implemented routes

| Method | Route | Access | Behaviour |
|---|---|---|---|
| GET | `/api/health` | Public | Tenant Worker and D1 health |
| POST | `/api/v1/exam/create` | Gateway assertion | Create an exam, question answer keys and single-use student codes |
| GET | `/api/v1/exams` | Gateway assertion | List exams; teachers see their own, tenant owners/admins see all |
| GET | `/api/v1/exam/{exam_id}/results` | Gateway assertion | Return teacher results for an owned exam or tenant-wide admin access |
| POST | `/api/v1/exam/{exam_id}/end` | Gateway assertion | Mark an open exam ended |
| GET | `/api/v1/exam/{exam_id}` | Public | Return student-safe exam data without answer keys or teacher metadata |

At creation, raw student codes are returned to the authorized teacher once. Only SHA-256 hashes are stored. Question payloads returned to students are built from an explicit column allowlist; `correct_answer` is never selected.

The tenant D1 migration also defines the attempts and student-code redemption tables required by the remaining student lifecycle.

## Configuration

`wrangler.toml` contains non-production placeholders only. A provisioned tenant Worker needs:

- `TENANT_ID`: tenant UUID from the control-plane metadata.
- `CONTROL_PLANE_ISSUER`: exact issuer used by the control plane signer.
- `GATEWAY_PUBLIC_KEY`: base64url encoding of the 32-byte Ed25519 public key.
- A tenant-owned D1 database bound as `DB`.

No real Cloudflare account, gateway signing key, OAuth secret or production database has been configured or deployed.

## Remaining implementation gates

1. Implement the control-plane signer and same-origin gateway proxy that mints a fresh tenant/audience/role-scoped assertion for each teacher request.
2. Implement student attempt start/resume, atomic single-use code redemption and server-authoritative capacity checks.
3. Port heartbeat/answer synchronization, timeout handling, idempotent submission and server-side grading.
4. Ensure manually ending an exam finalizes or closes active attempts consistently and prevents further student writes.
5. Add real-D1 concurrency tests for code redemption, capacity and simultaneous submission, then 15-student load tests.
6. Add deployment provisioning that configures the tenant ID, public key, D1 binding and Worker URL without exposing credentials to teachers.

The original teacher-hosted FastAPI implementation remains the source for exam behaviour. The separate `feature/tracker-with-limits` branch is not used because its client-side score trust and answer-key exposure are unsafe.
