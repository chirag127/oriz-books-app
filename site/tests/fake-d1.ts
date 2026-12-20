import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export const MIGRATIONS = ['0001_init.sql', '0002_sync.sql'];

/** In-memory SQLite with the real migrations, behind the small part of the D1 API the Worker uses. */
export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  for (const m of MIGRATIONS) db.exec(readFileSync(new URL(`../migrations/${m}`, import.meta.url), 'utf8'));
  type Stmt = {
    bind(...p: SQLInputValue[]): Stmt;
    all(): Promise<{ results: Record<string, unknown>[]; success: true; meta: object }>;
    first(col?: string): Promise<unknown>;
    run(): Promise<{ success: true; meta: { changes: number; last_row_id: number } }>;
  };
  const stmt = (sql: string, params: SQLInputValue[] = []): Stmt => ({
    bind: (...p) => stmt(sql, p),
    all: async () => ({ results: db.prepare(sql).all(...params) as Record<string, unknown>[], success: true, meta: {} }),
    first: async (col) => {
      const r = (db.prepare(sql).get(...params) ?? null) as Record<string, unknown> | null;
      return col ? (r?.[col] ?? null) : r;
    },
    run: async () => {
      const r = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  const d1 = {
    prepare: (sql: string) => stmt(sql),
    // D1 runs a batch as one transaction.
    batch: async (list: Stmt[]) => {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
  return {
    d1: d1 as unknown as D1Database,
    db,
    rows: (sql: string, ...p: SQLInputValue[]) => db.prepare(sql).all(...p) as Record<string, unknown>[],
  };
}
