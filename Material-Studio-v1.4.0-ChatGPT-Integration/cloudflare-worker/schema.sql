CREATE TABLE IF NOT EXISTS client_reviews (
  id TEXT PRIMARY KEY,
  project_name TEXT NOT NULL,
  client_name TEXT NOT NULL DEFAULT '',
  client_note TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','closed')),
  original_snapshot TEXT NOT NULL,
  review_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  submitted_at TEXT
);
CREATE INDEX IF NOT EXISTS client_reviews_created_idx ON client_reviews(created_at DESC);
