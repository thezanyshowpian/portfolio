-- Blog phase 2.2: derived text, toc, series, og image, soft delete, authors. Purely additive (older code keeps working).
ALTER TABLE posts ADD COLUMN plain TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN word_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN reading_min INTEGER NOT NULL DEFAULT 1;
ALTER TABLE posts ADD COLUMN toc TEXT NOT NULL DEFAULT '[]';
ALTER TABLE posts ADD COLUMN series_name TEXT;
ALTER TABLE posts ADD COLUMN series_part INTEGER;
ALTER TABLE posts ADD COLUMN og_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL;
ALTER TABLE posts ADD COLUMN deleted_at INTEGER;

CREATE TABLE authors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  social_url TEXT CHECK (social_url IS NULL OR social_url GLOB 'http*'),
  avatar_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE post_authors (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES authors(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL,
  PRIMARY KEY (post_id, author_id)
) STRICT;

CREATE INDEX idx_post_authors_author ON post_authors (author_id);
CREATE INDEX idx_posts_deleted ON posts (deleted_at);
CREATE INDEX idx_posts_series ON posts (series_name, series_part);
