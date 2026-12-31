-- revisions.entity also allows 'doc' and 'content' (documents and site content). SQLite cannot alter a CHECK, so the
-- table is rebuilt. Nothing references revisions (no foreign keys, no triggers), so no links need saving.
CREATE TABLE revisions_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL CHECK (entity IN ('post','asset','doc','content')),
  entity_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO revisions_new (id, entity, entity_id, version, action, snapshot, created_at) SELECT id, entity, entity_id, version, action, snapshot, created_at FROM revisions;
-- Carry the AUTOINCREMENT high-water mark over: the copy only reaches MAX(id), and deleted ids must never be reused.
DELETE FROM sqlite_sequence WHERE name = 'revisions_new';
INSERT INTO sqlite_sequence (name, seq) SELECT 'revisions_new', seq FROM sqlite_sequence WHERE name = 'revisions';
DROP TABLE revisions;
ALTER TABLE revisions_new RENAME TO revisions;
CREATE INDEX idx_revisions_entity ON revisions (entity, entity_id, id DESC);
CREATE UNIQUE INDEX uq_revisions_version ON revisions (entity, entity_id, version);

-- Separate cache versions for documents and site content (content_version stays for the blog).
INSERT OR IGNORE INTO site_meta (key, value) VALUES ('docs_version', '1'), ('site_version', '1');
