-- Site content edited in the admin. OVERRIDES only: the files in src/content stay the original, and a section without a
-- row (or whose row has data NULL, after "Reset to original") is served exactly as built.
-- Fixed ids: 1 subtitle, 2 about, 3 handles, 4 skills, 5 project order. Projects: a stable number derived from the slug
-- (projectId in src/server/content-types.ts). Rows are never deleted, so a section's version never restarts.
CREATE TABLE site_content (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('subtitle','about','handles','skills','order','project')),
  slug TEXT UNIQUE,
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  -- Case study of a project. Both NULL = the text of the repo file.
  markdown TEXT,
  html TEXT,
  version INTEGER NOT NULL CHECK (version >= 1),
  updated_at INTEGER NOT NULL,
  CHECK ((kind = 'project') = (slug IS NOT NULL)),
  CHECK ((markdown IS NULL) = (html IS NULL)),
  CHECK (html IS NULL OR (kind = 'project' AND data IS NOT NULL))
) STRICT;
