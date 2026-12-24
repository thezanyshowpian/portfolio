-- Admin/blog schema. All timestamps are unix milliseconds.
-- assets and posts reference each other; SQLite resolves FK targets lazily, so order is free.
CREATE TABLE assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  r2_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL CHECK (mime IN ('image/webp','image/png','image/jpeg','image/avif')),
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  alt TEXT NOT NULL DEFAULT '',
  post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE CHECK (slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) BETWEEN 1 AND 80),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  kind TEXT NOT NULL DEFAULT 'post' CHECK (kind IN ('post','reference')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','scheduled')),
  publish_at INTEGER,
  excerpt TEXT NOT NULL DEFAULT '',
  cover_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  html TEXT NOT NULL DEFAULT '',
  markdown TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
  ref_url TEXT,
  ref_source TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (status <> 'scheduled' OR publish_at IS NOT NULL),
  CHECK (kind <> 'reference' OR ref_url IS NOT NULL)
) STRICT;

CREATE TABLE revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL CHECK (entity IN ('post','asset')),
  entity_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  summary TEXT NOT NULL,
  actor TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT;

CREATE TABLE site_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
INSERT INTO site_meta (key, value) VALUES ('content_version', '1');

CREATE INDEX idx_posts_status_publish ON posts (status, publish_at);
CREATE INDEX idx_posts_kind_status ON posts (kind, status);
CREATE INDEX idx_assets_post ON assets (post_id);
CREATE INDEX idx_revisions_entity ON revisions (entity, entity_id, id DESC);
-- Makes a stale write fail atomically: two writes can never claim the same version of the same entity.
CREATE UNIQUE INDEX uq_revisions_version ON revisions (entity, entity_id, version);
CREATE INDEX idx_audit_at ON audit (at DESC);
