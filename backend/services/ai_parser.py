"""
AI Parser Service for converting raw exam document text into structured JSON.
Uses the Google Gemini API with either a permanently stored backend key or a one-off key.
"""

import json
import re
from typing import Dict, Any
import google.generativeai as genai


def _clean_json_text(raw_text: str) -> str:
    """Strip markdown code fences if the model wraps JSON output."""
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def _normalize_exam_payload(data: Dict[str, Any]) -> Dict[str, Any]:
    """
    Normalize AI output to match ExamCreate schema:
    - accepts either 'title' or 'exam_title'
    - ensures sequential integer IDs starting at 1
    - ensures options is None for 'text' questions and a list for 'multiple_choice'
    """
    if "error" in data:
        raise ValueError(f"AI could not parse document: {data['error']}")

    title = data.get("title") or data.get("exam_title") or "Untitled Exam"
    raw_questions = data.get("questions")
    if not isinstance(raw_questions, list) or len(raw_questions) == 0:
        raise ValueError("AI output did not contain any valid questions.")

    normalized_questions = []
    for idx, q in enumerate(raw_questions, start=1):
        q_type = q.get("type", "text")
        if q_type not in ("multiple_choice", "text"):
            q_type = "multiple_choice" if q.get("options") else "text"

        options = q.get("options")
        if q_type == "multiple_choice":
            if not isinstance(options, list) or len(options) == 0:
                q_type = "text"
                options = None
            else:
                options = [str(opt).strip() for opt in options if str(opt).strip()]
        else:
            options = None

        text = str(q.get("text", "")).strip()
        correct_answer = str(q.get("correct_answer", "")).strip()
        if not text:
            continue
        if not correct_answer:
            correct_answer = "REVIEW_REQUIRED"

        normalized_questions.append(
            {
                "id": int(q.get("id") or idx),
                "text": text,
                "type": q_type,
                "options": options,
                "correct_answer": correct_answer,
            }
        )

    if not normalized_questions:
        raise ValueError("No non-empty questions could be extracted from the document.")

    return {
        "title": str(title).strip(),
        "questions": normalized_questions,
        "time_limit_minutes": int(data.get("time_limit_minutes") or 30),
    }


async def parse_text_to_exam(text_content: str, api_key: str) -> Dict[str, Any]:
    """
    Parses raw exam text/PDF content into normalized ExamCreate-compatible JSON.
    """
    if not api_key or len(api_key.strip()) < 5:
        raise ValueError("A valid API key is required for AI parsing.")

    if not text_content or len(text_content.strip()) < 10:
        raise ValueError("Document text is too short to extract exam questions.")

    genai.configure(api_key=api_key.strip())
    model = genai.GenerativeModel("gemini-1.5-flash")

    prompt = f"""
You are an expert educational AI. Extract exam questions from the provided content.
Return ONLY a valid JSON object. Do not include markdown formatting blocks, commentary, or conversational filler.

Schema:
{{
  "title": "String",
  "time_limit_minutes": 30,
  "questions": [
    {{
      "id": 1,
      "text": "Question statement here",
      "type": "multiple_choice",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_answer": "Option A"
    }}
  ]
}}

Rules:
- "type" must be either "multiple_choice" or "text".
- For "text" questions, set "options" to null.
- Ignore headers, footers, page numbers, and general instructions.
- If no answer key is present in the source, set "correct_answer" to "REVIEW_REQUIRED".
- If the content is completely unreadable or contains no questions, return {{"error": "Unable to parse"}}.

Input content:
{text_content}
"""

    try:
        response = model.generate_content(prompt)
        raw_text = response.text or ""
    except Exception as exc:
        raise RuntimeError(f"AI parsing request failed: {exc}") from exc

    cleaned = _clean_json_text(raw_text)
    try:
        parsed_data = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise ValueError(f"AI returned invalid JSON format: {exc}") from exc

    if not isinstance(parsed_data, dict):
        raise ValueError("AI output must be a JSON object.")

    return _normalize_exam_payload(parsed_data)
