-- Shared company knowledge and each employee's private memory. Retrieval is structured (scope + FTS5), no vector DB.
CREATE TABLE knowledge (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL, -- company | department | project | employee
  scope_id TEXT, -- null for company
  kind TEXT NOT NULL, -- policy | instruction | doc | decision | finding | meeting_summary | procedure | lesson | memory
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  source_ref TEXT, -- e.g. meeting:mtg_… or task:tsk_…
  created_by TEXT NOT NULL, -- emp_… | ceo | system
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX knowledge_scope ON knowledge(scope, scope_id);
CREATE INDEX knowledge_source ON knowledge(source_ref);

-- The text of every version before the current one.
CREATE TABLE knowledge_versions (
  knowledge_id TEXT NOT NULL REFERENCES knowledge(id),
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  changed_by TEXT NOT NULL, -- who replaced this version
  created_at TEXT NOT NULL, -- when this version was replaced
  PRIMARY KEY (knowledge_id, version)
);

CREATE VIRTUAL TABLE knowledge_fts USING fts5(title, body, tags, content='knowledge', content_rowid='rowid');

CREATE TRIGGER knowledge_fts_ai AFTER INSERT ON knowledge BEGIN
  INSERT INTO knowledge_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
END;
CREATE TRIGGER knowledge_fts_ad AFTER DELETE ON knowledge BEGIN
  INSERT INTO knowledge_fts(knowledge_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
END;
CREATE TRIGGER knowledge_fts_au AFTER UPDATE OF title, body, tags ON knowledge BEGIN
  INSERT INTO knowledge_fts(knowledge_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
  INSERT INTO knowledge_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
END;
