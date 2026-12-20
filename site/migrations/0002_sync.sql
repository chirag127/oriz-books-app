-- Two-way Hardcover sync and the read-only Open Library source.
-- sync_log keeps its run summary rows and gains one row per shelf change:
-- direction, book, old shelf, new shelf, and ran_at as the time.
ALTER TABLE sync_log ADD COLUMN direction TEXT CHECK (direction IN ('pull','push'));
ALTER TABLE sync_log ADD COLUMN book_id INTEGER;
ALTER TABLE sync_log ADD COLUMN old_shelf TEXT;
ALTER TABLE sync_log ADD COLUMN new_shelf TEXT;
CREATE INDEX IF NOT EXISTS sync_log_book ON sync_log(book_id, id DESC);

-- Hardcover library entry id (user_books.id), needed by update_user_book.
ALTER TABLE books ADD COLUMN hc_user_book_id INTEGER;
