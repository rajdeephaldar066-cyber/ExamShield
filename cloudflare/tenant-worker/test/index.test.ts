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
            const [answers, attempted, violations, score, total, correct, wrong, percentage, auto, submittedAt, lastSeenAt, attemptId, examId, allowClosed, gateExamId] =
              values as [string, number, number, number, number, number, number, number, number, number, number, string, string, number, string];
            const row = attempts.get(attemptId);
            const gateExam = exams.get(gateExamId);
            if (!row || row.exam_id !== examId || row.status !== "active" ||
                (allowClosed !== 1 && gateExam?.status !== "open")) return { meta: { changes: 0 } };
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

async function sha256ForTest(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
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

  it("admits one student per code, resumes the same browser, and enforces the server-side capacity", async () => {
    const db = makeDatabase();
    const examId = "exam_admission";
    db.exams.set(examId, {
      exam_id: examId, title: "Admission test", time_limit_minutes: 30,
      max_students: 1, status: "open", created_by_user_id: "teacher-user-1", created_at: 100,
    });
    const code = "ABCD2345EF";
    const codeHash = await sha256ForTest(code);
    db.codes.push({ exam_id: examId, code_hash: codeHash, redeemed_attempt_id: null, created_at: 100 });
    const env = {
      DB: db, TENANT_ID: "tenant-1",
      CONTROL_PLANE_ISSUER: "https://control.examshield.test", GATEWAY_PUBLIC_KEY: "",
    };
    const start = (clientId: string, accessCode: string) => app.fetch(new Request(
      "https://tenant.example/api/v1/exam/" + examId + "/start",
      {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ student_name: "Student One", client_id: clientId, access_code: accessCode }),
      },
    ), env);

    const admitted = await start("browser-client-identity-0001", code);
    expect(admitted.status).toBe(201);
    const payload = await admitted.json() as { attempt_id: string; resumed: boolean };
    expect(payload.resumed).toBe(false);
    expect(db.attempts.size).toBe(1);
    expect(db.codes[0].redeemed_attempt_id).toBe(payload.attempt_id);

    const resumed = await start("browser-client-identity-0001", code);
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ attempt_id: payload.attempt_id, resumed: true });
    expect(db.attempts.size).toBe(1);

    const reused = await start("different-browser-client-0002", code);
    expect(reused.status).toBe(409);
    expect(db.attempts.size).toBe(1);

    const secondCode = "FGHJ2345KM";
    db.codes.push({
      exam_id: examId, code_hash: await sha256ForTest(secondCode),
      redeemed_attempt_id: null, created_at: 100,
    });
    const overCapacity = await start("different-browser-client-0003", secondCode);
    expect(overCapacity.status).toBe(409);
    expect(await overCapacity.json()).toMatchObject({ error: "This exam has reached its student limit." });
    expect(db.attempts.size).toBe(1);
    expect(db.codes[1].redeemed_attempt_id).toBeNull();
  });

  it("synchronizes answers and calculates an idempotent result on the server", async () => {
    const db = makeDatabase();
    const examId = "exam_grading";
    db.exams.set(examId, {
      exam_id: examId, title: "Grading test", time_limit_minutes: 30,
      max_students: 1, status: "open", created_by_user_id: "teacher-user-1", created_at: 100,
    });
    db.questions.push(
      { exam_id: examId, question_id: 1, text: "Name the organelle.", type: "text", options_json: null, correct_answer: "Mitochondrion" },
      { exam_id: examId, question_id: 2, text: "Explain why.", type: "text", options_json: null, correct_answer: "REVIEW_REQUIRED" },
    );
    const code = "QRST2345VW";
    db.codes.push({
      exam_id: examId, code_hash: await sha256ForTest(code),
      redeemed_attempt_id: null, created_at: 100,
    });
    const env = {
      DB: db, TENANT_ID: "tenant-1",
      CONTROL_PLANE_ISSUER: "https://control.examshield.test", GATEWAY_PUBLIC_KEY: "",
    };
    const started = await app.fetch(new Request(
      "https://tenant.example/api/v1/exam/" + examId + "/start",
      {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          student_name: "Student Two",
          client_id: "browser-client-identity-0002",
          access_code: code,
        }),
      },
    ), env);
    expect(started.status).toBe(201);
    const { attempt_id: attemptId } = await started.json() as { attempt_id: string };

    const heartbeat = await app.fetch(new Request(
      "https://tenant.example/api/v1/exam/" + examId + "/attempt/" + attemptId + "/heartbeat",
      {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ answers: { "1": "Mitochondrion" }, violations: 2 }),
      },
    ), env);
    expect(heartbeat.status).toBe(200);
    expect(await heartbeat.json()).toMatchObject({ status: "active" });

    const submissionUrl = "https://tenant.example/api/v1/exam/" + examId + "/attempt/" + attemptId + "/submit";
    const submitBody = JSON.stringify({
      answers: { "1": "mitochondrion", "2": "A detailed explanation" },
      violations: 1,
      score: 999,
      total: 999,
      percentage: 100,
    });
    const submitted = await app.fetch(new Request(submissionUrl, {
      method: "POST", headers: { "content-type": "application/json" }, body: submitBody,
    }), env);
    expect(submitted.status).toBe(200);
    const result = await submitted.json() as Record<string, unknown>;
    expect(result).toMatchObject({
      attempt_id: attemptId,
      status: "submitted",
      questions_attempted: 2,
      score: 1,
      correct_answers: 1,
      wrong_answers: 0,
      total_gradable: 1,
      percentage: 100,
      violations: 2,
      auto_submitted: false,
    });
    expect(db.exams.get(examId)?.status).toBe("completed");

    const repeated = await app.fetch(new Request(submissionUrl, {
      method: "POST", headers: { "content-type": "application/json" }, body: submitBody,
    }), env);
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual(result);
    expect(db.attempts.get(attemptId)?.score).toBe(1);
  });

  it("ends only an authorized exam and finalizes active attempts from server-saved answers", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "Ed25519" } as AlgorithmIdentifier, true, ["sign", "verify"],
    ) as CryptoKeyPair;
    const publicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const examId = "exam_close";
    const issuer = "https://control.examshield.test";
    const db = makeDatabase();
    db.exams.set(examId, {
      exam_id: examId, title: "Closure test", time_limit_minutes: 30,
      max_students: 2, status: "open", created_by_user_id: "teacher-user-1", created_at: 100,
    });
    db.questions.push({
      exam_id: examId, question_id: 1, text: "Capital of France?",
      type: "text", options_json: null, correct_answer: "Paris",
    });
    db.attempts.set("attempt_close_0000000000000001", {
      attempt_id: "attempt_close_0000000000000001",
      exam_id: examId,
      student_name: "Student Three",
      client_id_hash: "hashed-browser-client",
      status: "active",
      started_at: 100,
      expires_at: Math.floor(Date.now() / 1000) + 1200,
      last_seen_at: Math.floor(Date.now() / 1000),
      answers_json: JSON.stringify({ "1": "Paris" }),
      questions_attempted: 1,
      violations: 3,
      score: null,
      total_gradable: null,
      correct_answers: null,
      wrong_answers: null,
      percentage: null,
      auto_submitted: 0,
      submitted_at: null,
      student_code_hash: "hashed-student-code",
    });
    const env = {
      DB: db, TENANT_ID: "tenant-1", CONTROL_PLANE_ISSUER: issuer,
      GATEWAY_PUBLIC_KEY: base64Url(publicBytes),
    };
    const token = await makeGatewayToken(pair.privateKey, "tenant-1", issuer);
    const response = await app.fetch(new Request(
      "https://tenant.example/api/v1/exam/" + examId + "/end",
      { method: "POST", headers: { Authorization: "Bearer " + token } },
    ), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ended: true, examId });
    expect(db.exams.get(examId)?.status).toBe("ended");
    expect(db.attempts.get("attempt_close_0000000000000001")).toMatchObject({
      status: "submitted",
      score: 1,
      total_gradable: 1,
      percentage: 100,
      auto_submitted: 1,
    });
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
