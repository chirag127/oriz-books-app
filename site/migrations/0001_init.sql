-- ORIZ Books schema.
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  authors TEXT NOT NULL DEFAULT '',
  isbn13 TEXT,
  ol_key TEXT,
  cover_id INTEGER,
  hardcover_id INTEGER UNIQUE,
  goodreads_id TEXT UNIQUE,
  pages INTEGER,
  file_path TEXT,
  file_format TEXT CHECK (file_format IN ('epub','pdf') OR file_format IS NULL),
  source_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS books_isbn13 ON books(isbn13) WHERE isbn13 IS NOT NULL;

CREATE TABLE IF NOT EXISTS shelves (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  shelf TEXT NOT NULL CHECK (shelf IN ('want_to_read','reading','read')),
  started_at TEXT,
  finished_at TEXT,
  rating REAL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS shelves_shelf ON shelves(shelf);

CREATE TABLE IF NOT EXISTS progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  device TEXT NOT NULL DEFAULT 'web',
  locator TEXT,
  percent REAL NOT NULL CHECK (percent >= 0 AND percent <= 100),
  page INTEGER,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS progress_book ON progress(book_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok','error')),
  detail TEXT,
  items INTEGER NOT NULL DEFAULT 0,
  ran_at TEXT NOT NULL DEFAULT (datetime('now'))
);
