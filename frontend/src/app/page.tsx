"use client";

import React, { useEffect, useState } from "react";
import {
  ExamDraft,
  ExamQuestion,
  clearTeacherApiKey,
  getSavedTeacherApiKey,
  parseFileWithGemini,
  parseTextWithGemini,
  saveTeacherApiKey,
} from "@/lib/serverless";
import {
  checkTeacherServer,
  normalizeApiBaseUrl,
  publishExam,
  PublishedExamResponse,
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
  const [apiKey, setApiKey] = useState<string>("");
  const [apiKeyInput, setApiKeyInput] = useState<string>("");
  const [showKeyModal, setShowKeyModal] = useState<boolean>(false);

  const [sourceMode, setSourceMode] = useState<"file" | "text">("file");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [rawText, setRawText] = useState<string>("");
  const [defaultTimeLimit, setDefaultTimeLimit] = useState<number>(30);

  const [parsing, setParsing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [statusMsg, setStatusMsg] = useState<string>("");

  const [draft, setDraft] = useState<ExamDraft | null>(null);
  const [backendUrl, setBackendUrl] = useState<string>("");
  const [maxStudents, setMaxStudents] = useState<number>(30);
  const [publishing, setPublishing] = useState<boolean>(false);
  const [publishedExam, setPublishedExam] = useState<PublishedExamResponse | null>(null);
  const [shareUrl, setShareUrl] = useState<string>("");
  const [trackingUrl, setTrackingUrl] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    setApiKey(getSavedTeacherApiKey());
    setBackendUrl(process.env.NEXT_PUBLIC_API_URL || "");
  }, []);

  const handleSaveApiKey = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = apiKeyInput.trim();
    if (cleaned.length < 5) {
      setErrorMsg("Please enter a valid Gemini API key.");
      return;
    }
    saveTeacherApiKey(cleaned);
    setApiKey(cleaned);
    setApiKeyInput("");
    setShowKeyModal(false);
    setErrorMsg("");
    setStatusMsg(
      "API key saved in this browser only. It is never included in the student exam link."
    );
  };

  const handleClearKey = () => {
    clearTeacherApiKey();
    setApiKey("");
    setShowKeyModal(false);
    setStatusMsg("Removed saved API key from this browser.");
  };

  const handleParse = async () => {
    setErrorMsg("");
    setStatusMsg("");
    setPublishedExam(null);
    setShareUrl("");
    setTrackingUrl("");

    if (!apiKey) {
      setShowKeyModal(true);
      return;
    }

    setParsing(true);
    try {
      const result =
        sourceMode === "file"
          ? (() => {
              if (!selectedFile) {
                throw new Error("Please select a .pdf, .txt, or .md file.");
              }
              return parseFileWithGemini(selectedFile, apiKey, defaultTimeLimit);
            })()
          : parseTextWithGemini(rawText, apiKey, defaultTimeLimit);

      const parsed = await result;
      parsed.time_limit_minutes = defaultTimeLimit;
      setDraft(parsed);
      setStatusMsg(
        `Extracted ${parsed.questions.length} question(s). Review below before generating the student link.`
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
    setPublishedExam(null);
    setShareUrl("");
    setTrackingUrl("");
    setDraft(JSON.parse(JSON.stringify(SAMPLE_EXAM)));
    setStatusMsg(
      "Loaded sample exam. Edit questions if needed and click Generate Student Link."
    );
  };

  const handleQuestionChange = (
    idx: number,
    updates: Partial<ExamQuestion>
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
    const opts = [
      ...(next[qIdx].options || []),
      `Option ${(next[qIdx].options?.length || 0) + 1}`,
    ];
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
    setDraft({
      ...draft,
      questions: draft.questions.filter((_, i) => i !== idx),
    });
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
    if (!Number.isInteger(maxStudents) || maxStudents < 1 || maxStudents > 500) {
      setErrorMsg("The student limit must be a whole number between 1 and 500.");
      return;
    }

    setPublishing(true);
    try {
      const apiBase = normalizeApiBaseUrl(backendUrl);
      await checkTeacherServer(apiBase);
      const published = await publishExam(
        {
          title: draft.title.trim(),
          time_limit_minutes: draft.time_limit_minutes,
          questions: draft.questions,
        },
        maxStudents,
        apiBase
      );

      const appBase = window.location.pathname.replace(/\/+$/, "");
      const query = new URLSearchParams({
        id: published.exam_id,
        api: apiBase,
      }).toString();
      const origin = window.location.origin;
      const studentUrl = origin + appBase + "/exam/?" + query;
      const teacherUrl =
        origin +
        appBase +
        "/tracking/?" +
        query +
        "#token=" +
        encodeURIComponent(published.teacher_token);

      setPublishedExam(published);
      setShareUrl(studentUrl);
      setTrackingUrl(teacherUrl);
      setCopied(false);
      setStatusMsg(
        "Exam published to the teacher-hosted server. Keep that computer and its server running until all students finish."
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not publish the exam to the teacher server."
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
      setErrorMsg("Could not copy automatically — please copy the link manually.");
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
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
              Teacher-hosted live sessions • Student attempts and grading are server-recorded
            </p>
          </div>

          <button
            onClick={() => setShowKeyModal(true)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
              apiKey
                ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100"
                : "bg-amber-50 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
            }`}
          >
            {apiKey ? "Gemini Key Saved" : "Set Gemini API Key (One-Time)"}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6">
        <section
          role="note"
          aria-label="Private demonstration notice"
          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <p className="font-semibold">Private demonstration — not for public use</p>
          <p className="mt-1">
            This deployment is intended only for authorised, supervised testing.
            It is not a public service and is not configured or supported for
            general public use. Visitors should not expect it to work as a
            public exam platform. Do not upload confidential or sensitive
            student information.
          </p>
        </section>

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
                Upload a PDF, TXT, or Markdown file, or paste your questions
                directly.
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
              Upload File (.pdf / .txt / .md)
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
                  accept=".pdf,.txt,.md"
                  className="hidden"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                />
                <span className="text-sm font-medium text-slate-700">
                  {selectedFile
                    ? `Selected: ${selectedFile.name}`
                    : "Tap to choose a PDF, TXT, or MD file"}
                </span>
                <span className="mt-1 text-xs text-slate-500">
                  Parsed directly in your browser using your saved Gemini API
                  key.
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
                disabled={parsing}
                className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {parsing ? "Parsing with AI..." : "Parse Questions with AI"}
              </button>
            </div>
          </div>
        </section>

        {/* Step 2: Review & Edit */}
        {draft && (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  2. Review &amp; Edit Exam
                </h2>
                <p className="text-sm text-slate-500">
                  Verify questions and answers before generating the shareable
                  student link.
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

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Teacher Server HTTPS URL
                </label>
                <input
                  type="url"
                  required
                  value={backendUrl}
                  onChange={(e) => setBackendUrl(e.target.value)}
                  placeholder="https://your-secure-tunnel.example"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
                <p className="mt-1 text-xs text-slate-500">
                  The teacher's computer must run the backend and expose it through a secure HTTPS tunnel.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">
                  Maximum Student Attempts
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  step={1}
                  value={maxStudents}
                  onChange={(e) => setMaxStudents(Math.min(500, Math.max(1, Number(e.target.value) || 1)))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
                <p className="mt-1 text-xs text-slate-500">
                  The server rejects new devices after this number of attempts is registered.
                </p>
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
                      Correct Answer (kept on the teacher server; not sent to students)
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
                disabled={publishing}
                className="rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {publishing ? "Publishing to Teacher Server..." : "Publish Exam & Generate Links"}
              </button>
            </div>
          </section>
        )}

        {/* Step 3: Student and teacher links */}
        {publishedExam && shareUrl && trackingUrl && (
          <section className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">
              3. Exam Session Published
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {publishedExam.title} is hosted by the teacher's computer. The answer key stays on that server;
              students receive only the questions. Keep the server and secure tunnel online until the session completes.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Student limit</p>
                <p className="text-lg font-semibold text-slate-900">{publishedExam.max_students}</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Questions</p>
                <p className="text-lg font-semibold text-slate-900">{draft?.questions.length ?? 0}</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Exam duration</p>
                <p className="text-lg font-semibold text-slate-900">{draft?.time_limit_minutes ?? 0} min</p>
              </div>
            </div>

            <div className="mt-5">
              <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-amber-900">Individual student access codes</p>
                    <p className="mt-1 text-xs text-amber-800">
                      Give one unique code to each student. Each code works for one registered attempt only.
                      Keep this list private and distribute codes individually.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          publishedExam.student_codes.map((code, index) => (index + 1) + ". " + code).join("\n")
                        );
                        setStatusMsg("All student access codes copied.");
                      } catch {
                        setErrorMsg("Could not copy the student codes automatically.");
                      }
                    }}
                    className="rounded-lg bg-amber-700 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-800"
                  >
                    Copy all codes
                  </button>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {publishedExam.student_codes.map((code, index) => (
                    <div key={code} className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2">
                      <span className="text-xs text-slate-500">Student {index + 1}</span>
                      <code className="font-mono text-sm font-bold tracking-wider text-slate-900">{code}</code>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-amber-800">
                  Codes are generated by the teacher server and shown here once. Save or distribute them before closing this page.
                </p>
              </div>
              <p className="text-sm font-semibold text-slate-800">Student exam link</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <code className="max-h-24 flex-1 overflow-y-auto break-all text-xs font-medium text-indigo-700">{shareUrl}</code>
                <button
                  onClick={handleCopyLink}
                  className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  {copied ? "Copied!" : "Copy Student Link"}
                </button>
                <a
                  href={shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Open Student View ↗
                </a>
              </div>
            </div>

            <div className="mt-5">
              <p className="text-sm font-semibold text-slate-800">Teacher tracking page</p>
              <p className="mt-1 text-xs text-slate-500">
                Keep this private. It contains the access token for the live results dashboard.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <code className="max-h-24 flex-1 overflow-y-auto break-all text-xs font-medium text-emerald-700">{trackingUrl}</code>
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(trackingUrl);
                      setStatusMsg("Teacher tracking link copied.");
                    } catch {
                      setErrorMsg("Could not copy the tracking link automatically.");
                    }
                  }}
                  className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Copy Tracking Link
                </button>
                <a
                  href={trackingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Open Tracking ↗
                </a>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* One-Time API Key Modal */}
      {showKeyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-900">
              One-Time Gemini API Key Setup
            </h3>
            <p className="mt-1 text-sm text-slate-500">
              Get a free key from{" "}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-indigo-600 underline"
              >
                Google AI Studio
              </a>
              . It is stored only in this browser and is{" "}
              <strong>never</strong> shared in student exam links.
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
              <div className="flex items-center justify-between gap-2">
                {apiKey ? (
                  <button
                    type="button"
                    onClick={handleClearKey}
                    className="text-xs font-medium text-rose-600 hover:underline"
                  >
                    Remove saved key
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowKeyModal(false)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                  >
                    Save Key
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
