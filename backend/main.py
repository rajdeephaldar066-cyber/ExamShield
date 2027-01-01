"""
Teacher-hosted ExamShield API.

The teacher runs this service during an exam session. Exam data, answer keys,
attempts and results are stored in SQLite on the teacher's machine.
Student-facing endpoints never return correct answers.
"""
import hashlib
from contextlib import contextmanager
import json
import os
import secrets
import sqlite3
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import uvicorn
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from services.ai_parser import parse_text_to_exam
from services.doc_extractor import extract_text_from_upload


BASE_DIR = Path(__file__).resolve().parent
ENV_FILE = BASE_DIR / ".env"
DB_FILE = Path(os.getenv("EXAMSHIELD_DB_PATH", str(BASE_DIR / "examshield.sqlite3")))


def _load_env_file() -> None:
    if not ENV_FILE.exists():
        return
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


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
STORED_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()


def _get_effective_api_key(override_key: Optional[str] = None) -> str:
    return override_key.strip() if override_key and override_key.strip() else STORED_API_KEY


def _connect() -> sqlite3.Connection:
    DB_FILE.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_FILE, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@contextmanager
def _db():
    conn = _connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _init_db() -> None:
    with _db() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS exams (
                exam_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                time_limit_minutes INTEGER NOT NULL,
                max_students INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'open',
                teacher_token_hash TEXT NOT NULL,
                created_at REAL NOT NULL,
                completed_at REAL
            );

            CREATE TABLE IF NOT EXISTS questions (
                exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
                question_id INTEGER NOT NULL,
                text TEXT NOT NULL,
                type TEXT NOT NULL,
                options_json TEXT,
                correct_answer TEXT NOT NULL,
                PRIMARY KEY (exam_id, question_id)
            );

            CREATE TABLE IF NOT EXISTS attempts (
                attempt_id TEXT PRIMARY KEY,
                exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
                student_name TEXT NOT NULL,
                client_id_hash TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                started_at REAL NOT NULL,
                expires_at REAL NOT NULL,
                last_seen_at REAL NOT NULL,
                answers_json TEXT NOT NULL DEFAULT '{}',
                questions_attempted INTEGER NOT NULL DEFAULT 0,
                violations INTEGER NOT NULL DEFAULT 0,
                score INTEGER,
                total_gradable INTEGER,
                correct_answers INTEGER,
                wrong_answers INTEGER,
                percentage REAL,
                auto_submitted INTEGER NOT NULL DEFAULT 0,
                submitted_at REAL,
                student_code_hash TEXT,
                UNIQUE (exam_id, client_id_hash)
            );

            CREATE TABLE IF NOT EXISTS student_codes (
                exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
                code_hash TEXT NOT NULL,
                redeemed_attempt_id TEXT,
                created_at REAL NOT NULL,
                PRIMARY KEY (exam_id, code_hash)
            );

            CREATE INDEX IF NOT EXISTS idx_attempts_exam_id ON attempts(exam_id);
            CREATE INDEX IF NOT EXISTS idx_attempts_exam_status ON attempts(exam_id, status);
            """
        )


_init_db()
with _db() as conn:
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(attempts)").fetchall()}
    if "student_code_hash" not in columns:
        conn.execute("ALTER TABLE attempts ADD COLUMN student_code_hash TEXT")


class QuestionInput(BaseModel):
    id: int = Field(..., ge=1)
    text: str = Field(..., min_length=1, max_length=10000)
    type: str = Field(..., pattern="^(multiple_choice|text)$")
    options: Optional[List[str]] = None
    correct_answer: str = Field(..., min_length=1, max_length=2000)


class ExamCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    questions: List[QuestionInput] = Field(..., min_length=1, max_length=500)
    time_limit_minutes: int = Field(30, ge=1, le=300)
    max_students: int = Field(30, ge=1, le=500)


class ApiKeyConfig(BaseModel):
    api_key: str = Field(..., min_length=5)


class ParseRequest(BaseModel):
    raw_text: str = Field(..., min_length=10)
    api_key: Optional[str] = Field(None, min_length=5)


class StartAttemptRequest(BaseModel):
    student_name: str = Field(..., min_length=1, max_length=100)
    client_id: str = Field(..., min_length=16, max_length=128)
    access_code: str = Field(..., min_length=8, max_length=32)


class HeartbeatRequest(BaseModel):
    answers: Dict[str, str] = Field(default_factory=dict)
    violations: int = Field(0, ge=0, le=1000)


class SubmitAttemptRequest(BaseModel):
    answers: Dict[str, str] = Field(default_factory=dict)
    violations: int = Field(0, ge=0, le=1000)
    auto_submitted: bool = False


class ExamResponse(BaseModel):
    exam_id: str
    title: str
    status: str
    max_students: int
    teacher_token: str
    created_at: float
    student_codes: List[str]


app = FastAPI(
    title="ExamShield Teacher-Hosted Exam API",
    description="Temporary teacher-hosted exam sessions, server-side grading and live tracking.",
    version="3.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _require_teacher(exam_id: str, authorization: Optional[str]) -> sqlite3.Row:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Teacher access token is required.")
    token = authorization[7:].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Teacher access token is required.")
    with _db() as conn:
        exam = conn.execute("SELECT * FROM exams WHERE exam_id = ?", (exam_id,)).fetchone()
    if exam is None:
        raise HTTPException(status_code=404, detail="Exam session not found.")
    if not secrets.compare_digest(_hash(token), exam["teacher_token_hash"]):
        raise HTTPException(status_code=403, detail="Invalid teacher access token.")
    return exam


def _question_rows(conn: sqlite3.Connection, exam_id: str) -> List[sqlite3.Row]:
    return conn.execute(
        "SELECT * FROM questions WHERE exam_id = ? ORDER BY question_id",
        (exam_id,),
    ).fetchall()


def _attempt_result(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "attempt_id": row["attempt_id"],
        "student_name": row["student_name"],
        "status": row["status"],
        "started_at": row["started_at"],
        "expires_at": row["expires_at"],
        "last_seen_at": row["last_seen_at"],
        "questions_attempted": row["questions_attempted"],
        "correct_answers": row["correct_answers"],
        "wrong_answers": row["wrong_answers"],
        "score": row["score"],
        "total_gradable": row["total_gradable"],
        "percentage": row["percentage"],
        "violations": row["violations"],
        "auto_submitted": bool(row["auto_submitted"]),
        "submitted_at": row["submitted_at"],
    }


def _grade_answers(
    conn: sqlite3.Connection,
    exam_id: str,
    answers: Dict[str, str],
) -> Dict[str, Any]:
    questions = _question_rows(conn, exam_id)
    gradable = [
        question for question in questions
        if question["correct_answer"].strip().upper() != "REVIEW_REQUIRED"
    ]
    score = 0
    attempted_gradable = 0
    questions_attempted = 0

    for question in questions:
        answer = str(answers.get(str(question["question_id"]), "")).strip()
        if answer:
            questions_attempted += 1

    for question in gradable:
        answer = str(answers.get(str(question["question_id"]), "")).strip()
        if not answer:
            continue
        attempted_gradable += 1
        expected = question["correct_answer"].strip().casefold()
        if answer.casefold() == expected:
            score += 1

    total_gradable = len(gradable)
    wrong_answers = attempted_gradable - score
    percentage = round((score / total_gradable) * 100, 1) if total_gradable else 0.0

    return {
        "questions_attempted": questions_attempted,
        "score": score,
        "correct_answers": score,
        "wrong_answers": wrong_answers,
        "total_gradable": total_gradable,
        "percentage": percentage,
    }


def _finalize_attempt(
    conn: sqlite3.Connection,
    attempt: sqlite3.Row,
    answers: Dict[str, str],
    violations: int,
    auto_submitted: bool,
) -> Dict[str, Any]:
    if attempt["status"] == "submitted":
        return _attempt_result(attempt)

    grade = _grade_answers(conn, attempt["exam_id"], answers)
    submitted_at = time.time()
    conn.execute(
        """
        UPDATE attempts
        SET status = 'submitted',
            answers_json = ?,
            questions_attempted = ?,
            violations = ?,
            score = ?,
            total_gradable = ?,
            correct_answers = ?,
            wrong_answers = ?,
            percentage = ?,
            auto_submitted = ?,
            submitted_at = ?,
            last_seen_at = ?
        WHERE attempt_id = ?
        """,
        (
            json.dumps(answers, ensure_ascii=False),
            grade["questions_attempted"],
            max(int(attempt["violations"]), violations),
            grade["score"],
            grade["total_gradable"],
            grade["correct_answers"],
            grade["wrong_answers"],
            grade["percentage"],
            1 if auto_submitted else 0,
            submitted_at,
            submitted_at,
            attempt["attempt_id"],
        ),
    )
    updated = conn.execute(
        "SELECT * FROM attempts WHERE attempt_id = ?",
        (attempt["attempt_id"],),
    ).fetchone()
    _maybe_complete_exam(conn, attempt["exam_id"])
    return _attempt_result(updated)


def _maybe_complete_exam(conn: sqlite3.Connection, exam_id: str) -> None:
    exam = conn.execute("SELECT * FROM exams WHERE exam_id = ?", (exam_id,)).fetchone()
    if exam is None or exam["status"] != "open":
        return

    attempts = conn.execute(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END) AS submitted "
        "FROM attempts WHERE exam_id = ?",
        (exam_id,),
    ).fetchone()
    total = int(attempts["total"] or 0)
    submitted = int(attempts["submitted"] or 0)

    # The session is complete only after every configured seat has been used
    # and every admitted attempt has submitted.
    if total >= int(exam["max_students"]) and submitted >= total:
        conn.execute(
            "UPDATE exams SET status = 'completed', completed_at = ? WHERE exam_id = ?",
            (time.time(), exam_id),
        )


def _expire_overdue_attempts(conn: sqlite3.Connection, exam_id: str) -> None:
    now = time.time()
    overdue = conn.execute(
        "SELECT * FROM attempts WHERE exam_id = ? AND status = 'active' AND expires_at <= ?",
        (exam_id, now),
    ).fetchall()
    for attempt in overdue:
        try:
            answers = json.loads(attempt["answers_json"] or "{}")
        except json.JSONDecodeError:
            answers = {}
        _finalize_attempt(
            conn,
            attempt,
            answers if isinstance(answers, dict) else {},
            int(attempt["violations"]),
            True,
        )


def _get_student_exam(conn: sqlite3.Connection, exam_id: str) -> Dict[str, Any]:
    exam = conn.execute("SELECT * FROM exams WHERE exam_id = ?", (exam_id,)).fetchone()
    if exam is None:
        raise HTTPException(status_code=404, detail="Exam session not found.")

    _expire_overdue_attempts(conn, exam_id)
    exam = conn.execute("SELECT * FROM exams WHERE exam_id = ?", (exam_id,)).fetchone()
    attempts_started = conn.execute(
        "SELECT COUNT(*) FROM attempts WHERE exam_id = ?",
        (exam_id,),
    ).fetchone()[0]

    # Deliberately omit correct_answer and teacher_token from student responses.
    questions = [
        {
            "id": question["question_id"],
            "text": question["text"],
            "type": question["type"],
            "options": json.loads(question["options_json"]) if question["options_json"] else None,
        }
        for question in _question_rows(conn, exam_id)
    ]

    return {
        "exam_id": exam["exam_id"],
        "title": exam["title"],
        "time_limit_minutes": exam["time_limit_minutes"],
        "question_count": len(questions),
        "max_students": exam["max_students"],
        "attempts_started": attempts_started,
        "accepting_attempts": exam["status"] == "open" and attempts_started < exam["max_students"],
        "status": exam["status"],
        "questions": questions,
    }


@app.get("/", include_in_schema=False)
async def root():
    return {
        "message": "ExamShield teacher-hosted API is running.",
        "api_key_configured": bool(STORED_API_KEY),
    }


@app.get("/health", include_in_schema=False)
async def health_check():
    with _db() as conn:
        active = conn.execute(
            "SELECT COUNT(*) FROM attempts WHERE status = 'active'"
        ).fetchone()[0]
    return {
        "status": "ok",
        "service": "examshield-teacher-host",
        "active_attempts": active,
        "api_key_configured": bool(STORED_API_KEY),
    }


@app.get("/api/v1/config/status")
async def config_status():
    return {"api_key_configured": bool(STORED_API_KEY), "env_file_exists": ENV_FILE.exists()}


@app.post("/api/v1/config/set-api-key")
async def set_api_key(config: ApiKeyConfig):
    global STORED_API_KEY
    key = config.api_key.strip()
    if len(key) < 5:
        raise HTTPException(status_code=400, detail="API key is too short.")
    _save_env_key("GEMINI_API_KEY", key)
    STORED_API_KEY = key
    return {"status": "ok", "api_key_configured": True, "message": "API key saved."}


@app.post("/api/v1/exam/parse", summary="Parse raw text with AI for teacher review")
async def parse_exam_draft(payload: ParseRequest):
    api_key = _get_effective_api_key(payload.api_key)
    if not api_key:
        raise HTTPException(status_code=400, detail="No Gemini API key is configured.")
    try:
        parsed = await parse_text_to_exam(payload.raw_text, api_key)
        return ExamCreate(**parsed, max_students=30)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI parsing error: {exc}")


@app.post("/api/v1/exam/parse-file", summary="Extract and parse an uploaded document")
async def parse_exam_file(file: UploadFile = File(...), time_limit_minutes: int = Form(30)):
    api_key = _get_effective_api_key()
    if not api_key:
        raise HTTPException(status_code=400, detail="No Gemini API key is configured.")
    try:
        data = await file.read()
        raw_text, _ = extract_text_from_upload(file.filename or "document.txt", data)
        parsed = await parse_text_to_exam(raw_text, api_key)
        if 1 <= time_limit_minutes <= 300:
            parsed["time_limit_minutes"] = time_limit_minutes
        return ExamCreate(**parsed, max_students=30)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"File parsing failed: {exc}")


@app.post("/api/v1/exam/create", response_model=ExamResponse)
async def create_exam(exam: ExamCreate):
    exam_id = "exam_" + secrets.token_hex(6)
    teacher_token = secrets.token_urlsafe(32)
    created_at = time.time()
    student_codes = [
        "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(10))
        for _ in range(exam.max_students)
    ]
    with _db() as conn:
        conn.execute(
            """
            INSERT INTO exams
                (exam_id, title, time_limit_minutes, max_students, status, teacher_token_hash, created_at)
            VALUES (?, ?, ?, ?, 'open', ?, ?)
            """,
            (
                exam_id,
                exam.title.strip(),
                exam.time_limit_minutes,
                exam.max_students,
                _hash(teacher_token),
                created_at,
            ),
        )
        for question in exam.questions:
            options_json = json.dumps(question.options, ensure_ascii=False) if question.options else None
            conn.execute(
                """
                INSERT INTO questions
                    (exam_id, question_id, text, type, options_json, correct_answer)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    exam_id,
                    question.id,
                    question.text.strip(),
                    question.type,
                    options_json,
                    question.correct_answer.strip(),
                ),
            )
        conn.executemany(
            "INSERT INTO student_codes (exam_id, code_hash, created_at) VALUES (?, ?, ?)",
            [(exam_id, _hash(code), created_at) for code in student_codes],
        )

    return ExamResponse(
        exam_id=exam_id,
        title=exam.title.strip(),
        status="open",
        max_students=exam.max_students,
        teacher_token=teacher_token,
        created_at=created_at,
        student_codes=student_codes,
    )


@app.get("/api/v1/exam/{exam_id}")
async def get_student_exam(exam_id: str):
    with _db() as conn:
        return _get_student_exam(conn, exam_id)


@app.post("/api/v1/exam/{exam_id}/start")
async def start_student_attempt(exam_id: str, payload: StartAttemptRequest):
    now = time.time()
    client_hash = _hash(payload.client_id)
    code_hash = _hash(payload.access_code.strip().upper())
    with _db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        exam = conn.execute("SELECT * FROM exams WHERE exam_id = ?", (exam_id,)).fetchone()
        if exam is None:
            raise HTTPException(status_code=404, detail="Exam session not found.")

        existing = conn.execute(
            "SELECT * FROM attempts WHERE exam_id = ? AND client_id_hash = ?",
            (exam_id, client_hash),
        ).fetchone()
        if existing is not None:
            if existing["student_code_hash"] != code_hash:
                raise HTTPException(status_code=403, detail="This browser is already registered with a different student code.")
            if existing["status"] == "submitted":
                raise HTTPException(status_code=409, detail="This browser has already submitted this exam.")
            try:
                saved_answers = json.loads(existing["answers_json"] or "{}")
            except json.JSONDecodeError:
                saved_answers = {}
            return {
                "attempt_id": existing["attempt_id"],
                "exam_id": exam_id,
                "started_at": existing["started_at"],
                "expires_at": existing["expires_at"],
                "time_limit_minutes": exam["time_limit_minutes"],
                "status": "active",
                "resumed": True,
                "student_name": existing["student_name"],
                "answers": saved_answers if isinstance(saved_answers, dict) else {},
                "violations": int(existing["violations"]),
            }

        if exam["status"] != "open":
            raise HTTPException(status_code=410, detail="This exam session is closed.")
        student_code = conn.execute(
            "SELECT redeemed_attempt_id FROM student_codes WHERE exam_id = ? AND code_hash = ?",
            (exam_id, code_hash),
        ).fetchone()
        if student_code is None:
            raise HTTPException(status_code=403, detail="Invalid student access code.")
        if student_code["redeemed_attempt_id"] is not None:
            raise HTTPException(status_code=409, detail="This student access code has already been used.")
        attempts_started = conn.execute(
            "SELECT COUNT(*) FROM attempts WHERE exam_id = ?",
            (exam_id,),
        ).fetchone()[0]
        if attempts_started >= exam["max_students"]:
            raise HTTPException(
                status_code=409,
                detail=f"This exam has reached its student limit ({exam['max_students']}).",
            )

        attempt_id = secrets.token_urlsafe(24)
        expires_at = now + exam["time_limit_minutes"] * 60
        conn.execute(
            """
            INSERT INTO attempts
                (attempt_id, exam_id, student_name, client_id_hash, status, started_at, expires_at, last_seen_at, student_code_hash)
            VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)
            """,
            (
                attempt_id,
                exam_id,
                payload.student_name.strip(),
                client_hash,
                now,
                expires_at,
                now,
                code_hash,
            ),
        )
        conn.execute(
            "UPDATE student_codes SET redeemed_attempt_id = ? WHERE exam_id = ? AND code_hash = ?",
            (attempt_id, exam_id, code_hash),
        )

    return {
        "attempt_id": attempt_id,
        "exam_id": exam_id,
        "started_at": now,
        "expires_at": expires_at,
        "time_limit_minutes": exam["time_limit_minutes"],
        "status": "active",
        "resumed": False,
        "student_name": payload.student_name.strip(),
        "answers": {},
        "violations": 0,
    }


@app.post("/api/v1/exam/{exam_id}/attempt/{attempt_id}/heartbeat")
async def student_heartbeat(exam_id: str, attempt_id: str, payload: HeartbeatRequest):
    now = time.time()
    with _db() as conn:
        attempt = conn.execute(
            "SELECT * FROM attempts WHERE attempt_id = ? AND exam_id = ?",
            (attempt_id, exam_id),
        ).fetchone()
        if attempt is None:
            raise HTTPException(status_code=404, detail="Attempt not found.")

        if attempt["status"] == "submitted":
            return {"status": "submitted", "result": _attempt_result(attempt)}

        if attempt["expires_at"] <= now:
            result = _finalize_attempt(
                conn,
                attempt,
                payload.answers,
                payload.violations,
                True,
            )
            return {"status": "submitted", "result": result}

        questions_attempted = sum(
            1 for value in payload.answers.values() if str(value).strip()
        )
        conn.execute(
            """
            UPDATE attempts
            SET answers_json = ?,
                questions_attempted = ?,
                violations = ?,
                last_seen_at = ?
            WHERE attempt_id = ?
            """,
            (
                json.dumps(payload.answers, ensure_ascii=False),
                questions_attempted,
                max(int(attempt["violations"]), payload.violations),
                now,
                attempt_id,
            ),
        )
    return {"status": "active", "last_seen_at": now}


@app.post("/api/v1/exam/{exam_id}/attempt/{attempt_id}/submit")
async def submit_student_attempt(exam_id: str, attempt_id: str, payload: SubmitAttemptRequest):
    now = time.time()
    with _db() as conn:
        attempt = conn.execute(
            "SELECT * FROM attempts WHERE attempt_id = ? AND exam_id = ?",
            (attempt_id, exam_id),
        ).fetchone()
        if attempt is None:
            raise HTTPException(status_code=404, detail="Attempt not found.")

        if attempt["status"] == "submitted":
            return _attempt_result(attempt)

        expired = now >= attempt["expires_at"]
        return _finalize_attempt(
            conn,
            attempt,
            payload.answers,
            payload.violations,
            payload.auto_submitted or expired,
        )


@app.get("/api/v1/exam/{exam_id}/results")
async def get_exam_results(exam_id: str, authorization: Optional[str] = Header(None)):
    _require_teacher(exam_id, authorization)
    with _db() as conn:
        _expire_overdue_attempts(conn, exam_id)
        exam = conn.execute("SELECT * FROM exams WHERE exam_id = ?", (exam_id,)).fetchone()
        rows = conn.execute(
            "SELECT * FROM attempts WHERE exam_id = ? ORDER BY started_at ASC",
            (exam_id,),
        ).fetchall()
        _maybe_complete_exam(conn, exam_id)
        exam = conn.execute("SELECT * FROM exams WHERE exam_id = ?", (exam_id,)).fetchone()

    started = len(rows)
    submitted = sum(1 for row in rows if row["status"] == "submitted")
    return {
        "exam_id": exam_id,
        "title": exam["title"],
        "status": exam["status"],
        "max_students": exam["max_students"],
        "attempts_started": started,
        "attempts_submitted": submitted,
        "attempts_active": started - submitted,
        "tracking_active": exam["status"] == "open",
        "submissions": [_attempt_result(row) for row in rows],
        "updated_at": time.time(),
    }


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=False)
