"""
Backend API for the Cheat-Proof Exam Interface.
Now includes a persistent SQLite tracker database with max_students limit and auto-stop tracking.
"""
import os
import sqlite3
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
TRACKER_DB = BASE_DIR / "tracker.db"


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


# --- Tracker SQLite Storage ---
def _db() -> sqlite3.Connection:
    conn = sqlite3.connect(TRACKER_DB)
    conn.row_factory = sqlite3.Row
    return conn


def _init_tracker_db() -> None:
    with _db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS tracker_sessions (
                exam_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                total_questions INTEGER NOT NULL,
                time_limit_minutes INTEGER NOT NULL,
                created_at REAL NOT NULL,
                max_students INTEGER NOT NULL DEFAULT 9999,
                total_heartbeats INTEGER NOT NULL DEFAULT 0,
                last_heartbeat REAL NOT NULL DEFAULT 0,
                auto_stop_enabled BOOLEAN NOT NULL DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS tracker_attempts (
                attempt_id TEXT PRIMARY KEY,
                exam_id TEXT NOT NULL,
                student_name TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                answered INTEGER NOT NULL DEFAULT 0,
                total INTEGER NOT NULL DEFAULT 0,
                violations INTEGER NOT NULL DEFAULT 0,
                remaining_seconds INTEGER NOT NULL DEFAULT 0,
                current_question INTEGER NOT NULL DEFAULT 0,
                score INTEGER NOT NULL DEFAULT 0,
                percentage REAL NOT NULL DEFAULT 0,
                auto_submitted INTEGER NOT NULL DEFAULT 0,
                started_at REAL NOT NULL,
                last_seen REAL NOT NULL,
                submitted_at REAL
            );

            CREATE INDEX IF NOT EXISTS idx_tracker_attempts_exam
                ON tracker_attempts(exam_id);
            """
        )


_init_tracker_db()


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


class TrackerSessionCreate(BaseModel):
    title: str = Field(..., min_length=1)
    total_questions: int = Field(..., ge=1)
    time_limit_minutes: int = Field(..., ge=1)
    max_students: int = Field(9999, ge=1)


class HeartbeatRequest(BaseModel):
    attempt_id: str = Field(..., min_length=3, max_length=100)
    student_name: str = Field(..., min_length=1, max_length=100)
    status: str = Field("active", pattern="^(active|submitted|expired)$")
    answered: int = Field(0, ge=0)
    total: int = Field(0, ge=0)
    violations: int = Field(0, ge=0)
    remaining_seconds: int = Field(0, ge=0)
    current_question: int = Field(0, ge=0)


class TrackerSubmitRequest(BaseModel):
    attempt_id: str = Field(..., min_length=3, max_length=100)
    student_name: str = Field(..., min_length=1, max_length=100)
    score: int = Field(..., ge=0)
    total: int = Field(..., ge=0)
    percentage: float = Field(..., ge=0, le=100)
    violations: int = Field(0, ge=0)
    auto_submitted: bool = False


class ExamResponse(BaseModel):
    exam_id: str
    status: str
    message: str
    share_path: Optional[str] = None
    exam_data: Optional[Dict[str, Any]] = None
    self_contained_bundle: Optional[Dict[str, Any]] = None


# --- FastAPI App Setup ---
app = FastAPI(
    title="Cheat-Proof Exam API (Serverless + Live Tracker Edition)",
    description="Document parsing, self-contained exam bundles, and a live tracker with max_students limit.",
    version="3.0.1",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --- Exam Session Store (for bundle retrieval) ---
active_sessions: Dict[str, Dict[str, Any]] = {}


def _create_exam_session(validated_exam: ExamCreate) -> ExamResponse:
    exam_id = f"exam_{secrets.token_hex(4)}"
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
        "message": "Cheat-Proof Exam API v3.0.1 with live tracker is running.",
        "api_key_configured": bool(STORED_API_KEY),
    }


@app.get("/health", include_in_schema=False)
async def health_check():
    return {
        "status": "ok",
        "service": "exam-backend",
        "active_sessions": len(active_sessions),
        "api_key_configured": bool(STORED_API_KEY),
        "tracker_db": str(TRACKER_DB),
    }


@app.get("/api/v1/config/status", summary="Check whether backend API key is configured")
async def config_status():
    return {"api_key_configured": bool(STORED_API_KEY), "env_file_exists": ENV_FILE.exists()}


@app.post("/api/v1/config/set-api-key", summary="Permanently save the Gemini API key in backend/.env")
async def set_api_key(config: ApiKeyConfig):
    global STORED_API_KEY
    key = config.api_key.strip()
    if len(key) < 5:
        raise HTTPException(status_code=400, detail="API key is too short.")
    _save_env_key("GEMINI_API_KEY", key)
    STORED_API_KEY = key
    return {"status": "ok", "api_key_configured": True, "message": "API key saved permanently."}


@app.post("/api/v1/exam/parse", response_model=ExamCreate, summary="Parse raw text with AI")
async def parse_exam_draft(payload: ParseRequest):
    api_key = _get_effective_api_key(payload.api_key)
    if not api_key:
        raise HTTPException(status_code=400, detail="No API key configured.")
    try:
        parsed = await parse_text_to_exam(payload.raw_text, api_key)
        return ExamCreate(**parsed)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI parsing error: {exc}")


@app.post("/api/v1/exam/parse-file", response_model=ExamCreate, summary="Upload PDF/TXT/MD/ZIP and parse with AI")
async def parse_exam_file(file: UploadFile = File(...), time_limit_minutes: int = Form(30)):
    api_key = _get_effective_api_key()
    if not api_key:
        raise HTTPException(status_code=400, detail="No API key configured.")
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


@app.post("/api/v1/exam/create", response_model=ExamResponse, summary="Publish exam bundle")
async def create_exam(exam: ExamCreate):
    return _create_exam_session(exam)


@app.get("/api/v1/exam/{exam_id}", summary="Retrieve exam bundle")
async def get_exam_bundle(exam_id: str):
    if exam_id not in active_sessions:
        raise HTTPException(status_code=404, detail="Exam session not found.")
    return active_sessions[exam_id]["bundle"]


# --- Live Tracker Endpoints ---
def _get_exam_session_row(exam_id: str):
    with _db() as conn:
        return conn.execute(
            "SELECT * FROM tracker_sessions WHERE exam_id = ?", (exam_id,)
        ).fetchone()


def _count_active_attempts(exam_id: str, now: float) -> int:
    with _db() as conn:
        rows = conn.execute(
            "SELECT last_seen FROM tracker_attempts WHERE exam_id = ? AND status = 'active'",
            (exam_id,),
        ).fetchall()
    online = 0
    for r in rows:
        if now - r["last_seen"] <= 45:
            online += 1
    return online


def _count_distinct_attempts(exam_id: str) -> int:
    with _db() as conn:
        row = conn.execute(
            "SELECT COUNT(DISTINCT attempt_id) AS c FROM tracker_attempts WHERE exam_id = ?",
            (exam_id,),
        ).fetchone()
    return row["c"] if row else 0


def _should_auto_stop(exam_id: str) -> bool:
    """Auto-stop when all attempts are submitted or offline >45s."""
    now = time.time()
    with _db() as conn:
        session = conn.execute(
            "SELECT auto_stop_enabled FROM tracker_sessions WHERE exam_id = ?", (exam_id,)
        ).fetchone()
        if not session or not session["auto_stop_enabled"]:
            return False
        # Get active attempts
        rows = conn.execute(
            "SELECT last_seen FROM tracker_attempts WHERE exam_id = ? AND status = 'active'",
            (exam_id,),
        ).fetchall()
        for r in rows:
            if now - r["last_seen"] > 45:
                # If no active attempts remain online, auto-stop
                return True
        # Also check if all attempts are submitted
        row = conn.execute(
            "SELECT COUNT(*) AS c FROM tracker_attempts WHERE exam_id = ? AND status = 'submitted'",
            (exam_id,),
        ).fetchone()
        if row and row["c"] > 0:
            # Auto-stop after a short grace period if no new active attempts
            # (simple heuristic: if total submitted >= 1 and no online active)
            return len(rows) == 0
    return False


@app.post("/api/v1/tracker/sessions/{exam_id}/register", summary="Register an exam for live tracking with optional max_students limit")
async def register_tracker_session(exam_id: str, payload: TrackerSessionCreate):
    session_exists = False
    with _db() as conn:
        row = conn.execute(
            "SELECT * FROM tracker_sessions WHERE exam_id = ?", (exam_id,)
        ).fetchone()
        if row:
            session_exists = True
            # Update max_students if provided
            conn.execute(
                "UPDATE tracker_sessions SET max_students = ? WHERE exam_id = ?",
                (payload.max_students, exam_id),
            )
        else:
            conn.execute(
                """
                INSERT INTO tracker_sessions (exam_id, title, total_questions, time_limit_minutes, created_at, max_students)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (exam_id, payload.title, payload.total_questions, payload.time_limit_minutes, time.time(), payload.max_students),
            )
    return {"status": "ok", "exam_id": exam_id}


@app.post("/api/v1/tracker/sessions/{exam_id}/heartbeat", summary="Record student heartbeat every 30 seconds (respects max_students limit)")
async def tracker_heartbeat(exam_id: str, payload: HeartbeatRequest):
    now = time.time()
    with _db() as conn:
        session = conn.execute(
            "SELECT * FROM tracker_sessions WHERE exam_id = ?", (exam_id,)
        ).fetchone()
        if not session:
            raise HTTPException(status_code=404, detail="Exam session not found.")

        # Check max_students limit: count distinct attempts (including this attempt_id if new)
        active_attempts = conn.execute(
            "SELECT COUNT(DISTINCT attempt_id) AS c FROM tracker_attempts WHERE exam_id = ? AND status = 'active'",
            (exam_id,),
        ).fetchone()["c"]

        if payload.attempt_id not in [r["attempt_id"] for r in conn.execute(
            "SELECT attempt_id FROM tracker_attempts WHERE exam_id = ?",
            (exam_id,),
        ).fetchall()]:
            # New attempt
            if active_attempts + 1 > session["max_students"]:
                raise HTTPException(
                    status_code=400,
                    detail=f"Max students limit reached ({session['max_students']}). This exam is full.",
                )

        # Update or insert attempt
        existing = conn.execute(
            "SELECT attempt_id FROM tracker_attempts WHERE attempt_id = ?",
            (payload.attempt_id,),
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE tracker_attempts
                SET student_name = ?, status = ?, answered = ?, total = ?,
                    violations = ?, remaining_seconds = ?, current_question = ?,
                    last_seen = ?
                WHERE attempt_id = ?
                """,
                (
                    payload.student_name,
                    payload.status,
                    payload.answered,
                    payload.total,
                    payload.violations,
                    payload.remaining_seconds,
                    payload.current_question,
                    now,
                    payload.attempt_id,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO tracker_attempts
                    (attempt_id, exam_id, student_name, status, answered, total,
                     violations, remaining_seconds, current_question,
                     started_at, last_seen)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.attempt_id,
                    exam_id,
                    payload.student_name,
                    payload.status,
                    payload.answered,
                    payload.total,
                    payload.violations,
                    payload.remaining_seconds,
                    payload.current_question,
                    now,
                    now,
                ),
            )

        # Auto-stop check after heartbeat
        if _should_auto_stop(exam_id):
            # Mark all active attempts as expired
            with _db() as conn:
                conn.execute(
                    "UPDATE tracker_attempts SET status = 'expired' WHERE exam_id = ? AND status = 'active'",
                    (exam_id,),
                )
    return {"status": "recorded", "server_time": now}


@app.post("/api/v1/tracker/sessions/{exam_id}/submit", summary="Report final student result to tracker")
async def tracker_submit(exam_id: str, payload: TrackerSubmitRequest):
    now = time.time()
    with _db() as conn:
        existing = conn.execute(
            "SELECT attempt_id FROM tracker_attempts WHERE attempt_id = ?",
            (payload.attempt_id,),
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE tracker_attempts
                SET student_name = ?, status = 'submitted', score = ?, total = ?,
                    percentage = ?, violations = ?, auto_submitted = ?,
                    remaining_seconds = 0, last_seen = ?, submitted_at = ?
                WHERE attempt_id = ? AND exam_id = ?
                """,
                (
                    payload.student_name,
                    payload.score,
                    payload.total,
                    payload.percentage,
                    payload.violations,
                    1 if payload.auto_submitted else 0,
                    now,
                    now,
                    payload.attempt_id,
                    exam_id,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO tracker_attempts
                    (attempt_id, exam_id, student_name, status, score, total,
                     percentage, violations, auto_submitted, started_at,
                     last_seen, submitted_at)
                VALUES (?, ?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.attempt_id,
                    exam_id,
                    payload.student_name,
                    payload.score,
                    payload.total,
                    payload.percentage,
                    payload.violations,
                    1 if payload.auto_submitted else 0,
                    now,
                    now,
                    now,
                ),
            )
    return {"status": "submitted", "server_time": now}


@app.get("/api/v1/tracker/sessions/{exam_id}/status", summary="Teacher polling endpoint for live student progress")
async def tracker_status(exam_id: str):
    now = time.time()
    with _db() as conn:
        session = conn.execute(
            "SELECT * FROM tracker_sessions WHERE exam_id = ?", (exam_id,)
        ).fetchone()
        attempts = conn.execute(
            "SELECT * FROM tracker_attempts WHERE exam_id = ? ORDER BY last_seen DESC",
            (exam_id,),
        ).fetchall()

    attempt_list = []
    online_count = 0
    submitted_count = 0
    for a in attempts:
        is_online = a["status"] == "active" and (now - a["last_seen"]) <= 45
        if is_online:
            online_count += 1
        if a["status"] == "submitted":
            submitted_count += 1
        attempt_list.append(
            {
                "attempt_id": a["attempt_id"],
                "student_name": a["student_name"],
                "status": a["status"],
                "online": is_online,
                "answered": a["answered"],
                "total": a["total"],
                "progress_pct": round((a["answered"] / a["total"]) * 100, 1)
                if a["total"] > 0
                else 0,
                "violations": a["violations"],
                "remaining_seconds": a["remaining_seconds"],
                "current_question": a["current_question"],
                "score": a["score"],
                "percentage": a["percentage"],
                "auto_submitted": bool(a["auto_submitted"]),
                "started_at": a["started_at"],
                "last_seen": a["last_seen"],
                "submitted_at": a["submitted_at"],
            }
        )

    return {
        "exam_id": exam_id,
        "title": session["title"] if session else "Untitled Exam",
        "total_questions": session["total_questions"] if session else 0,
        "time_limit_minutes": session["time_limit_minutes"] if session else 0,
        "max_students": session["max_students"] if session else 9999,
        "server_time": now,
        "online_count": online_count,
        "submitted_count": submitted_count,
        "total_attempts": len(attempt_list),
        "attempts": attempt_list,
    }


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
