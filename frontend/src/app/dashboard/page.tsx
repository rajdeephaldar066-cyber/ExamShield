"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  TrackedAttempt,
  TrackerStatusResponse,
  getTrackerStatus,
  isTrackerEnabled,
} from "@/lib/tracker";

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function timeAgo(ts: number): string {
  const diff = Math.max(0, Math.round(Date.now() / 1000 - ts));
  if (diff < 5) return "just now";
  if (diff < 60) return `${diff}s ago`;
  return `${Math.floor(diff / 60)}m ago`;
}

function DashboardContent() {
  const searchParams = useSearchParams();
  const examId = searchParams.get("id") || "";

  const [data, setData] = useState<TrackerStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>("");
  const [lastUpdated, setLastUpdated] = useState<number>(0);

  const load = useCallback(async () => {
    if (!examId) {
      setError("No exam ID specified.");
      setLoading(false);
      return;
    }
    try {
      const res = await getTrackerStatus(examId);
      setData(res);
      setError("");
      setLastUpdated(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tracker status.");
    } finally {
      setLoading(false);
    }
  }, [examId]);

  useEffect(() => {
    if (!isTrackerEnabled()) {
      setError(
        "Live tracker backend is not configured. Deploy backend/ and set NEXT_PUBLIC_TRACKER_URL at build time."
      );
      setLoading(false);
      return;
    }
    load();
    const interval = setInterval(load, 30000);
    return () => clearInterval(interval);
  }, [load]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <p className="text-sm text-slate-600">Loading live tracker...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Live Teacher Dashboard
            </h1>
            <p className="text-xs text-slate-500">
              {data?.title || "Exam Tracker"} {data?.exam_id ? `• ${data.exam_id}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700 ring-1 ring-indigo-200">
              Auto-refresh every 30s
            </span>
            <button
              onClick={load}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Refresh Now
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-4 px-4 py-6">
        {error && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {error}
          </div>
        )}

        {data && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Total Attempts" value={data.total_attempts} />
              <Stat label="Online Now" value={data.online_count} accent="emerald" />
              <Stat label="Submitted" value={data.submitted_count} accent="indigo" />
              <Stat
                label="Last Updated"
                value={lastUpdated ? timeAgo(lastUpdated / 1000) : "—"}
              />
            </div>

            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <th className="px-4 py-3">Student</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Progress</th>
                    <th className="px-4 py-3">Violations</th>
                    <th className="px-4 py-3">Time Left</th>
                    <th className="px-4 py-3">Score</th>
                    <th className="px-4 py-3">Last Seen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.attempts.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No student heartbeats yet. Share the student exam link.
                      </td>
                    </tr>
                  )}
                  {data.attempts.map((a: TrackedAttempt) => (
                    <tr key={a.attempt_id}>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {a.student_name}
                      </td>
                      <td className="px-4 py-3">
                        {a.status === "submitted" ? (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                            Submitted{a.auto_submitted ? " (auto)" : ""}
                          </span>
                        ) : a.online ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            Online
                          </span>
                        ) : (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                            Offline (resumable)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {a.answered}/{a.total} ({a.progress_pct}%)
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                            a.violations > 0
                              ? "bg-rose-50 text-rose-700"
                              : "bg-emerald-50 text-emerald-700"
                          }`}
                        >
                          {a.violations}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {formatTime(a.remaining_seconds)}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {a.status === "submitted"
                          ? `${a.score}/${a.total} (${a.percentage}%)`
                          : "—"}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">
                        {timeAgo(a.last_seen)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value: number | string;
  accent?: "emerald" | "indigo";
}) {
  const color =
    accent === "emerald"
      ? "text-emerald-700"
      : accent === "indigo"
        ? "text-indigo-700"
        : "text-slate-900";
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-1 text-xl font-bold ${color}`}>{value}</p>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50">
          <p className="text-sm text-slate-600">Loading dashboard...</p>
        </div>
      }
    >
      <DashboardContent />
    </Suspense>
  );
}
