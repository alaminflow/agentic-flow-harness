import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface MemoryEntry {
  id: string;
  project_id: string | null;
  kind: 'decision' | 'convention' | 'fact' | 'lesson';
  content: string;
  provenance: string;
  approved: number;
  created_at: string;
}

export class MemoryStore {
  constructor(private readonly db: DatabaseSync) {}

  add(
    kind: MemoryEntry['kind'],
    content: string,
    provenance: string,
    projectId?: string
  ): MemoryEntry {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO memory_entries (id, project_id, kind, content, provenance, approved)
         VALUES (?, ?, ?, ?, ?, 0)`
      )
      .run(id, projectId ?? null, kind, content, provenance);
    return this.db
      .prepare('SELECT * FROM memory_entries WHERE id = ?')
      .get(id) as unknown as MemoryEntry;
  }

  approve(id: string): void {
    this.db.prepare('UPDATE memory_entries SET approved = 1 WHERE id = ?').run(id);
  }

  search(query: string, projectId?: string): MemoryEntry[] {
    const pattern = `%${query}%`;
    if (projectId) {
      return this.db
        .prepare(
          `SELECT * FROM memory_entries
           WHERE (project_id = ? OR project_id IS NULL) AND content LIKE ?
           ORDER BY approved DESC, created_at DESC`
        )
        .all(projectId, pattern) as unknown as MemoryEntry[];
    }
    return this.db
      .prepare(
        `SELECT * FROM memory_entries WHERE content LIKE ? ORDER BY approved DESC, created_at DESC`
      )
      .all(pattern) as unknown as MemoryEntry[];
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM memory_entries WHERE id = ?').run(id);
  }

  exportAll(): MemoryEntry[] {
    return this.db
      .prepare('SELECT * FROM memory_entries ORDER BY created_at ASC')
      .all() as unknown as MemoryEntry[];
  }
}
