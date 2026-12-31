-- Dashboard track: per-visitor AI limit, daily AI counters, backup runs. Additive only.
-- `day` is the number of UTC days since 1970-01-01. The two usage_ tables that are keyed by day alone use it as the
-- rowid, and usage_visitors is WITHOUT ROWID with no secondary index, so one upsert costs one D1 row write.

-- One random HMAC salt per day. Never backed up (backup.ts EXCLUDED), purged after 2 days.
CREATE TABLE usage_salt (day INTEGER PRIMARY KEY, salt TEXT NOT NULL) STRICT;
-- visitor = HMAC(day salt, client IP or IPv6 /64). No IP is stored. Never backed up, purged after 2 days.
CREATE TABLE usage_visitors (day INTEGER NOT NULL, visitor TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, visitor)) STRICT, WITHOUT ROWID;
-- checks = model calls counted by the visitor limit; the rest count what each call ended as.
CREATE TABLE usage_daily (
  day INTEGER PRIMARY KEY,
  checks INTEGER NOT NULL DEFAULT 0,
  model INTEGER NOT NULL DEFAULT 0,
  mixed INTEGER NOT NULL DEFAULT 0,
  fallback INTEGER NOT NULL DEFAULT 0,
  upstream_timeout INTEGER NOT NULL DEFAULT 0,
  daily_cap INTEGER NOT NULL DEFAULT 0,
  busy INTEGER NOT NULL DEFAULT 0,
  upstream INTEGER NOT NULL DEFAULT 0
) STRICT;

-- One row per backup run; `state` is the resume cursor, `lease_until` stops the cron and "Back up now" overlapping.
CREATE TABLE backup_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('cron','manual')),
  status TEXT NOT NULL CHECK (status IN ('running','ok','failed','pruned')),
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER,
  parts INTEGER NOT NULL DEFAULT 0,
  rows INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  consistent INTEGER NOT NULL DEFAULT 1,
  failures INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  state TEXT NOT NULL DEFAULT '{}'
) STRICT;
