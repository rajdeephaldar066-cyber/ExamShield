import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";

type WorkerLike = {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
};
const app = worker as unknown as WorkerLike;
const tenantId = "11111111-2222-4333-8444-555555555555";
const accountId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const sessionToken = "provision-test-session";

function base64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function encryptForTest(value: string, keyBytes: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", keyBytes.buffer as ArrayBuffer, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return base64Url(iv) + "." + base64Url(new Uint8Array(encrypted));
}

function makeProvisioningDatabase(sessionHash: string, accessTokenCiphertext: string, tokenExpiresAt: number) {
  const state = {
    tenantStatus: "provisioning",
    provisioningStep: "authorized",
    workerUrl: null as string | null,
    d1DatabaseId: null as string | null,
    cloudflareWorkerId: null as string | null,
    schemaVersion: 0,
    leaseId: null as string | null,
    leaseExpiresAt: 0,
    lastErrorCode: null as string | null,
    provisioningAttempts: 0,
    audits: [] as string[],
  };
  const tenantRow = () => ({
    tenant_id: tenantId,
    tenant_status: state.tenantStatus,
    cloudflare_account_id: accountId,
    oauth_access_token_ciphertext: accessTokenCiphertext,
    oauth_refresh_token_ciphertext: null,
    token_expires_at: tokenExpiresAt,
    connection_status: "authorized",
    worker_name: "examshield-tenant-test",
    worker_url: state.workerUrl,
    d1_database_id: state.d1DatabaseId,
    d1_database_name: "examshield-data-test",
    cloudflare_worker_id: state.cloudflareWorkerId,
    provisioning_step: state.provisioningStep,
    schema_version: state.schemaVersion,
  });

  const DB = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) { values = args; return statement; },
        async first<T>() {
          if (sql.includes("SELECT user_id FROM app_sessions")) {
            return values[0] === sessionHash ? { user_id: "school-admin" } as T : null;
          }
          if (sql.includes("SELECT role FROM tenant_memberships")) {
            return values[0] === tenantId && values[1] === "school-admin"
              ? { role: "institution_admin" } as T : null;
          }
          if (sql.includes("SELECT t.tenant_id, t.status AS tenant_status")) return tenantRow() as T;
          if (sql.includes("UPDATE tenant_deployments SET provisioning_lease_id")) {
            const [leaseId, expiresAt, , requestedTenantId, now] = values as [string, number, number, string, number];
            if (requestedTenantId !== tenantId || state.leaseExpiresAt > now) return null;
            state.leaseId = leaseId;
            state.leaseExpiresAt = expiresAt;
            state.provisioningAttempts += 1;
            return { provisioning_lease_id: leaseId } as T;
          }
          return null;
        },
        async run() {
          if (sql.includes("UPDATE tenants SET status = 'provisioning'")) state.tenantStatus = "provisioning";
          if (sql.includes("UPDATE tenants SET status = 'active'")) state.tenantStatus = "active";
          if (sql.includes("UPDATE tenants SET status = 'provisioning_failed'")) state.tenantStatus = "provisioning_failed";
          if (sql.includes("UPDATE tenant_deployments SET d1_database_id")) {
            state.d1DatabaseId = values[0] as string;
          }
          if (sql.includes("UPDATE tenant_deployments SET cloudflare_worker_id = ?, worker_url = ?")) {
            state.cloudflareWorkerId = values[0] as string;
            state.workerUrl = values[1] as string;
          }
          if (sql.includes("UPDATE tenant_deployments SET provisioning_step = ?")) {
            state.provisioningStep = values[0] as string;
            state.leaseExpiresAt = values[1] as number;
          }
          if (sql.includes("SET cloudflare_worker_id = ?, worker_url = ?, schema_version")) {
            state.cloudflareWorkerId = values[0] as string;
            state.workerUrl = values[1] as string;
            state.schemaVersion = values[2] as number;
            state.provisioningStep = "healthy";
            state.lastErrorCode = null;
            state.leaseId = null;
            state.leaseExpiresAt = 0;
          }
          if (sql.includes("SET provisioning_step = 'failed'")) {
            state.provisioningStep = "failed";
            state.lastErrorCode = values[0] as string;
            state.leaseId = null;
            state.leaseExpiresAt = 0;
          }
          if (sql.includes("INSERT INTO audit_events")) state.audits.push(sql);
          return { success: true, meta: { changes: 1 } };
        },
      };
      return statement;
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  };
  return { DB, state };
}

afterEach(() => vi.unstubAllGlobals());

describe("BYOC tenant provisioning", () => {
  it("resumes after a failed health check without duplicating the D1 database or Worker", async () => {
    const encryptionKey = new Uint8Array(32).fill(7);
    const accessCiphertext = await encryptForTest("mock-cloudflare-access-token", encryptionKey);
    const gatewayPair = await crypto.subtle.generateKey({ name: "Ed25519" } as AlgorithmIdentifier, true, ["sign", "verify"]) as CryptoKeyPair;
    const gatewayPrivateKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", gatewayPair.privateKey)));
    const gatewayPublicKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("raw", gatewayPair.publicKey)));
    const publicKey = gatewayPublicKey;
    const db = makeProvisioningDatabase(
      await digest(sessionToken),
      accessCiphertext,
      Math.floor(Date.now() / 1000) + 3600,
    );
    const env = {
      APP_ORIGIN: "https://examshield.example",
      DB: db.DB,
      GATEWAY_ISSUER: "https://api.examshield.example",
      GATEWAY_PRIVATE_KEY: gatewayPrivateKey,
      GATEWAY_PUBLIC_KEY: publicKey,
      CLOUDFLARE_OAUTH_CLIENT_ID: "client-id",
      CLOUDFLARE_OAUTH_CLIENT_SECRET: "client-secret",
      CLOUDFLARE_TOKEN_ENCRYPTION_KEY: base64Url(encryptionKey),
    };

    const tenantTag = "examshield-tenant-" + tenantId.replaceAll("-", "");
    const workerResource = {
      id: "worker-resource-id",
      name: "examshield-tenant-test",
      tags: ["examshield", tenantTag],
      subdomain: { enabled: true, url: "https://examshield-tenant-test.school-subdomain.workers.dev" },
    };
    let healthChecks = 0;
    let d1Creates = 0;
    let workerCreates = 0;
    let workerVersionUploads = 0;
    let workerDeployments = 0;
    let schemaApplications = 0;
    const cloudflareRequests: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      let body: Record<string, unknown> | undefined;
      if (method === "POST" || method === "PUT") {
        try { body = await request.json() as Record<string, unknown>; } catch { body = undefined; }
      }
      cloudflareRequests.push({ method, url: request.url, body });

      if (url.hostname === "api.cloudflare.com" && url.pathname.endsWith("/d1/database") && method === "GET") {
        return Response.json({ success: true, result: [] });
      }
      if (url.hostname === "api.cloudflare.com" && url.pathname.endsWith("/d1/database") && method === "POST") {
        d1Creates += 1;
        return Response.json({ success: true, result: { uuid: "database-uuid", name: "examshield-data-test" } });
      }
      if (url.hostname === "api.cloudflare.com" && url.pathname.endsWith("/query") && method === "POST") {
        const sql = String(body?.sql || "");
        if (sql.includes("INSERT OR IGNORE INTO examshield_schema_migrations")) schemaApplications += 1;
        const applied = schemaApplications > 0;
        if (sql.startsWith("SELECT version")) {
          return Response.json({
            success: true,
            result: [{ results: applied ? [{ version: 1 }] : [] }],
          });
        }
        return Response.json({ success: true, result: [{ results: [] }] });
      }
      if (url.hostname === "api.cloudflare.com" && url.pathname === "/client/v4/accounts/" + accountId + "/workers/workers/examshield-tenant-test" && method === "GET") {
        return new Response(JSON.stringify({ success: false, errors: [{ code: 10007, message: "Worker not found" }] }), { status: 404 });
      }
      if (url.hostname === "api.cloudflare.com" && url.pathname === "/client/v4/accounts/" + accountId + "/workers/workers/worker-resource-id" && method === "GET") {
        return Response.json({ success: true, result: workerResource });
      }
      if (url.hostname === "api.cloudflare.com" && url.pathname.endsWith("/workers/workers") && method === "POST") {
        workerCreates += 1;
        return Response.json({ success: true, result: workerResource });
      }
      if (url.hostname === "api.cloudflare.com" && url.pathname.endsWith("/versions") && method === "POST") {
        workerVersionUploads += 1;
        const bindings = body?.bindings as Array<Record<string, unknown>>;
        expect(bindings).toEqual(expect.arrayContaining([
          expect.objectContaining({ type: "d1", name: "DB", database_id: "database-uuid" }),
          expect.objectContaining({ type: "plain_text", name: "TENANT_ID", text: tenantId }),
          expect.objectContaining({ type: "plain_text", name: "GATEWAY_PUBLIC_KEY", text: publicKey }),
        ]));
        const modules = body?.modules as Array<Record<string, unknown>>;
        expect(modules?.[0]).toMatchObject({
          name: "index.js",
          content_type: "application/javascript+module",
        });
        expect(String(modules?.[0]?.content_base64 || "").length).toBeGreaterThan(1000);
        return Response.json({ success: true, result: { id: "version-id-" + workerVersionUploads } });
      }
      if (url.hostname === "api.cloudflare.com" && url.pathname.endsWith("/deployments") && method === "POST") {
        workerDeployments += 1;
        expect(body).toMatchObject({ strategy: "percentage", versions: [{ percentage: 100, version_id: "version-id-" + workerDeployments }] });
        return Response.json({ success: true, result: { id: "deployment-id-" + workerDeployments } });
      }
      if (url.hostname.endsWith(".workers.dev") && url.pathname === "/api/health") {
        healthChecks += 1;
        if (healthChecks === 1) {
          return Response.json({ status: "degraded", tenantId, database: "unavailable" }, { status: 503 });
        }
        return Response.json({ status: "ok", tenantId, database: "reachable" });
      }
      throw new Error("Unexpected mocked request: " + method + " " + request.url);
    }));

    const request = () => new Request(
      "https://api.examshield.example/api/tenants/" + tenantId + "/provision",
      {
        method: "POST",
        headers: {
          Origin: "https://examshield.example",
          Cookie: "__Host-examshield_session=" + sessionToken,
        },
      },
    );

    const failed = await app.fetch(request(), env);
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({
      error: "Tenant provisioning did not complete.",
      code: "tenant_worker_health_check_failed",
      retryable: true,
    });
    expect(db.state.tenantStatus).toBe("provisioning_failed");
    expect(db.state.provisioningStep).toBe("failed");
    expect(db.state.d1DatabaseId).toBe("database-uuid");
    expect(db.state.cloudflareWorkerId).toBe("worker-resource-id");

    const succeeded = await app.fetch(request(), env);
    expect(succeeded.status).toBe(200);
    expect(await succeeded.json()).toMatchObject({
      status: "healthy",
      workerUrl: "https://examshield-tenant-test.school-subdomain.workers.dev",
      schemaVersion: 1,
    });
    expect(db.state.tenantStatus).toBe("active");
    expect(db.state.provisioningStep).toBe("healthy");
    expect(db.state.leaseId).toBeNull();
    expect(db.state.provisioningAttempts).toBe(2);
    expect(db.state.audits.length).toBe(2);
    expect(d1Creates).toBe(1);
    expect(workerCreates).toBe(1);
    expect(workerVersionUploads).toBe(2);
    expect(workerDeployments).toBe(2);
    expect(schemaApplications).toBe(1);

    const repeatedFetchCount = cloudflareRequests.length;
    const repeated = await app.fetch(request(), env);
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ status: "healthy", schemaVersion: 1 });
    expect(cloudflareRequests.length).toBe(repeatedFetchCount);
  });


  it("rejects mismatched gateway keys before provisioning resources", async () => {
    const encryptionKey = new Uint8Array(32).fill(7);
    const accessCiphertext = await encryptForTest("mock-cloudflare-access-token", encryptionKey);
    const signingPair = await crypto.subtle.generateKey({ name: "Ed25519" } as AlgorithmIdentifier, true, ["sign", "verify"]) as CryptoKeyPair;
    const unrelatedPair = await crypto.subtle.generateKey({ name: "Ed25519" } as AlgorithmIdentifier, true, ["sign", "verify"]) as CryptoKeyPair;
    const gatewayPrivateKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", signingPair.privateKey)));
    const unrelatedPublicKey = base64Url(new Uint8Array(await crypto.subtle.exportKey("raw", unrelatedPair.publicKey)));
    const db = makeProvisioningDatabase(
      await digest(sessionToken),
      accessCiphertext,
      Math.floor(Date.now() / 1000) + 3600,
    );
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.fetch(new Request(
      "https://api.examshield.example/api/tenants/" + tenantId + "/provision",
      {
        method: "POST",
        headers: {
          Origin: "https://examshield.example",
          Cookie: "__Host-examshield_session=" + sessionToken,
        },
      },
    ), {
      APP_ORIGIN: "https://examshield.example",
      DB: db.DB,
      GATEWAY_ISSUER: "https://api.examshield.example",
      GATEWAY_PRIVATE_KEY: gatewayPrivateKey,
      GATEWAY_PUBLIC_KEY: unrelatedPublicKey,
      CLOUDFLARE_OAUTH_CLIENT_ID: "client-id",
      CLOUDFLARE_OAUTH_CLIENT_SECRET: "client-secret",
      CLOUDFLARE_TOKEN_ENCRYPTION_KEY: base64Url(encryptionKey),
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "gateway_key_pair_mismatch" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.state.d1DatabaseId).toBeNull();
    expect(db.state.cloudflareWorkerId).toBeNull();
    expect(db.state.provisioningAttempts).toBe(0);
  });

  it("rejects a teacher role before making Cloudflare API requests", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const DB = {
      prepare(sql: string) {
        let values: unknown[] = [];
        const statement = {
          bind(...args: unknown[]) { values = args; return statement; },
          async first<T>() {
            if (sql.includes("SELECT user_id FROM app_sessions")) return { user_id: "teacher-user" } as T;
            if (sql.includes("SELECT role FROM tenant_memberships") && values[0] === tenantId) return { role: "teacher" } as T;
            return null;
          },
        };
        return statement;
      },
    };
    const response = await app.fetch(new Request(
      "https://api.examshield.example/api/tenants/" + tenantId + "/provision",
      {
        method: "POST",
        headers: {
          Origin: "https://examshield.example",
          Cookie: "__Host-examshield_session=" + sessionToken,
        },
      },
    ), {
      APP_ORIGIN: "https://examshield.example",
      DB,
      GATEWAY_ISSUER: "https://api.examshield.example",
      GATEWAY_PUBLIC_KEY: base64Url(new Uint8Array(32).fill(9)),
      CLOUDFLARE_TOKEN_ENCRYPTION_KEY: base64Url(new Uint8Array(32).fill(7)),
    });
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
