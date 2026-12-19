export const SHELVES = ['want_to_read', 'reading', 'read'] as const;
export type Shelf = (typeof SHELVES)[number];
export const SHELF_LABELS: Record<Shelf, string> = { want_to_read: 'Want to read', reading: 'Reading', read: 'Read' };

export function isShelf(v: unknown): v is Shelf {
  return typeof v === 'string' && (SHELVES as readonly string[]).includes(v);
}

export interface ShelfState { shelf: Shelf; started_at: string | null; finished_at: string | null }

/** Move a book to a shelf and set start and finish dates the way a reader expects. */
export function moveToShelf(prev: ShelfState | null, next: Shelf, now: string): ShelfState {
  if (!isShelf(next)) throw new Error(`Unknown shelf: ${String(next)}`);
  if (next === 'want_to_read') return { shelf: next, started_at: null, finished_at: null };
  if (next === 'reading') {
    const keep = prev?.shelf === 'reading' ? prev.started_at : null;
    return { shelf: next, started_at: keep ?? now, finished_at: null };
  }
  return { shelf: next, started_at: prev?.started_at ?? now, finished_at: prev?.shelf === 'read' && prev.finished_at ? prev.finished_at : now };
}

/** Progress at 100 percent finishes the book. */
export function shelfForProgress(current: Shelf | null, percent: number): Shelf {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error('percent must be 0 to 100');
  if (percent >= 100) return 'read';
  if (percent > 0) return current === 'read' ? 'read' : 'reading';
  return current ?? 'want_to_read';
}
