PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS teachers (
  teacher_id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  return_path TEXT NOT NULL DEFAULT '/',
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_expiry ON oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS teacher_sessions (
  session_hash TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES teachers(teacher_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_teacher_sessions_teacher ON teacher_sessions(teacher_id);
CREATE INDEX IF NOT EXISTS idx_teacher_sessions_expiry ON teacher_sessions(expires_at);

CREATE TABLE IF NOT EXISTS exams (
  exam_id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES teachers(teacher_id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
  time_limit_minutes INTEGER NOT NULL CHECK(time_limit_minutes BETWEEN 1 AND 300),
  max_students INTEGER NOT NULL CHECK(max_students BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'completed', 'closed')),
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_exams_teacher_created ON exams(teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_exams_status ON exams(status);

CREATE TABLE IF NOT EXISTS questions (
  exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL CHECK(question_id >= 1),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 10000),
  type TEXT NOT NULL CHECK(type IN ('multiple_choice', 'text')),
  options_json TEXT,
  correct_answer TEXT NOT NULL CHECK(length(correct_answer) BETWEEN 1 AND 2000),
  PRIMARY KEY (exam_id, question_id)
);

CREATE TABLE IF NOT EXISTS attempts (
  attempt_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
  student_name TEXT NOT NULL CHECK(length(student_name) BETWEEN 1 AND 100),
  client_id_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'submitted', 'closed')),
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  answers_json TEXT NOT NULL DEFAULT '{}',
  answer_revision INTEGER NOT NULL DEFAULT 0,
  server_revision INTEGER NOT NULL DEFAULT 0,
  questions_attempted INTEGER NOT NULL DEFAULT 0,
  violations INTEGER NOT NULL DEFAULT 0,
  score INTEGER,
  total_gradable INTEGER,
  correct_answers INTEGER,
  wrong_answers INTEGER,
  percentage REAL,
  auto_submitted INTEGER NOT NULL DEFAULT 0 CHECK(auto_submitted IN (0, 1)),
  submitted_at INTEGER,
  student_code_hash TEXT,
  submission_key TEXT,
  UNIQUE (exam_id, client_id_hash)
);
CREATE INDEX IF NOT EXISTS idx_attempts_exam_id ON attempts(exam_id);
CREATE INDEX IF NOT EXISTS idx_attempts_exam_status ON attempts(exam_id, status);
CREATE INDEX IF NOT EXISTS idx_attempts_expiry ON attempts(status, expires_at);

CREATE TABLE IF NOT EXISTS student_codes (
  exam_id TEXT NOT NULL REFERENCES exams(exam_id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  redeemed_attempt_id TEXT REFERENCES attempts(attempt_id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (exam_id, code_hash)
);
CREATE INDEX IF NOT EXISTS idx_student_codes_redeemed ON student_codes(exam_id, redeemed_attempt_id);
