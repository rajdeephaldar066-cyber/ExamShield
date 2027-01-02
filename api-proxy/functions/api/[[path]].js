/**
 * Cloudflare Pages Function: public API hostname -> central control plane.
 *
 * The upstream origin is a deployment variable, not a value supplied by the
 * browser. This makes the gateway a fixed-purpose proxy rather than an open
 * proxy.
 */
function errorResponse(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function getControlPlaneOrigin(value) {
  if (typeof value !== "string" || !value || value.trim() !== value) {
    throw new Error("Control-plane origin is missing.");
  }

  const parsed = new URL(value);
  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== value ||
    parsed.hostname === "workers.dev" ||
    !parsed.hostname.endsWith(".workers.dev") ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("Control-plane origin must be an HTTPS workers.dev origin.");
  }

  return parsed.origin;
}

export async function onRequest({ request, env }) {
  let controlPlaneOrigin;
  try {
    controlPlaneOrigin = getControlPlaneOrigin(env?.CONTROL_PLANE_ORIGIN);
  } catch {
    return errorResponse("The API gateway is not configured.", 503);
  }

  try {
    const incoming = new URL(request.url);
    const target = new URL(incoming.pathname + incoming.search, controlPlaneOrigin);

    // Clone the browser request so method, body, Origin, Cookie, content type,
    // and other headers pass through. Force manual redirect handling: Google
    // and Cloudflare OAuth callbacks must return their upstream 302 to the
    // browser rather than being followed by the gateway.
    const redirected = new Request(target, request);
    const upstreamRequest = new Request(redirected, {
      redirect: "manual",
      cache: "no-store",
    });

    // Return the upstream Response directly. This preserves status, Location,
    // Set-Cookie (including multiple cookies), CORS and cache headers.
    return await fetch(upstreamRequest);
  } catch {
    return errorResponse("The control-plane API could not be reached.", 502);
  }
}
