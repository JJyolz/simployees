-- Task 25 wave C: a test step counts only when the tested branch holds every commit of the work it tests.
-- task_commits: commits the server made itself (commit_work), never SHAs from agent evidence.
CREATE TABLE task_commits (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  sha TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  branch TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, sha)
);
-- the branch and its tip when the tests started, and which dependency commits git confirmed that tip holds
ALTER TABLE test_runs ADD COLUMN branch TEXT;
ALTER TABLE test_runs ADD COLUMN head_sha TEXT;
ALTER TABLE test_runs ADD COLUMN holds_commits TEXT;
