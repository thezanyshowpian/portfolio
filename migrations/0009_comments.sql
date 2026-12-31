-- Blog comments. Additive only. Comment text is plain text; nothing is public until status = 'approved'.
-- No triggers and no CHECK tying author_kind to parent_id: a restore inserts parent_id as NULL and fills it afterwards.
CREATE TABLE comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('reader','owner')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','spam','trash')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
) STRICT;
CREATE INDEX idx_comments_post ON comments (post_id, status, created_at, id);
CREATE INDEX idx_comments_status ON comments (status, created_at, id);
CREATE INDEX idx_comments_parent ON comments (parent_id) WHERE parent_id IS NOT NULL;

-- Per-post comment state, kept out of `posts` so that post saves, restores and copies never touch it.
-- No row means version 0 and open. `version` is part of the post page's cache key.
CREATE TABLE post_comment_state (
  post_id INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0,1))
) STRICT;

-- Site-wide switch: '1' = new comments accepted.
INSERT OR IGNORE INTO site_meta (key, value) VALUES ('comments_enabled', '1');
