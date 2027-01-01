-- Résumé uploads. Additive only. The files are in R2 under resume/, which no public route serves; /resume.pdf serves the
-- version named by site_meta 'resume_current'. Without that row (or with '0') the file bundled with the site is served.
-- Rows are never deleted, so every upload stays restorable.
CREATE TABLE resume_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  r2_key TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  uploaded_at INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL
) STRICT;
