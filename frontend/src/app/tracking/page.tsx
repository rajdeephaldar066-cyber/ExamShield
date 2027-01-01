"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ExamResults,
  getExamResults,
  normalizeApiBaseUrl,
} from "@/lib/api";

const POLL_INTERVAL_MS = 30_000;

function formatTimestamp(value: number | null | undefined): string {
  if (!value) return "—";
  return new Date(value * 1000).toLocaleString();
}

function TrackingContent() {
  const [examId, setExamId] = useState("");
  const [apiBaseUrl, setApiBaseUrl] = useState("");
  const [teacherToken, setTeacherToken] = useState("");
  const [data, setData] = useState<ExamResults | null>(null);
  const [loading, setLoading] = useState(true);
  const [polling, setPolling] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    try {
      const query = new URLSearchParams(window.location.search);
      const id = query.get("id") || "";
      const api = query.get("api") || "";
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const token = hash.get("token") || "";
      if (!id || !api || !token) {
        throw new Error("The teacher tracking link is incomplete. Reopen the private tracking link generated after publishing.");
      }
      setExamId(id);
      setApiBaseUrl(normalizeApiBaseUrl(api));
      setTeacherToken(token);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Invalid tracking link.");
      setLoading(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!examId || !apiBaseUrl || !teacherToken) return;
    try {
      const next = await getExamResults(examId, teacherToken, apiBaseUrl);
      setData(next);
      setErrorMsg("");
      setPolling(next.tracking_active);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not retrieve student results."
      );
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, examId, teacherToken]);

  useEffect(() => {
    if (!examId || !apiBaseUrl || !teacherToken || !polling) return;
    void refresh();
    const interval = window.setInterval(() => {
      void refresh();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [apiBaseUrl, examId, polling, refresh, teacherToken]);

  const submitted = data?.attempts_submitted ?? 0;
  const active = data?.attempts_active ?? 0;
  const started = data?.attempts_started ?? 0;
  const maxStudents = data?.max_students ?? 0;

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">
                ES
              </span>
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Teacher-only session monitor
              </span>
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900">
              {data?.title || "ExamShield Tracking"}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Student activity and submitted grades • refresh interval: 30 seconds
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={
                "rounded-full px-3 py-1.5 text-xs font-semibold " +
                (data?.tracking_active
                  ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                  : "bg-slate-100 text-slate-700 ring-1 ring-slate-200")
              }
            >
              {data?.tracking_active ? "Live tracking" : "Tracking complete"}
            </span>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Refresh now
            </button>
          </div>
        </header>

        {errorMsg && (
          <div className="mt-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {errorMsg}
          </div>
        )}

        <section className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Attempts registered</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
              {started}/{maxStudents || "—"}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Submitted</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-emerald-700">{submitted}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Currently active</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-indigo-700">{active}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Session state</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {data?.status === "completed" ? "Completed" : data ? "In progress" : "Loading"}
            </p>
          </div>
        </section>

        <section className="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Student results</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                This table is the screenshot-ready class results view.
              </p>
            </div>
            <p className="text-xs text-slate-500">
              Last sync: {data ? formatTimestamp(data.updated_at) : "—"}
            </p>
          </div>

          {loading && !data ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Connecting to the teacher server...
            </div>
          ) : data?.submissions.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1050px] border-collapse text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-semibold">#</th>
                    <th className="px-4 py-3 font-semibold">Student name</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 text-right font-semibold">Questions attempted</th>
                    <th className="px-4 py-3 text-right font-semibold">Correct</th>
                    <th className="px-4 py-3 text-right font-semibold">Wrong</th>
                    <th className="px-4 py-3 text-right font-semibold">Grade</th>
                    <th className="px-4 py-3 text-right font-semibold">Percentage</th>
                    <th className="px-4 py-3 text-right font-semibold">Violations</th>
                    <th className="px-4 py-3 font-semibold">Last update</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {data.submissions.map((student, index) => (
                    <tr key={student.attempt_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-xs tabular-nums text-slate-400">{index + 1}</td>
                      <td className="px-4 py-3 font-semibold text-slate-900">{student.student_name}</td>
                      <td className="px-4 py-3">
                        <span
                          className={
                            "rounded-full px-2.5 py-1 text-xs font-semibold " +
                            (student.status === "submitted"
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-indigo-50 text-indigo-700")
                          }
                        >
                          {student.status === "submitted" ? "Submitted" : "In progress"}
                        </span>
                        {student.auto_submitted && (
                          <span className="ml-1 text-xs text-amber-700">Auto</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{student.questions_attempted}</td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums text-emerald-700">
                        {student.correct_answers ?? "—"}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums text-rose-700">
                        {student.wrong_answers ?? "—"}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {student.status === "submitted"
                          ? String(student.score ?? 0) + "/" + String(student.total_gradable ?? 0)
                          : "—"}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums">
                        {student.percentage == null ? "—" : student.percentage.toFixed(1) + "%"}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{student.violations}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">
                        {formatTimestamp(student.last_seen_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-8 text-center">
              <p className="text-sm font-semibold text-slate-700">No student attempts yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Registered students will appear here as soon as they start the exam.
              </p>
            </div>
          )}
        </section>

        <footer className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <p>
            {data?.tracking_active
              ? "The page checks the teacher server every 30 seconds."
              : "Automatic polling has stopped because the configured attempts are complete."}
          </p>
          <p>Exam ID: {examId || "—"}</p>
        </footer>
      </div>
    </main>
  );
}

export default function TrackingPage() {
  return <TrackingContent />;
}
