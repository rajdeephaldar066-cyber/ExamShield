import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";

type WorkerLike = {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
};
const app = worker as unknown as WorkerLike;

type StateRow = {
  nonce_hash: string;
  return_path: string;
  browser_binding_hash: string;
  code_verifier_hash: string;
  expires_at: number;
};
type UserRow = {
  user_id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
};
type SessionRow = { user_id: string; expires_at: number; device_hash?: string | null };

function makeDatabase() {
  const states = new Map<string, StateRow>();
  const users = new Map<string, UserRow>();
  const sessions = new Map<string, SessionRow>();
  const memberships = new Map<string, string>();
  const cloudflareStates = new Map<string, { user_id: string; tenant_id: string; verifier_ciphertext: string; expires_at: number }>();
  const tenants = new Map<string, { type: string; name: string; owner: string; status: string }>();
  const tenantDeployments = new Map<string, { worker_url: string; provisioning_step: string }>();
  const writes: string[] = [];

  const DB = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) {
          values = args;
          return statement;
        },
        async first<T>() {
          if (sql.includes("SELECT 1 AS ok")) return { ok: 1 } as T;
          if (sql.includes("INSERT INTO app_sessions") && sql.includes("RETURNING session_hash")) {
            const [hash, userId, createdAt, expiresAt, lastSeenAt, deviceHash, countUserId, now, excludedDeviceHash] =
              values as [string, string, number, number, number, string, string, number, string];
            const otherActiveDevices = [...sessions.values()].filter((session) =>
              session.user_id === countUserId &&
              session.expires_at > now &&
              session.device_hash !== excludedDeviceHash
            ).length;
            const maxDevices = values[9] as number;
            if (otherActiveDevices >= maxDevices) return null;
            for (const [existingHash, session] of sessions) {
              if (session.user_id === userId && session.device_hash === deviceHash) sessions.delete(existingHash);
            }
            sessions.set(hash, { user_id: userId, expires_at: expiresAt, device_hash: deviceHash });
            return { session_hash: hash } as T;
          }
          if (sql.includes("SELECT t.status AS tenant_status")) {
            const [userId, tenantId] = values as [string, string];
            const tenant = tenants.get(tenantId);
            const deployment = tenantDeployments.get(tenantId);
            if (!tenant) return null;
            return {
              tenant_status: tenant.status,
              member_role: userId ? memberships.get(tenantId + ":" + userId) || null : null,
              worker_url: deployment?.worker_url || null,
              provisioning_step: deployment?.provisioning_step || null,
            } as T;
          }
          if (sql.includes("SELECT user_id FROM app_sessions")) {
            const [hash, now] = values as [string, number];
            const session = sessions.get(hash);
            return session && session.expires_at > now ? { user_id: session.user_id } as T : null;
          }
          if (sql.includes("SELECT role FROM tenant_memberships")) {
            const [tenantId, userId] = values as [string, string];
            const role = memberships.get(tenantId + ":" + userId);
            return role ? { role } as T : null;
          }
          if (sql.includes("DELETE FROM google_oauth_states") && sql.includes("RETURNING")) {
            const [stateHash, bindingHash, verifierHash, now] = values as [string, string, string, number];
            const row = states.get(stateHash);
            if (!row || row.browser_binding_hash !== bindingHash || row.code_verifier_hash !== verifierHash || row.expires_at <= now) return null;
            states.delete(stateHash);
            return { nonce_hash: row.nonce_hash, return_path: row.return_path } as T;
          }
          if (sql.includes("INSERT INTO users")) {
            const [userId, sub, email, displayName, avatarUrl] = values as [string, string, string, string, string | null];
            const existing = users.get(sub);
            const row = {
              user_id: existing?.user_id || userId,
              email,
              display_name: displayName,
              avatar_url: avatarUrl,
            };
            users.set(sub, row);
            return { user_id: row.user_id } as T;
          }
          if (sql.includes("FROM app_sessions s JOIN users")) {
            const [sessionHash, now] = values as [string, number];
            const session = sessions.get(sessionHash);
            if (!session || session.expires_at <= now) return null;
            const user = [...users.values()].find((candidate) => candidate.user_id === session.user_id);
            if (!user) return null;
            return { ...user, expires_at: session.expires_at } as T;
          }
          return null;
        },
        async run() {
          if (sql.includes("INSERT INTO oauth_states")) {
            const [stateHash, userId, tenantId, verifierCiphertext, , expiresAt] =
              values as [string, string, string, string, string, number, number];
            cloudflareStates.set(stateHash, { user_id: userId, tenant_id: tenantId, verifier_ciphertext: verifierCiphertext, expires_at: expiresAt });
          } else if (sql.includes("INSERT INTO tenants")) {
            const [tenantId, type, name, owner] = values as [string, string, string, string, number, number];
            tenants.set(tenantId, { type, name, owner, status: "active" });
            writes.push("tenant");
          } else if (sql.includes("INSERT INTO tenant_memberships")) {
            const [tenantId, userId, role] = values as [string, string, string, number, number];
            memberships.set(tenantId + ":" + userId, role);
            writes.push("membership");
          } else if (sql.includes("INSERT INTO tenant_deployments")) {
            writes.push("deployment");
          } else if (sql.includes("INSERT INTO audit_events")) {
            writes.push("audit");
          } else if (sql.includes("INSERT INTO google_oauth_states")) {
            const [stateHash, bindingHash, nonceHash, returnPath, expiresAt, , verifierHash] = values as [string, string, string, string, number, number, string];
            states.set(stateHash, {
              nonce_hash: nonceHash,
              browser_binding_hash: bindingHash,
              code_verifier_hash: verifierHash,
              return_path: returnPath,
              expires_at: expiresAt,
            });
          } else if (sql.includes("DELETE FROM google_oauth_states WHERE expires_at")) {
            const [now] = values as [number];
            for (const [key, state] of states) if (state.expires_at <= now) states.delete(key);
          } else if (sql.includes("INSERT INTO app_sessions")) {
            const [hash, userId, , expiresAt] = values as [string, string, number, number, number];
            sessions.set(hash, { user_id: userId, expires_at: expiresAt });
          } else if (sql.includes("DELETE FROM app_sessions")) {
            sessions.delete(values[0] as string);
          }
          return { success: true };
        },
      };
      return statement;
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      return Promise.all(statements.map((statement) => statement.run()));
    },
    states,
    users,
    sessions,
    memberships,
    cloudflareStates,
    tenants,
    tenantDeployments,
    writes,
  };
  return DB;
}

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    APP_ORIGIN: "https://app.examshield.example",
    API_ORIGIN: "https://api.examshield.example",
    GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
    GOOGLE_REDIRECT_URI: "https://api.examshield.example/api/auth/google/callback",
    GATEWAY_ISSUER: "https://control.examshield.test",
    GATEWAY_PRIVATE_KEY: "",
    DB: makeDatabase(),
    ...overrides,
  };
}

function base64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function encodeJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function digest(value: string): Promise<string> {
  const result = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

afterEach(() => vi.unstubAllGlobals());

describe("ExamShield BYOC control plane", () => {
  it("reports health only when the metadata database responds", async () => {
    const env = makeEnv();
    const response = await app.fetch(new Request("https://control.example/api/health"), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ok",
      service: "examshield-control-plane",
      database: "reachable",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("does not expose a healthy status when the database is unavailable", async () => {
    const env = makeEnv({
      DB: { prepare: () => ({ first: async () => { throw new Error("offline"); } }) },
    });
    const response = await app.fetch(new Request("https://control.example/api/health"), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "degraded", database: "unavailable" });
  });

  it("allows preflight only from the configured application origin", async () => {
    const env = makeEnv();
    const allowed = await app.fetch(
      new Request("https://control.example/api/anything", {
        method: "OPTIONS",
        headers: { Origin: "https://app.examshield.example" },
      }),
      env,
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://app.examshield.example");

    const denied = await app.fetch(
      new Request("https://control.example/api/anything", {
        method: "OPTIONS",
        headers: { Origin: "https://attacker.example" },
      }),
      env,
    );
    expect(denied.status).toBe(403);
  });

  it("starts a browser-bound Google authorization-code flow", async () => {
    const env = makeEnv();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      issuer: "https://accounts.google.com",
      authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      token_endpoint: "https://oauth2.googleapis.com/token",
      jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
    }), { headers: { "content-type": "application/json" } })));

    const response = await app.fetch(
      new Request("https://control.example/api/auth/google/start?return_to=%2Fteacher%2Fdashboard", {
        headers: { Origin: "https://app.examshield.example" },
      }),
      env,
    );
    expect(response.status).toBe(302);
    const authorization = new URL(response.headers.get("location")!);
    expect(authorization.origin).toBe("https://accounts.google.com");
    expect(authorization.searchParams.get("response_type")).toBe("code");
    expect(authorization.searchParams.get("scope")).toBe("openid email profile");
    expect(authorization.searchParams.get("nonce")).toBeTruthy();
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authorization.searchParams.get("state")).toBeTruthy();
    expect(authorization.searchParams.get("redirect_uri")).toBe(env.GOOGLE_REDIRECT_URI);
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(response.headers.get("set-cookie")).toContain("Secure");
    expect(response.headers.get("set-cookie")).toContain("SameSite=Lax");
  });

  it("proxies teacher requests with a tenant-scoped Ed25519 assertion and no browser credentials", async () => {
    const database = makeDatabase() as ReturnType<typeof makeDatabase> & {
      tenantDeployments: Map<string, { worker_url: string; provisioning_step: string }>;
    };
    const tenantId = "11111111-2222-4333-8444-555555555555";
    const userId = "teacher-user-42";
    const sessionToken = "opaque-test-session-token";
    const now = Math.floor(Date.now() / 1000);
    database.tenants.set(tenantId, {
      type: "personal", name: "Personal workspace", owner: userId, status: "active",
    });
    database.memberships.set(tenantId + ":" + userId, "owner");
    database.tenantDeployments.set(tenantId, {
      worker_url: "https://examshield-tenant.example.workers.dev",
      provisioning_step: "healthy",
    });
    database.sessions.set(await digest(sessionToken), {
      user_id: userId, expires_at: now + 3600,
    });

    const keyPair = await crypto.subtle.generateKey(
      { name: "Ed25519" } as AlgorithmIdentifier,
      true,
      ["sign", "verify"],
    ) as CryptoKeyPair;
    const privatePkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey));
    const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
    const env = makeEnv({
      DB: database,
      GATEWAY_ISSUER: "https://control.examshield.test",
      GATEWAY_PRIVATE_KEY: base64Url(privatePkcs8),
    });

    let forwarded: Request | null = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      forwarded = input instanceof Request ? input : new Request(input);
      return new Response(JSON.stringify({ created: true }), {
        status: 201, headers: { "content-type": "application/json" },
      });
    }));

    const response = await app.fetch(new Request(
      "https://control.example/api/tenants/" + tenantId + "/proxy/api/v1/exam/create",
      {
        method: "POST",
        headers: {
          Origin: "https://app.examshield.example",
          Cookie: "__Host-examshield_session=" + sessionToken,
          "content-type": "application/json",
          Authorization: "Bearer browser-supplied-value-must-not-pass",
        },
        body: JSON.stringify({ title: "Test exam" }),
      },
    ), env);

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ created: true });
    expect(forwarded).toBeTruthy();
    const upstream = forwarded as unknown as Request;
    expect(upstream.url).toBe("https://examshield-tenant.example.workers.dev/api/v1/exam/create");
    expect(upstream.headers.get("cookie")).toBeNull();
    expect(upstream.headers.get("authorization")).toMatch(/^Bearer /);
    expect(upstream.headers.get("authorization")).not.toContain("browser-supplied-value-must-not-pass");
    expect(await upstream.text()).toBe(JSON.stringify({ title: "Test exam" }));

    const token = upstream.headers.get("authorization")!.slice(7);
    const [headerPart, claimsPart, signaturePart] = token.split(".");
    const decode = (part: string) => {
      const normalized = part.replace(/-/g, "+").replace(/_/g, "/");
      const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
      const binary = atob(padded);
      return Uint8Array.from(binary, (character) => character.charCodeAt(0));
    };
    const header = JSON.parse(new TextDecoder().decode(decode(headerPart)));
    const claims = JSON.parse(new TextDecoder().decode(decode(claimsPart)));
    const verifyKey = await crypto.subtle.importKey(
      "raw", publicRaw.buffer as ArrayBuffer, { name: "Ed25519" } as AlgorithmIdentifier,
      false, ["verify"],
    );
    const valid = await crypto.subtle.verify(
      { name: "Ed25519" } as AlgorithmIdentifier,
      verifyKey,
      decode(signaturePart).buffer as ArrayBuffer,
      new TextEncoder().encode(headerPart + "." + claimsPart).buffer as ArrayBuffer,
    );
    expect(valid).toBe(true);
    expect(header).toEqual({ alg: "EdDSA", typ: "JWT" });
    expect(claims).toMatchObject({
      iss: "https://control.examshield.test",
      aud: "examshield-tenant:" + tenantId,
      sub: userId,
      tenant_id: tenantId,
      role: "owner",
    });
    expect(claims.exp - claims.iat).toBe(60);
    expect(claims.jti).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it("proxies public student routes without forwarding a teacher assertion or browser cookies", async () => {
    const database = makeDatabase() as ReturnType<typeof makeDatabase> & {
      tenantDeployments: Map<string, { worker_url: string; provisioning_step: string }>;
    };
    const tenantId = "22222222-3333-4444-8555-666666666666";
    database.tenants.set(tenantId, {
      type: "institution", name: "Northstar School", owner: "admin-user", status: "active",
    });
    database.tenantDeployments.set(tenantId, {
      worker_url: "https://examshield-tenant.example.workers.dev",
      provisioning_step: "healthy",
    });
    const env = makeEnv({ DB: database });
    let forwarded: Request | null = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      forwarded = input instanceof Request ? input : new Request(input);
      return new Response(JSON.stringify({ exam_id: "exam_public", status: "open" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }));

    const response = await app.fetch(new Request(
      "https://control.example/api/tenants/" + tenantId + "/proxy/api/v1/exam/exam_public",
      { headers: { Origin: "https://app.examshield.example" } },
    ), env);

    expect(response.status).toBe(200);
    expect(forwarded).toBeTruthy();
    const upstream = forwarded as unknown as Request;
    expect(upstream.method).toBe("GET");
    expect(upstream.headers.get("authorization")).toBeNull();
    expect(upstream.headers.get("cookie")).toBeNull();
  });

  it("rejects untrusted origins before looking up or contacting a tenant Worker", async () => {
    const env = makeEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await app.fetch(new Request(
      "https://control.example/api/tenants/22222222-3333-4444-8555-666666666666/proxy/api/v1/exams",
      { headers: { Origin: "https://attacker.example" } },
    ), env);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "Origin not allowed." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an off-origin or malformed Google callback configuration", async () => {
    const env = makeEnv({ GOOGLE_REDIRECT_URI: "https://attacker.example/steal" });
    const response = await app.fetch(
      new Request("https://control.example/api/auth/google/start"),
      env,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "Google sign-in is not configured correctly." });
  });

  it("requires Google OAuth callbacks to use the public API origin", async () => {
    const env = makeEnv({
      GOOGLE_REDIRECT_URI: "https://app.examshield.example/api/auth/google/callback",
    });
    const response = await app.fetch(
      new Request("https://control.example/api/auth/google/start"),
      env,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: "Google sign-in is not configured correctly.",
    });
  });

  it("rejects a callback without the browser binding and consumes no identity", async () => {
    const env = makeEnv();
    const response = await app.fetch(
      new Request("https://control.example/api/auth/google/callback?code=attacker-code&state=attacker-state"),
      env,
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("/login?error=google_auth_failed");
    expect((env.DB as ReturnType<typeof makeDatabase>).users.size).toBe(0);
  });

  it("verifies Google's signature and claims, creates a hashed session, and supports logout", async () => {
    const env = makeEnv();
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const jwk = { ...publicJwk, kid: "test-key", alg: "RS256", use: "sig" };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if (target === "https://accounts.google.com/.well-known/openid-configuration") {
        return new Response(JSON.stringify({
          issuer: "https://accounts.google.com",
          authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
          token_endpoint: "https://oauth2.googleapis.com/token",
          jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
        }), { headers: { "content-type": "application/json" } });
      }
      if (target === "https://oauth2.googleapis.com/token") {
        const form = new URLSearchParams(String(init?.body || ""));
        expect(form.get("client_secret")).toBe(env.GOOGLE_CLIENT_SECRET);
        expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
        return new Response(JSON.stringify({ id_token: signedToken }), {
          headers: { "content-type": "application/json" },
        });
      }
      if (target === "https://www.googleapis.com/oauth2/v3/certs") {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error("Unexpected fetch target");
    });
    let signedToken = "";
    vi.stubGlobal("fetch", fetchMock);

    const start = await app.fetch(
      new Request("https://control.example/api/auth/google/start?return_to=%2Fteacher%2Fdashboard", {
        headers: { Origin: "https://app.examshield.example" },
      }),
      env,
    );
    const authorization = new URL(start.headers.get("location")!);
    const state = authorization.searchParams.get("state")!;
    const nonce = authorization.searchParams.get("nonce")!;
    const stateCookie = start.headers.get("set-cookie")!.split(";")[0];
    const bindingCookie = stateCookie.slice(stateCookie.indexOf("=") + 1);
    const deviceMatch = start.headers.get("set-cookie")!.match(/__Host-examshield_device=([^;,]+)/);
    expect(deviceMatch).toBeTruthy();
    const deviceCookie = deviceMatch![1];
    const [browserBinding, codeVerifier] = bindingCookie.split(".");
    const challengeDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
    expect(authorization.searchParams.get("code_challenge")).toBe(base64Url(new Uint8Array(challengeDigest)));

    const header = encodeJson({ alg: "RS256", kid: "test-key", typ: "JWT" });
    const payload = encodeJson({
      iss: "https://accounts.google.com",
      aud: env.GOOGLE_CLIENT_ID,
      sub: "google-subject-123",
      exp: Math.floor(Date.now() / 1000) + 300,
      iat: Math.floor(Date.now() / 1000),
      nonce,
      email: "teacher@example.com",
      email_verified: true,
      name: "Example Teacher",
      picture: "https://example.com/avatar.png",
    });
    const signingInput = `${header}.${payload}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(signingInput),
    );
    signedToken = `${signingInput}.${base64Url(new Uint8Array(signature))}`;

    const callback = await app.fetch(
      new Request(`https://control.example/api/auth/google/callback?code=one-time-code&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: `__Host-examshield_oidc=${bindingCookie}; __Host-examshield_device=${deviceCookie}` },
      }),
      env,
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("https://app.examshield.example/teacher/dashboard");

    const setCookies = callback.headers.get("set-cookie") || "";
    expect(setCookies).toContain("HttpOnly");
    expect(setCookies).toContain("Secure");
    expect(setCookies).toContain("SameSite=Lax");
    expect(setCookies).toContain("Max-Age=604800");
    const sessionMatch = setCookies.match(/__Host-examshield_session=([^;,]+)/);
    expect(sessionMatch).toBeTruthy();
    const sessionToken = sessionMatch![1];
    expect((env.DB as ReturnType<typeof makeDatabase>).users.size).toBe(1);
    expect((env.DB as ReturnType<typeof makeDatabase>).sessions.size).toBe(1);
    expect([...((env.DB as ReturnType<typeof makeDatabase>).sessions.keys())][0]).toBe(await digest(sessionToken));

    const me = await app.fetch(
      new Request("https://control.example/api/auth/me", {
        headers: { Cookie: `__Host-examshield_session=${sessionToken}` },
      }),
      env,
    );
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      authenticated: true,
      user: { email: "teacher@example.com", displayName: "Example Teacher" },
    });

    const loggedOut = await app.fetch(
      new Request("https://control.example/api/auth/logout", {
        method: "POST",
        headers: {
          Origin: "https://app.examshield.example",
          Cookie: `__Host-examshield_session=${sessionToken}`,
        },
      }),
      env,
    );
    expect(loggedOut.status).toBe(200);
    expect((env.DB as ReturnType<typeof makeDatabase>).sessions.size).toBe(0);

    const afterLogout = await app.fetch(
      new Request("https://control.example/api/auth/me", {
        headers: { Cookie: `__Host-examshield_session=${sessionToken}` },
      }),
      env,
    );
    expect(afterLogout.status).toBe(401);
  });

  it("limits each Google identity to two active browser devices while allowing same-device relogin", async () => {
    const env = makeEnv();
    const db = env.DB as ReturnType<typeof makeDatabase>;
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const jwk = { ...publicJwk, kid: "device-limit-key", alg: "RS256", use: "sig" };
    let signedToken = "";

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if (target === "https://accounts.google.com/.well-known/openid-configuration") {
        return new Response(JSON.stringify({
          issuer: "https://accounts.google.com",
          authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
          token_endpoint: "https://oauth2.googleapis.com/token",
          jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
        }), { headers: { "content-type": "application/json" } });
      }
      if (target === "https://oauth2.googleapis.com/token") {
        const form = new URLSearchParams(String(init?.body || ""));
        expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
        return new Response(JSON.stringify({ id_token: signedToken }), {
          headers: { "content-type": "application/json" },
        });
      }
      if (target === "https://www.googleapis.com/oauth2/v3/certs") {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error("Unexpected fetch target");
    }));

    const loginFromBrowser = async (existingDeviceCookie?: string) => {
      const headers = new Headers({ Origin: env.APP_ORIGIN });
      if (existingDeviceCookie) headers.set("Cookie", "__Host-examshield_device=" + existingDeviceCookie);
      const start = await app.fetch(new Request("https://control.example/api/auth/google/start", { headers }), env);
      expect(start.status).toBe(302);

      const authorization = new URL(start.headers.get("location")!);
      const setCookies = start.headers.get("set-cookie") || "";
      const oidcMatch = setCookies.match(/__Host-examshield_oidc=([^;,]+)/);
      const generatedDeviceMatch = setCookies.match(/__Host-examshield_device=([^;,]+)/);
      expect(oidcMatch).toBeTruthy();
      const deviceCookie = generatedDeviceMatch?.[1] || existingDeviceCookie;
      expect(deviceCookie).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const nonce = authorization.searchParams.get("nonce")!;

      const header = encodeJson({ alg: "RS256", kid: "device-limit-key", typ: "JWT" });
      const payload = encodeJson({
        iss: "https://accounts.google.com",
        aud: env.GOOGLE_CLIENT_ID,
        sub: "shared-google-subject",
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce,
        email: "teacher@example.com",
        email_verified: true,
        name: "Example Teacher",
      });
      const signingInput = header + "." + payload;
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(signingInput));
      signedToken = signingInput + "." + base64Url(new Uint8Array(signature));

      const callback = await app.fetch(new Request(
        "https://control.example/api/auth/google/callback?code=one-time-code&state=" +
          encodeURIComponent(authorization.searchParams.get("state")!),
        { headers: { Cookie: "__Host-examshield_oidc=" + oidcMatch![1] + "; __Host-examshield_device=" + deviceCookie } },
      ), env);
      const callbackCookies = callback.headers.get("set-cookie") || "";
      const sessionMatch = callbackCookies.match(/__Host-examshield_session=([^;,]+)/);
      return { callback, deviceCookie: deviceCookie!, sessionToken: sessionMatch?.[1] || null };
    };

    const firstDevice = await loginFromBrowser();
    expect(firstDevice.callback.status).toBe(302);
    expect(firstDevice.sessionToken).toBeTruthy();
    expect(db.sessions.size).toBe(1);

    const secondDevice = await loginFromBrowser();
    expect(secondDevice.callback.status).toBe(302);
    expect(secondDevice.sessionToken).toBeTruthy();
    expect(secondDevice.deviceCookie).not.toBe(firstDevice.deviceCookie);
    expect(db.sessions.size).toBe(2);

    const sameDeviceRelogin = await loginFromBrowser(firstDevice.deviceCookie);
    expect(sameDeviceRelogin.callback.status).toBe(302);
    expect(sameDeviceRelogin.sessionToken).toBeTruthy();
    expect(sameDeviceRelogin.sessionToken).not.toBe(firstDevice.sessionToken);
    expect(sameDeviceRelogin.deviceCookie).toBe(firstDevice.deviceCookie);
    expect(db.sessions.size).toBe(2);

    const thirdDevice = await loginFromBrowser();
    expect(thirdDevice.callback.status).toBe(302);
    expect(thirdDevice.callback.headers.get("location")).toContain("/login?error=device_limit_reached");
    expect(thirdDevice.sessionToken).toBeNull();
    expect(db.sessions.size).toBe(2);

    const allowedSession = await app.fetch(new Request("https://control.example/api/auth/me", {
      headers: { Cookie: "__Host-examshield_session=" + sameDeviceRelogin.sessionToken },
    }), env);
    expect(allowedSession.status).toBe(200);
    const secondAllowedSession = await app.fetch(new Request("https://control.example/api/auth/me", {
      headers: { Cookie: "__Host-examshield_session=" + secondDevice.sessionToken },
    }), env);
    expect(secondAllowedSession.status).toBe(200);

    const replacedSession = await app.fetch(new Request("https://control.example/api/auth/me", {
      headers: { Cookie: "__Host-examshield_session=" + firstDevice.sessionToken },
    }), env);
    expect(replacedSession.status).toBe(401);
  });

  it("rejects logout requests from an untrusted origin", async () => {
    const env = makeEnv();
    const response = await app.fetch(
      new Request("https://control.example/api/auth/logout", {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
      }),
      env,
    );
    expect(response.status).toBe(403);
  });



  it("requires an authenticated session before listing or creating workspaces", async () => {
    const env = makeEnv();
    const list = await app.fetch(new Request("https://control.example/api/tenants"), env);
    expect(list.status).toBe(401);
    const create = await app.fetch(new Request("https://control.example/api/tenants", {
      method: "POST",
      headers: { Origin: "https://app.examshield.example", "content-type": "application/json" },
      body: JSON.stringify({ type: "personal" }),
    }), env);
    expect(create.status).toBe(401);
  });


  it("creates an institution workspace with administrator membership and deployment metadata atomically", async () => {
    const env = makeEnv();
    const db = env.DB as ReturnType<typeof makeDatabase>;
    const sessionToken = "workspace-create-session";
    db.sessions.set(await digest(sessionToken), { user_id: "admin-user", expires_at: Math.floor(Date.now() / 1000) + 3600 });
    const response = await app.fetch(new Request("https://control.example/api/tenants", {
      method: "POST",
      headers: {
        Origin: "https://app.examshield.example",
        Cookie: "__Host-examshield_session=" + sessionToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ type: "institution", name: "Northstar School" }),
    }), env);
    expect(response.status).toBe(201);
    const payload = await response.json() as { workspace: { id: string; role: string; status: string; provisioningStep: string } };
    expect(payload.workspace).toMatchObject({
      role: "institution_admin",
      status: "provisioning",
      provisioningStep: "pending_authorization",
    });
    expect(db.tenants.get(payload.workspace.id)).toEqual({
      type: "institution",
      name: "Northstar School",
      owner: "admin-user",
      status: "active",
    });
    expect(db.memberships.get(payload.workspace.id + ":admin-user")).toBe("institution_admin");
    expect(db.writes).toEqual(["tenant", "membership", "deployment", "audit"]);
  });

  it("rejects unsupported workspace types before any database mutation", async () => {
    const env = makeEnv();
    const db = env.DB as ReturnType<typeof makeDatabase>;
    const sessionToken = "workspace-test-session";
    db.sessions.set(await digest(sessionToken), { user_id: "user-1", expires_at: Math.floor(Date.now() / 1000) + 3600 });
    const response = await app.fetch(new Request("https://control.example/api/tenants", {
      method: "POST",
      headers: {
        Origin: "https://app.examshield.example",
        Cookie: "__Host-examshield_session=" + sessionToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ type: "school", name: "Invalid workspace" }),
    }), env);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Workspace type must be personal or institution." });
  });


  it("requires an authenticated institution administrator to manage invitations", async () => {
    const env = makeEnv();
    const create = await app.fetch(new Request("https://control.example/api/tenants/12345678-1234-1234-1234-123456789abc/invitations", {
      method: "POST",
      headers: { Origin: "https://app.examshield.example", "content-type": "application/json" },
      body: JSON.stringify({}),
    }), env);
    expect(create.status).toBe(401);
    const list = await app.fetch(new Request("https://control.example/api/tenants/12345678-1234-1234-1234-123456789abc/invitations"), env);
    expect(list.status).toBe(401);
  });

  it("rejects malformed invitation codes before attempting redemption", async () => {
    const env = makeEnv();
    const db = env.DB as ReturnType<typeof makeDatabase>;
    const sessionToken = "invite-redemption-session";
    db.sessions.set(await digest(sessionToken), { user_id: "teacher-user", expires_at: Math.floor(Date.now() / 1000) + 3600 });
    const response = await app.fetch(new Request("https://control.example/api/invitations/redeem", {
      method: "POST",
      headers: {
        Origin: "https://app.examshield.example",
        Cookie: "__Host-examshield_session=" + sessionToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ code: "not-a-real-code" }),
    }), env);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Invalid or expired invitation code." });
  });

  it("starts Cloudflare OAuth only for an authenticated workspace owner and encrypts the PKCE verifier", async () => {
    const key = base64Url(new Uint8Array(32).fill(7));
    const env = makeEnv({
      CLOUDFLARE_OAUTH_CLIENT_ID: "cf-client-id",
      CLOUDFLARE_OAUTH_CLIENT_SECRET: "cf-client-secret",
      CLOUDFLARE_OAUTH_REDIRECT_URI: "https://api.examshield.example/api/cloudflare/oauth/callback",
      CLOUDFLARE_OAUTH_SCOPES: "account.read workers-platform.write",
      CLOUDFLARE_TOKEN_ENCRYPTION_KEY: key,
    });
    const db = env.DB as ReturnType<typeof makeDatabase>;
    const sessionToken = "test-session-token";
    db.sessions.set(await digest(sessionToken), { user_id: "user-1", expires_at: Math.floor(Date.now() / 1000) + 3600 });
    db.memberships.set("12345678-1234-1234-1234-123456789abc:user-1", "owner");

    const response = await app.fetch(
      new Request("https://control.example/api/cloudflare/oauth/start", {
        method: "POST",
        headers: {
          Origin: "https://app.examshield.example",
          Cookie: "__Host-examshield_session=" + sessionToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ tenantId: "12345678-1234-1234-1234-123456789abc" }),
      }),
      env,
    );
    expect(response.status).toBe(200);
    const payload = await response.json() as { authorizationUrl: string };
    const authorization = new URL(payload.authorizationUrl);
    expect(authorization.origin).toBe("https://dash.cloudflare.com");
    expect(authorization.pathname).toBe("/oauth2/auth");
    expect(authorization.searchParams.get("client_id")).toBe("cf-client-id");
    expect(authorization.searchParams.get("redirect_uri")).toBe("https://api.examshield.example/api/cloudflare/oauth/callback");
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(db.cloudflareStates.size).toBe(1);
    const stored = [...db.cloudflareStates.values()][0];
    expect(stored.verifier_ciphertext).not.toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(stored.user_id).toBe("user-1");
    expect(stored.tenant_id).toBe("12345678-1234-1234-1234-123456789abc");
  });

  it("does not start Cloudflare OAuth without a valid encryption key and client configuration", async () => {
    const env = makeEnv();
    const response = await app.fetch(
      new Request("https://control.example/api/cloudflare/oauth/start", {
        method: "POST",
        headers: { Origin: "https://app.examshield.example", "content-type": "application/json" },
        body: JSON.stringify({ tenantId: "12345678-1234-1234-1234-123456789abc" }),
      }),
      env,
    );
    expect(response.status).toBe(503);
  });

  it("does not serve unimplemented routes as successful responses", async () => {
    const env = makeEnv();
    const response = await app.fetch(new Request("https://control.example/api/unknown"), env);
    expect(response.status).toBe(404);
  });
});
