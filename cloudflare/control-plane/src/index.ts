interface Env {
  DB: D1Database;
  APP_ORIGIN: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REDIRECT_URI: string;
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
const OIDC_STATE_TTL_SECONDS = 10 * 60;
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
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
  return btoa(binary).replace(/[+]/g, "-").replaceAll("/", "_").replace(/=+$/g, "");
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
  return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/g, "");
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

  return redirect(authorization.toString(), [setCookie(OIDC_STATE_COOKIE, `${browserBinding}.${codeVerifier}`, OIDC_STATE_TTL_SECONDS)]);
}

async function completeGoogleLogin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const bindingCookie = cookieValue(request, OIDC_STATE_COOKIE);
  const [browserBinding, codeVerifier] = bindingCookie?.split(".") || [];
  const clearState = clearCookie(OIDC_STATE_COOKIE);
  const failureUrl = new URL("/login?error=google_auth_failed", env.APP_ORIGIN).toString();

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI || !googleConfigIsValid(env)) {
    return redirect(failureUrl, [clearState]);
  }

  if (!state || !code || !browserBinding || !codeVerifier || state.length > 2048 || code.length > 4096) {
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
    await env.DB.prepare(
      "INSERT INTO app_sessions (session_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(sessionHash, user.user_id, timestamp, expiresAt, timestamp).run();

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

    return json({ error: "Not found." }, 404, corsHeaders(origin, env));
  },
};
