import { describe, expect, it } from "vitest";
import worker from "../src/index";

type WorkerLike = {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
};
const app = worker as unknown as WorkerLike;

type ExamRow = {
  exam_id: string;
  title: string;
  time_limit_minutes: number;
  max_students: number;
  status: string;
  created_by_user_id: string;
  created_at: number;
};
type QuestionRow = {
  exam_id: string;
  question_id: number;
  text: string;
  type: string;
  options_json: string | null;
  correct_answer: string;
};
type CodeRow = {
  exam_id: string;
  code_hash: string;
  redeemed_attempt_id: string | null;
  created_at: number;
};

function makeDatabase() {
  const exams = new Map<string, ExamRow>();
  const questions: QuestionRow[] = [];
  const codes: CodeRow[] = [];
  const assertionUses = new Set<string>();

  const DB = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) {
          values = args;
          return statement;
        },
        async first<T>() {
          if (sql.includes("SELECT 1 AS ok")) return { ok: 1 } as T;
          if (sql.includes("INSERT INTO gateway_assertion_uses")) {
            const [jtiHash] = values as [string, number];
            if (assertionUses.has(jtiHash)) return null;
            assertionUses.add(jtiHash);
            return { jti_hash: jtiHash } as T;
          }
          if (sql.startsWith("SELECT exam_id, title, time_limit_minutes")) {
            const [examId] = values as [string];
            return exams.get(examId) || null;
          }
          if (sql.includes("SELECT COUNT(*) AS total FROM attempts")) return { total: 0 } as T;
          return null;
        },
        async all<T>() {
          if (sql.includes("SELECT question_id, text, type, options_json FROM questions")) {
            const [examId] = values as [string];
            return { results: questions.filter((row) => row.exam_id === examId) as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          if (sql.startsWith("INSERT INTO exams")) {
            const [examId, title, timeLimit, maxStudents, creator, createdAt] =
              values as [string, string, number, number, string, number];
            exams.set(examId, {
              exam_id: examId,
              title,
              time_limit_minutes: timeLimit,
              max_students: maxStudents,
              status: "open",
              created_by_user_id: creator,
              created_at: createdAt,
            });
          } else if (sql.startsWith("INSERT INTO questions")) {
            for (let index = 0; index < values.length; index += 6) {
              questions.push({
                exam_id: values[index] as string,
                question_id: values[index + 1] as number,
                text: values[index + 2] as string,
                type: values[index + 3] as string,
                options_json: values[index + 4] as string | null,
                correct_answer: values[index + 5] as string,
              });
            }
          } else if (sql.startsWith("INSERT INTO student_codes")) {
            for (let index = 0; index < values.length; index += 4) {
              codes.push({
                exam_id: values[index] as string,
                code_hash: values[index + 1] as string,
                redeemed_attempt_id: values[index + 2] as string | null,
                created_at: values[index + 3] as number,
              });
            }
          }
          return { success: true, meta: { changes: 1 } };
        },
      };
      return statement;
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
    exams,
    questions,
    codes,
    assertionUses,
  };
  return DB;
}

function base64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function encodeJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function makeGatewayToken(
  privateKey: CryptoKey,
  tenantId: string,
  issuer: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = encodeJson({ alg: "EdDSA", typ: "JWT" });
  const claims = encodeJson({
    iss: issuer,
    aud: "examshield-tenant:" + tenantId,
    sub: "teacher-user-1",
    tenant_id: tenantId,
    role: "teacher",
    iat: now,
    exp: now + 60,
    jti: "unique-gateway-assertion-id-00000001",
    ...overrides,
  });
  const input = header + "." + claims;
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" } as AlgorithmIdentifier,
    privateKey,
    new TextEncoder().encode(input),
  );
  return input + "." + base64Url(new Uint8Array(signature));
}

describe("ExamShield tenant Worker", () => {
  it("reports the health of its tenant-local D1 database", async () => {
    const env = {
      DB: makeDatabase(),
      TENANT_ID: "tenant-1",
      CONTROL_PLANE_ISSUER: "https://control.examshield.test",
      GATEWAY_PUBLIC_KEY: "",
    };
    const response = await app.fetch(new Request("https://tenant.example/api/health"), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ok",
      service: "examshield-tenant-worker",
      tenantId: "tenant-1",
      database: "reachable",
    });
  });

  it("creates exams only with a valid, tenant-scoped, single-use gateway assertion", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "Ed25519" } as AlgorithmIdentifier,
      true,
      ["sign", "verify"],
    ) as CryptoKeyPair;
    const publicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const tenantId = "tenant-1";
    const issuer = "https://control.examshield.test";
    const db = makeDatabase();
    const env = {
      DB: db,
      TENANT_ID: tenantId,
      CONTROL_PLANE_ISSUER: issuer,
      GATEWAY_PUBLIC_KEY: base64Url(publicBytes),
    };
    const token = await makeGatewayToken(pair.privateKey, tenantId, issuer);
    const request = () => new Request("https://tenant.example/api/v1/exam/create", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Biology test",
        time_limit_minutes: 25,
        max_students: 2,
        questions: [{
          id: 1,
          text: "Which organelle produces most cellular ATP?",
          type: "multiple_choice",
          options: ["Nucleus", "Mitochondrion"],
          correct_answer: "Mitochondrion",
        }],
      }),
    });

    const created = await app.fetch(request(), env);
    expect(created.status).toBe(201);
    const payload = await created.json() as {
      exam: { id: string; title: string; maxStudents: number };
      studentCodes: string[];
    };
    expect(payload.exam).toMatchObject({ title: "Biology test", maxStudents: 2 });
    expect(payload.exam.id).toMatch(/^exam_[A-Za-z0-9_-]+$/);
    expect(payload.studentCodes).toHaveLength(2);
    expect(payload.studentCodes[0]).toMatch(/^[A-Z2-9]{10}$/);
    expect(db.exams.size).toBe(1);
    expect(db.questions).toHaveLength(1);
    expect(db.codes).toHaveLength(2);
    expect(db.codes.every((row) => !payload.studentCodes.includes(row.code_hash))).toBe(true);

    const replay = await app.fetch(request(), env);
    expect(replay.status).toBe(401);
    expect(db.exams.size).toBe(1);
  });

  it("never includes the answer key in the public student exam response", async () => {
    const db = makeDatabase();
    db.exams.set("exam_public", {
      exam_id: "exam_public",
      title: "Biology test",
      time_limit_minutes: 25,
      max_students: 2,
      status: "open",
      created_by_user_id: "teacher-user-1",
      created_at: 100,
    });
    db.questions.push({
      exam_id: "exam_public",
      question_id: 1,
      text: "Which organelle produces most cellular ATP?",
      type: "multiple_choice",
      options_json: JSON.stringify(["Nucleus", "Mitochondrion"]),
      correct_answer: "Mitochondrion",
    });
    const env = {
      DB: db,
      TENANT_ID: "tenant-1",
      CONTROL_PLANE_ISSUER: "https://control.examshield.test",
      GATEWAY_PUBLIC_KEY: "",
    };

    const response = await app.fetch(new Request("https://tenant.example/api/v1/exam/exam_public"), env);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Which organelle");
    expect(body).toContain("Mitochondrion");
    expect(body).not.toContain("correct_answer");
    expect(body).not.toContain("created_by_user_id");
  });

  it("does not allow unauthenticated teacher exam listing", async () => {
    const env = {
      DB: makeDatabase(),
      TENANT_ID: "tenant-1",
      CONTROL_PLANE_ISSUER: "https://control.examshield.test",
      GATEWAY_PUBLIC_KEY: "",
    };
    const response = await app.fetch(new Request("https://tenant.example/api/v1/exams"), env);
    expect(response.status).toBe(401);
  });
});
