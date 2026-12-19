// One-time Goodreads import. Usage:
//   node scripts/goodreads-import.ts goodreads_library_export.csv > goodreads.sql
//   wrangler d1 execute oriz-books --remote --file goodreads.sql
import { readFileSync } from 'node:fs';
import { parseGoodreads } from '../src/lib/goodreads.ts';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/goodreads-import.ts <export.csv>');
  process.exit(1);
}
const q = (v: string | number | null) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`);
const books = parseGoodreads(readFileSync(file, 'utf8'));
const out: string[] = [];
for (const b of books) {
  out.push(`INSERT INTO books (title, authors, isbn13, pages, goodreads_id) VALUES (${q(b.title)}, ${q(b.authors)}, ${q(b.isbn13)}, ${q(b.pages)}, ${q(b.goodreads_id)}) ON CONFLICT DO NOTHING;`);
  out.push(`INSERT INTO shelves (book_id, shelf, finished_at, rating) SELECT id, ${q(b.shelf)}, ${q(b.finished_at)}, ${q(b.rating)} FROM books WHERE goodreads_id = ${q(b.goodreads_id)} ON CONFLICT(book_id) DO NOTHING;`);
}
out.push(`INSERT INTO sync_log (source, status, items) VALUES ('goodreads', 'ok', ${books.length});`);
console.log(out.join('\n'));
console.error(`${books.length} books`);
