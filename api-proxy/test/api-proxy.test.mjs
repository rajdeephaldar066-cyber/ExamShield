import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { onRequest } from "../functions/api/[[path]].js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("forwards path, query, method, body, Origin and cookies to the fixed Worker", async () => {
  const incoming = new Request(
    "https://api.examshield.run.place/api/cloudflare/accounts/pending?tenant_id=tenant-123",
    {
      method: "POST",
      headers: {
        origin: "https://app.examshield.run.place",
        cookie: "__Host-examshield_session=session-value",
        "content-type": "application/json",
      },
      body: JSON.stringify({ selected: true }),
    },
  );

  let forwarded;
  globalThis.fetch = async (request) => {
    forwarded = request;
    return new Response(JSON.stringify({ forwarded: true }), {
      headers: { "content-type": "application/json" },
    });
  };

  const response = await onRequest({
    request: incoming,
    env: { CONTROL_PLANE_ORIGIN: "https://examshield-control.example.workers.dev" },
  });

  assert.equal(response.status, 200);
  assert.equal(
    forwarded.url,
    "https://examshield-control.example.workers.dev/api/cloudflare/accounts/pending?tenant_id=tenant-123",
  );
  assert.equal(forwarded.method, "POST");
  assert.equal(forwarded.redirect, "manual");
  assert.equal(forwarded.cache, "no-store");
  assert.equal(forwarded.headers.get("origin"), "https://app.examshield.run.place");
  assert.equal(forwarded.headers.get("cookie"), "__Host-examshield_session=session-value");
  assert.equal(await forwarded.text(), JSON.stringify({ selected: true }));
});

test("preserves OAuth redirects and every Set-Cookie header from the control plane", async () => {
  const incoming = new Request(
    "https://api.examshield.run.place/api/auth/google/callback?code=abc&state=xyz",
  );

  globalThis.fetch = async (request) => {
    assert.equal(request.redirect, "manual");
    return new Response(null, {
      status: 302,
      headers: [
        ["location", "https://app.examshield.run.place/teacher/dashboard"],
        ["set-cookie", "__Host-examshield_session=session; Path=/; Secure; HttpOnly; SameSite=Lax"],
        ["set-cookie", "__Host-examshield_device=device; Path=/; Secure; HttpOnly; SameSite=Lax"],
      ],
    });
  };

  const response = await onRequest({
    request: incoming,
    env: { CONTROL_PLANE_ORIGIN: "https://examshield-control.example.workers.dev" },
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "https://app.examshield.run.place/teacher/dashboard");
  assert.deepEqual(response.headers.getSetCookie(), [
    "__Host-examshield_session=session; Path=/; Secure; HttpOnly; SameSite=Lax",
    "__Host-examshield_device=device; Path=/; Secure; HttpOnly; SameSite=Lax",
  ]);
});

test("fails closed when the upstream origin is missing or not a workers.dev origin", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("unexpected");
  };

  const request = new Request("https://api.examshield.run.place/api/health");

  const missing = await onRequest({ request, env: {} });
  assert.equal(missing.status, 503);

  const arbitraryHost = await onRequest({
    request,
    env: { CONTROL_PLANE_ORIGIN: "https://attacker.example" },
  });
  assert.equal(arbitraryHost.status, 503);

  const pathInjection = await onRequest({
    request,
    env: { CONTROL_PLANE_ORIGIN: "https://worker.account.workers.dev/proxy" },
  });
  assert.equal(pathInjection.status, 503);
  assert.equal(calls, 0);
});

test("returns a controlled gateway error when the upstream fetch fails", async () => {
  globalThis.fetch = async () => {
    throw new Error("upstream unavailable");
  };

  const response = await onRequest({
    request: new Request("https://api.examshield.run.place/api/health"),
    env: { CONTROL_PLANE_ORIGIN: "https://examshield-control.example.workers.dev" },
  });

  assert.equal(response.status, 502);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await response.json(), {
    error: "The control-plane API could not be reached.",
  });
});
