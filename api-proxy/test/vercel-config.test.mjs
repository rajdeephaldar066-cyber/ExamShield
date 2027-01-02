import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const configUrl = new URL("../vercel.json", import.meta.url);
const config = JSON.parse(await readFile(configUrl, "utf8"));

test("Vercel gateway proxies only API routes to the configured control plane", () => {
  assert.equal(config.routes.length, 2);
  const [apiRoute, rootRoute] = config.routes;
  assert.equal(apiRoute.src, "^/api/(.*)$");
  assert.equal(apiRoute.dest, "${CONTROL_PLANE_ORIGIN}/api/$1");
  assert.deepEqual(apiRoute.env, ["CONTROL_PLANE_ORIGIN"]);
  assert.equal(apiRoute.headers["cache-control"], "no-store");
  assert.equal(rootRoute.src, "^/$");
  assert.equal(rootRoute.dest, "/index.html");
});

test("the route does not hardcode a deployment URL or expose a credential", () => {
  const routeText = JSON.stringify(config.routes);
  assert.match(routeText, /CONTROL_PLANE_ORIGIN/);
  assert.doesNotMatch(routeText, /workers\.dev|api\.examshield\.run\.place|Bearer\s|secret/i);
});
