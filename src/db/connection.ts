import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    try {
      fs.chmodSync(dbPath, 0o600);
    } catch {
      // Ignore chmod errors on non-POSIX filesystems
    }
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/locked|busy/i.test(msg) || attempt === 4) {
        throw err;
      }
    }
  }
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) {
    return fn();
  }
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
