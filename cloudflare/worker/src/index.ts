import { createRemoteJWKSet, jwtVerify } from "jose";

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

interface Env {
  DB: D1Database;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  APP_ORIGIN: string;
  SESSION_TTL_SECONDS?: string;
}

interface TeacherRow {
  teacher_id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  created_at: number;
}

const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const GOOGLE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs")
);
const DEFAULT_SESSION_TTL = 60 * 60 * 24 * 14;
const OAUTH_STATE_TTL = 10 * 60;

function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomToken(bytes = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return base64Url(new Uint8Array(digest));
}

async function pkceChallenge(verifier: string): Promise<string> {
  return sha256(verifier);
}

function cookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || "";
  }
  return null;
}

function sessionCookie(value: string, maxAge: number): string {
  return [
    `examshield_session=${value}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ].join("; ");
}

function safeReturnPath(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

function sessionTtl(env: Env): number {
  const parsed = Number(env.SESSION_TTL_SECONDS);
  return Number.isFinite(parsed) && parsed >= 300 ? Math.min(parsed, 60 * 60 * 24 * 30) : DEFAULT_SESSION_TTL;
}

async function requireSameOrigin(request: Request, env: Env): Promise<boolean> {
  const origin = request.headers.get("Origin");
  if (!origin) return request.method === "GET" || request.method === "HEAD";
  return origin === env.APP_ORIGIN;
}

async function currentTeacher(request: Request, env: Env): Promise<TeacherRow | null> {
  const session = cookieValue(request, "examshield_session");
  if (!session) return null;
  const sessionHash = await sha256(session);
  const now = Math.floor(Date.now() / 1000);
  return env.DB.prepare(
    `SELECT t.teacher_id, t.email, t.display_name, t.avatar_url, t.created_at
     FROM teacher_sessions s
     JOIN teachers t ON t.teacher_id = s.teacher_id
     WHERE s.session_hash = ? AND s.expires_at > ?`
  ).bind(sessionHash, now).first<TeacherRow>();
}

async function beginGoogleLogin(request: Request, env: Env): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.APP_ORIGIN) {
    return json({ error: "Google sign-in has not been configured by the ExamShield operator yet." }, 503);
  }

  const url = new URL(request.url);
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48);
  const stateHash = await sha256(state);
  const now = Math.floor(Date.now() / 1000);
  const returnPath = safeReturnPath(url.searchParams.get("return_to"));

  await env.DB.prepare(
    "INSERT INTO oauth_states (state_hash, nonce, code_verifier, return_path, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(stateHash, nonce, verifier, returnPath, now + OAUTH_STATE_TTL, now).run();

  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  auth.searchParams.set("redirect_uri", `${env.APP_ORIGIN}/api/auth/google/callback`);
  auth.searchParams.set("response_type", "code");
  auth.searchParams.set("scope", "openid email profile");
  auth.searchParams.set("state", state);
  auth.searchParams.set("nonce", nonce);
  auth.searchParams.set("code_challenge", await pkceChallenge(verifier));
  auth.searchParams.set("code_challenge_method", "S256");
  auth.searchParams.set("prompt", "select_account");

  return Response.redirect(auth.toString(), 302);
}

async function finishGoogleLogin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return json({ error: "Google sign-in callback is incomplete." }, 400);

  const now = Math.floor(Date.now() / 1000);
  const stateHash = await sha256(state);
  const oauthState = await env.DB.prepare(
    "DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING nonce, code_verifier, return_path"
  ).bind(stateHash, now).first<{ nonce: string; code_verifier: string; return_path: string }>();
  if (!oauthState) return json({ error: "Sign-in state is invalid, expired, or already used. Please try again." }, 400);

  const tokenBody = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: `${env.APP_ORIGIN}/api/auth/google/callback`,
    grant_type: "authorization_code",
    code_verifier: oauthState.code_verifier,
  });
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: tokenBody,
  });
  if (!tokenResponse.ok) return json({ error: "Google could not complete sign-in. Please retry." }, 502);

  const tokenSet = await tokenResponse.json() as { id_token?: string };
  if (!tokenSet.id_token) return json({ error: "Google did not return an identity token." }, 502);

  let claims;
  try {
    const verified = await jwtVerify(tokenSet.id_token, GOOGLE_JWKS, {
      audience: env.GOOGLE_CLIENT_ID,
      issuer: GOOGLE_ISSUERS,
    });
    claims = verified.payload;
  } catch {
    return json({ error: "Google identity verification failed." }, 401);
  }

  if (
    typeof claims.sub !== "string" ||
    typeof claims.email !== "string" ||
    claims.email_verified !== true ||
    claims.nonce !== oauthState.nonce
  ) {
    return json({ error: "Google account identity could not be verified." }, 401);
  }

  const teacherId = `tch_${randomToken(18)}`;
  const email = claims.email.toLowerCase();
  const displayName = typeof claims.name === "string" ? claims.name.slice(0, 120) : email;
  const avatarUrl = typeof claims.picture === "string" ? claims.picture.slice(0, 2048) : null;
  const teacher = await env.DB.prepare(
    `INSERT INTO teachers (teacher_id, google_sub, email, display_name, avatar_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(google_sub) DO UPDATE SET
       email = excluded.email,
       display_name = excluded.display_name,
       avatar_url = excluded.avatar_url,
       updated_at = excluded.updated_at
     RETURNING teacher_id, email, display_name, avatar_url, created_at`
  ).bind(teacherId, claims.sub, email, displayName, avatarUrl, now, now).first<TeacherRow>();

  if (!teacher) return json({ error: "Could not create the ExamShield teacher profile." }, 500);

  const session = randomToken(32);
  const sessionHash = await sha256(session);
  const expiresAt = now + sessionTtl(env);
  await env.DB.prepare(
    "INSERT INTO teacher_sessions (session_hash, teacher_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(sessionHash, teacher.teacher_id, now, expiresAt, now).run();

  const destination = new URL(safeReturnPath(oauthState.return_path), env.APP_ORIGIN);
  destination.searchParams.set("welcome", "1");
  return new Response(null, {
    status: 302,
    headers: {
      location: destination.toString(),
      "set-cookie": sessionCookie(session, sessionTtl(env)),
      "cache-control": "no-store",
    },
  });
}

async function logout(request: Request, env: Env): Promise<Response> {
  const session = cookieValue(request, "examshield_session");
  if (session) {
    await env.DB.prepare("DELETE FROM teacher_sessions WHERE session_hash = ?")
      .bind(await sha256(session)).run();
  }
  return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ status: "ok", service: "examshield-cloudflare-api" });
    }
    if (url.pathname === "/api/auth/google/start" && request.method === "GET") {
      return beginGoogleLogin(request, env);
    }
    if (url.pathname === "/api/auth/google/callback" && request.method === "GET") {
      return finishGoogleLogin(request, env);
    }
    if (url.pathname === "/api/auth/me" && request.method === "GET") {
      const teacher = await currentTeacher(request, env);
      return teacher ? json({ authenticated: true, teacher }) : json({ authenticated: false }, 401);
    }
    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      if (!(await requireSameOrigin(request, env))) return json({ error: "Invalid request origin." }, 403);
      return logout(request, env);
    }
    return json({ error: "Not found." }, 404);
  },
};
