# Cloudflare-hosted ExamShield platform plan

Status: architecture baseline; implementation and external account setup pending.

## Product objective

ExamShield must work from a teacher's ordinary phone browser (Android or iPhone) without installing a server, terminal, tunnel client, or developer tooling. A teacher signs in once with Google, creates an exam, shares a student link, monitors results, and closes the exam. Students need only a browser and an exam access code.

The platform must retain server-side answer-key protection, grading, attempt enforcement, durable result storage, and recoverable submissions. The expected initial load is 10–15 simultaneous students per exam.

## Hosting and trust model

- Deploy the API and production static frontend under one Cloudflare-controlled origin (for example, a Cloudflare Pages/Worker hostname). Same-origin hosting avoids fragile third-party-cookie behaviour between GitHub Pages and a separate API hostname.
- Use a Cloudflare Worker for trusted API operations and D1 for persistent relational data.
- GitHub Pages remains available as a project/demo site if desired, but production teacher/student sessions should use the same-origin Cloudflare deployment.
- No per-teacher Cloudflare account is required. The deployment belongs to the ExamShield operator's Cloudflare account.
- Teachers authenticate with Google OpenID Connect. Google identity is used only to establish the teacher's identity; ExamShield does not request Google Drive, Gmail, or other Google API permissions.
- The Worker stores teacher profile/identity metadata and ExamShield records in D1. It does not store Google passwords or Cloudflare account credentials.
- Cloudflare deployment secrets hold the Google OAuth client secret and other platform secrets. These are operator-managed deployment configuration, not teacher credentials.
- Student access remains code-based; students do not need Google accounts.

## Google sign-in and account persistence

1. A new teacher opens the production website and chooses Continue with Google.
2. The Worker performs an OAuth 2.0 / OpenID Connect authorization-code flow with state, nonce and PKCE where supported. Callback validation must verify issuer, audience, signature, expiry, nonce and email_verified.
3. Use Google's stable sub claim as the external identity key; email is profile/display data, not the primary identity key.
4. On first successful sign-in, create a teacher profile and show a short first-use onboarding flow. Returning teachers go directly to Teacher Studio.
5. Create a random opaque server-side session. Store only a hash of the session identifier in D1; issue it as a Secure, HttpOnly, SameSite=Lax cookie. Never store session secrets or OAuth tokens in localStorage/sessionStorage.
6. Account switching means signing out/revoking the current ExamShield session and starting Google sign-in with account selection. It does not switch the Cloudflare deployment account.
7. Support session expiry, explicit logout, CSRF protection for mutations, and session rotation after authentication.
8. Do not request offline access or retain Google refresh tokens unless a later feature genuinely needs Google APIs.

Initial policy assumption: any verified Google account can create a teacher account. Add domain allowlisting/invitations later if the product owner requests school-only access.

## Data isolation and security invariants

- Every teacher-owned query and mutation is scoped by authenticated teacher_id; never trust a client-supplied owner ID.
- Student-facing endpoints return question content/options only, never correct answers, grading rubrics, teacher tokens, or other students' data.
- Student access codes are high-entropy, single-use, stored as hashes, and atomically redeemed.
- Exam IDs and share tokens must be unguessable; access codes remain an additional admission factor.
- Server validates exam status, expiry, attempt cap, answer/question IDs, payload sizes and submission state.
- Final submission is idempotent. A retry returns the already persisted result rather than creating a duplicate attempt/result.
- Persist answer snapshots and explicit server acknowledgements. The browser can retain a local recovery copy, but it must distinguish local-only answers from server-confirmed answers.
- Rate-limit authentication, code redemption, heartbeats and submission endpoints.
- Never expose OAuth client secrets, Gemini API keys, teacher session identifiers, or correct answers to browser bundles or public responses.
- Provide teacher-controlled result export and data deletion/retention controls before production use.

## Proposed service layout

- frontend/: retain the current Next.js/React interface and existing exam experience. Production static assets and API should be served from the same origin. Validate the current Next.js 15 static export compatibility before choosing the deployment adapter.
- cloudflare/worker/: TypeScript Worker API, OAuth callback/session endpoints, exam CRUD, student admission, progress, grading, results and session close.
- cloudflare/migrations/: D1 SQL migrations. All tables include appropriate foreign keys, indexes and teacher ownership.
- cloudflare/tests/: Worker/API tests against a local D1-compatible runtime plus browser-level tests for the critical flows.
- Use D1 for durable relational data. Consider Durable Objects only if later testing shows a need for coordinated live push; initial status polling at a modest interval is sufficient for 10–15 students and is simpler to validate.

## Existing behaviour to preserve

- Exam authoring and question review.
- Teacher-configured maximum attempts and individual access codes.
- Server-side answer key storage and grading.
- Student name/access-code admission and same-browser resume.
- Timer based on a server-issued expiry timestamp.
- Progress heartbeats, violation tracking and recoverable submission.
- Student-specific detailed result screen.
- Teacher-only compact, copyable/printable results table.
- Teacher closes one exam session; the shared platform remains online for future exams.

## Network resilience requirements

- Save every answer change locally immediately.
- Track local answer revision and last server-acknowledged revision.
- Retry transient failures with bounded exponential backoff and jitter.
- Use idempotency keys for final submissions.
- On reconnect, reconcile the latest local answer snapshot with server state without overwriting newer data silently.
- Do not display a final score until the server confirms the persisted grading result.
- If the deadline passes while offline, retain the final local snapshot and retry submission; the server remains authoritative for the deadline and records when the submission was received.
- Distinguish connection loss from a deliberate teacher-closed session.

## Hosting limits and cost assumptions

The initial design targets Cloudflare Workers Free and D1 Free. Current documented limits include 100,000 Worker requests/day and 10 ms CPU per invocation on Workers Free; D1 Free includes 5 million rows read/day, 100,000 rows written/day and 5 GB total storage. These are quota ceilings, not uptime guarantees. Exceeding daily D1 limits can cause queries to fail until reset. Monitor usage and provide a clear upgrade path; do not promise permanent zero-cost hosting.

## Testing gates (must pass before production)

1. TypeScript typecheck, lint and production build.
2. D1 migration applies cleanly to an empty database and is safe to reapply according to migration tooling.
3. OAuth tests: valid callback, state mismatch, nonce mismatch, invalid signature/audience/issuer, expired token, unverified email, account switching and session expiry.
4. Tenant-isolation tests: teacher A cannot read/update teacher B's exams, attempts or results, even with guessed IDs.
5. Student privacy tests: exam payload contains no answer key; a student cannot read another student's result.
6. Access-code tests: single-use redemption is atomic under concurrent requests; attempt cap cannot be exceeded.
7. Grading tests for MCQ, normalized short answers, review-required answers and malformed payloads.
8. Submission tests: duplicate/retried submissions are idempotent; offline/reconnect recovery preserves latest acknowledged answers.
9. Session lifecycle tests: teacher closes an exam, new attempts/submissions are rejected, student tabs observe closure, and the Worker remains available.
10. Load test 15 simultaneous students with heartbeats, answer updates and final submissions; record latency/error rates and D1 consumption.
11. Playwright browser tests for teacher onboarding, exam creation, student join, completion, result display, teacher results and account switch.
12. CI must run the tests on every pull request. No production deployment or OAuth login is required to run the local test suite.

## External setup deliberately deferred

No Cloudflare or Google login is needed for the initial implementation and local tests. Before deployment, the operator will need to create/configure the Cloudflare account/resources and a Google OAuth client, then add the required secrets through Cloudflare's secret-management interface. Never commit credentials to Git.
