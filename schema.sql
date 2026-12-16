-- SolveX Toán 10 HK1 — PostgreSQL / Supabase Production Schema
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student', 'teacher')),
  full_name TEXT NOT NULL,
  class_name TEXT DEFAULT '',
  room_code TEXT DEFAULT '',
  active BOOLEAN DEFAULT TRUE,
  learning_state JSONB DEFAULT '{}'::jsonb,
  last_login TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  topic TEXT NOT NULL,
  target_diff TEXT DEFAULT 'Vận dụng',
  teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_open BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS room_progress (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'Đang online',
  read_count INT DEFAULT 0,
  total_lessons INT DEFAULT 14,
  attempted INT DEFAULT 0,
  correct INT DEFAULT 0,
  last_exam_score NUMERIC(4,2),
  chapter_pct JSONB DEFAULT '{}'::jsonb,
  weak_topics JSONB DEFAULT '[]'::jsonb,
  teacher_note TEXT DEFAULT '',
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (room_code, student_id)
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  ts BIGINT NOT NULL,
  type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  role TEXT NOT NULL,
  detail TEXT DEFAULT ''
);

-- Bảng lưu đồng bộ trực tiếp cho server.js khi cấu hình SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
CREATE TABLE IF NOT EXISTS solvex_store (
  id TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
