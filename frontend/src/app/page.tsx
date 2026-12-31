"use client";

import React, { useEffect, useState, useCallback } from "react";
import {
  API_BASE_URL,
  ExamDraft,
  PublishedExamResponse,
  SubmissionResult,
  TeacherQuestion,
  getConfigStatus,
  getExamResults,
  parseExamFile,
  parseExamText,
  publishExam,
  setBackendApiKey,
} from "@/lib/api";

const SAMPLE_EXAM: ExamDraft = {
  title: "Sample Science Assessment",
  time_limit_minutes: 15,
  questions: [
    {
      id: 1,
      text: "Which planet is known as the Red Planet?",
      type: "multiple_choice",
      options: ["Earth", "Mars", "Jupiter", "Venus"],
      correct_answer: "Mars",
    },
    {
      id: 2,
      text: "What is the chemical symbol for Water?",
      type: "multiple_choice",
      options: ["CO2", "O2", "H2O", "NaCl"],
      correct_answer: "H2O",
    },
    {
      id: 3,
      text: "In one short phrase, what force pulls objects toward Earth?",
      type: "text",
      options: null,
      correct_answer: "Gravity",
    },
  ],
};

export default function TeacherStudioPage() {
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);
  const [apiKeyConfigured, setApiKeyConfigured] = useState<boolean>(false);
  const [showKeyModal, setShowKeyModal] = useState<boolean>(false);
  const [apiKeyInput, setApiKeyInput] = useState<string>("");
  const [savingKey, setSavingKey] = useState<boolean>(false);

  const [sourceMode, setSourceMode] = useState<"file" | "text">("file");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [rawText, setRawText] = useState<string>("");
  const [defaultTimeLimit, setDefaultTimeLimit] = useState<number>(30);

  const [parsing, setParsing] = useState<boolean>(false);
  const [publishing, setPublishing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [statusMsg, setStatusMsg] = useState<string>("");

  const [draft, setDraft] = useState<ExamDraft | null>(null);
  const [published, setPublished] = useState<PublishedExamResponse | null>(
    null
  );
  const [shareUrl, setShareUrl] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);

  const [submissions, setSubmissions] = useState<SubmissionResult[]>([]);
  const [loadingResults, setLoadingResults] = useState<boolean>(false);

  const checkBackend = useCallback(async () => {
    try {
      const status = await getConfigStatus();
      setBackendOnline(true);
      setApiKeyConfigured(status.api_key_configured);
    } catch {
      setBackendOnline(false);
    }
  }, []);

  useEffect(() => {
    checkBackend();
  }, [checkBackend]);

  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setSavingKey(true);
    try {
      await setBackendApiKey(apiKeyInput.trim());
      setApiKeyConfigured(true);
      setApiKeyInput("");
      setShowKeyModal(false);
      setStatusMsg(
        "Gemini API key saved permanently in the backend configuration."
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save API key."
      );
    } finally {
      setSavingKey(false);
    }
  };

  const handleParse = async () => {
    setErrorMsg("");
    setStatusMsg("");
    setPublished(null);
    setParsing(true);

    try {
      let result: ExamDraft;
      if (sourceMode === "file") {
        if (!selectedFile) {
          throw new Error("Please select a .pdf, .txt, .md, or .zip file.");
        }
        result = await parseExamFile(selectedFile, defaultTimeLimit);
      } else {
        if (rawText.trim().length < 10) {
          throw new Error("Please paste at least 10 characters of exam text.");
        }
        result = await parseExamText(rawText);
        result.time_limit_minutes = defaultTimeLimit;
      }
      setDraft(result);
      setStatusMsg(
        `Extracted ${result.questions.length} question(s). Review below before publishing.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to parse exam document."
      );
    } finally {
      setParsing(false);
    }
  };

  const handleLoadSample = () => {
    setErrorMsg("");
    setPublished(null);
    setDraft(JSON.parse(JSON.stringify(SAMPLE_EXAM)));
    setStatusMsg(
      "Loaded sample exam. Edit questions if needed and click Publish."
    );
  };

  const handleQuestionChange = (
    idx: number,
    updates: Partial<TeacherQuestion>
  ) => {
    if (!draft) return;
    const next = [...draft.questions];
    const updated = { ...next[idx], ...updates };
    if (updated.type === "text") {
      updated.options = null;
    } else if (!updated.options || updated.options.length === 0) {
      updated.options = ["Option A", "Option B", "Option C", "Option D"];
    }
    next[idx] = updated;
    setDraft({ ...draft, questions: next });
  };

  const handleOptionChange = (
    qIdx: number,
    optIdx: number,
    value: string
  ) => {
    if (!draft) return;
    const next = [...draft.questions];
    const opts = [...(next[qIdx].options || [])];
    opts[optIdx] = value;
    next[qIdx] = { ...next[qIdx], options: opts };
    setDraft({ ...draft, questions: next });
  };

  const handleAddOption = (qIdx: number) => {
    if (!draft) return;
    const next = [...draft.questions];
    const opts = [...(next[qIdx].options || []), `Option ${(next[qIdx].options?.length || 0) + 1}`];
    next[qIdx] = { ...next[qIdx], options: opts };
    setDraft({ ...draft, questions: next });
  };

  const handleAddQuestion = () => {
    if (!draft) return;
    const newId =
      draft.questions.reduce((max, q) => Math.max(max, q.id), 0) + 1;
    setDraft({
      ...draft,
      questions: [
        ...draft.questions,
        {
          id: newId,
          text: "",
          type: "multiple_choice",
          options: ["Option A", "Option B", "Option C", "Option D"],
          correct_answer: "Option A",
        },
      ],
    });
  };

  const handleRemoveQuestion = (idx: number) => {
    if (!draft) return;
    const next = draft.questions.filter((_, i) => i !== idx);
    setDraft({ ...draft, questions: next });
  };

  const handlePublish = async () => {
    if (!draft) return;
    setErrorMsg("");
    setStatusMsg("");

    if (!draft.title.trim()) {
      setErrorMsg("Please enter an exam title.");
      return;
    }
    if (draft.questions.length === 0) {
      setErrorMsg("Add at least one question before publishing.");
      return;
    }
    const invalid = draft.questions.find(
      (q) => !q.text.trim() || !q.correct_answer.trim()
    );
    if (invalid) {
      setErrorMsg(
        `Question #${invalid.id} is missing text or a correct answer.`
      );
      return;
    }

    setPublishing(true);
    try {
      const res = await publishExam(draft);
      setPublished(res);
      const origin =
        typeof window !== "undefined" ? window.location.origin : "";
      const path = res.share_path || `/exam?id=${res.exam_id}`;
      setShareUrl(`${origin}${path}`);
      setSubmissions([]);
      setStatusMsg(
        "Exam published! Share the student link below to launch the locked-down exam instance."
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to publish exam."
      );
    } finally {
      setPublishing(false);
    }
  };

  const handleCopyLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErrorMsg("Could not copy automatically—please copy the link manually.");
    }
  };

  const handleRefreshResults = async () => {
    if (!published?.exam_id) return;
    setLoadingResults(true);
    try {
      const data = await getExamResults(published.exam_id);
      setSubmissions(data.submissions);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to load submissions."
      );
    } finally {
      setLoadingResults(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">
                ES
              </span>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                ExamShield Teacher Studio
              </h1>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Upload documents → AI extracts questions → Share a separate
              cheat-proof student exam link
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-medium ${
                backendOnline === true
                  ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                  : backendOnline === false
                    ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                    : "bg-slate-100 text-slate-600"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  backendOnline === true
                    ? "bg-emerald-500"
                    : backendOnline === false
                      ? "bg-rose-500"
                      : "bg-slate-400"
                }`}
              />
              {backendOnline === true
                ? "Backend Online"
                : backendOnline === false
                  ? "Backend Offline"
                  : "Checking..."}
            </span>

            <button
              onClick={() => setShowKeyModal(true)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-medium transition ${
                apiKeyConfigured
                  ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100"
                  : "bg-amber-50 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
              }`}
            >
              {apiKeyConfigured ? "API Key Saved" : "Set API Key (One-Time)"}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6">
        {backendOnline === false && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            Could not reach backend at{" "}
            <code className="rounded bg-rose-100 px-1.5 py-0.5 text-xs">
              {API_BASE_URL}
            </code>
            . Start the FastAPI server with{" "}
            <code className="rounded bg-rose-100 px-1.5 py-0.5 text-xs">
              uvicorn main:app --reload --port 8000
            </code>{" "}
            inside <code>backend/</code>, or configure{" "}
            <code>NEXT_PUBLIC_API_URL</code>.
          </div>
        )}

        {errorMsg && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {errorMsg}
          </div>
        )}

        {statusMsg && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {statusMsg}
          </div>
        )}

        {/* Step 1: Upload / Paste */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                1. Source Document
              </h2>
              <p className="text-sm text-slate-500">
                Upload a PDF, TXT, Markdown, or ZIP file containing questions,
                or paste raw text.
              </p>
            </div>
            <button
              onClick={handleLoadSample}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Load Sample Exam
            </button>
          </div>

          <div className="mt-4 flex gap-2 border-b border-slate-200 pb-3">
            <button
              onClick={() => setSourceMode("file")}
              className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition ${
                sourceMode === "file"
                  ? "bg-indigo-600 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              Upload File (.pdf / .txt / .zip)
            </button>
            <button
              onClick={() => setSourceMode("text")}
              className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition ${
                sourceMode === "text"
                  ? "bg-indigo-600 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              Paste Text
            </button>
          </div>

          <div className="mt-4 space-y-4">
            {sourceMode === "file" ? (
              <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center transition hover:border-indigo-400 hover:bg-indigo-50/40">
                <input
                  type="file"
                  accept=".pdf,.txt,.md,.zip"
                  className="hidden"
                  onChange={(e) =>
                    setSelectedFile(e.target.files?.[0] || null)
                  }
                />
                <span className="text-sm font-medium text-slate-700">
                  {selectedFile
                    ? `Selected: ${selectedFile.name}`
                    : "Click to choose a PDF, TXT, MD, or ZIP file"}
                </span>
                <span className="mt-1 text-xs text-slate-500">
                  The backend extracts the text and parses questions using the
                  stored Gemini API key.
                </span>
              </label>
            ) : (
              <textarea
                rows={7}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Paste your exam questions here..."
                className="w-full rounded-xl border border-slate-300 p-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
            )}

            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Default Time Limit (minutes)
                </label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={defaultTimeLimit}
                  onChange={(e) =>
                    setDefaultTimeLimit(
                      Math.max(1, Number(e.target.value) || 30)
                    )
                  }
                  className="mt-1 w-32 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <button
                onClick={handleParse}
                disabled={parsing || backendOnline === false}
                className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {parsing ? "Parsing with AI..." : "Parse Questions with AI"}
              </button>
            </div>
          </div>
        </section>

        {/* Step 2: Review & Edit Draft */}
        {draft && (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  2. Review & Edit Exam
                </h2>
                <p className="text-sm text-slate-500">
                  Verify questions and correct answers before publishing the
                  separate student instance.
                </p>
              </div>
              <button
                onClick={handleAddQuestion}
                className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
              >
                + Add Question
              </button>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-600">
                  Exam Title
                </label>
                <input
                  type="text"
                  value={draft.title}
                  onChange={(e) =>
                    setDraft({ ...draft, title: e.target.value })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Time Limit (minutes)
                </label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={draft.time_limit_minutes}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      time_limit_minutes: Math.max(
                        1,
                        Number(e.target.value) || 30
                      ),
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-6 space-y-4">
              {draft.questions.map((q, idx) => (
                <div
                  key={`${q.id}-${idx}`}
                  className={`rounded-xl border p-4 ${
                    q.correct_answer === "REVIEW_REQUIRED"
                      ? "border-amber-300 bg-amber-50/40"
                      : "border-slate-200 bg-slate-50/60"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-slate-500">
                      Question #{idx + 1}
                    </span>
                    <div className="flex items-center gap-2">
                      <select
                        value={q.type}
                        onChange={(e) =>
                          handleQuestionChange(idx, {
                            type: e.target.value as "multiple_choice" | "text",
                          })
                        }
                        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
                      >
                        <option value="multiple_choice">Multiple Choice</option>
                        <option value="text">Short Answer</option>
                      </select>
                      <button
                        onClick={() => handleRemoveQuestion(idx)}
                        className="rounded-md px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50"
                      >
                        Remove
                      </button>
                    </div>
                  </div>

                  <textarea
                    rows={2}
                    value={q.text}
                    onChange={(e) =>
                      handleQuestionChange(idx, { text: e.target.value })
                    }
                    placeholder="Enter question statement..."
                    className="mt-2 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />

                  {q.type === "multiple_choice" && (
                    <div className="mt-3 space-y-2">
                      <div className="grid gap-2 sm:grid-cols-2">
                        {(q.options || []).map((opt, optIdx) => (
                          <input
                            key={optIdx}
                            type="text"
                            value={opt}
                            onChange={(e) =>
                              handleOptionChange(idx, optIdx, e.target.value)
                            }
                            placeholder={`Option ${optIdx + 1}`}
                            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none"
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAddOption(idx)}
                        className="text-xs font-medium text-indigo-600 hover:underline"
                      >
                        + Add Option
                      </button>
                    </div>
                  )}

                  <div className="mt-3">
                    <label className="block text-xs font-medium text-slate-600">
                      Correct Answer (kept server-side only; hidden from
                      students)
                    </label>
                    <input
                      type="text"
                      value={q.correct_answer}
                      onChange={(e) =>
                        handleQuestionChange(idx, {
                          correct_answer: e.target.value,
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-6 flex justify-end">
              <button
                onClick={handlePublish}
                disabled={publishing || backendOnline === false}
                className="rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {publishing
                  ? "Publishing..."
                  : "Publish & Generate Student Link"}
              </button>
            </div>
          </section>
        )}

        {/* Step 3: Published Shareable Link & Results */}
        {published && (
          <section className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">
              3. Separate Student Exam Instance Ready
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Share this isolated link with students. It launches directly into
              the cheat-proof exam interface without access to teacher tools or
              correct answers.
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <code className="flex-1 break-all text-sm font-medium text-indigo-700">
                {shareUrl}
              </code>
              <button
                onClick={handleCopyLink}
                className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                {copied ? "Copied!" : "Copy Link"}
              </button>
              <a
                href={published.share_path || `/exam?id=${published.exam_id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Open Student View ↗
              </a>
            </div>

            <div className="mt-6">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-800">
                  Student Submissions ({submissions.length})
                </h3>
                <button
                  onClick={handleRefreshResults}
                  disabled={loadingResults}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  {loadingResults ? "Refreshing..." : "Refresh Results"}
                </button>
              </div>

              {submissions.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500">
                  No submissions yet. Click Refresh Results after students
                  complete the exam.
                </p>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <th className="py-2 pr-4">Student</th>
                        <th className="py-2 pr-4">Score</th>
                        <th className="py-2 pr-4">Violations</th>
                        <th className="py-2 pr-4">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {submissions.map((s) => (
                        <tr key={s.attempt_id}>
                          <td className="py-2.5 pr-4 font-medium text-slate-900">
                            {s.student_name}
                          </td>
                          <td className="py-2.5 pr-4 text-slate-700">
                            {s.score}/{s.total_gradable} ({s.percentage}%)
                          </td>
                          <td className="py-2.5 pr-4">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                s.violations > 0
                                  ? "bg-rose-50 text-rose-700"
                                  : "bg-emerald-50 text-emerald-700"
                              }`}
                            >
                              {s.violations}
                            </span>
                          </td>
                          <td className="py-2.5 pr-4 text-xs text-slate-600">
                            {s.auto_submitted ? "Auto-submitted" : "Completed"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      {/* One-Time API Key Setup Modal */}
      {showKeyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-900">
              One-Time Backend API Key Setup
            </h3>
            <p className="mt-1 text-sm text-slate-500">
              This saves your Gemini API key permanently to{" "}
              <code>backend/.env</code> on your server. You do not need to enter
              it again for future exams.
            </p>
            <form onSubmit={handleSaveApiKey} className="mt-4 space-y-4">
              <input
                type="password"
                required
                minLength={5}
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="Paste your Gemini API key..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowKeyModal(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingKey}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingKey ? "Saving..." : "Save Permanently"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
