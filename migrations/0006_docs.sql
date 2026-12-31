-- Documents behind the hero predictions: the text, its passages (what retrieval ranks) and a search index over them.
-- The FTS5 table is external content, so it holds no data of its own and can be rebuilt with
-- INSERT INTO doc_passages_fts(doc_passages_fts) VALUES('rebuild').
CREATE TABLE docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  source TEXT NOT NULL CHECK (source IN ('txt','md','pdf','typed','seed')),
  text TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  words INTEGER NOT NULL,
  passages INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE doc_passages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL,
  text TEXT NOT NULL,
  words INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX uq_doc_passages ON doc_passages (doc_id, pos);

CREATE VIRTUAL TABLE doc_passages_fts USING fts5(text, content='doc_passages', content_rowid='id', tokenize='porter unicode61');

CREATE TRIGGER doc_passages_fts_ai AFTER INSERT ON doc_passages BEGIN
  INSERT INTO doc_passages_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER doc_passages_fts_ad AFTER DELETE ON doc_passages BEGIN
  INSERT INTO doc_passages_fts(doc_passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER doc_passages_fts_au AFTER UPDATE OF text ON doc_passages BEGIN
  INSERT INTO doc_passages_fts(doc_passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO doc_passages_fts(rowid, text) VALUES (new.id, new.text);
END;
