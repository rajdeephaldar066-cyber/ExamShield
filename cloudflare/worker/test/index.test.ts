import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";

type WorkerLike = {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
};

const app = worker as unknown as WorkerLike;

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    APP_ORIGIN: "https://examshield.example",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    DB: {
      prepare: vi.fn(() => ({
        bind: vi.fn(() => ({
          run: vi.fn(async () => ({ success: true })),
          first: vi.fn(async () => null),
        })),
      })),
    },
    ...overrides,
  };
}

describe("ExamShield Worker foundation", () => {
  it("exposes a no-store health endpoint", async () => {
    const response = await app.fetch(
      new Request("https://examshield.example/api/health"),
      makeEnv(),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ok",
      service: "examshield-cloudflare-api",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("does not authenticate a browser without a session cookie", async () => {
    const response = await app.fetch(
      new Request("https://examshield.example/api/auth/me"),
      makeEnv(),
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ authenticated: false });
  });

  it("rejects logout requests from another origin", async () => {
    const response = await app.fetch(
      new Request("https://examshield.example/api/auth/logout", {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
      }),
      makeEnv(),
    );
    expect(response.status).toBe(403);
  });

  it("clears the session cookie on same-origin logout", async () => {
    const response = await app.fetch(
      new Request("https://examshield.example/api/auth/logout", {
        method: "POST",
        headers: { Origin: "https://examshield.example" },
      }),
      makeEnv(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("does not begin OAuth until operator credentials are configured", async () => {
    const response = await app.fetch(
      new Request("https://examshield.example/api/auth/google/start"),
      makeEnv(),
    );
    expect(response.status).toBe(503);
    expect((await response.json() as { error: string }).error).toMatch(/not been configured/i);
  });

  it("rejects unknown routes", async () => {
    const response = await app.fetch(
      new Request("https://examshield.example/api/not-a-route"),
      makeEnv(),
    );
    expect(response.status).toBe(404);
  });
});
