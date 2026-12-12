-- Task 19: connected git repositories, one worktree per employee per project, test runs.
ALTER TABLE projects ADD COLUMN remote_url TEXT; -- display only
ALTER TABLE projects ADD COLUMN protected_branches TEXT NOT NULL DEFAULT '[]'; -- JSON string[]; merges into these need the CEO

-- path and git_dir are written by the server when it creates the worktree. git_dir is the worktree's real admin dir
-- (<repo>/.git/worktrees/<name>); agent git runs are pinned to it, never to the agent-writable `.git` file.
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  path TEXT NOT NULL,
  git_dir TEXT NOT NULL,
  branch TEXT NOT NULL,
  base_branch TEXT NOT NULL,
  created_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE UNIQUE INDEX workspaces_active ON workspaces(project_id, employee_id) WHERE removed_at IS NULL;

CREATE TABLE test_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  task_id TEXT REFERENCES tasks(id),
  command TEXT NOT NULL,
  exit_code INTEGER,
  output TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX test_runs_project ON test_runs(project_id, started_at);
