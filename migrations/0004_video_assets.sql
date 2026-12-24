-- Videos (blog spec 10.5): assets.mime may also be video/mp4 and video/webm. SQLite cannot alter a CHECK, so the table is rebuilt.
-- DROP TABLE deletes rows implicitly and would fire ON DELETE SET NULL on posts.cover_asset_id, posts.og_asset_id and
-- authors.avatar_asset_id, so those links are saved first and restored after the rebuild (ids are preserved).
PRAGMA defer_foreign_keys = on;

CREATE TABLE _bk_posts_assets AS SELECT id, cover_asset_id, og_asset_id FROM posts WHERE cover_asset_id IS NOT NULL OR og_asset_id IS NOT NULL;
CREATE TABLE _bk_authors_assets AS SELECT id, avatar_asset_id FROM authors WHERE avatar_asset_id IS NOT NULL;

CREATE TABLE assets_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  r2_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL CHECK (mime IN ('image/webp','image/png','image/jpeg','image/avif','video/mp4','video/webm')),
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  alt TEXT NOT NULL DEFAULT '',
  post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO assets_new (id, r2_key, mime, bytes, width, height, alt, post_id, created_at) SELECT id, r2_key, mime, bytes, width, height, alt, post_id, created_at FROM assets;
DROP TABLE assets;
ALTER TABLE assets_new RENAME TO assets;
CREATE INDEX idx_assets_post ON assets (post_id);

UPDATE posts SET cover_asset_id = (SELECT b.cover_asset_id FROM _bk_posts_assets b WHERE b.id = posts.id) WHERE id IN (SELECT id FROM _bk_posts_assets WHERE cover_asset_id IS NOT NULL);
UPDATE posts SET og_asset_id = (SELECT b.og_asset_id FROM _bk_posts_assets b WHERE b.id = posts.id) WHERE id IN (SELECT id FROM _bk_posts_assets WHERE og_asset_id IS NOT NULL);
UPDATE authors SET avatar_asset_id = (SELECT b.avatar_asset_id FROM _bk_authors_assets b WHERE b.id = authors.id) WHERE id IN (SELECT id FROM _bk_authors_assets);
DROP TABLE _bk_posts_assets;
DROP TABLE _bk_authors_assets;
