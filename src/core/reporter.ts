import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ArtifactRecord, ProjectRecord, TaskRecord } from '../db/types.js';
import type { CheckEvidence } from '../verification/verifier.js';
import { redactSecrets } from './redact.js';

export interface RunReportInput {
  homeDir: string;
  project: ProjectRecord;
  task: TaskRecord;
  runId: string;
  adapterName: string;
  attempts: number;
  status: 'completed' | 'failed' | 'cancelled';
  summary: string;
  workspaceId?: string;
  changedFiles?: string[];
  checks?: CheckEvidence[];
  agentOutput?: string;
}

/** Generates a persistent Markdown run report and stores an artifact record in SQLite. */
export class RunReporter {
  constructor(private readonly db: DatabaseSync) {}

  writeRunReport(input: RunReportInput): ArtifactRecord {
    const reportsDir = path.join(input.homeDir, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const filePath = path.join(reportsDir, `run-${input.runId}.md`);

    const checksSection =
      input.checks && input.checks.length > 0
        ? input.checks
            .map(
              (c) =>
                `- **${c.name}**: ${c.passed ? 'PASSED' : `FAILED (${c.failureClass ?? 'error'}, exit ${c.exitCode})`} (${c.durationMs}ms)`
            )
            .join('\n')
        : '_No automated verification checks configured._';

    const filesSection =
      input.changedFiles && input.changedFiles.length > 0
        ? input.changedFiles.map((f) => `- \`${f}\``).join('\n')
        : '_No changed files recorded._';

    const safeOutput = redactSecrets((input.agentOutput ?? '').trim()).slice(0, 4000);

    const markdown = [
      `# AFH Run Report — ${input.task.title}`,
      '',
      `- **Status:** ${input.status}`,
      `- **Task ID:** \`${input.task.id}\``,
      `- **Run ID:** \`${input.runId}\``,
      `- **Project:** ${input.project.name} (\`${input.project.root_path}\`)`,
      `- **Adapter:** ${input.adapterName}`,
      `- **Attempts:** ${input.attempts}`,
      ...(input.workspaceId ? [`- **Workspace ID:** \`${input.workspaceId}\``] : []),
      `- **Generated:** ${new Date().toISOString()}`,
      '',
      '## Summary',
      redactSecrets(input.summary),
      '',
      '## Changed Files',
      filesSection,
      '',
      '## Verification Evidence',
      checksSection,
      '',
      '## Agent Output Excerpt',
      '```',
      safeOutput || '(no output)',
      '```',
      '',
    ].join('\n');

    fs.writeFileSync(filePath, markdown, 'utf8');

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO artifacts (id, task_id, run_id, kind, path, metadata_json)
         VALUES (?, ?, ?, 'run_report', ?, ?)`
      )
      .run(
        id,
        input.task.id,
        input.runId,
        filePath,
        JSON.stringify({ status: input.status, attempts: input.attempts })
      );

    return this.db
      .prepare('SELECT * FROM artifacts WHERE id = ?')
      .get(id) as unknown as ArtifactRecord;
  }
}
