CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL -- JSON
);

CREATE TABLE company (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  budget_usd REAL,
  created_at TEXT NOT NULL
);

CREATE TABLE departments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  manager_id TEXT,
  parent_id TEXT REFERENCES departments(id),
  budget_usd REAL,
  color TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX departments_name_active ON departments(name) WHERE archived_at IS NULL;

CREATE TABLE employees (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL,
  department_id TEXT REFERENCES departments(id),
  manager_id TEXT REFERENCES employees(id),
  provider TEXT NOT NULL,
  model TEXT,
  instructions TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '{}', -- JSON
  permission_profile TEXT NOT NULL DEFAULT 'standard',
  permissions TEXT NOT NULL DEFAULT '{}', -- JSON
  autonomy TEXT NOT NULL DEFAULT 'assisted',
  budget_usd REAL,
  max_open_tasks INTEGER NOT NULL DEFAULT 5,
  status TEXT NOT NULL DEFAULT 'active',
  simulated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX employees_department ON employees(department_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  provider TEXT NOT NULL,
  provider_session_id TEXT,
  cwd TEXT,
  status TEXT NOT NULL,
  activity TEXT NOT NULL DEFAULT 'idle',
  started_at TEXT NOT NULL,
  ended_at TEXT,
  heartbeat_at TEXT,
  last_error TEXT
);
CREATE INDEX sessions_employee ON sessions(employee_id);

CREATE TABLE session_history (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id),
  messages TEXT NOT NULL DEFAULT '[]' -- JSON
);

CREATE TABLE activations (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  session_id TEXT REFERENCES sessions(id),
  reason TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  input TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT UNIQUE,
  not_before TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  error TEXT
);
CREATE INDEX activations_status ON activations(status, not_before);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  session_id TEXT REFERENCES sessions(id),
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}', -- JSON
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolution_note TEXT
);
CREATE INDEX approvals_status ON approvals(status);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  employee_id TEXT,
  session_id TEXT,
  simulated INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL DEFAULT '{}' -- JSON
);

CREATE TABLE audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT NOT NULL DEFAULT '{}' -- JSON
);

CREATE TABLE usage (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id),
  session_id TEXT REFERENCES sessions(id),
  kind TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd REAL,
  ts TEXT NOT NULL
);

INSERT INTO company (id, name, instructions, budget_usd, created_at)
VALUES (1, 'My Company', '', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO settings (key, value) VALUES
  ('maxConcurrentAgents', '2'),
  ('maxStepsPerTurn', '12'),
  ('turnTimeoutMs', '300000'),
  ('maxThreadHops', '8'),
  ('maxMessagesPerThread', '40'),
  ('maxActivationsPerEmployeePerHour', '30'),
  ('meetingMaxRounds', '3'),
  ('meetingTimeoutMs', '900000'),
  ('approvalTimeoutMs', '1800000'),
  ('activationMaxAttempts', '3'),
  ('defaultProvider', '"ollama"'),
  ('defaultModel', '"qwen2.5:7b"'),
  ('ollamaUrl', '"http://127.0.0.1:11434"'),
  ('commandAllowlist', '["node","npm","npx","git","python","py","pytest","tsc"]');
