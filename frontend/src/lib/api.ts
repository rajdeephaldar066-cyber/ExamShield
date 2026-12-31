export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, "") ||
  "http://localhost:8000";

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
  status: string;
  message: string;
  share_path?: string;
  exam_data?: ExamDraft;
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
  questions: StudentQuestion[];
  question_count: number;
}

export interface AttemptStartResponse {
  attempt_id: string;
  exam_id: string;
  started_at: number;
  expires_at: number;
  time_limit_minutes: number;
}

export interface SubmissionResult {
  attempt_id: string;
  exam_id: string;
  student_name: string;
  score: number;
  total_gradable: number;
  percentage: number;
  violations: number;
  auto_submitted: boolean;
  submitted_at: number;
  message?: string;
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) {
        detail =
          typeof data.detail === "string"
            ? data.detail
            : JSON.stringify(data.detail);
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export async function getConfigStatus(): Promise<{
  api_key_configured: boolean;
  env_file_exists: boolean;
}> {
  const res = await fetch(`${API_BASE_URL}/api/v1/config/status`);
  return handleResponse(res);
}

export async function setBackendApiKey(apiKey: string): Promise<{
  status: string;
  api_key_configured: boolean;
  message: string;
}> {
  const res = await fetch(`${API_BASE_URL}/api/v1/config/set-api-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: apiKey }),
  });
  return handleResponse(res);
}

export async function parseExamFile(
  file: File,
  timeLimitMinutes: number
): Promise<ExamDraft> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("time_limit_minutes", String(timeLimitMinutes));
  const res = await fetch(`${API_BASE_URL}/api/v1/exam/parse-file`, {
    method: "POST",
    body: formData,
  });
  return handleResponse(res);
}

export async function parseExamText(rawText: string): Promise<ExamDraft> {
  const res = await fetch(`${API_BASE_URL}/api/v1/exam/parse`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ raw_text: rawText }),
  });
  return handleResponse(res);
}

export async function publishExam(
  draft: ExamDraft
): Promise<PublishedExamResponse> {
  const res = await fetch(`${API_BASE_URL}/api/v1/exam/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  return handleResponse(res);
}

export async function getExamResults(examId: string): Promise<{
  exam_id: string;
  title: string;
  submissions: SubmissionResult[];
}> {
  const res = await fetch(`${API_BASE_URL}/api/v1/exam/${examId}/results`);
  return handleResponse(res);
}

export async function getStudentExam(examId: string): Promise<StudentExamData> {
  const res = await fetch(`${API_BASE_URL}/api/v1/exam/${examId}`);
  return handleResponse(res);
}

export async function startStudentAttempt(
  examId: string,
  studentName: string
): Promise<AttemptStartResponse> {
  const res = await fetch(`${API_BASE_URL}/api/v1/exam/${examId}/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ student_name: studentName }),
  });
  return handleResponse(res);
}

export async function logViolation(
  examId: string,
  attemptId: string,
  reason: string
): Promise<{ status: string; total_violations: number }> {
  const res = await fetch(`${API_BASE_URL}/api/v1/exam/${examId}/violation`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ attempt_id: attemptId, reason }),
  });
  return handleResponse(res);
}

export async function submitStudentExam(
  examId: string,
  payload: {
    attempt_id: string | null;
    student_name: string;
    answers: Record<string, string>;
    violations: number;
    auto_submitted: boolean;
  }
): Promise<SubmissionResult> {
  const res = await fetch(`${API_BASE_URL}/api/v1/exam/${examId}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse(res);
}
