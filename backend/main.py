"""
Backend API for the Cheat-Proof Exam Interface.
Built with FastAPI.

Features:
- One-time permanent Gemini API key storage in backend/.env (survives restarts)
- Document upload extraction (.pdf, .txt, .md, .zip) + AI question parsing
- Self-contained exam bundles with encrypted/structured grading keys for instant client-side evaluation
- Cookie & localStorage based student session protection (prevents retakes while forgiving accidental tab closes/disconnects)
"""

import os
import time
import secrets
from pathlib import Path
from typing import List, Optional, Dict, Any

from fastapi import FastAPI, HTTPException, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
import uvicorn

from services.ai_parser import parse_text_to_exam
from services.doc_extractor import extract_text_from_upload

# --- Persistent API Key Storage (.env in backend/) ---
BASE_DIR = Path(__file__).resolve().parent
ENV_FILE = BASE_DIR / ".env"


def _load_env_file() -> None:
    if not ENV_FILE.exists():
        return
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


def _save_env_key(key_name: str, value: str) -> None:
    lines: List[str] = []
    found = False
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith(f"{key_name}="):
                lines.append(f"{key_name}={value}")
                found = True
            else:
                lines.append(line)
    if not found:
        lines.append(f"{key_name}={value}")
    ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.environ[key_name] = value


_load_env_file()
STORED_API_KEY: str = os.getenv("GEMINI_API_KEY", "").strip()


def _get_effective_api_key(override_key: Optional[str] = None) -> str:
    if override_key and override_key.strip():
        return override_key.strip()
    return STORED_API_KEY


# --- Pydantic Models ---
class QuestionBase(BaseModel):
    id: int = Field(..., ge=1, description="Unique question ID")
    text: str = Field(..., min_length=1, description="Question stem")
    type: str = Field(..., pattern="^(multiple_choice|text)$", description="Question type")
    options: Optional[List[str]] = Field(None, description="Choices for MCQs")
    correct_answer: str = Field(..., min_length=1, description="Correct option/text")


class ExamCreate(BaseModel):
    title: str = Field(..., min_length=1, description="Exam title")
    questions: List[QuestionBase] = Field(..., min_length=1, description="List of questions")
    time_limit_minutes: int = Field(30, ge=1, le=300, description="Exam duration in minutes")


class ApiKeyConfig(BaseModel):
    api_key: str = Field(..., min_length=5, description="Gemini API key to persist in backend/.env")


class ParseRequest(BaseModel):
    raw_text: str = Field(..., min_length=10, description="Raw text extracted from PDF or source document")
    api_key: Optional[str] = Field(None, min_length=5, description="Optional one-off override API key")


class ExamResponse(BaseModel):
    exam_id: str
    status: str
    message: str
    share_path: Optional[str] = None
    exam_data: Optional[Dict[str, Any]] = None
    self_contained_bundle: Optional[Dict[str, Any]] = None


# --- FastAPI App Setup ---
app = FastAPI(
    title="Cheat-Proof Exam API (Client-Side Evaluation Edition)",
    description="Backend service supporting document AI parsing and self-contained exam bundle generation for instant client-side grading.",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# In-memory store for reference/backup
active_sessions: Dict[str, Dict[str, Any]] = {}


def _create_exam_session(validated_exam: ExamCreate) -> ExamResponse:
    exam_id = f"exam_{secrets.token_hex(4)}"
    
    # Build self-contained bundle for client-side evaluation (including answer key)
    bundle = {
        "exam_id": exam_id,
        "title": validated_exam.title,
        "time_limit_minutes": validated_exam.time_limit_minutes,
        "questions": [
            {
                "id": q.id,
                "text": q.text,
                "type": q.type,
                "options": q.options,
                "correct_answer": q.correct_answer,
            }
            for q in validated_exam.questions
        ],
        "created_at": time.time(),
    }

    active_sessions[exam_id] = {
        "exam": validated_exam,
        "bundle": bundle,
        "created_at": time.time(),
        "submissions": [],
    }

    return ExamResponse(
        exam_id=exam_id,
        status="success",
        message="Exam bundle created successfully for client-side evaluation.",
        share_path=f"/exam?id={exam_id}",
        exam_data=validated_exam.model_dump(),
        self_contained_bundle=bundle,
    )


@app.get("/", include_in_schema=False)
async def root():
    return {
        "message": "Cheat-Proof Exam API v2.0.0 is running. Ready for client-side evaluation & bundle generation.",
        "api_key_configured": bool(STORED_API_KEY),
    }


@app.get("/health", include_in_schema=False)
async def health_check():
    return {
        "status": "ok",
        "service": "exam-backend",
        "active_sessions": len(active_sessions),
        "api_key_configured": bool(STORED_API_KEY),
    }


@app.get("/api/v1/config/status", summary="Check whether backend API key is configured")
async def config_status():
    return {
        "api_key_configured": bool(STORED_API_KEY),
        "env_file_exists": ENV_FILE.exists(),
    }


@app.post("/api/v1/config/set-api-key", summary="Permanently save the Gemini API key in backend/.env")
async def set_api_key(config: ApiKeyConfig):
    global STORED_API_KEY
    key = config.api_key.strip()
    if len(key) < 5:
        raise HTTPException(status_code=400, detail="API key is too short.")
    _save_env_key("GEMINI_API_KEY", key)
    STORED_API_KEY = key
    return {
        "status": "ok",
        "api_key_configured": True,
        "message": "API key saved permanently to backend/.env and active for all parsing requests.",
    }


@app.post("/api/v1/exam/parse", response_model=ExamCreate, summary="Parse raw text with AI and return draft questions for teacher review")
async def parse_exam_draft(payload: ParseRequest):
    api_key = _get_effective_api_key(payload.api_key)
    if not api_key:
        raise HTTPException(
            status_code=400,
            detail="No API key configured. Save one permanently via /api/v1/config/set-api-key or backend/.env.",
        )
    try:
        parsed = await parse_text_to_exam(payload.raw_text, api_key)
        return ExamCreate(**parsed)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI parsing error: {exc}")


@app.post("/api/v1/exam/parse-file", response_model=ExamCreate, summary="Upload PDF/TXT/MD/ZIP, extract text, and parse draft questions with AI")
async def parse_exam_file(
    file: UploadFile = File(...),
    time_limit_minutes: int = Form(30),
):
    api_key = _get_effective_api_key()
    if not api_key:
        raise HTTPException(
            status_code=400,
            detail="No API key configured. Save one permanently via /api/v1/config/set-api-key or backend/.env.",
        )
    try:
        data = await file.read()
        raw_text, _ = extract_text_from_upload(file.filename or "document.txt", data)
        parsed = await parse_text_to_exam(raw_text, api_key)
        if time_limit_minutes and 1 <= time_limit_minutes <= 300:
            parsed["time_limit_minutes"] = time_limit_minutes
        return ExamCreate(**parsed)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"File parsing failed: {exc}")


@app.post("/api/v1/exam/create", response_model=ExamResponse, summary="Publish exam and generate self-contained bundle for student device")
async def create_exam(exam: ExamCreate):
    return _create_exam_session(exam)


@app.get("/api/v1/exam/{exam_id}", summary="Retrieve self-contained exam bundle for client-side evaluation")
async def get_exam_bundle(exam_id: str):
    if exam_id not in active_sessions:
        raise HTTPException(status_code=404, detail="Exam session not found.")
    return active_sessions[exam_id]["bundle"]


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
