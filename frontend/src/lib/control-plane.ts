const DEFAULT_API_ORIGIN =
  process.env.NODE_ENV === "production"
    ? "https://api.examshield.run.place"
    : "http://localhost:8787";

export const CONTROL_PLANE_API_ORIGIN = (
  process.env.NEXT_PUBLIC_API_ORIGIN || DEFAULT_API_ORIGIN
).replace(/\/+$/, "");

export function controlPlaneApiUrl(path: string): string {
  if (typeof path !== "string" || !path.startsWith("/api/")) {
    throw new Error("Control-plane paths must begin with /api/.");
  }

  const target = new URL(path, CONTROL_PLANE_API_ORIGIN);
  if (target.origin !== CONTROL_PLANE_API_ORIGIN) {
    throw new Error("Control-plane API path cannot change the configured origin.");
  }

  return target.toString();
}

/**
 * Authenticated browser requests must include the API-host-only session cookie.
 * Keep API calls on the dedicated API origin rather than the static frontend
 * hostname.
 */
export function controlPlaneFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(controlPlaneApiUrl(path), {
    ...init,
    credentials: "include",
    cache: init.cache ?? "no-store",
  });
}
