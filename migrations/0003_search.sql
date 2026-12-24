-- Full-text search over posts: external-content FTS5 kept in sync by explicit triggers. Purpose-only file.
CREATE VIRTUAL TABLE posts_fts USING fts5(title, excerpt, plain, tags, content='posts', content_rowid='id', tokenize='porter unicode61');

CREATE TRIGGER posts_fts_ai AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts(rowid, title, excerpt, plain, tags) VALUES (new.id, new.title, new.excerpt, new.plain, new.tags);
END;

CREATE TRIGGER posts_fts_ad AFTER DELETE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, title, excerpt, plain, tags) VALUES ('delete', old.id, old.title, old.excerpt, old.plain, old.tags);
END;

CREATE TRIGGER posts_fts_au AFTER UPDATE OF title, excerpt, plain, tags ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, title, excerpt, plain, tags) VALUES ('delete', old.id, old.title, old.excerpt, old.plain, old.tags);
  INSERT INTO posts_fts(rowid, title, excerpt, plain, tags) VALUES (new.id, new.title, new.excerpt, new.plain, new.tags);
END;

INSERT INTO posts_fts(posts_fts) VALUES ('rebuild');
