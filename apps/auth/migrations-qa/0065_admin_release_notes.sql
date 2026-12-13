CREATE TABLE admin_release_notes (
  repo TEXT NOT NULL,
  tag TEXT NOT NULL,
  product TEXT NOT NULL,
  published_at TEXT NOT NULL,
  notes TEXT NOT NULL,
  editorial TEXT,
  PRIMARY KEY (repo, tag, product)
);
CREATE INDEX admin_release_notes_newest ON admin_release_notes (published_at DESC);

CREATE TABLE admin_release_jobs (
  repo TEXT NOT NULL,
  tag TEXT NOT NULL,
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  logs TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (repo, tag)
);
CREATE INDEX admin_release_jobs_ready ON admin_release_jobs (state, available_at);

CREATE TABLE admin_release_seen (
  admin_id TEXT PRIMARY KEY,
  seen_at TEXT NOT NULL
);

CREATE TABLE admin_release_edits (
  id INTEGER PRIMARY KEY,
  repo TEXT NOT NULL,
  tag TEXT NOT NULL,
  product TEXT NOT NULL,
  admin_id TEXT NOT NULL,
  edited_at TEXT NOT NULL,
  before TEXT,
  after TEXT NOT NULL
);
