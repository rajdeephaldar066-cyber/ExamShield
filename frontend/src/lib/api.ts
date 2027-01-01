export type QuestionType = "multiple_choice" | "text";

export interface TeacherQuestion {
  id: number;
  text: string;
  type: QuestionType;
  options: string[] | null;
  correct_answer: string;
}

export interface ExamDraft {
  title: string;
  time_limit_minutes: number;
  questions: TeacherQuestion[];
}

export interface PublishedExamResponse {
  exam_id: string;
  title: string;
  status: string;
  max_students: number;
  teacher_token: string;
  created_at: number;
  student_codes: string[];
}

export interface StudentQuestion {
  id: number;
  text: string;
  type: QuestionType;
  options: string[] | null;
}

export interface StudentExamData {
  exam_id: string;
  title: string;
  time_limit_minutes: number;
  question_count: number;
  max_students: number;
  attempts_started: number;
  accepting_attempts: boolean;
  status: "open" | "completed" | string;
  questions: StudentQuestion[];
}

export interface AttemptStartResponse {
  attempt_id: string;
  exam_id: string;
  started_at: number;
  expires_at: number;
  time_limit_minutes: number;
  status: "active" | string;
  resumed: boolean;
  student_name?: string;
  answers?: Record<string, string>;
  violations?: number;
}

export interface SubmissionResult {
  attempt_id: string;
  student_name: string;
  status: "active" | "submitted" | string;
  started_at: number;
  expires_at: number;
  last_seen_at: number;
  questions_attempted: number;
  correct_answers: number | null;
  wrong_answers: number | null;
  score: number | null;
  total_gradable: number | null;
  percentage: number | null;
  violations: number;
  auto_submitted: boolean;
  submitted_at: number | null;
}

export interface ExamResults {
  exam_id: string;
  title: string;
  status: string;
  max_students: number;
  attempts_started: number;
  attempts_submitted: number;
  attempts_active: number;
  tracking_active: boolean;
  submissions: SubmissionResult[];
  updated_at: number;
}

export function normalizeApiBaseUrl(value: string): string {
  const cleaned = value.trim().replace(/\/+$/, "");
  if (!cleaned) {
    throw new Error("Enter the teacher server's HTTPS address.");
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error("The teacher server address must be a complete URL, including https://.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("The teacher server address must use HTTP or HTTPS.");
  }

  if (
    typeof window !== "undefined" &&
    window.location.protocol === "https:" &&
    parsed.protocol !== "https:"
  ) {
    throw new Error(
      "The ExamShield website is HTTPS, so the teacher server must also have an HTTPS address. Use the secure tunnel URL."
    );
  }

  return parsed.toString().replace(/\/+$/, "");
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = "Request failed (" + res.status + ")";
    try {
      const data = await res.json();
      if (data?.detail) {
        detail =
          typeof data.detail === "string"
            ? data.detail
            : JSON.stringify(data.detail);
      }
    } catch {
      // Ignore non-JSON error bodies.
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export async function checkTeacherServer(apiBaseUrl: string): Promise<{
  status: string;
  service: string;
  active_attempts: number;
}> {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const res = await fetch(base + "/health", { cache: "no-store" });
  return handleResponse(res);
}

export async function publishExam(
  draft: ExamDraft,
  maxStudents: number,
  apiBaseUrl: string
): Promise<PublishedExamResponse> {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const res = await fetch(base + "/api/v1/exam/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...draft, max_students: maxStudents }),
  });
  return handleResponse(res);
}

export async function getStudentExam(
  examId: string,
  apiBaseUrl: string
): Promise<StudentExamData> {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const res = await fetch(base + "/api/v1/exam/" + encodeURIComponent(examId), {
    cache: "no-store",
  });
  return handleResponse(res);
}

export async function startStudentAttempt(
  examId: string,
  studentName: string,
  clientId: string,
  accessCode: string,
  apiBaseUrl: string
): Promise<AttemptStartResponse> {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const res = await fetch(
    base + "/api/v1/exam/" + encodeURIComponent(examId) + "/start",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ student_name: studentName, client_id: clientId, access_code: accessCode }),
    }
  );
  return handleResponse(res);
}

export async function sendStudentHeartbeat(
  examId: string,
  attemptId: string,
  answers: Record<string, string>,
  violations: number,
  apiBaseUrl: string
): Promise<{ status: string; last_seen_at?: number; result?: SubmissionResult }> {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const res = await fetch(
    base + "/api/v1/exam/" + encodeURIComponent(examId) +
      "/attempt/" + encodeURIComponent(attemptId) + "/heartbeat",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers, violations }),
    }
  );
  return handleResponse(res);
}

export async function submitStudentExam(
  examId: string,
  attemptId: string,
  payload: {
    answers: Record<string, string>;
    violations: number;
    auto_submitted: boolean;
  },
  apiBaseUrl: string
): Promise<SubmissionResult> {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const res = await fetch(
    base + "/api/v1/exam/" + encodeURIComponent(examId) +
      "/attempt/" + encodeURIComponent(attemptId) + "/submit",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return handleResponse(res);
}

export async function getExamResults(
  examId: string,
  teacherToken: string,
  apiBaseUrl: string
): Promise<ExamResults> {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const res = await fetch(
    base + "/api/v1/exam/" + encodeURIComponent(examId) + "/results",
    {
      cache: "no-store",
      headers: { Authorization: "Bearer " + teacherToken },
    }
  );
  return handleResponse(res);
}
