-- Bounded multi-agent meetings. Progress lives here (not in memory) so a restart can pause, never lose, a meeting.
CREATE TABLE meetings (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL,
  objective TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | running | paused | summarizing | ended | failed
  chair_id TEXT NOT NULL,
  max_rounds INTEGER NOT NULL,
  timeout_ms INTEGER NOT NULL,
  channel_id TEXT REFERENCES channels(id),
  thread_id TEXT REFERENCES threads(id),
  summary TEXT, -- JSON MeetingSummary; action items may carry the taskId they became
  summary_parse_failed INTEGER NOT NULL DEFAULT 0,
  current_round INTEGER NOT NULL DEFAULT 1,
  next_index INTEGER NOT NULL DEFAULT 0, -- position of the next speaker in meeting_participants
  current_activation_id TEXT, -- the speaker (or summary) turn the meeting is waiting for
  end_reason TEXT, -- set when the meeting starts ending; a paused meeting with one resumes into its summary
  elapsed_ms INTEGER NOT NULL DEFAULT 0, -- running time before running_since
  running_since TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT
);
CREATE INDEX meetings_status ON meetings(status);

CREATE TABLE meeting_participants (
  meeting_id TEXT NOT NULL REFERENCES meetings(id),
  employee_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (meeting_id, employee_id)
);

CREATE TABLE meeting_turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id TEXT NOT NULL REFERENCES meetings(id),
  round INTEGER NOT NULL,
  speaker_id TEXT NOT NULL, -- emp_… or 'ceo' or 'system'
  kind TEXT NOT NULL, -- agent | ceo | system
  text TEXT NOT NULL,
  activation_id TEXT,
  message_id TEXT,
  ts TEXT NOT NULL
);
CREATE INDEX meeting_turns_meeting ON meeting_turns(meeting_id, id);
