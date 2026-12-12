CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL, -- company | department | project | dm | group | meeting
  ref_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX channels_kind_ref ON channels(kind, ref_id);

CREATE TABLE channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id),
  member_id TEXT NOT NULL, -- emp_… or 'ceo'
  PRIMARY KEY (channel_id, member_id)
);

CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id),
  subject TEXT NOT NULL DEFAULT '',
  root_message_id TEXT,
  project_id TEXT,
  task_id TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  max_hop INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX threads_channel ON threads(channel_id);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  channel_id TEXT NOT NULL REFERENCES channels(id),
  sender_id TEXT NOT NULL, -- emp_… or 'ceo' or 'system'
  recipient_id TEXT, -- emp_… or 'ceo'
  type TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  body TEXT NOT NULL,
  project_id TEXT,
  task_id TEXT,
  hop INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT,
  delivery_status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  attachments TEXT NOT NULL DEFAULT '[]', -- JSON
  simulated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  delivered_activation_id TEXT, -- the activation whose turn took the message; cleared when requeued
  read_at TEXT,
  UNIQUE (sender_id, idempotency_key)
);
CREATE INDEX messages_recipient ON messages(recipient_id, delivery_status);
CREATE INDEX messages_thread ON messages(thread_id, created_at);
CREATE INDEX messages_channel ON messages(channel_id, created_at);

CREATE VIRTUAL TABLE messages_fts USING fts5(body, content='messages', content_rowid='rowid');

CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
END;
CREATE TRIGGER messages_fts_au AFTER UPDATE OF body ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO messages_fts(rowid, body) VALUES (new.rowid, new.body);
END;
