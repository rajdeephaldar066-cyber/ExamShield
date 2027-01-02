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
type AttemptRow = {
  attempt_id: string;
  exam_id: string;
  student_name: string;
  client_id_hash: string;
  status: "active" | "submitted";
  started_at: number;
  expires_at: number;
  last_seen_at: number;
  answers_json: string;
  questions_attempted: number;
  violations: number;
  score: number | null;
  total_gradable: number | null;
  correct_answers: number | null;
  wrong_answers: number | null;
  percentage: number | null;
  auto_submitted: number;
  submitted_at: number | null;
  student_code_hash: string;
};

function makeDatabase() {
  const exams = new Map<string, ExamRow>();
  const questions: QuestionRow[] = [];
  const codes: CodeRow[] = [];
  const attempts = new Map<string, AttemptRow>();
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
          if (sql.startsWith("SELECT exam_id, status, time_limit_minutes")) {
            const [examId] = values as [string];
            return exams.get(examId) || null;
          }
          if (sql.startsWith("SELECT status FROM exams")) {
            const [examId] = values as [string];
            const exam = exams.get(examId);
            return exam ? { status: exam.status } as T : null;
          }
          if (sql.startsWith("SELECT * FROM attempts WHERE exam_id = ? AND client_id_hash = ?")) {
            const [examId, clientHash] = values as [string, string];
            return [...attempts.values()].find((row) => row.exam_id === examId && row.client_id_hash === clientHash) || null;
          }
          if (sql.startsWith("SELECT * FROM attempts WHERE attempt_id = ? AND exam_id = ?")) {
            const [attemptId, examId] = values as [string, string];
            const row = attempts.get(attemptId);
            return row?.exam_id === examId ? row as T : null;
          }
          if (sql.startsWith("SELECT redeemed_attempt_id FROM student_codes")) {
            const [examId, codeHash] = values as [string, string];
            const code = codes.find((row) => row.exam_id === examId && row.code_hash === codeHash);
            return code ? { redeemed_attempt_id: code.redeemed_attempt_id } as T : null;
          }
          if (sql.startsWith("SELECT max_students,")) {
            const [countExamId, examId] = values as [string, string];
            const exam = exams.get(examId);
            if (!exam || exam.status !== "open") return null;
            return { max_students: exam.max_students, started: [...attempts.values()].filter((row) => row.exam_id === countExamId).length } as T;
          }
          if (sql.startsWith("UPDATE attempts SET answers_json")) {
            const [answers, attempted, violations, now, attemptId, examId, expiryNow, openExamId] =
              values as [string, number, number, number, string, string, number, string];
            const row = attempts.get(attemptId);
            const exam = exams.get(openExamId);
            if (!row || row.exam_id !== examId || row.status !== "active" ||
                row.expires_at <= expiryNow || exam?.status !== "open") return null;
            row.answers_json = answers;
            row.questions_attempted = attempted;
            row.violations = Math.max(row.violations, violations);
            row.last_seen_at = now;
            return { last_seen_at: now } as T;
          }
          if (sql.startsWith("UPDATE exams SET status = 'ended'")) {
            const [now, examId, userId, admin] = values as [number, string, string, number];
            const exam = exams.get(examId);
            if (!exam || exam.status !== "open" || (exam.created_by_user_id !== userId && admin !== 1)) return null;
            exam.status = "ended";
            return { exam_id: examId } as T;
          }
          if (sql.startsWith("SELECT * FROM exams")) {
            const [examId] = values as [string];
            return exams.get(examId) || null;
          }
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
          if (sql.startsWith("SELECT question_id, correct_answer FROM questions")) {
            const [examId] = values as [string];
            return { results: questions.filter((row) => row.exam_id === examId).map((row) => ({
              question_id: row.question_id, correct_answer: row.correct_answer,
            })) as T[] };
          }
          if (sql.startsWith("SELECT attempt_id, answers_json, violations FROM attempts")) {
            const [examId, force, now] = values as [string, number, number];
            return { results: [...attempts.values()].filter((row) =>
              row.exam_id === examId && row.status === "active" && (force === 1 || row.expires_at <= now)
            ).map((row) => ({
              attempt_id: row.attempt_id, answers_json: row.answers_json, violations: row.violations,
            })) as T[] };
          }
          if (sql.startsWith("SELECT attempt_id, student_name, status, started_at")) {
            const [examId] = values as [string];
            return { results: [...attempts.values()].filter((row) => row.exam_id === examId) as T[] };
          }
          if (sql.includes("SELECT question_id, text, type, options_json FROM questions")) {
            const [examId] = values as [string];
            return { results: questions.filter((row) => row.exam_id === examId) as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          if (sql.startsWith("UPDATE student_codes SET redeemed_attempt_id")) {
            const [attemptId, examId, codeHash, checkExamId, countExamId] =
              values as [string, string, string, string, string];
            const code = codes.find((row) => row.exam_id === examId && row.code_hash === codeHash);
            const exam = exams.get(checkExamId);
            const started = [...attempts.values()].filter((row) => row.exam_id === countExamId).length;
            if (!code || code.redeemed_attempt_id !== null || !exam || exam.status !== "open" || started >= exam.max_students) {
              return { results: [], meta: { changes: 0 } };
            }
            code.redeemed_attempt_id = attemptId;
            return { results: [{ code_hash: codeHash }], meta: { changes: 1 } };
          } else if (sql.startsWith("INSERT INTO attempts")) {
            const [attemptId, examId, studentName, clientHash, startedAt, expiresAt, lastSeenAt, codeHash, checkExamId, checkCodeHash, redeemedId] =
              values as [string, string, string, string, number, number, number, string, string, string, string];
            const code = codes.find((row) => row.exam_id === checkExamId && row.code_hash === checkCodeHash);
            if (!code || code.redeemed_attempt_id !== redeemedId) return { meta: { changes: 0 } };
            const row: AttemptRow = {
              attempt_id: attemptId, exam_id: examId, student_name: studentName,
              client_id_hash: clientHash, status: "active", started_at: startedAt,
              expires_at: expiresAt, last_seen_at: lastSeenAt, answers_json: "{}",
              questions_attempted: 0, violations: 0, score: null, total_gradable: null,
              correct_answers: null, wrong_answers: null, percentage: null,
              auto_submitted: 0, submitted_at: null, student_code_hash: codeHash,
            };
            if ([...attempts.values()].some((existing) => existing.exam_id === examId && existing.client_id_hash === clientHash)) {
              throw new Error("unique attempt");
            }
            attempts.set(attemptId, row);
            return { meta: { changes: 1 } };
          } else if (sql.startsWith("UPDATE attempts SET status = 'submitted'")) {
            const [answers, attempted, violations, score, total, correct, wrong, percentage, auto, submittedAt, lastSeenAt, attemptId, examId] =
              values as [string, number, number, number, number, number, number, number, number, number, number, string, string];
            const row = attempts.get(attemptId);
            if (!row || row.exam_id !== examId || row.status !== "active") return { meta: { changes: 0 } };
            Object.assign(row, {
              status: "submitted", answers_json: answers, questions_attempted: attempted,
              violations, score, total_gradable: total, correct_answers: correct,
              wrong_answers: wrong, percentage, auto_submitted: auto,
              submitted_at: submittedAt, last_seen_at: lastSeenAt,
            });
            return { meta: { changes: 1 } };
          } else if (sql.startsWith("UPDATE exams SET status = 'completed'")) {
            const [completedAt, examId, countExamId, pendingExamId] = values as [number, string, string, string];
            const exam = exams.get(examId);
            const rows = [...attempts.values()].filter((row) => row.exam_id === countExamId);
            if (exam && exam.status === "open" && rows.length >= exam.max_students &&
                ![...attempts.values()].some((row) => row.exam_id === pendingExamId && row.status !== "submitted")) {
              exam.status = "completed";
            }
          } else if (sql.startsWith("DELETE FROM gateway_assertion_uses")) {
            // Expired replay identifiers are best-effort garbage collection.
          } else if (sql.startsWith("INSERT INTO exams")) {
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
    attempts,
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
