import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const configUrl = new URL("../vercel.json", import.meta.url);
const config = JSON.parse(await readFile(configUrl, "utf8"));

test("Vercel gateway proxies only API routes to the configured control plane", () => {
  assert.equal(config.routes.length, 1);
  const [route] = config.routes;
  assert.equal(route.src, "^/api/(.*)$");
  assert.equal(route.dest, "${CONTROL_PLANE_ORIGIN}/api/$1");
  assert.deepEqual(route.env, ["CONTROL_PLANE_ORIGIN"]);
  assert.equal(route.headers["cache-control"], "no-store");
});

test("the route does not hardcode a deployment URL or expose a credential", () => {
  const routeText = JSON.stringify(config.routes);
  assert.match(routeText, /CONTROL_PLANE_ORIGIN/);
  assert.doesNotMatch(routeText, /workers\.dev|api\.examshield\.run\.place|Bearer\s|secret/i);
});
