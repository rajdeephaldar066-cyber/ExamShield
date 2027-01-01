"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import LockdownWrapper from "@/components/LockdownWrapper";
import {
  AttemptStartResponse,
  StudentExamData,
  SubmissionResult,
  getStudentExam,
  normalizeApiBaseUrl,
  sendStudentHeartbeat,
  startStudentAttempt,
  submitStudentExam,
} from "@/lib/api";

const MAX_VIOLATIONS = 3;
const HEARTBEAT_INTERVAL_MS = 30_000;

interface SavedProgress {
  studentName: string;
  answers: Record<string, string>;
  expiresAt: number;
  violations: number;
  attemptId: string;
}

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return String(mins).padStart(2, "0") + ":" + String(secs).padStart(2, "0");
}

function getClientId(): string {
  const key = "examshield_client_id";
  try {
    const existing = window.localStorage.getItem(key);
    if (existing && existing.length >= 16) return existing;
    const created =
      typeof window.crypto?.randomUUID === "function"
        ? window.crypto.randomUUID()
        : "client_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2);
    window.localStorage.setItem(key, created);
    return created;
  } catch {
    return "client_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2);
  }
}

function hasSubmittedCookie(examId: string): boolean {
  if (typeof document === "undefined") return false;
  const cookie = document.cookie
    .split("; ")
    .find((row) => row.startsWith("exam_" + examId + "="));
  if (cookie && cookie.split("=")[1] === "submitted") return true;
  try {
    return window.localStorage.getItem("exam_" + examId + "_submitted") === "true";
  } catch {
    return false;
  }
}

function markSubmitted(examId: string): void {
  document.cookie =
    "exam_" + examId + "=submitted; max-age=604800; path=/; SameSite=Lax";
  try {
    window.localStorage.setItem("exam_" + examId + "_submitted", "true");
    window.localStorage.removeItem("exam_" + examId + "_progress");
  } catch {
    // Ignore storage errors.
  }
}

function readSavedProgress(examId: string): SavedProgress | null {
  try {
    const raw = window.localStorage.getItem("exam_" + examId + "_progress");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedProgress>;
    if (
      typeof parsed.studentName !== "string" ||
      !parsed.answers ||
      typeof parsed.answers !== "object" ||
      typeof parsed.expiresAt !== "number" ||
      typeof parsed.violations !== "number" ||
      typeof parsed.attemptId !== "string"
    ) {
      return null;
    }
    if (parsed.expiresAt <= Date.now() / 1000) return null;
    return parsed as SavedProgress;
  } catch {
    return null;
  }
}

function StudentExamContent() {
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [connectionMsg, setConnectionMsg] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [exam, setExam] = useState<StudentExamData | null>(null);
  const [examId, setExamId] = useState("");
  const [apiBaseUrl, setApiBaseUrl] = useState("");

  const [stage, setStage] = useState<"intro" | "active" | "submitted">("intro");
  const [studentName, setStudentName] = useState("");
  const [accessCode, setAccessCode] = useState("");
  const [resumedSession, setResumedSession] = useState(false);
  const [starting, setStarting] = useState(false);
  const [attemptId, setAttemptId] = useState("");
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);

  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [violations, setViolations] = useState(0);
  const [result, setResult] = useState<SubmissionResult | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submittedRef = useRef(false);
  const submittingRef = useRef(false);
  const answersRef = useRef<Record<string, string>>({});
  const violationsRef = useRef(0);
  const clientIdRef = useRef("");

  answersRef.current = answers;
  violationsRef.current = violations;

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const id = params.get("id") || "";
        const rawApi = params.get("api") || "";
        if (!id || !rawApi) {
          throw new Error(
            "This exam link is incomplete. Ask your teacher for the current student link."
          );
        }

        const api = normalizeApiBaseUrl(rawApi);
        clientIdRef.current = getClientId();

        const saved = readSavedProgress(id);
        if (saved) {
          setStudentName(saved.studentName);
          setAnswers(saved.answers);
          setExpiresAt(saved.expiresAt);
          setViolations(saved.violations);
          setAttemptId(saved.attemptId);
          setResumedSession(true);
        }

        const data = await getStudentExam(id, api);
        if (cancelled) return;

        setExamId(id);
        setApiBaseUrl(api);
        setExam(data);

        if (hasSubmittedCookie(id)) {
          setBlocked(true);
        }
        if (data.status !== "open" && !saved) {
          setErrorMsg("This exam session has already been completed.");
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error ? err.message : "Could not load this exam."
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = useCallback(
    async (autoSubmitted: boolean, overrideViolations?: number) => {
      if (!exam || !examId || !apiBaseUrl || !attemptId || submittedRef.current || submittingRef.current) {
        return;
      }

      submittingRef.current = true;
      setSubmitting(true);
      setConnectionMsg("");

      try {
        const finalResult = await submitStudentExam(
          examId,
          attemptId,
          {
            answers: answersRef.current,
            violations: overrideViolations ?? violationsRef.current,
            auto_submitted: autoSubmitted,
          },
          apiBaseUrl
        );

        submittedRef.current = true;
        markSubmitted(examId);
        setResult(finalResult);
        setStage("submitted");
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
      } catch (err) {
        setConnectionMsg(
          err instanceof Error
            ? "Submission could not reach the teacher server: " + err.message
            : "Submission could not reach the teacher server. Check the connection and try again."
        );
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [apiBaseUrl, attemptId, exam, examId]
  );

  useEffect(() => {
    if (stage !== "active" || !examId || !attemptId || !apiBaseUrl || expiresAt === null) return;

    const currentExpiry = expiresAt;
    const persist = () => {
      try {
        window.localStorage.setItem(
          "exam_" + examId + "_progress",
          JSON.stringify({
            studentName,
            answers,
            expiresAt: currentExpiry,
            violations,
            attemptId,
          } satisfies SavedProgress)
        );
      } catch {
        // Ignore storage errors; server heartbeats remain authoritative.
      }
    };
    persist();
  }, [answers, apiBaseUrl, attemptId, examId, expiresAt, stage, studentName, violations]);

  useEffect(() => {
    if (stage !== "active" || !examId || !attemptId || !apiBaseUrl) return;

    let stopped = false;
    const sendHeartbeat = async () => {
      try {
        const response = await sendStudentHeartbeat(
          examId,
          attemptId,
          answersRef.current,
          violationsRef.current,
          apiBaseUrl
        );

        if (stopped) return;
        if (response.status === "submitted" && response.result) {
          submittedRef.current = true;
          markSubmitted(examId);
          setResult(response.result);
          setStage("submitted");
          if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
          }
          return;
        }
        setConnectionMsg("");
      } catch {
        if (!stopped) {
          setConnectionMsg(
            "Connection to the teacher server is interrupted. Your answers remain saved on this device; reconnect before submitting."
          );
        }
      }
    };

    void sendHeartbeat();
    const interval = window.setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
    return () => {
      stopped = true;
      window.clearInterval(interval);
    };
  }, [apiBaseUrl, attemptId, examId, stage]);

  useEffect(() => {
    if (stage !== "active" || !expiresAt) return;

    const tick = () => {
      const seconds = Math.max(0, expiresAt - Date.now() / 1000);
      setRemainingSeconds(seconds);
      if (seconds <= 0 && !submittedRef.current) {
        void handleSubmit(true);
      }
    };

    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [expiresAt, handleSubmit, stage]);

  const handleStartExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exam || !studentName.trim() || !accessCode.trim() || !examId || !apiBaseUrl) {
      setErrorMsg("Enter your full name and student access code before starting.");
      return;
    }

    setErrorMsg("");
    setConnectionMsg("");
    setStarting(true);

    try {
      const started: AttemptStartResponse = await startStudentAttempt(
        examId,
        studentName.trim(),
        clientIdRef.current || getClientId(),
        accessCode.trim(),
        apiBaseUrl
      );

      if (started.student_name) setStudentName(started.student_name);
      if (started.answers) setAnswers(started.answers);
      if (typeof started.violations === "number") setViolations(started.violations);
      setAttemptId(started.attempt_id);
      setExpiresAt(started.expires_at);
      setRemainingSeconds(Math.max(0, started.expires_at - Date.now() / 1000));
      setResumedSession(started.resumed);
      setStage("active");

      try {
        window.localStorage.setItem(
          "exam_" + examId + "_progress",
          JSON.stringify({
            studentName: studentName.trim(),
            answers,
            expiresAt: started.expires_at,
            violations,
            attemptId: started.attempt_id,
          } satisfies SavedProgress)
        );
      } catch {
        // The server still holds the attempt.
      }

      if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not register an attempt with the teacher server."
      );
    } finally {
      setStarting(false);
    }
  };

  const handleViolation = useCallback((_reason: string, count: number) => {
    setViolations(count);
  }, []);

  const handleMaxViolations = useCallback(() => {
    void handleSubmit(true, MAX_VIOLATIONS);
  }, [handleSubmit]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <p className="text-sm font-medium text-slate-600">Connecting to the teacher server...</p>
      </div>
    );
  }

  if (blocked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md rounded-2xl border border-amber-200 bg-white p-8 text-center shadow-sm">
          <h1 className="text-xl font-bold text-slate-900">Already Completed</h1>
          <p className="mt-2 text-sm text-slate-600">
            This browser has already submitted this exam. Retakes are blocked.
          </p>
        </div>
      </div>
    );
  }

  if (errorMsg && !exam) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-bold text-slate-900">Exam Unavailable</h1>
          <p className="mt-2 text-sm text-rose-700">{errorMsg}</p>
        </div>
      </div>
    );
  }

  if (!exam) return null;

  if (stage === "intro") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
          <div className="flex items-center gap-2 text-indigo-600">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-xs font-bold text-white">
              ES
            </span>
            <span className="text-xs font-semibold uppercase tracking-wider">
              Protected Exam Session
            </span>
          </div>

          <h1 className="mt-4 text-2xl font-bold text-slate-900">{exam.title}</h1>

          {resumedSession && (
            <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs font-medium text-indigo-800">
              Previous session recovered. Your saved answers and timer will resume.
            </div>
          )}

          <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-sm">
            <div>
              <p className="text-xs text-slate-500">Questions</p>
              <p className="font-semibold text-slate-900">{exam.question_count}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Time Limit</p>
              <p className="font-semibold text-slate-900">{exam.time_limit_minutes} minutes</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Registered attempts</p>
              <p className="font-semibold text-slate-900">{exam.attempts_started}/{exam.max_students}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Session status</p>
              <p className="font-semibold text-slate-900">{exam.status === "open" ? "Open" : "Completed"}</p>
            </div>
          </div>

          <ul className="mt-4 space-y-1.5 text-xs text-slate-600">
            <li>• Fullscreen mode is required while taking this exam.</li>
            <li>• Tab switches, focus loss and fullscreen exits are logged.</li>
            <li>• Reaching {MAX_VIOLATIONS} violations automatically submits your exam.</li>
            <li>• Your progress is sent to the teacher server every 30 seconds.</li>
          </ul>

          {errorMsg && (
            <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {errorMsg}
            </div>
          )}

          {exam.status !== "open" && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              This exam session has been completed and is no longer accepting attempts.
            </div>
          )}

          <form onSubmit={handleStartExam} className="mt-6 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700">Your Full Name</label>
              <input
                type="text"
                required
                maxLength={100}
                value={studentName}
                onChange={(e) => setStudentName(e.target.value)}
                placeholder="Enter your full name"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Student Access Code</label>
              <input
                type="text"
                required
                minLength={8}
                maxLength={32}
                autoCapitalize="characters"
                autoComplete="off"
                value={accessCode}
                onChange={(e) => setAccessCode(e.target.value.toUpperCase().replace(/\s/g, ""))}
                placeholder="Enter the code given by your teacher"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm uppercase tracking-widest text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            <button
              type="submit"
              disabled={starting || (exam.status !== "open" && !resumedSession)}
              className="w-full rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {starting
                ? "Registering Attempt..."
                : resumedSession
                  ? "Resume Exam in Fullscreen"
                  : "Enter Fullscreen & Start Exam"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (stage === "submitted" && result) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-lg font-bold text-emerald-700">
            ✓
          </div>
          <h1 className="mt-4 text-xl font-bold text-slate-900">Exam Finished</h1>
          <p className="mt-1 text-sm text-slate-500">
            {result.auto_submitted
              ? "Your exam was automatically submitted."
              : "Your answers were submitted to the teacher server."}
          </p>

          <div className="mt-6 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-left text-sm">
            <div>
              <p className="text-xs text-slate-500">Student</p>
              <p className="font-semibold text-slate-900">{result.student_name}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Questions attempted</p>
              <p className="font-semibold text-slate-900">{result.questions_attempted}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Correct answers</p>
              <p className="font-semibold text-emerald-700">{result.correct_answers ?? 0}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Wrong answers</p>
              <p className="font-semibold text-rose-700">{result.wrong_answers ?? 0}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Grade</p>
              <p className="font-semibold text-slate-900">
                {result.score ?? 0}/{result.total_gradable ?? 0}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Percentage</p>
              <p className="font-semibold text-slate-900">{result.percentage ?? 0}%</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Violations logged</p>
              <p className="font-semibold text-slate-900">{result.violations}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Submission</p>
              <p className="font-semibold text-slate-900">Recorded by server</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const question = exam.questions[currentIdx];
  const answeredCount = Object.values(answers).filter((value) => value.trim()).length;

  return (
    <LockdownWrapper
      active={stage === "active"}
      maxViolations={MAX_VIOLATIONS}
      onViolation={handleViolation}
      onMaxViolationsReached={handleMaxViolations}
    >
      <div className="min-h-screen bg-slate-50 pb-20">
        {connectionMsg && (
          <div className="sticky top-0 z-40 bg-amber-500 px-4 py-2 text-center text-xs font-semibold text-white">
            {connectionMsg}
          </div>
        )}
        <header className="border-b border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-base font-bold text-slate-900">{exam.title}</h1>
              <p className="text-xs text-slate-500">
                {studentName} • {answeredCount}/{exam.questions.length} answered
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span
                className={
                  "rounded-full px-3 py-1 text-xs font-semibold " +
                  (violations > 0
                    ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                    : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200")
                }
              >
                Violations: {violations}/{MAX_VIOLATIONS}
              </span>
              <span
                className={
                  "rounded-lg px-3 py-1.5 font-mono text-sm font-bold " +
                  (remainingSeconds <= 60 ? "bg-rose-600 text-white" : "bg-slate-900 text-white")
                }
              >
                {formatTime(remainingSeconds)}
              </span>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-4xl px-4 py-6">
          <div className="mb-4 flex flex-wrap gap-2">
            {exam.questions.map((item, idx) => {
              const isAnswered = Boolean(answers[String(item.id)]?.trim());
              const isCurrent = idx === currentIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setCurrentIdx(idx)}
                  className={
                    "h-9 w-9 rounded-lg text-xs font-semibold transition " +
                    (isCurrent
                      ? "bg-indigo-600 text-white"
                      : isAnswered
                        ? "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300"
                        : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100")
                  }
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wide text-indigo-600">
              Question {currentIdx + 1} of {exam.questions.length}
            </p>
            <h2 className="mt-2 text-lg font-semibold leading-relaxed text-slate-900">
              {question.text}
            </h2>

            {question.type === "multiple_choice" && question.options ? (
              <div className="mt-6 space-y-3">
                {question.options.map((option, idx) => {
                  const checked = answers[String(question.id)] === option;
                  return (
                    <label
                      key={idx}
                      className={
                        "flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition " +
                        (checked
                          ? "border-indigo-400 bg-indigo-50"
                          : "border-slate-200 bg-white hover:bg-slate-50")
                      }
                    >
                      <input
                        type="radio"
                        name={"question_" + question.id}
                        value={option}
                        checked={checked}
                        onChange={(e) =>
                          setAnswers((prev) => ({
                            ...prev,
                            [String(question.id)]: e.target.value,
                          }))
                        }
                        className="mt-0.5 h-4 w-4 accent-indigo-600"
                      />
                      <span className="text-sm text-slate-800">{option}</span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <textarea
                rows={5}
                value={answers[String(question.id)] || ""}
                onChange={(e) =>
                  setAnswers((prev) => ({
                    ...prev,
                    [String(question.id)]: e.target.value,
                  }))
                }
                placeholder="Type your answer here..."
                className="mt-6 w-full rounded-xl border border-slate-300 p-4 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setCurrentIdx((idx) => Math.max(0, idx - 1))}
              disabled={currentIdx === 0}
              className="rounded-xl border border-slate-300 bg-white px-5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              ← Previous
            </button>
            <div className="flex flex-wrap gap-2">
              {currentIdx < exam.questions.length - 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    setCurrentIdx((idx) => Math.min(exam.questions.length - 1, idx + 1))
                  }
                  className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  Next →
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSubmit(false)}
                  disabled={submitting}
                  className="rounded-xl bg-emerald-600 px-6 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? "Submitting..." : "Submit Exam"}
                </button>
              )}
            </div>
          </div>
        </main>
      </div>
    </LockdownWrapper>
  );
}

export default function StudentExamPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
          <p className="text-sm font-medium text-slate-600">Loading exam...</p>
        </div>
      }
    >
      <StudentExamContent />
    </Suspense>
  );
}
