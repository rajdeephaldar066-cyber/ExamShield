export type QuestionType = "multiple_choice" | "text";

export interface ExamQuestion {
  id: number;
  text: string;
  type: QuestionType;
  options: string[] | null;
  correct_answer: string;
}

export interface ExamBundle {
  exam_id: string;
  title: string;
  time_limit_minutes: number;
  questions: ExamQuestion[];
  created_at: number;
  max_students?: number;
}

export interface ExamDraft {
  title: string;
  time_limit_minutes: number;
  questions: ExamQuestion[];
}

const API_KEY_STORAGE = "examshield_teacher_gemini_key";

export function getSavedTeacherApiKey(): string {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem(API_KEY_STORAGE) || "";
}

export function saveTeacherApiKey(key: string): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(API_KEY_STORAGE, key.trim());
}

export function clearTeacherApiKey(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(API_KEY_STORAGE);
}

// --- URL-safe Base64 encoding/decoding for UTF-8 Exam Bundles ---
function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(b64url: string): Uint8Array {
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateExamId(): string {
  const arr = new Uint8Array(4);
  crypto.getRandomValues(arr);
  return (
    "exam_" +
    Array.from(arr)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  );
}

export function encodeExamBundle(bundle: ExamBundle): string {
  const json = JSON.stringify(bundle);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64Url(bytes);
}

export function decodeExamBundle(encoded: string): ExamBundle {
  const bytes = base64UrlToBytes(encoded);
  const json = new TextDecoder().decode(bytes);
  const data = JSON.parse(json) as ExamBundle;
  if (!data || !data.title || !Array.isArray(data.questions)) {
    throw new Error("Invalid exam link data.");
  }
  return data;
}

export function buildStudentShareUrl(bundle: ExamBundle): string {
  const encoded = encodeExamBundle(bundle);
  if (typeof window === "undefined") {
    return `/exam#bundle=${encoded}`;
  }
  const base = window.location.href.split("#")[0].split("?")[0];
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  return `${normalizedBase}exam/#bundle=${encoded}`;
}

// --- Direct Browser-to-Gemini Parsing (supports PDF, TXT, MD, pasted text) ---
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

function cleanJsonText(rawText: string): string {
  let text = rawText.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  return text.trim();
}

function normalizeDraft(data: Record<string, unknown>, fallbackMinutes: number): ExamDraft {
  if ("error" in data && data.error) {
    throw new Error(`AI could not parse document: ${String(data.error)}`);
  }
  const title = String(data.title || data.exam_title || "Untitled Exam").trim();
  const rawQuestions = data.questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error("AI did not return any valid questions.");
  }

  const questions: ExamQuestion[] = [];
  rawQuestions.forEach((raw, idx) => {
    const q = (raw || {}) as Record<string, unknown>;
    const text = String(q.text || "").trim();
    if (!text) return;

    let type: QuestionType = q.type === "multiple_choice" || q.type === "text" ? q.type : "text";
    let options: string[] | null = null;

    if (Array.isArray(q.options) && q.options.length > 0) {
      const cleanedOpts = q.options.map((o) => String(o).trim()).filter(Boolean);
      if (cleanedOpts.length > 0) {
        options = cleanedOpts;
        type = "multiple_choice";
      } else {
        type = "text";
      }
    } else {
      type = "text";
    }

    const correctAnswer = String(q.correct_answer || "").trim() || "REVIEW_REQUIRED";
    questions.push({
      id: Number(q.id) || idx + 1,
      text,
      type,
      options,
      correct_answer: correctAnswer,
    });
  });

  if (questions.length === 0) {
    throw new Error("No readable questions could be extracted.");
  }

  return {
    title,
    time_limit_minutes: Number(data.time_limit_minutes) || fallbackMinutes || 30,
    questions,
  };
}

const EXTRACTION_PROMPT = `You are an expert educational AI. Extract exam questions from the provided document or text.
Return ONLY a valid JSON object. Do not include markdown formatting blocks, commentary, or conversational filler.

Schema:
{
  "title": "String",
  "time_limit_minutes": 30,
  "questions": [
    {
      "id": 1,
      "text": "Question statement here",
      "type": "multiple_choice",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_answer": "Option A"
    }
  ]
}

Rules:
- "type" must be either "multiple_choice" or "text".
- For "text" questions, set "options" to null.
- Ignore headers, footers, page numbers, and general instructions.
- If no answer key is present in the source, set "correct_answer" to "REVIEW_REQUIRED".
- If unreadable or no questions found, return {"error": "Unable to parse"}.`;

async function callGeminiParts(
  apiKey: string,
  parts: Array<Record<string, unknown>>,
  fallbackMinutes: number
): Promise<ExamDraft> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(
    apiKey.trim()
  )}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!res.ok) {
    let errMsg = `Gemini API error (${res.status})`;
    try {
      const errData = await res.json();
      if (errData?.error?.message) errMsg = errData.error.message;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  const data = await res.json();
  const rawText: string =
    data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  if (!rawText) {
    throw new Error("Gemini returned an empty response.");
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleanJsonText(rawText)) as Record<string, unknown>;
  } catch {
    throw new Error("AI returned invalid JSON. Please try again.");
  }

  return normalizeDraft(parsed, fallbackMinutes);
}

export async function parseTextWithGemini(
  rawText: string,
  apiKey: string,
  timeLimitMinutes: number
): Promise<ExamDraft> {
  if (!apiKey.trim()) {
    throw new Error("Please set your Gemini API key first.");
  }
  if (rawText.trim().length < 10) {
    throw new Error("Please enter at least 10 characters of exam text.");
  }
  return callGeminiParts(
    apiKey,
    [{ text: `${EXTRACTION_PROMPT}\n\nInput content:\n${rawText}` }],
    timeLimitMinutes
  );
}

export async function parseFileWithGemini(
  file: File,
  apiKey: string,
  timeLimitMinutes: number
): Promise<ExamDraft> {
  if (!apiKey.trim()) {
    throw new Error("Please set your Gemini API key first.");
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".pdf")) {
    const base64 = await fileToBase64(file);
    return callGeminiParts(
      apiKey,
      [
        { text: EXTRACTION_PROMPT },
        { inlineData: { mimeType: "application/pdf", data: base64 } },
      ],
      timeLimitMinutes
    );
  }

  if (lower.endsWith(".txt") || lower.endsWith(".md")) {
    const text = await file.text();
    return parseTextWithGemini(text, apiKey, timeLimitMinutes);
  }

  throw new Error(
    "In serverless browser mode, please upload a .pdf, .txt, or .md file (or paste the text directly)."
  );
}
