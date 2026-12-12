CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  objective TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'general', -- code | general
  repo_path TEXT,
  default_branch TEXT NOT NULL DEFAULT 'main',
  test_command TEXT,
  status TEXT NOT NULL DEFAULT 'active', -- active | archived
  created_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  role TEXT NOT NULL DEFAULT 'member',
  PRIMARY KEY (project_id, employee_id)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id),
  parent_id TEXT REFERENCES tasks(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  acceptance_criteria TEXT NOT NULL DEFAULT '[]', -- JSON string[]
  status TEXT NOT NULL DEFAULT 'backlog',
  priority TEXT NOT NULL DEFAULT 'normal',
  assignee_id TEXT REFERENCES employees(id),
  reviewer_id TEXT REFERENCES employees(id),
  created_by TEXT NOT NULL, -- emp_… or 'ceo'
  requires_approval INTEGER NOT NULL DEFAULT 1,
  due_at TEXT,
  budget_usd REAL,
  assign_seq INTEGER NOT NULL DEFAULT 0, -- counts assignments, for activation dedupe keys
  blocked_by_deps INTEGER NOT NULL DEFAULT 0, -- 1 while blocked only because of unfinished dependencies
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX tasks_assignee ON tasks(assignee_id, status);
CREATE INDEX tasks_project ON tasks(project_id);

CREATE TABLE task_deps (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  depends_on_id TEXT NOT NULL REFERENCES tasks(id),
  PRIMARY KEY (task_id, depends_on_id)
);

CREATE TABLE task_evidence (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  kind TEXT NOT NULL, -- file_change | test_result | artifact | review | note
  summary TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX task_evidence_task ON task_evidence(task_id);

CREATE TABLE task_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  actor TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  ts TEXT NOT NULL
);
CREATE INDEX task_history_task ON task_history(task_id);
