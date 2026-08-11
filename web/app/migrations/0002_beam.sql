-- Pairing rooms and the files parked in them. Both carry an explicit expiry so
-- nothing lingers: a room is a short-lived hand-off, not storage.
CREATE TABLE IF NOT EXISTS rooms (
  code       TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id           TEXT PRIMARY KEY,
  room_code    TEXT NOT NULL,
  name         TEXT NOT NULL,
  size         INTEGER NOT NULL,
  content_type TEXT,
  object_key   TEXT NOT NULL,
  sender       TEXT NOT NULL,
  status       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_files_room ON files (room_code, created_at);
CREATE INDEX IF NOT EXISTS idx_files_expiry ON files (expires_at);
