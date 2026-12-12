-- Task 20: collaboration workflows. A workflow is a validated definition; a run executes it on the real primitives
-- (tasks, meetings, knowledge, messaging). Everything a run causes carries its id, so its message budget is a count.
CREATE TABLE workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL,
  definition TEXT NOT NULL, -- JSON WorkflowDefinition
  status TEXT NOT NULL DEFAULT 'active',
  project_id TEXT REFERENCES projects(id),
  message_budget INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id),
  status TEXT NOT NULL, -- running | paused | completed | failed | cancelled
  state TEXT NOT NULL DEFAULT '{}', -- JSON, per mode (task ids, meeting id, gauntlet verdicts, the clock)
  note TEXT, -- why it paused, failed or ended
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX workflow_runs_status ON workflow_runs(status);

ALTER TABLE tasks ADD COLUMN workflow_run_id TEXT;
ALTER TABLE tasks ADD COLUMN required_evidence TEXT NOT NULL DEFAULT '[]'; -- JSON EvidenceKind[] needed to report completion
ALTER TABLE activations ADD COLUMN workflow_run_id TEXT;
ALTER TABLE messages ADD COLUMN workflow_run_id TEXT;
ALTER TABLE meetings ADD COLUMN workflow_run_id TEXT;
ALTER TABLE knowledge ADD COLUMN workflow_run_id TEXT;
CREATE INDEX tasks_workflow_run ON tasks(workflow_run_id);
CREATE INDEX activations_workflow_run ON activations(workflow_run_id);
CREATE INDEX messages_workflow_run ON messages(workflow_run_id);
CREATE INDEX knowledge_workflow_run ON knowledge(workflow_run_id);
