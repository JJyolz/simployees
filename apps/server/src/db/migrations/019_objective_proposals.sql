-- P1 items 11–14: a company objective proposed by the Chief of Staff (a local model), edited by the CEO, and
-- dispatched exactly once as one workflow run per project.
CREATE TABLE objective_proposals (
  id TEXT PRIMARY KEY,
  objective TEXT NOT NULL,
  chief_of_staff_id TEXT REFERENCES employees(id),
  status TEXT NOT NULL,          -- draft | dispatched | cancelled
  proposal TEXT NOT NULL,        -- JSON, as last edited
  source TEXT NOT NULL,          -- model | fallback | edited
  model TEXT,                    -- provider:model that wrote it
  runs TEXT,                     -- JSON [{projectId, runId}] once dispatched
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  dispatched_at TEXT
);
