# Institution workspaces and teacher invitations

This is the initial control-plane API contract. The browser UI is not implemented yet.

## Workspace APIs

All endpoints require the ExamShield Google session cookie.

- `GET /api/tenants`: returns the authenticated user's active memberships, roles, workspace status, Cloudflare connection state and provisioning step.
- `POST /api/tenants`: creates a workspace. JSON body:
  - Personal: `{"type":"personal"}` (name defaults to "Personal workspace").
  - Institution: `{"type":"institution","name":"School name"}`.
- Workspace creation is a D1 batch containing the tenant, owner/admin membership, initial deployment metadata and audit event. Personal workspaces are limited to one active/non-disconnected personal workspace per owner.
- Personal workspace creator receives `owner`; institution creator receives `institution_admin`.
- Creation does not provision Cloudflare resources. New workspaces start at `pending_authorization`.

## Institution invitations

Only an active institution owner or `institution_admin` can manage invitations. Invitation codes are for teachers; the initial API does not allow self-service escalation to administrator.

- `POST /api/tenants/{tenant_id}/invitations`: create a teacher invitation. Optional JSON fields: `expiresInDays` (1–30, default 7) and `intendedEmail`. Returns a 192-bit random code once. Only its SHA-256 hash is stored.
- `GET /api/tenants/{tenant_id}/invitations`: list invitation metadata/status. The raw code is never returned again.
- `POST /api/tenants/{tenant_id}/invitations/{invitation_id}/revoke`: revoke an unredeemed invitation.
- `POST /api/invitations/redeem`: an authenticated teacher submits `{"code":"..." }`. The control plane validates expiry, revocation, institution type and optional intended email; membership insertion and one-time redemption are performed in one D1 batch transaction.

Invited teachers do not need Cloudflare accounts and receive only the institution's tenant membership. The invitation code is not a Cloudflare credential and cannot authorize Cloudflare API access.

## Security and remaining work

- Every management endpoint checks the authenticated user and active workspace role server-side.
- Invitation codes are high entropy, hashed at rest, single-use and time-limited.
- Redemption is transactional to prevent two users consuming the same invitation.
- Audit events record creation, revocation and redemption without storing raw invitation codes.
- The frontend flows, invitation sharing UI, email delivery, concurrent-redemption integration tests, and end-to-end browser tests remain outstanding.
