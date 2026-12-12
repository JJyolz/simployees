-- P1 item 22: bounded overnight execution, off by default. A run has a window and limits; it ends by Stop all when the
-- window or a limit is reached, and keeps a reconciled report. live_checks records supervised rehearsals that passed,
-- one of the gates an unattended run needs.
CREATE TABLE overnight_runs (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,              -- rehearsal (supervised, short) | unattended
  status TEXT NOT NULL,            -- running | completed | stopped
  started_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  limits TEXT NOT NULL,            -- JSON {maxMinutes, maxTurns, maxCostUsd, maxConcurrent}
  ended_at TEXT,
  end_reason TEXT,
  report TEXT                      -- JSON, written when the run ends
);
CREATE TABLE live_checks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,              -- supervised_rehearsal
  status TEXT NOT NULL,            -- passed | failed
  evidence TEXT NOT NULL,          -- JSON
  at TEXT NOT NULL
);
