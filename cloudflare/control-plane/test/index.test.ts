import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";

type WorkerLike = {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
};

const app = worker as unknown as WorkerLike;

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    APP_ORIGIN: "https://examshield.example",
    DB: {
      prepare: vi.fn(() => ({
        first: vi.fn(async () => ({ ok: 1 })),
      })),
    },
    ...overrides,
  };
}

describe("ExamShield BYOC control plane", () => {
  it("reports health only when the metadata database responds", async () => {
    const response = await app.fetch(
      new Request("https://control.example/api/health"),
      makeEnv(),
    );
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
      DB: { prepare: vi.fn(() => ({ first: vi.fn(async () => { throw new Error("offline"); }) })) },
    });
    const response = await app.fetch(
      new Request("https://control.example/api/health"),
      env,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "degraded", database: "unavailable" });
  });

  it("allows preflight only from the configured application origin", async () => {
    const allowed = await app.fetch(
      new Request("https://control.example/api/anything", {
        method: "OPTIONS",
        headers: { Origin: "https://examshield.example" },
      }),
      makeEnv(),
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://examshield.example");

    const denied = await app.fetch(
      new Request("https://control.example/api/anything", {
        method: "OPTIONS",
        headers: { Origin: "https://attacker.example" },
      }),
      makeEnv(),
    );
    expect(denied.status).toBe(403);
  });

  it("does not serve unimplemented routes as successful responses", async () => {
    const response = await app.fetch(
      new Request("https://control.example/api/auth/me"),
      makeEnv(),
    );
    expect(response.status).toBe(404);
  });
});
