import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ArtifactRecord } from '../db/types.js';

export interface ResearchSource {
  id: string;
  uri: string;
  title: string;
  excerpt: string;
  retrievedAt: string;
  checksum: string;
}

export class SourceManager {
  constructor(private readonly db: DatabaseSync) {}

  createSource(uri: string, title: string, excerpt: string): ResearchSource {
    const checksum = crypto.createHash('sha256').update(excerpt).digest('hex').slice(0, 12);
    return {
      id: crypto.randomUUID(),
      uri,
      title,
      excerpt,
      retrievedAt: new Date().toISOString(),
      checksum,
    };
  }

  writeCitationReport(
    taskId: string,
    outputDir: string,
    reportTitle: string,
    findings: string,
    sources: ResearchSource[],
    runId?: string
  ): ArtifactRecord {
    fs.mkdirSync(outputDir, { recursive: true });
    const fileName = `research-${taskId.slice(0, 8)}.md`;
    const filePath = path.join(outputDir, fileName);

    const citations = sources
      .map(
        (s, idx) =>
          `${idx + 1}. **${s.title}** (${s.uri}) — retrieved \`${s.retrievedAt}\`, sha256:\`${s.checksum}\`\n   > ${s.excerpt}`
      )
      .join('\n');

    const markdown = `# ${reportTitle}\n\n## Findings\n${findings}\n\n## Sources & Provenance\n${citations || 'No external sources.'}\n`;
    fs.writeFileSync(filePath, markdown, 'utf8');

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO artifacts (id, task_id, run_id, kind, path, metadata_json)
         VALUES (?, ?, ?, 'research_report', ?, ?)`
      )
      .run(id, taskId, runId ?? null, filePath, JSON.stringify({ sourceCount: sources.length }));

    return this.db
      .prepare('SELECT * FROM artifacts WHERE id = ?')
      .get(id) as unknown as ArtifactRecord;
  }
}
