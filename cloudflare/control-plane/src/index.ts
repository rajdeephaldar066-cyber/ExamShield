interface Env {
  DB: D1Database;
  APP_ORIGIN: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REDIRECT_URI: string;
  CLOUDFLARE_OAUTH_CLIENT_ID: string;
  CLOUDFLARE_OAUTH_CLIENT_SECRET: string;
  CLOUDFLARE_OAUTH_REDIRECT_URI: string;
  CLOUDFLARE_OAUTH_SCOPES: string;
  CLOUDFLARE_TOKEN_ENCRYPTION_KEY: string;
  GATEWAY_ISSUER: string;
  GATEWAY_PRIVATE_KEY: string;
}

interface GoogleDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

interface GoogleJwk {
  kid: string;
  kty: string;
  alg?: string;
  use?: string;
  n: string;
  e: string;
}

interface GoogleClaims {
  iss: string;
  aud: string | string[];
  azp?: string;
  sub: string;
  exp: number;
  iat: number;
  nbf?: number;
  nonce: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
}

interface SessionUser {
  user_id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  expires_at: number;
}

const GOOGLE_DISCOVERY_URL = "https://accounts.google.com/.well-known/openid-configuration";
const OIDC_STATE_COOKIE = "__Host-examshield_oidc";
const SESSION_COOKIE = "__Host-examshield_session";
const DEVICE_COOKIE = "__Host-examshield_device";
const OIDC_STATE_TTL_SECONDS = 10 * 60;
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const DEVICE_COOKIE_TTL_SECONDS = 365 * 24 * 60 * 60;
const MAX_ACTIVE_DEVICES_PER_USER = 2;
const encoder = new TextEncoder();

function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...headers,
    },
  });
}

function corsHeaders(origin: string, env: Env): HeadersInit {
  if (!origin || origin !== env.APP_ORIGIN) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-allow-credentials": "true",
    "vary": "Origin",
  };
}

function withCors(response: Response, origin: string, env: Env): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(origin, env))) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function randomToken(bytes = 32): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = "";
  for (const value of data) binary += String.fromCharCode(value);
  return btoa(binary).split("+").join("-").split("/").join("_").split("=")[0];
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return base64Url(new Uint8Array(digest));
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i++) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

function cookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return null;
}

function setCookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function clearCookie(name: string): string {
  return setCookie(name, "", 0);
}

function safeReturnPath(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  try {
    const parsed = new URL(value, "https://examshield.invalid");
    return parsed.origin === "https://examshield.invalid" ? parsed.pathname + parsed.search + parsed.hash : "/";
  } catch {
    return "/";
  }
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

function base64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).split("+").join("-").split("/").join("_").split("=")[0];
}

function base64UrlToBytes(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer as ArrayBuffer;
}

function decodeJwtPart<T>(part: string): T {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(part))) as T;
}

async function googleDiscovery(): Promise<GoogleDiscovery> {
  const response = await fetch(GOOGLE_DISCOVERY_URL, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("Google discovery unavailable");
  const discovery = await response.json() as GoogleDiscovery;
  if (
    discovery.issuer !== "https://accounts.google.com" ||
    !discovery.authorization_endpoint.startsWith("https://accounts.google.com/") ||
    !discovery.token_endpoint.startsWith("https://oauth2.googleapis.com/") ||
    !discovery.jwks_uri.startsWith("https://www.googleapis.com/")
  ) {
    throw new Error("Unexpected Google OIDC discovery metadata");
  }
  return discovery;
}

async function verifyGoogleIdToken(idToken: string, env: Env, expectedNonceHash: string): Promise<GoogleClaims> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Malformed ID token");

  const header = decodeJwtPart<{ alg?: string; kid?: string }>(parts[0]);
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported ID token signing algorithm");

  const discovery = await googleDiscovery();
  const jwksResponse = await fetch(discovery.jwks_uri, { headers: { accept: "application/json" } });
  if (!jwksResponse.ok) throw new Error("Google signing keys unavailable");
  const jwks = await jwksResponse.json() as { keys: GoogleJwk[] };
  const jwk = jwks.keys.find((key) => key.kid === header.kid && key.kty === "RSA" && (!key.alg || key.alg === "RS256") && (!key.use || key.use === "sig"));
  if (!jwk) throw new Error("Unknown Google signing key");

  const publicKey = await crypto.subtle.importKey(
    "jwk",
    jwk as JsonWebKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signingInput = encoder.encode(`${parts[0]}.${parts[1]}`);
  const signature = base64UrlToBytes(parts[2]);
  const validSignature = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature, signingInput);
  if (!validSignature) throw new Error("Invalid Google ID token signature");

  const claims = decodeJwtPart<GoogleClaims>(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  const audienceMatches = Array.isArray(claims.aud)
    ? claims.aud.includes(env.GOOGLE_CLIENT_ID)
    : claims.aud === env.GOOGLE_CLIENT_ID;

  if (
    (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") ||
    !audienceMatches ||
    (claims.azp !== undefined && claims.azp !== env.GOOGLE_CLIENT_ID) ||
    (Array.isArray(claims.aud) && claims.aud.length > 1 && !claims.azp) ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= now ||
    !Number.isFinite(claims.iat) ||
    claims.iat > now + 60 ||
    claims.iat < now - 10 * 60 ||
    (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)) ||
    typeof claims.sub !== "string" ||
    claims.sub.length < 1 ||
    claims.sub.length > 255 ||
    typeof claims.email !== "string" ||
    claims.email.length > 320 ||
    claims.email_verified !== true ||
    typeof claims.nonce !== "string" ||
    !constantTimeEqual(await sha256(claims.nonce), expectedNonceHash)
  ) {
    throw new Error("Google ID token claims failed validation");
  }
  return claims;
}

function googleConfigIsValid(env: Env): boolean {
  try {
    const app = new URL(env.APP_ORIGIN);
    const callback = new URL(env.GOOGLE_REDIRECT_URI);
    const secureOrigin = app.protocol === "https:" || (app.protocol === "http:" && app.hostname === "localhost");
    return secureOrigin && app.origin === env.APP_ORIGIN && callback.origin === app.origin &&
      callback.pathname === "/api/auth/google/callback" && !callback.search && !callback.hash;
  } catch {
    return false;
  }
}

async function startGoogleLogin(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get("Origin");
  if (origin && origin !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI || !googleConfigIsValid(env)) {
    return json({ error: "Google sign-in is not configured correctly." }, 503);
  }

  const discovery = await googleDiscovery();
  const url = new URL(request.url);
  const state = randomToken();
  const nonce = randomToken();
  const browserBinding = randomToken();
  const codeVerifier = randomToken();
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const now = Math.floor(Date.now() / 1000);
  const returnPath = safeReturnPath(url.searchParams.get("return_to"));
  const existingDeviceId = cookieValue(request, DEVICE_COOKIE);
  const deviceId = existingDeviceId && /^[A-Za-z0-9_-]{43}$/.test(existingDeviceId)
    ? existingDeviceId
    : randomToken();
  const startCookies = [setCookie(OIDC_STATE_COOKIE, `${browserBinding}.${codeVerifier}`, OIDC_STATE_TTL_SECONDS)];
  if (!existingDeviceId || !/^[A-Za-z0-9_-]{43}$/.test(existingDeviceId)) {
    startCookies.push(setCookie(DEVICE_COOKIE, deviceId, DEVICE_COOKIE_TTL_SECONDS));
  }

  await env.DB.prepare(
    "INSERT INTO google_oauth_states (state_hash, browser_binding_hash, nonce_hash, return_path, expires_at, created_at, code_verifier_hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    await sha256(state),
    await sha256(browserBinding),
    await sha256(nonce),
    returnPath,
    now + OIDC_STATE_TTL_SECONDS,
    now,
    await sha256(codeVerifier),
  ).run();

  await env.DB.prepare("DELETE FROM google_oauth_states WHERE expires_at <= ?").bind(now).run();

  const authorization = new URL(discovery.authorization_endpoint);
  authorization.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    prompt: "select_account",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  }).toString();

  return redirect(authorization.toString(), startCookies);
}

async function completeGoogleLogin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const bindingCookie = cookieValue(request, OIDC_STATE_COOKIE);
  const [browserBinding, codeVerifier] = bindingCookie?.split(".") || [];
  const deviceId = cookieValue(request, DEVICE_COOKIE);
  const clearState = clearCookie(OIDC_STATE_COOKIE);
  const failureUrl = new URL("/login?error=google_auth_failed", env.APP_ORIGIN).toString();
  const deviceLimitUrl = new URL("/login?error=device_limit_reached", env.APP_ORIGIN).toString();

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI || !googleConfigIsValid(env)) {
    return redirect(failureUrl, [clearState]);
  }

  if (!state || !code || !browserBinding || !codeVerifier || !deviceId || !/^[A-Za-z0-9_-]{43}$/.test(deviceId) || state.length > 2048 || code.length > 4096) {
    return redirect(failureUrl, [clearState]);
  }

  const now = Math.floor(Date.now() / 1000);
  const stateHash = await sha256(state);
  const bindingHash = await sha256(browserBinding);
  const pending = await env.DB.prepare(
    "DELETE FROM google_oauth_states WHERE state_hash = ? AND browser_binding_hash = ? AND code_verifier_hash = ? AND expires_at > ? RETURNING nonce_hash, return_path",
  ).bind(stateHash, bindingHash, await sha256(codeVerifier), now).first<{ nonce_hash: string; return_path: string }>();

  if (!pending) return redirect(failureUrl, [clearState]);

  try {
    const discovery = await googleDiscovery();
    const tokenResponse = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: env.GOOGLE_REDIRECT_URI,
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
      }),
    });
    if (!tokenResponse.ok) throw new Error("Google token exchange failed");
    const tokenPayload = await tokenResponse.json() as { id_token?: string };
    if (!tokenPayload.id_token) throw new Error("Google did not return an ID token");

    const claims = await verifyGoogleIdToken(tokenPayload.id_token, env, pending.nonce_hash);
    const timestamp = Math.floor(Date.now() / 1000);
    const user = await env.DB.prepare(
      "INSERT INTO users (user_id, google_sub, email, display_name, avatar_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(google_sub) DO UPDATE SET email = excluded.email, display_name = excluded.display_name, avatar_url = excluded.avatar_url, updated_at = excluded.updated_at RETURNING user_id",
    ).bind(
      crypto.randomUUID(),
      claims.sub,
      claims.email,
      claims.name || claims.email,
      claims.picture || null,
      timestamp,
      timestamp,
    ).first<{ user_id: string }>();

    if (!user) throw new Error("User persistence failed");

    const sessionToken = randomToken();
    const sessionHash = await sha256(sessionToken);
    const expiresAt = timestamp + SESSION_TTL_SECONDS;
    const deviceHash = await sha256(deviceId);
    const session = await env.DB.prepare(
      "INSERT INTO app_sessions (session_hash, user_id, created_at, expires_at, last_seen_at, device_hash) SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM app_sessions WHERE user_id = ? AND expires_at > ? AND (device_hash IS NULL OR device_hash != ?)) < 2 ON CONFLICT(user_id, device_hash) DO UPDATE SET session_hash = excluded.session_hash, created_at = excluded.created_at, expires_at = excluded.expires_at, last_seen_at = excluded.last_seen_at RETURNING session_hash",
    ).bind(
      sessionHash, user.user_id, timestamp, expiresAt, timestamp, deviceHash,
      user.user_id, timestamp, deviceHash,
    ).first<{ session_hash: string }>();

    if (!session) return redirect(deviceLimitUrl, [clearState]);

    const destination = new URL(safeReturnPath(pending.return_path), env.APP_ORIGIN).toString();
    return redirect(destination, [
      clearState,
      setCookie(SESSION_COOKIE, sessionToken, SESSION_TTL_SECONDS),
    ]);
  } catch {
    return redirect(failureUrl, [clearState]);
  }
}

async function currentUser(request: Request, env: Env): Promise<Response> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return json({ authenticated: false }, 401);

  const now = Math.floor(Date.now() / 1000);
  const user = await env.DB.prepare(
    "SELECT u.user_id, u.email, u.display_name, u.avatar_url, s.expires_at FROM app_sessions s JOIN users u ON u.user_id = s.user_id WHERE s.session_hash = ? AND s.expires_at > ?",
  ).bind(await sha256(token), now).first<SessionUser>();

  if (!user) return json({ authenticated: false }, 401);
  return json({
    authenticated: true,
    user: {
      id: user.user_id,
      email: user.email,
      displayName: user.display_name,
      avatarUrl: user.avatar_url,
    },
    expiresAt: user.expires_at,
  });
}

async function logout(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get("Origin");
  if (origin !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);

  const token = cookieValue(request, SESSION_COOKIE);
  if (token) {
    await env.DB.prepare("DELETE FROM app_sessions WHERE session_hash = ?").bind(await sha256(token)).run();
  }
  return json({ success: true }, 200, { "set-cookie": clearCookie(SESSION_COOKIE) });
}



const CLOUDFLARE_AUTHORIZATION_ENDPOINT = "https://dash.cloudflare.com/oauth2/auth";
const CLOUDFLARE_TOKEN_ENDPOINT = "https://dash.cloudflare.com/oauth2/token";
const CLOUDFLARE_API_ORIGIN = "https://api.cloudflare.com/client/v4";
const CLOUDFLARE_OAUTH_STATE_TTL_SECONDS = 10 * 60;
const CLOUDFLARE_PENDING_TTL_SECONDS = 10 * 60;

interface CloudflareTokenResponse {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
}
interface CloudflareAccount { id: string; name: string; }

function cloudflareConfigIsValid(env: Env): boolean {
  try {
    const app = new URL(env.APP_ORIGIN);
    const callback = new URL(env.CLOUDFLARE_OAUTH_REDIRECT_URI);
    const scopes = env.CLOUDFLARE_OAUTH_SCOPES.split(" ").filter(Boolean);
    const secure = app.protocol === "https:" || (app.protocol === "http:" && app.hostname === "localhost");
    return Boolean(env.CLOUDFLARE_OAUTH_CLIENT_ID && env.CLOUDFLARE_OAUTH_CLIENT_SECRET &&
      env.CLOUDFLARE_TOKEN_ENCRYPTION_KEY && secure && app.origin === env.APP_ORIGIN &&
      callback.origin === app.origin && callback.pathname === "/api/cloudflare/oauth/callback" &&
      !callback.search && !callback.hash && scopes.length > 0 && scopes.length <= 30 && scopes.includes("account.read") &&
      scopes.every((scope) => /^[a-z][a-z0-9.-]{1,100}$/.test(scope)));
  } catch { return false; }
}

async function encryptionKey(env: Env): Promise<CryptoKey> {
  const raw = base64UrlToBytes(env.CLOUDFLARE_TOKEN_ENCRYPTION_KEY);
  if (raw.byteLength !== 32) throw new Error("Invalid token encryption key");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function encryptSecret(value: string, env: Env): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await encryptionKey(env), encoder.encode(value));
  return base64Url(iv) + "." + base64Url(new Uint8Array(ciphertext));
}
async function decryptSecret(value: string, env: Env): Promise<string> {
  const parts = value.split(".");
  if (parts.length !== 2) throw new Error("Malformed encrypted secret");
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(base64UrlToBytes(parts[0])) },
    await encryptionKey(env), base64UrlToBytes(parts[1]),
  );
  return new TextDecoder().decode(plaintext);
}
async function authenticatedUserId(request: Request, env: Env): Promise<string | null> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT user_id FROM app_sessions WHERE session_hash = ? AND expires_at > ?",
  ).bind(await sha256(token), Math.floor(Date.now() / 1000)).first<{ user_id: string }>();
  return row?.user_id || null;
}
async function tenantRole(tenantId: string, userId: string, env: Env): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ? AND status = 'active'",
  ).bind(tenantId, userId).first<{ role: string }>();
  return row?.role || null;
}





type GatewayRole = "owner" | "institution_admin" | "teacher";

function tenantRouteKind(method: string, path: string): "teacher" | "student" | null {
  if (method === "POST" && path === "/api/v1/exam/create") return "teacher";
  if (method === "GET" && path === "/api/v1/exams") return "teacher";
  if (method === "GET" && /^\/api\/v1\/exam\/[A-Za-z0-9_-]{1,128}\/results$/.test(path)) return "teacher";
  if (method === "POST" && /^\/api\/v1\/exam\/[A-Za-z0-9_-]{1,128}\/end$/.test(path)) return "teacher";
  if (method === "GET" && /^\/api\/v1\/exam\/[A-Za-z0-9_-]{1,128}$/.test(path)) return "student";
  if (method === "POST" && /^\/api\/v1\/exam\/[A-Za-z0-9_-]{1,128}\/start$/.test(path)) return "student";
  if (method === "POST" && /^\/api\/v1\/exam\/[A-Za-z0-9_-]{1,128}\/attempt\/[A-Za-z0-9_-]{16,128}\/(heartbeat|submit)$/.test(path)) return "student";
  return null;
}

async function signTenantAssertion(
  tenantId: string,
  userId: string,
  role: GatewayRole,
  env: Env,
): Promise<string> {
  if (!env.GATEWAY_ISSUER || !env.GATEWAY_PRIVATE_KEY) throw new Error("Gateway signing is not configured");
  const pkcs8 = base64UrlToBytes(env.GATEWAY_PRIVATE_KEY);
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8,
    { name: "Ed25519" } as AlgorithmIdentifier,
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(encoder.encode(JSON.stringify({ alg: "EdDSA", typ: "JWT" })));
  const claims = base64Url(encoder.encode(JSON.stringify({
    iss: env.GATEWAY_ISSUER,
    aud: "examshield-tenant:" + tenantId,
    sub: userId,
    tenant_id: tenantId,
    role,
    iat: now,
    exp: now + 60,
    jti: randomToken(24),
  })));
  const signingInput = header + "." + claims;
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" } as AlgorithmIdentifier,
    privateKey,
    encoder.encode(signingInput),
  );
  return signingInput + "." + base64Url(new Uint8Array(signature));
}

async function proxyTenantRequest(
  request: Request,
  tenantId: string,
  tenantPath: string,
  env: Env,
): Promise<Response> {
  if (request.headers.get("Origin") !== env.APP_ORIGIN) {
    return json({ error: "Origin not allowed." }, 403);
  }
  if (new URL(request.url).search || request.headers.has("Cookie") === false) {
    // Cookies are required here: public student requests are still made from
    // the ExamShield application browser, but the tenant never receives them.
    if (new URL(request.url).search) return json({ error: "Query parameters are not supported on this route." }, 400);
  }

  const method = request.method.toUpperCase();
  const routeKind = tenantRouteKind(method, tenantPath);
  if (!routeKind) return json({ error: "Tenant API route not allowed." }, 404);

  const tenantRow = await env.DB.prepare(
    "SELECT t.status AS tenant_status, m.role AS member_role, d.worker_url, d.provisioning_step FROM tenants t LEFT JOIN tenant_memberships m ON m.tenant_id = t.tenant_id AND m.user_id = ? AND m.status = 'active' LEFT JOIN tenant_deployments d ON d.tenant_id = t.tenant_id WHERE t.tenant_id = ?",
  ).bind(routeKind === "teacher" ? await authenticatedUserId(request, env) || "" : "", tenantId).first<{
    tenant_status: string;
    member_role: string | null;
    worker_url: string | null;
    provisioning_step: string | null;
  }>();
  if (!tenantRow || tenantRow.tenant_status !== "active" ||
      tenantRow.provisioning_step !== "healthy" || !tenantRow.worker_url) {
    return json({ error: "This workspace is not ready to accept requests." }, 503);
  }

  let assertion: string | null = null;
  if (routeKind === "teacher") {
    const userId = await authenticatedUserId(request, env);
    if (!userId) return json({ error: "Authentication required." }, 401);
    if (!tenantRow.member_role || !["owner", "institution_admin", "teacher"].includes(tenantRow.member_role)) {
      return json({ error: "Active workspace membership required." }, 403);
    }
    assertion = await signTenantAssertion(tenantId, userId, tenantRow.member_role as GatewayRole, env);
  }

  let workerUrl: URL;
  try {
    workerUrl = new URL(tenantRow.worker_url);
    if (
      workerUrl.protocol !== "https:" ||
      !workerUrl.hostname.endsWith(".workers.dev") ||
      workerUrl.username || workerUrl.password ||
      workerUrl.search || workerUrl.hash || workerUrl.pathname !== "/"
    ) throw new Error("Unsafe tenant Worker URL");
  } catch {
    return json({ error: "Tenant Worker URL is invalid." }, 503);
  }

  const headers = new Headers({ accept: "application/json" });
  if (assertion) headers.set("authorization", "Bearer " + assertion);
  let body: ArrayBuffer | undefined;
  if (method === "POST") {
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().startsWith("application/json")) {
      return json({ error: "JSON request body required." }, 415);
    }
    const length = Number(request.headers.get("content-length") || "0");
    if (length > 5 * 1024 * 1024) return json({ error: "Request body is too large." }, 413);
    body = await request.arrayBuffer();
    if (body.byteLength > 5 * 1024 * 1024) return json({ error: "Request body is too large." }, 413);
    headers.set("content-type", "application/json");
  }

  const target = new URL(tenantPath, workerUrl);
  try {
    const upstream = await fetch(new Request(target, {
      method,
      headers,
      body,
      redirect: "manual",
    }));
    if (upstream.status >= 300 && upstream.status < 400) {
      return json({ error: "Tenant Worker returned an unexpected redirect." }, 502);
    }
    const responseHeaders = new Headers({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);
    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return json({ error: "Tenant Worker is temporarily unavailable." }, 502);
  }
}

async function ensureInstitutionAdmin(tenantId: string, userId: string, env: Env): Promise<boolean> {
  const role = await tenantRole(tenantId, userId, env);
  if (role !== "owner" && role !== "institution_admin") return false;
  const tenant = await env.DB.prepare(
    "SELECT tenant_type FROM tenants WHERE tenant_id = ?",
  ).bind(tenantId).first<{ tenant_type: string }>();
  return tenant?.tenant_type === "institution";
}

async function createInvitation(request: Request, tenantId: string, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  if (!await ensureInstitutionAdmin(tenantId, userId, env)) return json({ error: "Institution administrator access required." }, 403);
  let body: { expiresInDays?: number; intendedEmail?: string };
  try { body = await request.json() as { expiresInDays?: number; intendedEmail?: string }; }
  catch { return json({ error: "Invalid request body." }, 400); }
  const days = body.expiresInDays ?? 7;
  if (!Number.isInteger(days) || days < 1 || days > 30) return json({ error: "Invitation expiry must be between 1 and 30 days." }, 400);
  if (body.intendedEmail !== undefined && typeof body.intendedEmail !== "string") return json({ error: "Invalid invitation email address." }, 400);
  const email = body.intendedEmail?.trim().toLowerCase() || null;
  if (email && (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return json({ error: "Invalid invitation email address." }, 400);
  }
  const code = randomToken(24);
  const now = Math.floor(Date.now() / 1000);
  const invitationId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO invitations (invitation_id, tenant_id, code_hash, intended_role, created_by_user_id, intended_email, expires_at, created_at) VALUES (?, ?, ?, 'teacher', ?, ?, ?, ?)",
  ).bind(invitationId, tenantId, await sha256(code), userId, email, now + days * 86400, now).run();
  await env.DB.prepare(
    "INSERT INTO audit_events (event_id, tenant_id, actor_user_id, event_type, safe_metadata_json, created_at) VALUES (?, ?, ?, 'invitation.created', ?, ?)",
  ).bind(crypto.randomUUID(), tenantId, userId, JSON.stringify({ invitation_id: invitationId, intended_role: "teacher" }), now).run();
  return json({ invitation: { id: invitationId, code, role: "teacher", intendedEmail: email, expiresAt: now + days * 86400 } }, 201);
}

async function listInvitations(request: Request, tenantId: string, env: Env): Promise<Response> {
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  if (!await ensureInstitutionAdmin(tenantId, userId, env)) return json({ error: "Institution administrator access required." }, 403);
  const result = await env.DB.prepare(
    "SELECT invitation_id, intended_role, intended_email, expires_at, redeemed_at, revoked_at, created_at FROM invitations WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200",
  ).bind(tenantId).all<{
    invitation_id: string; intended_role: string; intended_email: string | null;
    expires_at: number; redeemed_at: number | null; revoked_at: number | null; created_at: number;
  }>();
  const now = Math.floor(Date.now() / 1000);
  return json({
    invitations: (result.results || []).map((item) => ({
      id: item.invitation_id,
      role: item.intended_role,
      intendedEmail: item.intended_email,
      expiresAt: item.expires_at,
      createdAt: item.created_at,
      status: item.revoked_at ? "revoked" : item.redeemed_at ? "redeemed" : item.expires_at <= now ? "expired" : "pending",
    })),
  });
}

async function revokeInvitation(request: Request, tenantId: string, invitationId: string, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  if (!await ensureInstitutionAdmin(tenantId, userId, env)) return json({ error: "Institution administrator access required." }, 403);
  const now = Math.floor(Date.now() / 1000);
  const result = await env.DB.prepare(
    "UPDATE invitations SET revoked_at = ? WHERE invitation_id = ? AND tenant_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL RETURNING invitation_id",
  ).bind(now, invitationId, tenantId).first<{ invitation_id: string }>();
  if (!result) return json({ error: "Invitation not found or no longer revocable." }, 404);
  await env.DB.prepare(
    "INSERT INTO audit_events (event_id, tenant_id, actor_user_id, event_type, safe_metadata_json, created_at) VALUES (?, ?, ?, 'invitation.revoked', ?, ?)",
  ).bind(crypto.randomUUID(), tenantId, userId, JSON.stringify({ invitation_id: invitationId }), now).run();
  return json({ revoked: true });
}

async function redeemInvitation(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  let body: { code?: string };
  try { body = await request.json() as { code?: string }; }
  catch { return json({ error: "Invalid request body." }, 400); }
  if (body.code !== undefined && typeof body.code !== "string") return json({ error: "Invalid or expired invitation code." }, 400);
  const code = (body.code || "").trim();
  if (!/^[A-Za-z0-9_-]{32}$/.test(code)) return json({ error: "Invalid or expired invitation code." }, 400);
  const now = Math.floor(Date.now() / 1000);
  const codeHash = await sha256(code);
  const statements = await env.DB.batch([
    env.DB.prepare(
      "UPDATE invitations SET redeemed_by_user_id = ?, redeemed_at = ? WHERE code_hash = ? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ? AND intended_role = 'teacher' AND EXISTS (SELECT 1 FROM tenants t WHERE t.tenant_id = invitations.tenant_id AND t.tenant_type = 'institution') AND (intended_email IS NULL OR lower(intended_email) = (SELECT lower(email) FROM users WHERE user_id = ?)) RETURNING tenant_id, intended_role",
    ).bind(userId, now, codeHash, now, userId),
    env.DB.prepare(
      "INSERT INTO tenant_memberships (tenant_id, user_id, role, status, joined_at, updated_at) SELECT tenant_id, ?, intended_role, 'active', ?, ? FROM invitations WHERE code_hash = ? AND intended_role = 'teacher' AND redeemed_by_user_id = ? AND redeemed_at = ? RETURNING tenant_id, role",
    ).bind(userId, now, now, codeHash, userId, now),
  ]);
  const membership = statements[1]?.results?.[0] as { tenant_id: string; role: string } | undefined;
  if (!membership) return json({ error: "Invalid, expired, revoked, or already-used invitation code." }, 409);
  await env.DB.prepare(
    "INSERT INTO audit_events (event_id, tenant_id, actor_user_id, event_type, safe_metadata_json, created_at) VALUES (?, ?, ?, 'invitation.redeemed', ?, ?)",
  ).bind(crypto.randomUUID(), membership.tenant_id, userId, JSON.stringify({ role: membership.role }), now).run();
  return json({ joined: true, workspaceId: membership.tenant_id, role: membership.role }, 201);
}

async function listTenantWorkspaces(request: Request, env: Env): Promise<Response> {
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  const result = await env.DB.prepare(
    "SELECT t.tenant_id, t.tenant_type, t.display_name, t.status, m.role, c.cloudflare_account_id, c.connection_status, d.provisioning_step FROM tenant_memberships m JOIN tenants t ON t.tenant_id = m.tenant_id LEFT JOIN cloudflare_connections c ON c.tenant_id = t.tenant_id LEFT JOIN tenant_deployments d ON d.tenant_id = t.tenant_id WHERE m.user_id = ? AND m.status = 'active' ORDER BY t.created_at ASC",
  ).bind(userId).all<{
    tenant_id: string; tenant_type: string; display_name: string; status: string; role: string;
    cloudflare_account_id: string | null; connection_status: string | null; provisioning_step: string | null;
  }>();
  return json({ workspaces: result.results || [] });
}

async function createTenantWorkspace(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  let body: { type?: string; name?: string };
  try { body = await request.json() as { type?: string; name?: string }; }
  catch { return json({ error: "Invalid request body." }, 400); }
  if (body.type !== "personal" && body.type !== "institution") {
    return json({ error: "Workspace type must be personal or institution." }, 400);
  }
  if (body.name !== undefined && typeof body.name !== "string") return json({ error: "Workspace name must be text." }, 400);
  const name = (body.name || (body.type === "personal" ? "Personal workspace" : "")).trim();
  if (name.length < 1 || name.length > 160) return json({ error: "Workspace name must be between 1 and 160 characters." }, 400);
  if (body.type === "personal") {
    const existing = await env.DB.prepare(
      "SELECT tenant_id FROM tenants WHERE owner_user_id = ? AND tenant_type = 'personal' AND status != 'disconnected' LIMIT 1",
    ).bind(userId).first<{ tenant_id: string }>();
    if (existing) return json({ error: "A personal workspace already exists for this account." }, 409);
  }

  const tenantId = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const suffix = tenantId.replaceAll("-", "").slice(0, 16);
  const workerName = "examshield-" + suffix;
  const databaseName = "examshield-data-" + suffix;
  const role = body.type === "personal" ? "owner" : "institution_admin";
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO tenants (tenant_id, tenant_type, display_name, owner_user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'provisioning', ?, ?)",
    ).bind(tenantId, body.type, name, userId, now, now),
    env.DB.prepare(
      "INSERT INTO tenant_memberships (tenant_id, user_id, role, status, joined_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)",
    ).bind(tenantId, userId, role, now, now),
    env.DB.prepare(
      "INSERT INTO tenant_deployments (tenant_id, worker_name, d1_database_name, provisioning_step, updated_at) VALUES (?, ?, ?, 'pending_authorization', ?)",
    ).bind(tenantId, workerName, databaseName, now),
    env.DB.prepare(
      "INSERT INTO audit_events (event_id, tenant_id, actor_user_id, event_type, safe_metadata_json, created_at) VALUES (?, ?, ?, 'tenant.created', ?, ?)",
    ).bind(crypto.randomUUID(), tenantId, userId, JSON.stringify({ tenant_type: body.type }), now),
  ]);
  return json({
    workspace: {
      id: tenantId,
      type: body.type,
      name,
      role,
      status: "provisioning",
      cloudflareConnected: false,
      provisioningStep: "pending_authorization",
    },
  }, 201);
}

async function startCloudflareOAuth(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);
  if (!cloudflareConfigIsValid(env)) return json({ error: "Cloudflare account connection is not configured." }, 503);
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  let body: { tenantId?: string };
  try { body = await request.json() as { tenantId?: string }; }
  catch { return json({ error: "Invalid request body." }, 400); }
  const tenantId = body.tenantId || "";
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) return json({ error: "Invalid workspace." }, 400);
  const role = await tenantRole(tenantId, userId, env);
  if (role !== "owner" && role !== "institution_admin") return json({ error: "Workspace administrator access required." }, 403);

  const state = randomToken();
  const verifier = randomToken(48);
  const challenge = await sha256Base64Url(verifier);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO oauth_states (state_hash, user_id, tenant_id, code_verifier_ciphertext, return_path, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(await sha256(state), userId, tenantId, await encryptSecret(verifier, env), "/settings/cloudflare",
    now + CLOUDFLARE_OAUTH_STATE_TTL_SECONDS, now).run();
  await env.DB.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").bind(now).run();

  const authorization = new URL(CLOUDFLARE_AUTHORIZATION_ENDPOINT);
  authorization.search = new URLSearchParams({
    client_id: env.CLOUDFLARE_OAUTH_CLIENT_ID,
    redirect_uri: env.CLOUDFLARE_OAUTH_REDIRECT_URI,
    response_type: "code",
    scope: env.CLOUDFLARE_OAUTH_SCOPES.trim().split(" ").join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return redirect(authorization.toString());
}

async function listCloudflareAccounts(accessToken: string): Promise<CloudflareAccount[]> {
  const accounts: CloudflareAccount[] = [];
  for (let page = 1; page <= 10; page++) {
    const response = await fetch(CLOUDFLARE_API_ORIGIN + "/accounts?page=" + page + "&per_page=100", {
      headers: { authorization: "Bearer " + accessToken, accept: "application/json" },
    });
    if (!response.ok) throw new Error("Cloudflare account lookup failed");
    const payload = await response.json() as { success?: boolean; result?: CloudflareAccount[]; result_info?: { total_pages?: number } };
    if (payload.success !== true || !Array.isArray(payload.result)) throw new Error("Invalid Cloudflare account response");
    for (const account of payload.result) {
      if (typeof account.id === "string" && /^[0-9a-f]{32}$/i.test(account.id) && typeof account.name === "string") {
        accounts.push({ id: account.id, name: account.name });
      }
    }
    if (!payload.result_info?.total_pages || page >= payload.result_info.total_pages) return accounts;
  }
  throw new Error("Cloudflare account list exceeds supported pagination limit");
}

async function completeCloudflareOAuth(request: Request, env: Env): Promise<Response> {
  const failure = new URL("/settings/cloudflare?error=authorization_failed", env.APP_ORIGIN).toString();
  if (!cloudflareConfigIsValid(env)) return redirect(failure);
  const userId = await authenticatedUserId(request, env);
  if (!userId) return redirect(new URL("/login?error=session_expired", env.APP_ORIGIN).toString());
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  if (!state || !code || state.length > 2048 || code.length > 4096) return redirect(failure);

  const now = Math.floor(Date.now() / 1000);
  const pending = await env.DB.prepare(
    "DELETE FROM oauth_states WHERE state_hash = ? AND user_id = ? AND expires_at > ? RETURNING tenant_id, code_verifier_ciphertext",
  ).bind(await sha256(state), userId, now).first<{ tenant_id: string; code_verifier_ciphertext: string }>();
  if (!pending) return redirect(failure);
  const role = await tenantRole(pending.tenant_id, userId, env);
  if (role !== "owner" && role !== "institution_admin") return redirect(failure);

  try {
    const verifier = await decryptSecret(pending.code_verifier_ciphertext, env);
    const tokenResponse = await fetch(CLOUDFLARE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code", code,
        client_id: env.CLOUDFLARE_OAUTH_CLIENT_ID,
        client_secret: env.CLOUDFLARE_OAUTH_CLIENT_SECRET,
        redirect_uri: env.CLOUDFLARE_OAUTH_REDIRECT_URI,
        code_verifier: verifier,
      }),
    });
    if (!tokenResponse.ok) throw new Error("Cloudflare token exchange failed");
    const token = await tokenResponse.json() as CloudflareTokenResponse;
    if (!token.access_token || token.token_type?.toLowerCase() !== "bearer") throw new Error("Invalid Cloudflare token response");
    const accounts = await listCloudflareAccounts(token.access_token);
    if (accounts.length === 0) throw new Error("No accessible Cloudflare accounts");
    const timestamp = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO cloudflare_oauth_pending (pending_id, tenant_id, user_id, access_token_ciphertext, refresh_token_ciphertext, token_expires_at, granted_scopes_json, accessible_accounts_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id) DO UPDATE SET user_id = excluded.user_id, access_token_ciphertext = excluded.access_token_ciphertext, refresh_token_ciphertext = excluded.refresh_token_ciphertext, token_expires_at = excluded.token_expires_at, granted_scopes_json = excluded.granted_scopes_json, accessible_accounts_json = excluded.accessible_accounts_json, expires_at = excluded.expires_at, created_at = excluded.created_at",
    ).bind(crypto.randomUUID(), pending.tenant_id, userId,
      await encryptSecret(token.access_token, env),
      token.refresh_token ? await encryptSecret(token.refresh_token, env) : null,
      token.expires_in ? timestamp + token.expires_in : null,
      JSON.stringify((token.scope || env.CLOUDFLARE_OAUTH_SCOPES).split(" ").filter(Boolean)),
      JSON.stringify(accounts), timestamp + CLOUDFLARE_PENDING_TTL_SECONDS, timestamp).run();
    return redirect(new URL("/settings/cloudflare?workspace=" + encodeURIComponent(pending.tenant_id) + "&select_account=1", env.APP_ORIGIN).toString());
  } catch { return redirect(failure); }
}

async function pendingCloudflareAccounts(request: Request, env: Env): Promise<Response> {
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  const tenantId = new URL(request.url).searchParams.get("tenant_id") || "";
  const role = await tenantRole(tenantId, userId, env);
  if (role !== "owner" && role !== "institution_admin") return json({ error: "Workspace administrator access required." }, 403);
  const row = await env.DB.prepare(
    "SELECT accessible_accounts_json, expires_at FROM cloudflare_oauth_pending WHERE tenant_id = ? AND user_id = ? AND expires_at > ?",
  ).bind(tenantId, userId, Math.floor(Date.now() / 1000)).first<{ accessible_accounts_json: string; expires_at: number }>();
  if (!row) return json({ error: "No pending Cloudflare authorization. Connect the account again." }, 404);
  return json({ accounts: JSON.parse(row.accessible_accounts_json), expiresAt: row.expires_at });
}

async function selectCloudflareAccount(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);
  const userId = await authenticatedUserId(request, env);
  if (!userId) return json({ error: "Authentication required." }, 401);
  let body: { tenantId?: string; accountId?: string };
  try { body = await request.json() as { tenantId?: string; accountId?: string }; }
  catch { return json({ error: "Invalid request body." }, 400); }
  const tenantId = body.tenantId || "";
  const accountId = body.accountId || "";
  if (!/^[0-9a-f-]{36}$/i.test(tenantId) || !/^[0-9a-f]{32}$/i.test(accountId)) {
    return json({ error: "Invalid workspace or Cloudflare account." }, 400);
  }
  const role = await tenantRole(tenantId, userId, env);
  if (role !== "owner" && role !== "institution_admin") return json({ error: "Workspace administrator access required." }, 403);
  const now = Math.floor(Date.now() / 1000);
  const pending = await env.DB.prepare(
    "SELECT * FROM cloudflare_oauth_pending WHERE tenant_id = ? AND user_id = ? AND expires_at > ?",
  ).bind(tenantId, userId, now).first<{
    access_token_ciphertext: string; refresh_token_ciphertext: string | null;
    token_expires_at: number | null; granted_scopes_json: string; accessible_accounts_json: string;
  }>();
  if (!pending) return json({ error: "Cloudflare authorization expired. Connect the account again." }, 404);
  const accounts = JSON.parse(pending.accessible_accounts_json) as CloudflareAccount[];
  const account = accounts.find((item) => item.id === accountId);
  if (!account) return json({ error: "That account was not authorized in this session." }, 403);
  const duplicate = await env.DB.prepare(
    "SELECT tenant_id FROM cloudflare_connections WHERE cloudflare_account_id = ? AND tenant_id != ?",
  ).bind(accountId, tenantId).first<{ tenant_id: string }>();
  if (duplicate) return json({ error: "This Cloudflare account is already connected to another workspace." }, 409);

  await env.DB.prepare(
    "INSERT INTO cloudflare_connections (connection_id, tenant_id, cloudflare_account_id, oauth_access_token_ciphertext, oauth_refresh_token_ciphertext, token_expires_at, encryption_key_version, granted_scopes_json, connection_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'authorized', ?, ?) ON CONFLICT(tenant_id) DO UPDATE SET cloudflare_account_id = excluded.cloudflare_account_id, oauth_access_token_ciphertext = excluded.oauth_access_token_ciphertext, oauth_refresh_token_ciphertext = excluded.oauth_refresh_token_ciphertext, token_expires_at = excluded.token_expires_at, encryption_key_version = 1, granted_scopes_json = excluded.granted_scopes_json, connection_status = 'authorized', updated_at = excluded.updated_at",
  ).bind(crypto.randomUUID(), tenantId, accountId, pending.access_token_ciphertext,
    pending.refresh_token_ciphertext, pending.token_expires_at, pending.granted_scopes_json, now, now).run();
  await env.DB.prepare("DELETE FROM cloudflare_oauth_pending WHERE tenant_id = ?").bind(tenantId).run();
  await env.DB.prepare("UPDATE tenant_deployments SET provisioning_step = 'authorized', updated_at = ? WHERE tenant_id = ?").bind(now, tenantId).run();
  await env.DB.prepare(
    "INSERT INTO audit_events (event_id, tenant_id, actor_user_id, event_type, safe_metadata_json, created_at) VALUES (?, ?, ?, 'cloudflare.account_connected', ?, ?)",
  ).bind(crypto.randomUUID(), tenantId, userId, JSON.stringify({ cloudflare_account_id: accountId }), now).run();
  return json({ connected: true, account: { id: account.id, name: account.name } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      if (origin !== env.APP_ORIGIN) return json({ error: "Origin not allowed." }, 403);
      return new Response(null, { status: 204, headers: corsHeaders(origin, env) });
    }

    if (url.pathname === "/api/health" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
        return json(
          { status: "ok", service: "examshield-control-plane", database: "reachable" },
          200,
          corsHeaders(origin, env),
        );
      } catch {
        return json(
          { status: "degraded", service: "examshield-control-plane", database: "unavailable" },
          503,
          corsHeaders(origin, env),
        );
      }
    }

    if (url.pathname === "/api/auth/google/start" && request.method === "GET") {
      try {
        return withCors(await startGoogleLogin(request, env), origin, env);
      } catch {
        return json({ error: "Unable to start Google sign-in." }, 503);
      }
    }

    if (url.pathname === "/api/auth/google/callback" && request.method === "GET") {
      return withCors(await completeGoogleLogin(request, env), origin, env);
    }

    if (url.pathname === "/api/auth/me" && request.method === "GET") {
      return withCors(await currentUser(request, env), origin, env);
    }

    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      return withCors(await logout(request, env), origin, env);
    }

    const tenantProxyMatch = url.pathname.match(/^\/api\/tenants\/([0-9a-f-]{36})\/proxy(\/.*)$/i);
    if (tenantProxyMatch) {
      try {
        return withCors(await proxyTenantRequest(request, tenantProxyMatch[1], tenantProxyMatch[2], env), origin, env);
      } catch {
        return json({ error: "Unable to reach the selected workspace." }, 503, corsHeaders(origin, env));
      }
    }

    const tenantInvitationMatch = url.pathname.match(/^\/api\/tenants\/([0-9a-f-]{36})\/invitations$/i);
    if (tenantInvitationMatch && request.method === "POST") {
      try { return withCors(await createInvitation(request, tenantInvitationMatch[1], env), origin, env); }
      catch { return json({ error: "Unable to create invitation." }, 503); }
    }
    if (tenantInvitationMatch && request.method === "GET") {
      try { return withCors(await listInvitations(request, tenantInvitationMatch[1], env), origin, env); }
      catch { return json({ error: "Unable to list invitations." }, 503); }
    }
    const revokeMatch = url.pathname.match(/^\/api\/tenants\/([0-9a-f-]{36})\/invitations\/([0-9a-f-]{36})\/revoke$/i);
    if (revokeMatch && request.method === "POST") {
      try { return withCors(await revokeInvitation(request, revokeMatch[1], revokeMatch[2], env), origin, env); }
      catch { return json({ error: "Unable to revoke invitation." }, 503); }
    }
    if (url.pathname === "/api/invitations/redeem" && request.method === "POST") {
      try { return withCors(await redeemInvitation(request, env), origin, env); }
      catch { return json({ error: "Unable to redeem invitation." }, 503); }
    }

    if (url.pathname === "/api/tenants" && request.method === "GET") {
      try { return withCors(await listTenantWorkspaces(request, env), origin, env); }
      catch { return json({ error: "Unable to load workspaces." }, 503); }
    }
    if (url.pathname === "/api/tenants" && request.method === "POST") {
      try { return withCors(await createTenantWorkspace(request, env), origin, env); }
      catch { return json({ error: "Unable to create workspace." }, 503); }
    }

    if (url.pathname === "/api/cloudflare/oauth/start" && request.method === "POST") {
      try { return withCors(await startCloudflareOAuth(request, env), origin, env); }
      catch { return json({ error: "Unable to start Cloudflare authorization." }, 503); }
    }
    if (url.pathname === "/api/cloudflare/oauth/callback" && request.method === "GET") {
      return completeCloudflareOAuth(request, env);
    }
    if (url.pathname === "/api/cloudflare/accounts/pending" && request.method === "GET") {
      return withCors(await pendingCloudflareAccounts(request, env), origin, env);
    }
    if (url.pathname === "/api/cloudflare/accounts/select" && request.method === "POST") {
      try { return withCors(await selectCloudflareAccount(request, env), origin, env); }
      catch { return json({ error: "Unable to connect the selected Cloudflare account." }, 503); }
    }

    return json({ error: "Not found." }, 404, corsHeaders(origin, env));
  },
};
