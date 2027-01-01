# Review: `feature/tracker-with-limits`

Reviewed on 2027-01-01 against the BYOC target and the existing `feat/teacher-hosted-live-tracking` backend.

## Branch relationship

- `feature/tracker-with-limits` is one commit ahead of `main`.
- It is not based on `feat/teacher-hosted-live-tracking`; the refs have diverged, with the tracker branch 10 commits behind the teacher-hosted branch.
- Do not merge this branch wholesale into the BYOC PR. Its backend model is a separate, older client-side-evaluation design and would regress the existing server-side grading/admission implementation.

## Blocking security and correctness findings

1. **Answer-key disclosure:** `_create_exam_session` includes `correct_answer` in the `self_contained_bundle` returned by exam creation and later returned by `GET /api/v1/exam/{exam_id}`. Student-facing clients can inspect the answer key.
2. **Client-trusted grading:** `tracker_submit` accepts `score`, `total`, and `percentage` directly from the browser and persists them. The server does not grade submitted answers.
3. **Unauthenticated teacher operations:** the tracker registration/status/heartbeat/submit endpoints do not enforce a teacher credential or membership. Wildcard CORS is enabled.
4. **Process-local exam state:** `active_sessions` is an in-memory dictionary. A restart loses the exam bundle and its answer data even though tracker rows remain in SQLite.
5. **Unsafe API-key administration:** `POST /api/v1/config/set-api-key` writes a Gemini key to a local `.env` file without an authenticated owner/admin boundary. This is unsuitable for a multi-tenant service.
6. **Cross-exam attempt lookup:** some tracker lookups/updates use `attempt_id` without consistently constraining by `exam_id`, creating incorrect cross-exam update behaviour.
7. **Unsafe auto-stop heuristic:** `_should_auto_stop` returns true when it finds a stale active attempt, even if other attempts may still be online; the caller then marks every active attempt expired.
8. **Capacity accounting is not authoritative:** the heartbeat path counts active rows without first reconciling stale attempts and relies on a separate SQLite file. It is not a transactional tenant-local admission model.

## What is worth retaining

- A configurable maximum-student concept.
- Live online/offline presence and progress reporting.
- Per-student violation/progress fields.
- Teacher-facing tracking dashboard ideas.

These should be ported as requirements into the BYOC tenant Worker, not copied with the current implementation. The authoritative tenant Worker must retain the stronger model from `feat/teacher-hosted-live-tracking`: server-side answer-key storage and grading, one-time student codes, browser-bound resume, server-issued expiry, idempotent submissions and teacher-authorized results.

## Decision

Leave `feature/tracker-with-limits` untouched and unmerged. Reimplement its useful capacity/tracking behaviour inside the BYOC tenant data plane, with server-side enforcement and tenant-scoped authorization.
