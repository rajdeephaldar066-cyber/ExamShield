PRAGMA foreign_keys = ON;

-- This database belongs to exactly one personal or institution tenant.
-- No cross-tenant identifier is accepted as authority by the Worker.

CREATE TABLE IF NOT EXISTS exams (
  exam_id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  time_limit_minutes INTEGER NOT NULL CHECK (time_limit_minutes BETWEEN 1 AND 300),
  max_students INTEGER NOT NULL CHECK (max_students BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'completed', 'ended')),
  created_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  ended_at INTEGER
);

CREATE TABLE IF NOT EXISTS questions (
  exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL CHECK (question_id >= 1),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 10000),
  type TEXT NOT NULL CHECK (type IN ('multiple_choice', 'text')),
  options_json TEXT,
  correct_answer TEXT NOT NULL CHECK (length(correct_answer) BETWEEN 1 AND 2000),
  PRIMARY KEY (exam_id, question_id)
);

CREATE TABLE IF NOT EXISTS student_codes (
  exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  redeemed_attempt_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (exam_id, code_hash)
);
CREATE INDEX IF NOT EXISTS idx_student_codes_exam_redemption
  ON student_codes(exam_id, redeemed_attempt_id);

CREATE TABLE IF NOT EXISTS attempts (
  attempt_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
  student_name TEXT NOT NULL CHECK (length(student_name) BETWEEN 1 AND 100),
  client_id_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'submitted')),
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  answers_json TEXT NOT NULL DEFAULT '{}',
  questions_attempted INTEGER NOT NULL DEFAULT 0,
  violations INTEGER NOT NULL DEFAULT 0 CHECK (violations BETWEEN 0 AND 1000),
  score INTEGER,
  total_gradable INTEGER,
  correct_answers INTEGER,
  wrong_answers INTEGER,
  percentage REAL,
  auto_submitted INTEGER NOT NULL DEFAULT 0 CHECK (auto_submitted IN (0, 1)),
  submitted_at INTEGER,
  student_code_hash TEXT NOT NULL,
  UNIQUE (exam_id, client_id_hash)
);
CREATE INDEX IF NOT EXISTS idx_attempts_exam_id ON attempts(exam_id);
CREATE INDEX IF NOT EXISTS idx_attempts_exam_status ON attempts(exam_id, status);
CREATE INDEX IF NOT EXISTS idx_attempts_expiry ON attempts(status, expires_at);

-- One-time gateway assertions are replay-protected at the tenant boundary.
CREATE TABLE IF NOT EXISTS gateway_assertion_uses (
  jti_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gateway_assertion_expiry
  ON gateway_assertion_uses(expires_at);
