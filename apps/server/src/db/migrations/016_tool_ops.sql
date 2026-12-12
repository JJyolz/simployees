-- P0: a durable journal of the tool calls a turn makes, so a crash never repeats an effect that already happened.
-- A row is written (status 'started') before the tool runs and updated when it returns ('done' or 'failed').
-- At boot a 'started' row becomes 'uncertain': the effect may or may not have happened, and it is never re-run
-- without the CEO ('resolved' once decided). 'replayed' rows are exact repeats answered from the journal.
CREATE TABLE tool_ops (
  id TEXT PRIMARY KEY,
  activation_id TEXT REFERENCES activations(id),
  attempt INTEGER NOT NULL,
  session_id TEXT,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  call_id TEXT NOT NULL,
  name TEXT NOT NULL,
  args TEXT NOT NULL,       -- JSON as the tool received it, redacted
  args_hash TEXT NOT NULL,  -- sha256 of the canonical arguments: the operation's identity with the tool name
  status TEXT NOT NULL,
  result TEXT,              -- the content the model was given, redacted and clipped
  recovered INTEGER NOT NULL DEFAULT 0, -- 1: from a turn a crash interrupted; an exact repeat is answered from here once
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX tool_ops_activation ON tool_ops(activation_id, attempt);
CREATE INDEX tool_ops_identity ON tool_ops(employee_id, name, args_hash, status);

-- Spend accounting per turn: which activation a usage row belongs to (task budgets count across attempts), and the
-- most a paid turn was allowed to spend when it started (held against the budgets while it runs, and counted as
-- spent if a crash lost its real cost).
ALTER TABLE usage ADD COLUMN activation_id TEXT;
ALTER TABLE activations ADD COLUMN reserved_usd REAL;
