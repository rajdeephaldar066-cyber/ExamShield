import {
  controlPlaneApiUrl,
  controlPlaneFetch,
} from "@/lib/control-plane";

export interface CurrentUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
}

export type CurrentSession =
  | { authenticated: false }
  | { authenticated: true; user: CurrentUser; expiresAt: number };

export interface Workspace {
  tenant_id: string;
  tenant_type: "personal" | "institution";
  display_name: string;
  status: string;
  role: "owner" | "institution_admin" | "teacher" | string;
  cloudflare_account_id: string | null;
  connection_status: string | null;
  provisioning_step: string | null;
}

export interface CreatedWorkspace {
  id: string;
  type: "personal" | "institution";
  name: string;
  role: "owner" | "institution_admin" | "teacher" | string;
  status: string;
  cloudflareConnected: boolean;
  provisioningStep: string;
}

export interface CloudflareAccount {
  id: string;
  name: string;
}

export interface WorkspaceInvitation {
  id: string;
  role: string;
  intendedEmail: string | null;
  expiresAt: number;
  createdAt: number;
  status: "pending" | "redeemed" | "revoked" | "expired" | string;
}

export interface CreatedInvitation {
  id: string;
  code: string;
  role: string;
  intendedEmail: string | null;
  expiresAt: number;
}

export interface ProvisioningState {
  tenant_status: string;
  provisioning_step: string;
  worker_url: string | null;
  schema_version: number;
  last_error_code: string | null;
  last_health_check_at: number | null;
}

async function parseJson<T>(response: Response): Promise<T> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(
      response.ok
        ? "The ExamShield API returned an invalid response."
        : `ExamShield request failed (${response.status}).`,
    );
  }

  if (!response.ok) {
    const record =
      payload && typeof payload === "object"
        ? (payload as Record<string, unknown>)
        : {};
    const message =
      (typeof record.error === "string" && record.error) ||
      (typeof record.message === "string" && record.message) ||
      `ExamShield request failed (${response.status}).`;
    throw new Error(message);
  }

  return payload as T;
}

function jsonInit(method: "POST", body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function pathSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 160) {
    throw new Error(`Invalid ${label}.`);
  }
  return encodeURIComponent(trimmed);
}

export async function getCurrentSession(): Promise<CurrentSession> {
  const response = await controlPlaneFetch("/api/auth/me");
  if (response.status === 401) return { authenticated: false };
  return parseJson<CurrentSession>(response);
}

export async function logout(): Promise<void> {
  const response = await controlPlaneFetch(
    "/api/auth/logout",
    jsonInit("POST", {}),
  );
  await parseJson<{ success: boolean }>(response);
}

export async function listWorkspaces(): Promise<Workspace[]> {
  const response = await controlPlaneFetch("/api/tenants");
  const payload = await parseJson<{ workspaces: Workspace[] }>(response);
  return payload.workspaces;
}

export async function createWorkspace(
  type: "personal" | "institution",
  name?: string,
): Promise<CreatedWorkspace> {
  const response = await controlPlaneFetch(
    "/api/tenants",
    jsonInit("POST", { type, ...(name ? { name } : {}) }),
  );
  const payload = await parseJson<{ workspace: CreatedWorkspace }>(response);
  return payload.workspace;
}

export async function startCloudflareAuthorization(
  tenantId: string,
): Promise<string> {
  const response = await controlPlaneFetch(
    "/api/cloudflare/oauth/start",
    jsonInit("POST", { tenantId }),
  );
  const payload = await parseJson<{ authorizationUrl: string }>(response);

  let authorization: URL;
  try {
    authorization = new URL(payload.authorizationUrl);
  } catch {
    throw new Error("The Cloudflare authorization URL is invalid.");
  }

  if (
    authorization.protocol !== "https:" ||
    authorization.origin !== "https://dash.cloudflare.com" ||
    authorization.pathname !== "/oauth2/auth" ||
    authorization.username ||
    authorization.password
  ) {
    throw new Error("The Cloudflare authorization URL was not trusted.");
  }

  return authorization.toString();
}

export async function getPendingCloudflareAccounts(
  tenantId: string,
): Promise<CloudflareAccount[]> {
  const query = new URLSearchParams({ tenant_id: tenantId });
  const response = await controlPlaneFetch(
    `/api/cloudflare/accounts/pending?${query.toString()}`,
  );
  const payload = await parseJson<{ accounts: CloudflareAccount[] }>(response);
  return payload.accounts;
}

export async function selectCloudflareAccount(
  tenantId: string,
  accountId: string,
): Promise<{ connected: boolean; account: CloudflareAccount }> {
  const response = await controlPlaneFetch(
    "/api/cloudflare/accounts/select",
    jsonInit("POST", { tenantId, accountId }),
  );
  return parseJson(response);
}

export async function createWorkspaceInvitation(
  tenantId: string,
  options: { expiresInDays?: number; intendedEmail?: string } = {},
): Promise<CreatedInvitation> {
  const response = await controlPlaneFetch(
    `/api/tenants/${pathSegment(tenantId, "workspace ID")}/invitations`,
    jsonInit("POST", options),
  );
  const payload = await parseJson<{ invitation: CreatedInvitation }>(response);
  return payload.invitation;
}

export async function listWorkspaceInvitations(
  tenantId: string,
): Promise<WorkspaceInvitation[]> {
  const response = await controlPlaneFetch(
    `/api/tenants/${pathSegment(tenantId, "workspace ID")}/invitations`,
  );
  const payload = await parseJson<{ invitations: WorkspaceInvitation[] }>(response);
  return payload.invitations;
}

export async function revokeWorkspaceInvitation(
  tenantId: string,
  invitationId: string,
): Promise<void> {
  const response = await controlPlaneFetch(
    `/api/tenants/${pathSegment(tenantId, "workspace ID")}/invitations/${pathSegment(invitationId, "invitation ID")}/revoke`,
    jsonInit("POST", {}),
  );
  await parseJson<{ revoked: boolean }>(response);
}

export async function redeemWorkspaceInvitation(
  code: string,
): Promise<{ joined: boolean; workspaceId: string; role: string }> {
  const response = await controlPlaneFetch(
    "/api/invitations/redeem",
    jsonInit("POST", { code }),
  );
  return parseJson(response);
}

export async function provisionWorkspace(
  tenantId: string,
): Promise<{ status: string; workerUrl?: string; schemaVersion?: number }> {
  const response = await controlPlaneFetch(
    `/api/tenants/${pathSegment(tenantId, "workspace ID")}/provision`,
    jsonInit("POST", {}),
  );
  return parseJson(response);
}

export async function getWorkspaceProvisioning(
  tenantId: string,
): Promise<ProvisioningState> {
  const response = await controlPlaneFetch(
    `/api/tenants/${pathSegment(tenantId, "workspace ID")}/provisioning`,
  );
  const payload = await parseJson<{ provisioning: ProvisioningState }>(response);
  return payload.provisioning;
}

/**
 * Build the tenant gateway path without allowing caller-supplied query strings
 * or arbitrary upstream hosts. The control plane is the only tenant router.
 */
export function tenantGatewayPath(
  tenantId: string,
  tenantApiPath: string,
): string {
  const tenant = pathSegment(tenantId, "workspace ID");
  if (
    !tenantApiPath.startsWith("/api/v1/") ||
    tenantApiPath.includes("?") ||
    tenantApiPath.includes("#") ||
    tenantApiPath.startsWith("//")
  ) {
    throw new Error("Invalid tenant API path.");
  }

  return `/api/tenants/${tenant}/proxy${tenantApiPath}`;
}

/** Use this for exam and student operations routed through the selected tenant. */
export async function tenantGatewayFetch(
  tenantId: string,
  tenantApiPath: string,
  init: RequestInit = {},
): Promise<Response> {
  return controlPlaneFetch(tenantGatewayPath(tenantId, tenantApiPath), init);
}

/** Expose a validated absolute URL for top-level OAuth navigation only. */
export function getGoogleSignInUrl(returnTo = "/"): string {
  const target = new URL(controlPlaneApiUrl("/api/auth/google/start"));
  target.searchParams.set("return_to", returnTo);
  return target.toString();
}
