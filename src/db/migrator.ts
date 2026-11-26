import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  id: number;
  name: string;
  upSql: string;
}

export const INITIAL_MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: '001_initial_schema_meta',
    upSql: `
      CREATE TABLE IF NOT EXISTS system_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
];

export function runMigrations(
  db: DatabaseSync,
  migrations: Migration[] = INITIAL_MIGRATIONS
): number[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const appliedRows = db
    .prepare('SELECT id FROM schema_migrations ORDER BY id ASC')
    .all() as Array<{ id: number }>;
  const appliedIds = new Set(appliedRows.map((r) => r.id));

  const sorted = [...migrations].sort((a, b) => a.id - b.id);
  const newlyApplied: number[] = [];

  for (const migration of sorted) {
    if (appliedIds.has(migration.id)) {
      continue;
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(migration.upSql);
      db.prepare('INSERT INTO schema_migrations (id, name) VALUES (?, ?)').run(
        migration.id,
        migration.name
      );
      db.exec('COMMIT;');
      newlyApplied.push(migration.id);
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  return newlyApplied;
}
