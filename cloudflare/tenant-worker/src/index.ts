interface Env {
  DB: D1Database;
  TENANT_ID: string;
  CONTROL_PLANE_ISSUER: string;
  GATEWAY_PUBLIC_KEY: string;
}

interface GatewayClaims {
  iss: string;
  aud: string;
  sub: string;
  tenant_id: string;
  role: "owner" | "institution_admin" | "teacher";
  iat: number;
  exp: number;
  jti: string;
}

interface TeacherIdentity {
  userId: string;
  role: GatewayClaims["role"];
}

interface QuestionInput {
  id: number;
  text: string;
  type: "multiple_choice" | "text";
  options: string[] | null;
  correct_answer: string;
}

interface ExamInput {
  title: string;
  questions: QuestionInput[];
  time_limit_minutes: number;
  max_students: number;
}

const encoder = new TextEncoder();
const STUDENT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const GATEWAY_ASSERTION_MAX_AGE_SECONDS = 90;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

function randomToken(bytes = 24): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = "";
  for (const value of data) binary += String.fromCharCode(value);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomStudentCode(): string {
  const values = crypto.getRandomValues(new Uint8Array(10));
  return [...values].map((value) => STUDENT_CODE_ALPHABET[value & 31]).join("");
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Malformed base64url value");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeJsonSegment<T>(segment: string): T {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(segment))) as T;
}

async function authenticateTeacher(request: Request, env: Env): Promise<TeacherIdentity | null> {
  const authorization = request.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) return null;
  const token = authorization.slice(7).trim();
  if (!token || token.length > 4096) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;

  try {
    const header = decodeJsonSegment<{ alg?: string; typ?: string }>(parts[0]);
    const claims = decodeJsonSegment<GatewayClaims>(parts[1]);
    if (header.alg !== "EdDSA" || header.typ !== "JWT") return null;

    const now = Math.floor(Date.now() / 1000);
    if (
      claims.iss !== env.CONTROL_PLANE_ISSUER ||
      claims.aud !== "examshield-tenant:" + env.TENANT_ID ||
      claims.tenant_id !== env.TENANT_ID ||
      typeof claims.sub !== "string" || claims.sub.length < 1 || claims.sub.length > 255 ||
      !["owner", "institution_admin", "teacher"].includes(claims.role) ||
      !Number.isInteger(claims.iat) || !Number.isInteger(claims.exp) ||
      claims.iat > now + 30 || claims.iat < now - GATEWAY_ASSERTION_MAX_AGE_SECONDS ||
      claims.exp <= now || claims.exp <= claims.iat ||
      claims.exp - claims.iat > GATEWAY_ASSERTION_MAX_AGE_SECONDS ||
      typeof claims.jti !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(claims.jti)
    ) return null;

    const publicKeyBytes = decodeBase64Url(env.GATEWAY_PUBLIC_KEY);
    if (publicKeyBytes.byteLength !== 32) return null;
    const publicKey = await crypto.subtle.importKey(
      "raw",
      publicKeyBytes.buffer as ArrayBuffer,
      { name: "Ed25519" } as AlgorithmIdentifier,
      false,
      ["verify"],
    );
    const signingInputBytes = encoder.encode(parts[0] + "." + parts[1]);
    const signatureBytes = decodeBase64Url(parts[2]);
    const signingInput = signingInputBytes.buffer as ArrayBuffer;
    const signature = signatureBytes.buffer as ArrayBuffer;
    const valid = await crypto.subtle.verify(
      { name: "Ed25519" } as AlgorithmIdentifier,
      publicKey,
      signature,
      signingInput,
    );
    if (!valid) return null;

    // Each gateway request receives a fresh jti. Recording it here prevents a
    // captured, still-unexpired assertion from being replayed at this tenant.
    const used = await env.DB.prepare(
      "INSERT INTO gateway_assertion_uses (jti_hash, expires_at) VALUES (?, ?) ON CONFLICT(jti_hash) DO NOTHING RETURNING jti_hash",
    ).bind(await sha256(claims.jti), claims.exp).first<{ jti_hash: string }>();
    if (!used) return null;

    await env.DB.prepare("DELETE FROM gateway_assertion_uses WHERE expires_at <= ?").bind(now).run();
    return { userId: claims.sub, role: claims.role };
  } catch {
    return null;
  }
}

function validateExamInput(value: unknown): ExamInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (typeof body.title !== "string") return null;
  const title = body.title.trim();
  if (title.length < 1 || title.length > 200) return null;

  const timeLimit = body.time_limit_minutes === undefined ? 30 : body.time_limit_minutes;
  const maxStudents = body.max_students === undefined ? 30 : body.max_students;
  if (!Number.isInteger(timeLimit) || Number(timeLimit) < 1 || Number(timeLimit) > 300) return null;
  if (!Number.isInteger(maxStudents) || Number(maxStudents) < 1 || Number(maxStudents) > 500) return null;
  if (!Array.isArray(body.questions) || body.questions.length < 1 || body.questions.length > 500) return null;

  const ids = new Set<number>();
  const questions: QuestionInput[] = [];
  for (const candidate of body.questions) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const question = candidate as Record<string, unknown>;
    if (!Number.isInteger(question.id) || Number(question.id) < 1 || Number(question.id) > 1000000) return null;
    if (ids.has(Number(question.id))) return null;
    ids.add(Number(question.id));
    if (typeof question.text !== "string" || question.text.trim().length < 1 || question.text.length > 10000) return null;
    if (question.type !== "multiple_choice" && question.type !== "text") return null;
    if (typeof question.correct_answer !== "string" || question.correct_answer.trim().length < 1 || question.correct_answer.length > 2000) return null;

    let options: string[] | null = null;
    if (question.options !== undefined && question.options !== null) {
      if (!Array.isArray(question.options) || question.options.length > 50 ||
          !question.options.every((option) => typeof option === "string" && option.length <= 2000)) return null;
      options = question.options as string[];
    }
    questions.push({
      id: Number(question.id),
      text: question.text.trim(),
      type: question.type,
      options,
      correct_answer: question.correct_answer.trim(),
    });
  }

  return {
    title,
    questions,
    time_limit_minutes: Number(timeLimit),
    max_students: Number(maxStudents),
  };
}

async function insertRowsInChunks(
  env: Env,
  table: "questions" | "student_codes",
  rows: Array<Array<string | number | null>>,
): Promise<D1PreparedStatement[]> {
  const statements: D1PreparedStatement[] = [];
  const columns = table === "questions"
    ? ["exam_id", "question_id", "text", "type", "options_json", "correct_answer"]
    : ["exam_id", "code_hash", "redeemed_attempt_id", "created_at"];
  const chunkSize = 40;
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const chunk = rows.slice(offset, offset + chunkSize);
    const placeholders = chunk.map(() => "(" + columns.map(() => "?").join(", ") + ")").join(", ");
    const sql = "INSERT INTO " + table + " (" + columns.join(", ") + ") VALUES " + placeholders;
    statements.push(env.DB.prepare(sql).bind(...chunk.flat()));
  }
  return statements;
}

async function createExam(request: Request, env: Env): Promise<Response> {
  const teacher = await authenticateTeacher(request, env);
  if (!teacher) return json({ error: "Valid tenant gateway authorization is required." }, 401);

  let raw: unknown;
  try { raw = await request.json(); } catch { return json({ error: "Invalid JSON body." }, 400); }
  const exam = validateExamInput(raw);
  if (!exam) return json({ error: "Exam details are invalid." }, 400);

  const now = Math.floor(Date.now() / 1000);
  const examId = "exam_" + randomToken(9);
  const codes = Array.from({ length: exam.max_students }, randomStudentCode);
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      "INSERT INTO exams (exam_id, title, time_limit_minutes, max_students, status, created_by_user_id, created_at) VALUES (?, ?, ?, ?, 'open', ?, ?)",
    ).bind(examId, exam.title, exam.time_limit_minutes, exam.max_students, teacher.userId, now),
  ];

  const questionRows = exam.questions.map((question) => [
    examId, question.id, question.text, question.type,
    question.options ? JSON.stringify(question.options) : null, question.correct_answer,
  ]);
  const codeRows = await Promise.all(codes.map(async (code) => [
    examId, await sha256(code), null, now,
  ] as Array<string | number | null>));
  statements.push(...await insertRowsInChunks(env, "questions", questionRows));
  statements.push(...await insertRowsInChunks(env, "student_codes", codeRows));

  try {
    await env.DB.batch(statements);
  } catch {
    return json({ error: "Unable to persist the exam." }, 503);
  }

  // Raw student codes are returned once. Only their SHA-256 hashes are stored.
  return json({
    exam: {
      id: examId,
      title: exam.title,
      status: "open",
      timeLimitMinutes: exam.time_limit_minutes,
      maxStudents: exam.max_students,
      questionCount: exam.questions.length,
      createdAt: now,
    },
    studentCodes: codes,
  }, 201);
}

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

type GradingQuestion = { question_id: number; correct_answer: string };

function parseStudentPayload(value: unknown): {
  student_name: string; client_id: string; access_code: string;
} | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (typeof body.student_name !== "string" || typeof body.client_id !== "string" ||
      typeof body.access_code !== "string") return null;
  const studentName = body.student_name.trim();
  const clientId = body.client_id.trim();
  const accessCode = body.access_code.trim().toUpperCase();
  if (studentName.length < 1 || studentName.length > 100 ||
      clientId.length < 16 || clientId.length > 128 ||
      accessCode.length < 8 || accessCode.length > 32) return null;
  return { student_name: studentName, client_id: clientId, access_code: accessCode };
}

function parseAnswerPayload(value: unknown): {
  answers: Record<string, string>;
  violations: number;
  auto_submitted: boolean;
} | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const rawAnswers = body.answers === undefined ? {} : body.answers;
  const violations = body.violations === undefined ? 0 : body.violations;
  const autoSubmitted = body.auto_submitted === undefined ? false : body.auto_submitted;
  if (!rawAnswers || typeof rawAnswers !== "object" || Array.isArray(rawAnswers) ||
      !Number.isInteger(violations) || Number(violations) < 0 || Number(violations) > 1000 ||
      typeof autoSubmitted !== "boolean") return null;
  const entries = Object.entries(rawAnswers as Record<string, unknown>);
  if (entries.length > 500 || entries.some(([key, answer]) =>
    !/^[1-9][0-9]{0,6}$/.test(key) || typeof answer !== "string" || answer.length > 2000
  )) return null;
  return {
    answers: Object.fromEntries(entries.map(([key, answer]) => [key, (answer as string).trim()])),
    violations: Number(violations),
    auto_submitted: autoSubmitted,
  };
}

async function fetchAttempt(examId: string, attemptId: string, env: Env): Promise<AttemptRow | null> {
  return env.DB.prepare(
    "SELECT * FROM attempts WHERE attempt_id = ? AND exam_id = ?",
  ).bind(attemptId, examId).first<AttemptRow>();
}

function attemptResult(row: AttemptRow): Record<string, unknown> {
  return {
    attempt_id: row.attempt_id,
    student_name: row.student_name,
    status: row.status,
    started_at: row.started_at,
    expires_at: row.expires_at,
    last_seen_at: row.last_seen_at,
    questions_attempted: row.questions_attempted,
    correct_answers: row.correct_answers,
    wrong_answers: row.wrong_answers,
    score: row.score,
    total_gradable: row.total_gradable,
    percentage: row.percentage,
    violations: row.violations,
    auto_submitted: Boolean(row.auto_submitted),
    submitted_at: row.submitted_at,
  };
}

async function loadGradingQuestions(examId: string, env: Env): Promise<GradingQuestion[]> {
  const result = await env.DB.prepare(
    "SELECT question_id, correct_answer FROM questions WHERE exam_id = ? ORDER BY question_id",
  ).bind(examId).all<GradingQuestion>();
  return result.results || [];
}

function gradeAnswers(questions: GradingQuestion[], answers: Record<string, string>) {
  const gradable = questions.filter((question) =>
    question.correct_answer.trim().toUpperCase() !== "REVIEW_REQUIRED"
  );
  const allowedIds = new Set(questions.map((question) => String(question.question_id)));
  const safeAnswers = Object.fromEntries(Object.entries(answers).filter(([key]) => allowedIds.has(key)));
  const questionsAttempted = questions.filter((question) =>
    Boolean((safeAnswers[String(question.question_id)] || "").trim())
  ).length;

  let attemptedGradable = 0;
  let score = 0;
  for (const question of gradable) {
    const answer = (safeAnswers[String(question.question_id)] || "").trim();
    if (!answer) continue;
    attemptedGradable += 1;
    if (answer.toLowerCase() === question.correct_answer.trim().toLowerCase()) score += 1;
  }
  const totalGradable = gradable.length;
  return {
    answers: safeAnswers,
    questions_attempted: questionsAttempted,
    score,
    correct_answers: score,
    wrong_answers: attemptedGradable - score,
    total_gradable: totalGradable,
    percentage: totalGradable ? Math.round((score / totalGradable) * 1000) / 10 : 0,
  };
}

async function maybeCompleteExam(examId: string, env: Env): Promise<void> {
  await env.DB.prepare(
    "UPDATE exams SET status = 'completed', completed_at = ? WHERE exam_id = ? AND status = 'open' AND (SELECT COUNT(*) FROM attempts WHERE exam_id = ?) >= max_students AND NOT EXISTS (SELECT 1 FROM attempts WHERE exam_id = ? AND status != 'submitted')",
  ).bind(Math.floor(Date.now() / 1000), examId, examId, examId).run();
}

async function finalizeAttempt(
  examId: string,
  attemptId: string,
  inputAnswers: Record<string, string>,
  violations: number,
  autoSubmitted: boolean,
  env: Env,
  allowClosedExam = false,
): Promise<AttemptRow | null> {
  const current = await fetchAttempt(examId, attemptId, env);
  if (!current) return null;
  if (current.status === "submitted") return current;

  const questions = await loadGradingQuestions(examId, env);
  const grade = gradeAnswers(questions, inputAnswers);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "UPDATE attempts SET status = 'submitted', answers_json = ?, questions_attempted = ?, violations = ?, score = ?, total_gradable = ?, correct_answers = ?, wrong_answers = ?, percentage = ?, auto_submitted = ?, submitted_at = ?, last_seen_at = ? WHERE attempt_id = ? AND exam_id = ? AND status = 'active' AND (? = 1 OR EXISTS (SELECT 1 FROM exams WHERE exam_id = ? AND status = 'open'))",
  ).bind(
    JSON.stringify(grade.answers), grade.questions_attempted,
    Math.max(current.violations, violations), grade.score, grade.total_gradable,
    grade.correct_answers, grade.wrong_answers, grade.percentage,
    autoSubmitted ? 1 : 0, now, now, attemptId, examId,
    allowClosedExam ? 1 : 0, examId,
  ).run();

  const updated = await fetchAttempt(examId, attemptId, env);
  if (updated?.status === "submitted") await maybeCompleteExam(examId, env);
  return updated;
}

async function startStudentAttempt(examId: string, request: Request, env: Env): Promise<Response> {
  let raw: unknown;
  try { raw = await request.json(); } catch { return json({ error: "Invalid JSON body." }, 400); }
  const payload = parseStudentPayload(raw);
  if (!payload) return json({ error: "Student name, browser ID, or access code is invalid." }, 400);

  const clientHash = await sha256(payload.client_id);
  const codeHash = await sha256(payload.access_code);
  const exam = await env.DB.prepare(
    "SELECT exam_id, status, time_limit_minutes, max_students FROM exams WHERE exam_id = ?",
  ).bind(examId).first<{
    exam_id: string; status: string; time_limit_minutes: number; max_students: number;
  }>();
  if (!exam) return json({ error: "Exam session not found." }, 404);

  const existing = await env.DB.prepare(
    "SELECT * FROM attempts WHERE exam_id = ? AND client_id_hash = ?",
  ).bind(examId, clientHash).first<AttemptRow>();
  if (existing) {
    if (existing.student_code_hash !== codeHash) {
      return json({ error: "This browser is already registered with a different student code." }, 403);
    }
    if (existing.status === "submitted") {
      return json({ error: "This browser has already submitted this exam.", result: attemptResult(existing) }, 409);
    }
    if (existing.expires_at <= Math.floor(Date.now() / 1000) || exam.status === "ended" || exam.status === "completed") {
      const result = await finalizeAttempt(
        examId, existing.attempt_id, JSON.parse(existing.answers_json || "{}"),
        existing.violations, true, env, exam.status !== "open",
      );
      return json({ status: "submitted", result: result ? attemptResult(result) : null });
    }
    let savedAnswers: Record<string, string> = {};
    try {
      const parsed = JSON.parse(existing.answers_json || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) savedAnswers = parsed;
    } catch { /* corrupt autosave is treated as empty rather than breaking resume */ }
    return json({
      attempt_id: existing.attempt_id,
      exam_id: examId,
      started_at: existing.started_at,
      expires_at: existing.expires_at,
      time_limit_minutes: exam.time_limit_minutes,
      status: "active",
      resumed: true,
      student_name: existing.student_name,
      answers: savedAnswers,
      violations: existing.violations,
    });
  }

  if (exam.status !== "open") return json({ error: "This exam session is closed." }, 410);
  const now = Math.floor(Date.now() / 1000);
  const attemptId = randomToken(24);
  const expiresAt = now + exam.time_limit_minutes * 60;
  try {
    const results = await env.DB.batch([
      env.DB.prepare(
        "UPDATE student_codes SET redeemed_attempt_id = ? WHERE exam_id = ? AND code_hash = ? AND redeemed_attempt_id IS NULL AND EXISTS (SELECT 1 FROM exams WHERE exam_id = ? AND status = 'open' AND (SELECT COUNT(*) FROM attempts WHERE exam_id = ?) < max_students) RETURNING code_hash",
      ).bind(attemptId, examId, codeHash, examId, examId),
      env.DB.prepare(
        "INSERT INTO attempts (attempt_id, exam_id, student_name, client_id_hash, status, started_at, expires_at, last_seen_at, student_code_hash) SELECT ?, ?, ?, ?, 'active', ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM student_codes WHERE exam_id = ? AND code_hash = ? AND redeemed_attempt_id = ?)",
      ).bind(attemptId, examId, payload.student_name, clientHash, now, expiresAt, now, codeHash, examId, codeHash, attemptId),
    ]);
    const reserved = Number(results[0]?.meta?.changes || 0) === 1;
    const inserted = Number(results[1]?.meta?.changes || 0) === 1;
    if (!reserved || !inserted) {
      const code = await env.DB.prepare(
        "SELECT redeemed_attempt_id FROM student_codes WHERE exam_id = ? AND code_hash = ?",
      ).bind(examId, codeHash).first<{ redeemed_attempt_id: string | null }>();
      if (!code) return json({ error: "Invalid student access code." }, 403);
      if (code.redeemed_attempt_id) return json({ error: "This student access code has already been used." }, 409);
      const capacity = await env.DB.prepare(
        "SELECT max_students, (SELECT COUNT(*) FROM attempts WHERE exam_id = ?) AS started FROM exams WHERE exam_id = ? AND status = 'open'",
      ).bind(examId, examId).first<{ max_students: number; started: number }>();
      if (!capacity) return json({ error: "This exam session is closed." }, 410);
      if (capacity.started >= capacity.max_students) {
        return json({ error: "This exam has reached its student limit." }, 409);
      }
      return json({ error: "Unable to reserve this student access code." }, 409);
    }
  } catch {
    // A concurrent start with the same browser ID can hit the unique key.
    // The retry path below returns the already-created attempt when it matches.
    const concurrent = await env.DB.prepare(
      "SELECT * FROM attempts WHERE exam_id = ? AND client_id_hash = ?",
    ).bind(examId, clientHash).first<AttemptRow>();
    if (concurrent && concurrent.student_code_hash === codeHash && concurrent.status === "active") {
      return json({
        attempt_id: concurrent.attempt_id,
        exam_id: examId,
        started_at: concurrent.started_at,
        expires_at: concurrent.expires_at,
        time_limit_minutes: exam.time_limit_minutes,
        status: "active",
        resumed: true,
        student_name: concurrent.student_name,
        answers: JSON.parse(concurrent.answers_json || "{}"),
        violations: concurrent.violations,
      });
    }
    return json({ error: "This browser or student access code has already been used." }, 409);
  }

  return json({
    attempt_id: attemptId,
    exam_id: examId,
    started_at: now,
    expires_at: expiresAt,
    time_limit_minutes: exam.time_limit_minutes,
    status: "active",
    resumed: false,
    student_name: payload.student_name,
    answers: {},
    violations: 0,
  }, 201);
}

async function studentHeartbeat(examId: string, attemptId: string, request: Request, env: Env): Promise<Response> {
  let raw: unknown;
  try { raw = await request.json(); } catch { return json({ error: "Invalid JSON body." }, 400); }
  const payload = parseAnswerPayload(raw);
  if (!payload) return json({ error: "Invalid answer synchronization payload." }, 400);

  const attempt = await fetchAttempt(examId, attemptId, env);
  if (!attempt) return json({ error: "Attempt not found." }, 404);
  if (attempt.status === "submitted") return json({ status: "submitted", result: attemptResult(attempt) });

  const exam = await env.DB.prepare(
    "SELECT status FROM exams WHERE exam_id = ?",
  ).bind(examId).first<{ status: string }>();
  const now = Math.floor(Date.now() / 1000);
  if (attempt.expires_at <= now || exam?.status === "ended" || exam?.status === "completed") {
    const saved = JSON.parse(attempt.answers_json || "{}") as Record<string, string>;
    const answers = attempt.expires_at <= now && exam?.status === "open" ? payload.answers : saved;
    const violations = attempt.expires_at <= now && exam?.status === "open"
      ? Math.max(attempt.violations, payload.violations)
      : attempt.violations;
    const result = await finalizeAttempt(
      examId, attemptId, answers, violations, true, env,
      exam?.status !== "open",
    );
    return json({ status: "submitted", result: result ? attemptResult(result) : null });
  }

  const questions = await loadGradingQuestions(examId, env);
  const allowedIds = new Set(questions.map((question) => String(question.question_id)));
  if (Object.keys(payload.answers).some((key) => !allowedIds.has(key))) {
    return json({ error: "Answer payload contains an unknown question." }, 400);
  }
  const result = await env.DB.prepare(
    "UPDATE attempts SET answers_json = ?, questions_attempted = ?, violations = MAX(violations, ?), last_seen_at = ? WHERE attempt_id = ? AND exam_id = ? AND status = 'active' AND expires_at > ? AND EXISTS (SELECT 1 FROM exams WHERE exam_id = ? AND status = 'open') RETURNING last_seen_at",
  ).bind(
    JSON.stringify(payload.answers),
    Object.values(payload.answers).filter((answer) => answer.trim().length > 0).length,
    payload.violations, now, attemptId, examId, now, examId,
  ).first<{ last_seen_at: number }>();
  if (!result) {
    const latest = await fetchAttempt(examId, attemptId, env);
    if (latest?.status === "submitted") return json({ status: "submitted", result: attemptResult(latest) });
    return json({ error: "This exam attempt is no longer accepting updates." }, 410);
  }
  return json({ status: "active", last_seen_at: result.last_seen_at });
}

async function submitStudentAttempt(examId: string, attemptId: string, request: Request, env: Env): Promise<Response> {
  let raw: unknown;
  try { raw = await request.json(); } catch { return json({ error: "Invalid JSON body." }, 400); }
  const payload = parseAnswerPayload(raw);
  if (!payload) return json({ error: "Invalid submission payload." }, 400);

  const attempt = await fetchAttempt(examId, attemptId, env);
  if (!attempt) return json({ error: "Attempt not found." }, 404);
  if (attempt.status === "submitted") return json(attemptResult(attempt));

  const questions = await loadGradingQuestions(examId, env);
  const allowedIds = new Set(questions.map((question) => String(question.question_id)));
  if (Object.keys(payload.answers).some((key) => !allowedIds.has(key))) {
    return json({ error: "Answer payload contains an unknown question." }, 400);
  }

  const exam = await env.DB.prepare("SELECT status FROM exams WHERE exam_id = ?")
    .bind(examId).first<{ status: string }>();
  const expired = attempt.expires_at <= Math.floor(Date.now() / 1000);
  const ended = exam?.status !== "open";
  const result = await finalizeAttempt(
    examId, attemptId, payload.answers, Math.max(attempt.violations, payload.violations),
    payload.auto_submitted || expired || ended, env, ended,
  );
  if (!result) return json({ error: "Unable to finalize this exam attempt." }, 503);
  if (result.status === "active") {
    const latestExam = await env.DB.prepare("SELECT status FROM exams WHERE exam_id = ?")
      .bind(examId).first<{ status: string }>();
    if (latestExam?.status !== "open") {
      const latestAttempt = await fetchAttempt(examId, attemptId, env);
      let savedAnswers: Record<string, string> = {};
      try {
        const parsed = JSON.parse(latestAttempt?.answers_json || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) savedAnswers = parsed;
      } catch { /* close using the last durable answer set */ }
      const closedResult = await finalizeAttempt(
        examId, attemptId, savedAnswers, latestAttempt?.violations || 0, true, env, true,
      );
      if (closedResult) return json(attemptResult(closedResult));
    }
  }
  return json(attemptResult(result));
}

async function finalizeExpiredAttempts(examId: string, env: Env, forceClose = false): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const rows = await env.DB.prepare(
    "SELECT attempt_id, answers_json, violations FROM attempts WHERE exam_id = ? AND status = 'active' AND (? = 1 OR expires_at <= ?)",
  ).bind(examId, forceClose ? 1 : 0, now).all<{
    attempt_id: string; answers_json: string; violations: number;
  }>();
  for (const row of rows.results || []) {
    let answers: Record<string, string> = {};
    try {
      const parsed = JSON.parse(row.answers_json || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) answers = parsed;
    } catch { /* corrupt autosave is finalized as unanswered */ }
    await finalizeAttempt(examId, row.attempt_id, answers, row.violations, true, env, forceClose);
  }
}

async function getStudentExam(examId: string, env: Env): Promise<Response> {
  const exam = await env.DB.prepare(
    "SELECT exam_id, title, time_limit_minutes, max_students, status FROM exams WHERE exam_id = ?",
  ).bind(examId).first<{
    exam_id: string; title: string; time_limit_minutes: number;
    max_students: number; status: string;
  }>();
  if (!exam) return json({ error: "Exam session not found." }, 404);
  await finalizeExpiredAttempts(examId, env, exam.status !== "open");

  const [attempts, questionRows] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS total FROM attempts WHERE exam_id = ?")
      .bind(examId).first<{ total: number }>(),
    env.DB.prepare(
      "SELECT question_id, text, type, options_json FROM questions WHERE exam_id = ? ORDER BY question_id",
    ).bind(examId).all<{
      question_id: number; text: string; type: string; options_json: string | null;
    }>(),
  ]);
  const started = Number(attempts?.total || 0);
  return json({
    exam_id: exam.exam_id,
    title: exam.title,
    time_limit_minutes: exam.time_limit_minutes,
    question_count: questionRows.results?.length || 0,
    max_students: exam.max_students,
    attempts_started: started,
    accepting_attempts: exam.status === "open" && started < exam.max_students,
    status: exam.status,
    questions: (questionRows.results || []).map((question) => ({
      id: question.question_id,
      text: question.text,
      type: question.type,
      options: question.options_json ? JSON.parse(question.options_json) : null,
    })),
  });
}

async function listExams(request: Request, env: Env): Promise<Response> {
  const teacher = await authenticateTeacher(request, env);
  if (!teacher) return json({ error: "Valid tenant gateway authorization is required." }, 401);
  const query = teacher.role === "owner" || teacher.role === "institution_admin"
    ? "SELECT exam_id, title, time_limit_minutes, max_students, status, created_by_user_id, created_at, completed_at, ended_at FROM exams ORDER BY created_at DESC LIMIT 200"
    : "SELECT exam_id, title, time_limit_minutes, max_students, status, created_by_user_id, created_at, completed_at, ended_at FROM exams WHERE created_by_user_id = ? ORDER BY created_at DESC LIMIT 200";
  const statement = env.DB.prepare(query);
  const result = teacher.role === "owner" || teacher.role === "institution_admin"
    ? await statement.all()
    : await statement.bind(teacher.userId).all();
  return json({ exams: result.results || [] });
}

async function getExamResults(request: Request, examId: string, env: Env): Promise<Response> {
  const teacher = await authenticateTeacher(request, env);
  if (!teacher) return json({ error: "Valid tenant gateway authorization is required." }, 401);
  const admin = teacher.role === "owner" || teacher.role === "institution_admin";
  const exam = await env.DB.prepare(
    "SELECT exam_id, title, status, max_students, created_by_user_id FROM exams WHERE exam_id = ?",
  ).bind(examId).first<{ exam_id: string; title: string; status: string; max_students: number; created_by_user_id: string }>();
  if (!exam) return json({ error: "Exam session not found." }, 404);
  if (!admin && exam.created_by_user_id !== teacher.userId) return json({ error: "Exam access denied." }, 403);
  await finalizeExpiredAttempts(examId, env, exam.status !== "open");

  const rows = await env.DB.prepare(
    "SELECT attempt_id, student_name, status, started_at, expires_at, last_seen_at, questions_attempted, correct_answers, wrong_answers, score, total_gradable, percentage, violations, auto_submitted, submitted_at FROM attempts WHERE exam_id = ? ORDER BY started_at ASC",
  ).bind(examId).all();
  const submissions = rows.results || [];
  const submitted = submissions.filter((item: Record<string, unknown>) => item.status === "submitted").length;
  return json({
    exam_id: exam.exam_id,
    title: exam.title,
    status: exam.status,
    max_students: exam.max_students,
    attempts_started: submissions.length,
    attempts_submitted: submitted,
    attempts_active: submissions.length - submitted,
    tracking_active: exam.status === "open",
    submissions,
    updated_at: Math.floor(Date.now() / 1000),
  });
}

async function endExam(request: Request, examId: string, env: Env): Promise<Response> {
  const teacher = await authenticateTeacher(request, env);
  if (!teacher) return json({ error: "Valid tenant gateway authorization is required." }, 401);
  const admin = teacher.role === "owner" || teacher.role === "institution_admin";
  const now = Math.floor(Date.now() / 1000);
  const result = await env.DB.prepare(
    "UPDATE exams SET status = 'ended', ended_at = ? WHERE exam_id = ? AND status = 'open' AND (created_by_user_id = ? OR ? = 1) RETURNING exam_id",
  ).bind(now, examId, teacher.userId, admin ? 1 : 0).first<{ exam_id: string }>();
  if (!result) return json({ error: "Exam not found, already closed, or access denied." }, 404);
  // Stop new writes first, then finalize from the last server-acknowledged answers.
  await finalizeExpiredAttempts(examId, env, true);
  return json({ ended: true, examId });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/health") {
      try {
        await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
        return json({ status: "ok", service: "examshield-tenant-worker", tenantId: env.TENANT_ID, database: "reachable" });
      } catch {
        return json({ status: "degraded", service: "examshield-tenant-worker", tenantId: env.TENANT_ID, database: "unavailable" }, 503);
      }
    }

    if (request.method === "POST" && url.pathname === "/api/v1/exam/create") {
      try { return await createExam(request, env); }
      catch { return json({ error: "Unable to create exam." }, 503); }
    }
    if (request.method === "GET" && url.pathname === "/api/v1/exams") {
      try { return await listExams(request, env); }
      catch { return json({ error: "Unable to list exams." }, 503); }
    }

    const startMatch = url.pathname.match(/^\/api\/v1\/exam\/([A-Za-z0-9_-]{1,128})\/start$/);
    if (request.method === "POST" && startMatch) {
      try { return await startStudentAttempt(startMatch[1], request, env); }
      catch { return json({ error: "Unable to start this exam attempt." }, 503); }
    }

    const attemptActionMatch = url.pathname.match(/^\/api\/v1\/exam\/([A-Za-z0-9_-]{1,128})\/attempt\/([A-Za-z0-9_-]{16,128})\/(heartbeat|submit)$/);
    if (attemptActionMatch && request.method === "POST") {
      const [, examId, attemptId, action] = attemptActionMatch;
      try {
        return action === "heartbeat"
          ? await studentHeartbeat(examId, attemptId, request, env)
          : await submitStudentAttempt(examId, attemptId, request, env);
      } catch {
        return json({ error: "Unable to synchronize this exam attempt." }, 503);
      }
    }

    const resultsMatch = url.pathname.match(/^\/api\/v1\/exam\/([A-Za-z0-9_-]{1,128})\/results$/);
    if (request.method === "GET" && resultsMatch) {
      try { return await getExamResults(request, resultsMatch[1], env); }
      catch { return json({ error: "Unable to load exam results." }, 503); }
    }

    const endMatch = url.pathname.match(/^\/api\/v1\/exam\/([A-Za-z0-9_-]{1,128})\/end$/);
    if (request.method === "POST" && endMatch) {
      try { return await endExam(request, endMatch[1], env); }
      catch { return json({ error: "Unable to close exam." }, 503); }
    }

    const studentExamMatch = url.pathname.match(/^\/api\/v1\/exam\/([A-Za-z0-9_-]{1,128})$/);
    if (request.method === "GET" && studentExamMatch) {
      try { return await getStudentExam(studentExamMatch[1], env); }
      catch { return json({ error: "Unable to load exam." }, 503); }
    }

    return json({ error: "Not found." }, 404);
  },
};
