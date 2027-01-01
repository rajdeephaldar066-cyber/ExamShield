"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import LockdownWrapper from "@/components/LockdownWrapper";
import { ExamBundle, decodeExamBundle } from "@/lib/serverless";
import {
  HeartbeatPayload,
  sendTrackerHeartbeat,
  reportTrackerSubmission,
} from "@/lib/tracker";

const MAX_VIOLATIONS = 3;

interface LocalResult {
  student_name: string;
  score: number;
  total_gradable: number;
  percentage: number;
  violations: number;
  auto_submitted: boolean;
  submitted_at: number;
}

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function hasSubmittedCookie(examId: string): boolean {
  if (typeof document === "undefined") return false;
  const cookie = document.cookie
    .split("; ")
    .find((row) => row.startsWith(`exam_${examId}=`));
  if (cookie && cookie.split("=")[1] === "submitted") return true;
  try {
    return window.localStorage.getItem(`exam_${examId}_submitted`) === "true";
  } catch {
    return false;
  }
}

function markSubmitted(examId: string): void {
  document.cookie = `exam_${examId}=submitted; max-age=604800; path=/; SameSite=Lax`;
  try {
    window.localStorage.setItem(`exam_${examId}_submitted`, "true");
    window.localStorage.removeItem(`exam_${examId}_progress`);
  } catch {
    // ignore storage errors
  }
}

function StudentExamContent() {
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [blocked, setBlocked] = useState<boolean>(false);
  const [bundle, setBundle] = useState<ExamBundle | null>(null);

  const [stage, setStage] = useState<"intro" | "active" | "submitted">("intro");
  const [studentName, setStudentName] = useState<string>("");
  const [resumedSession, setResumedSession] = useState<boolean>(false);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [violations, setViolations] = useState<number>(0);
  const [result, setResult] = useState<LocalResult | null>(null);

  const submittedRef = useRef<boolean>(false);

  const attemptIdRef = useRef<string>(
    `att_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`
  );
  const heartbeatIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const sendHeartbeat = useCallback(
    (status: "active" | "submitted" | "expired") => {
      if (!bundle || stage !== "active") return;
      const payload: HeartbeatPayload = {
        attempt_id: attemptIdRef.current,
        student_name: studentName.trim() || "Student",
        status,
        answered: Object.values(answers).filter((v) => v.trim()).length,
        total: bundle.questions.length,
        violations,
        remaining_seconds: Math.max(0, Math.floor(remainingSeconds)),
        current_question: currentIdx + 1,
      };
      sendTrackerHeartbeat(bundle.exam_id, payload).catch(() => {});
    },
    [answers, bundle, currentIdx, remainingSeconds, stage, studentName, violations]
  );

  const sendResultToTracker = useCallback(
    (resultPayload: {
      score: number;
      total: number;
      percentage: number;
      violations: number;
      auto_submitted: boolean;
    }) => {
      if (!bundle) return;
      reportTrackerSubmission(bundle.exam_id, {
        attempt_id: attemptIdRef.current,
        student_name: studentName.trim() || "Student",
        score: resultPayload.score,
        total: resultPayload.total,
        percentage: resultPayload.percentage,
        violations: resultPayload.violations,
        auto_submitted: resultPayload.auto_submitted,
      }).catch(() => {});
    },
    [bundle, studentName]
  );

  useEffect(() => {
    try {
      const hash = window.location.hash || "";
      const match = hash.match(/bundle=([^&]+)/);
      if (!match) {
        setErrorMsg(
          "No exam data found in this link. Please open the full link shared by your teacher."
        );
        setLoading(false);
        return;
      }

      const decoded = decodeExamBundle(decodeURIComponent(match[1]));
      setBundle(decoded);

      if (hasSubmittedCookie(decoded.exam_id)) {
        setBlocked(true);
        setLoading(false);
        return;
      }

      // Check for crash/disconnect recovery state
      const savedRaw = window.localStorage.getItem(
        `exam_${decoded.exam_id}_progress`
      );
      if (savedRaw) {
        const saved = JSON.parse(savedRaw) as {
          studentName?: string;
          answers?: Record<string, string>;
          expiresAt?: number;
          violations?: number;
        };
        if (saved.expiresAt && saved.expiresAt > Date.now() / 1000) {
          setAnswers(saved.answers || {});
          setExpiresAt(saved.expiresAt);
          setViolations(saved.violations || 0);
          if (saved.studentName) setStudentName(saved.studentName);
          setResumedSession(true);
        } else if (saved.expiresAt) {
          window.localStorage.removeItem(`exam_${decoded.exam_id}_progress`);
        }
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not read exam link. It may be incomplete or corrupted."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const handleSubmit = useCallback(
    (autoSubmitted: boolean, overrideViolations?: number) => {
      if (!bundle || submittedRef.current) return;
      submittedRef.current = true;

      let score = 0;
      let totalGradable = 0;
      bundle.questions.forEach((q) => {
        if (q.correct_answer === "REVIEW_REQUIRED") return;
        totalGradable += 1;
        const given = String(answers[String(q.id)] || "")
          .trim()
          .toLowerCase();
        const expected = q.correct_answer.trim().toLowerCase();
        if (given && given === expected) score += 1;
      });

      const finalResult: LocalResult = {
        student_name: studentName.trim() || "Student",
        score,
        total_gradable: totalGradable,
        percentage:
          totalGradable > 0 ? Math.round((score / totalGradable) * 1000) / 10 : 0,
        violations: overrideViolations ?? violations,
        auto_submitted: autoSubmitted,
        submitted_at: Date.now(),
      };

      markSubmitted(bundle.exam_id);
      setResult(finalResult);
      setStage("submitted");

      sendResultToTracker({
        score,
        total: totalGradable,
        percentage: finalResult.percentage,
        violations: finalResult.violations,
        auto_submitted: autoSubmitted,
      });

      if (heartbeatIntervalRef.current) {
        clearInterval(heartbeatIntervalRef.current);
        heartbeatIntervalRef.current = null;
      }

      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    },
    [answers, bundle, studentName, violations]
  );

  // Save progress for crash/disconnect recovery & tick countdown timer
  useEffect(() => {
    if (stage !== "active" || !bundle || !expiresAt) return;

    // Send immediate heartbeat on exam start, then every 30 seconds
    sendHeartbeat("active");
    heartbeatIntervalRef.current = setInterval(() => {
      sendHeartbeat("active");
    }, 30000);

    return () => {
      if (heartbeatIntervalRef.current) {
        clearInterval(heartbeatIntervalRef.current);
        heartbeatIntervalRef.current = null;
      }
    };
  }, [stage, bundle, expiresAt, sendHeartbeat]);

  useEffect(() => {
    if (stage !== "active" || !bundle || !expiresAt) return;

    const persist = () => {
      try {
        window.localStorage.setItem(
          `exam_${bundle.exam_id}_progress`,
          JSON.stringify({
            studentName,
            answers,
            expiresAt,
            violations,
          })
        );
      } catch {
        // ignore storage errors
      }
    };

    persist();

    const tick = () => {
      const secs = Math.max(0, expiresAt - Date.now() / 1000);
      setRemainingSeconds(secs);
      if (secs <= 0 && !submittedRef.current) {
        handleSubmit(true);
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [answers, bundle, expiresAt, handleSubmit, stage, studentName, violations]);

  const handleStartExam = (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundle) return;
    if (!studentName.trim()) {
      setErrorMsg("Please enter your full name to begin.");
      return;
    }

    setErrorMsg("");
    const nextExpiry =
      expiresAt && expiresAt > Date.now() / 1000
        ? expiresAt
        : Date.now() / 1000 + bundle.time_limit_minutes * 60;

    setExpiresAt(nextExpiry);
    setRemainingSeconds(Math.max(0, nextExpiry - Date.now() / 1000));
    setStage("active");

    if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  };

  const handleViolation = useCallback((_reason: string, count: number) => {
    setViolations(count);
  }, []);

  const handleMaxViolations = useCallback(() => {
    handleSubmit(true, MAX_VIOLATIONS);
  }, [handleSubmit]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <p className="text-sm font-medium text-slate-600">Loading exam...</p>
      </div>
    );
  }

  if (blocked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md rounded-2xl border border-amber-200 bg-white p-8 text-center shadow-sm">
          <h1 className="text-xl font-bold text-slate-900">
            Already Completed
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            This device has already submitted this exam. Retakes are blocked.
          </p>
        </div>
      </div>
    );
  }

  if (errorMsg && !bundle) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-bold text-slate-900">Exam Unavailable</h1>
          <p className="mt-2 text-sm text-rose-700">{errorMsg}</p>
        </div>
      </div>
    );
  }

  if (!bundle) return null;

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

          <h1 className="mt-4 text-2xl font-bold text-slate-900">
            {bundle.title}
          </h1>

          {resumedSession && (
            <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs font-medium text-indigo-800">
              Previous session recovered! Your answers and remaining timer will
              continue from where you left off.
            </div>
          )}

          <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-sm">
            <div>
              <p className="text-xs text-slate-500">Questions</p>
              <p className="font-semibold text-slate-900">
                {bundle.questions.length}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Time Limit</p>
              <p className="font-semibold text-slate-900">
                {bundle.time_limit_minutes} minutes
              </p>
            </div>
          </div>

          <ul className="mt-4 space-y-1.5 text-xs text-slate-600">
            <li>• Fullscreen mode is required while taking this exam.</li>
            <li>
              • Switching tabs, minimizing, or exiting fullscreen logs a
              violation.
            </li>
            <li>
              • Reaching {MAX_VIOLATIONS} violations automatically submits your
              exam.
            </li>
            <li>• Copy, cut, paste, and right-click are disabled.</li>
          </ul>

          {errorMsg && (
            <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleStartExam} className="mt-6 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Your Full Name
              </label>
              <input
                type="text"
                required
                value={studentName}
                onChange={(e) => setStudentName(e.target.value)}
                placeholder="Enter your full name"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            <button
              type="submit"
              className="w-full rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700"
            >
              {resumedSession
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
          <h1 className="mt-4 text-xl font-bold text-slate-900">
            Exam Finished
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {result.auto_submitted
              ? "Your exam was automatically submitted."
              : "Your score was evaluated immediately on this device."}
          </p>

          <div className="mt-6 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-left text-sm">
            <div>
              <p className="text-xs text-slate-500">Student</p>
              <p className="font-semibold text-slate-900">
                {result.student_name}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Score</p>
              <p className="font-semibold text-slate-900">
                {result.score}/{result.total_gradable} ({result.percentage}%)
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Violations Logged</p>
              <p
                className={`font-semibold ${
                  result.violations > 0 ? "text-rose-600" : "text-emerald-700"
                }`}
              >
                {result.violations}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Status</p>
              <p className="font-semibold text-slate-900">Recorded</p>
            </div>
          </div>

          <p className="mt-4 text-xs text-slate-500">
            Take a screenshot of this scorecard if your teacher asks for proof.
          </p>
        </div>
      </div>
    );
  }

  const q = bundle.questions[currentIdx];
  const answeredCount = Object.values(answers).filter((v) => v.trim()).length;

  return (
    <LockdownWrapper
      active={stage === "active"}
      maxViolations={MAX_VIOLATIONS}
      onViolation={handleViolation}
      onMaxViolationsReached={handleMaxViolations}
    >
      <div className="min-h-screen bg-slate-50 pb-20">
        <header className="border-b border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-base font-bold text-slate-900">
                {bundle.title}
              </h1>
              <p className="text-xs text-slate-500">
                {studentName} • {answeredCount}/{bundle.questions.length}{" "}
                answered
              </p>
            </div>

            <div className="flex items-center gap-3">
              <span
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  violations > 0
                    ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                    : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                }`}
              >
                Violations: {violations}/{MAX_VIOLATIONS}
              </span>
              <span
                className={`rounded-lg px-3 py-1.5 font-mono text-sm font-bold ${
                  remainingSeconds <= 60
                    ? "bg-rose-600 text-white"
                    : "bg-slate-900 text-white"
                }`}
              >
                {formatTime(remainingSeconds)}
              </span>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-4xl px-4 py-6">
          <div className="mb-4 flex flex-wrap gap-2">
            {bundle.questions.map((item, idx) => {
              const isAnswered = Boolean(answers[String(item.id)]?.trim());
              const isCurrent = idx === currentIdx;
              return (
                <button
                  key={item.id}
                  onClick={() => setCurrentIdx(idx)}
                  className={`h-9 w-9 rounded-lg text-xs font-semibold transition ${
                    isCurrent
                      ? "bg-indigo-600 text-white"
                      : isAnswered
                        ? "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300"
                        : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
                  }`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wide text-indigo-600">
              Question {currentIdx + 1} of {bundle.questions.length}
            </p>
            <h2 className="mt-2 text-lg font-semibold text-slate-900">
              {q.text}
            </h2>

            <div className="mt-6">
              {q.type === "multiple_choice" && q.options ? (
                <div className="space-y-2.5">
                  {q.options.map((opt, idx) => {
                    const selected = answers[String(q.id)] === opt;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() =>
                          setAnswers((prev) => ({
                            ...prev,
                            [String(q.id)]: opt,
                          }))
                        }
                        className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left text-sm transition ${
                          selected
                            ? "border-indigo-600 bg-indigo-50 font-medium text-indigo-900"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <span
                          className={`inline-flex h-5 w-5 items-center justify-center rounded-full border text-xs ${
                            selected
                              ? "border-indigo-600 bg-indigo-600 text-white"
                              : "border-slate-300"
                          }`}
                        >
                          {selected ? "✓" : String.fromCharCode(65 + idx)}
                        </span>
                        <span>{opt}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <textarea
                  rows={4}
                  value={answers[String(q.id)] || ""}
                  onChange={(e) =>
                    setAnswers((prev) => ({
                      ...prev,
                      [String(q.id)]: e.target.value,
                    }))
                  }
                  placeholder="Type your answer here..."
                  className="w-full rounded-xl border border-slate-300 p-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                />
              )}
            </div>

            <div className="mt-8 flex items-center justify-between">
              <button
                type="button"
                disabled={currentIdx === 0}
                onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                ← Previous
              </button>

              {currentIdx < bundle.questions.length - 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    setCurrentIdx((i) =>
                      Math.min(bundle.questions.length - 1, i + 1)
                    )
                  }
                  className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  Next →
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleSubmit(false)}
                  className="rounded-xl bg-emerald-600 px-6 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  Submit Exam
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
