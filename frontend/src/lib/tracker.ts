export const TRACKER_BASE_URL =
  process.env.NEXT_PUBLIC_TRACKER_URL?.replace(/\/+$/, "") || "";

export function isTrackerEnabled(): boolean {
  return Boolean(TRACKER_BASE_URL);
}

export async function registerTrackedExam(bundle: {
  exam_id: string;
  title: string;
  time_limit_minutes: number;
  questions: unknown[];
  max_students?: number;
}): Promise<boolean> {
  if (!TRACKER_BASE_URL) return false;
  try {
    const res = await fetch(
      `${TRACKER_BASE_URL}/api/v1/tracker/sessions/${encodeURIComponent(
        bundle.exam_id
      )}/register`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: bundle.title,
          total_questions: bundle.questions.length,
          time_limit_minutes: bundle.time_limit_minutes,
          max_students: bundle.max_students ?? 9999,
        }),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export interface HeartbeatPayload {
  attempt_id: string;
  student_name: string;
  status: "active" | "submitted" | "expired";
  answered: number;
  total: number;
  violations: number;
  remaining_seconds: number;
  current_question: number;
}

export async function sendTrackerHeartbeat(
  examId: string,
  payload: HeartbeatPayload
): Promise<boolean> {
  if (!TRACKER_BASE_URL) return false;
  try {
    const res = await fetch(
      `${TRACKER_BASE_URL}/api/v1/tracker/sessions/${encodeURIComponent(
        examId
      )}/heartbeat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true,
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function reportTrackerSubmission(
  examId: string,
  payload: {
    attempt_id: string;
    student_name: string;
    score: number;
    total: number;
    percentage: number;
    violations: number;
    auto_submitted: boolean;
  }
): Promise<boolean> {
  if (!TRACKER_BASE_URL) return false;
  try {
    const res = await fetch(
      `${TRACKER_BASE_URL}/api/v1/tracker/sessions/${encodeURIComponent(
        examId
      )}/submit`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true,
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export interface TrackedAttempt {
  attempt_id: string;
  student_name: string;
  status: string;
  online: boolean;
  answered: number;
  total: number;
  progress_pct: number;
  violations: number;
  remaining_seconds: number;
  current_question: number;
  score: number;
  percentage: number;
  auto_submitted: boolean;
  started_at: number;
  last_seen: number;
  submitted_at: number | null;
}

export interface TrackerStatusResponse {
  exam_id: string;
  title: string;
  total_questions: number;
  time_limit_minutes: number;
  server_time: number;
  online_count: number;
  submitted_count: number;
  total_attempts: number;
  attempts: TrackedAttempt[];
}

export async function getTrackerStatus(
  examId: string
): Promise<TrackerStatusResponse> {
  if (!TRACKER_BASE_URL) {
    throw new Error("Tracker backend URL is not configured.");
  }
  const res = await fetch(
    `${TRACKER_BASE_URL}/api/v1/tracker/sessions/${encodeURIComponent(
      examId
    )}/status`
  );
  if (!res.ok) {
    throw new Error(`Tracker request failed (${res.status})`);
  }
  return res.json();
}
