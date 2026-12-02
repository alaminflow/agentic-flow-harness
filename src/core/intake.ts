import crypto from 'node:crypto';
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentAdapter } from '../adapters/types.js';
import { withTransaction } from '../db/connection.js';
import { createRepositories } from '../db/repositories.js';
import type { TaskRecord, TaskType } from '../db/types.js';
import { TaskEngine } from './task-engine.js';

export interface IntakeTaskItem {
  key: string;
  title: string;
  description: string;
  type: TaskType;
  acceptanceCriteria: string;
  priority?: number;
  dependsOn?: string[];
}

export interface IntakeResult {
  projectId: string;
  specPath: string;
  dryRun: boolean;
  items: IntakeTaskItem[];
  createdTasks: TaskRecord[];
}

const VALID_TASK_TYPES = new Set<TaskType>([
  'feature',
  'bug-fix',
  'refactor',
  'code-review',
  'test',
  'documentation',
  'research',
  'analysis',
  'maintenance',
  'general',
]);

export class IntakeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntakeError';
  }
}

/** Extracts and validates a structured task array from agent output (supports raw JSON or ```json fenced blocks). */
export function parseIntakeJson(rawOutput: string): IntakeTaskItem[] {
  let candidate = rawOutput.trim();
  const fenceMatch = candidate.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    candidate = fenceMatch[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    // Try extracting the first [...] array substring
    const start = candidate.indexOf('[');
    const end = candidate.lastIndexOf(']');
    if (start !== -1 && end > start) {
      try {
        parsed = JSON.parse(candidate.slice(start, end + 1));
      } catch (err) {
        throw new IntakeError(
          `Failed to parse intake JSON: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    } else {
      throw new IntakeError('Agent output did not contain valid JSON.');
    }
  }

  const rawItems = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { tasks?: unknown }).tasks)
      ? (parsed as { tasks: unknown[] }).tasks
      : null;

  if (!rawItems || rawItems.length === 0) {
    throw new IntakeError('Intake JSON must be a non-empty array of tasks.');
  }

  const seenKeys = new Set<string>();
  const items: IntakeTaskItem[] = rawItems.map((entry, idx) => {
    if (!entry || typeof entry !== 'object') {
      throw new IntakeError(`Task item at index ${idx} must be an object.`);
    }
    const obj = entry as Record<string, unknown>;
    const key = typeof obj.key === 'string' && obj.key.trim() ? obj.key.trim() : `t${idx + 1}`;
    if (seenKeys.has(key)) {
      throw new IntakeError(`Duplicate task key "${key}" in intake output.`);
    }
    seenKeys.add(key);

    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    if (!title) {
      throw new IntakeError(`Task "${key}" is missing a non-empty title.`);
    }
    const description =
      typeof obj.description === 'string' && obj.description.trim()
        ? obj.description.trim()
        : title;
    const rawType = typeof obj.type === 'string' ? obj.type.trim() : 'feature';
    const type: TaskType = VALID_TASK_TYPES.has(rawType as TaskType)
      ? (rawType as TaskType)
      : 'feature';
    const acceptanceCriteria =
      typeof obj.acceptanceCriteria === 'string' && obj.acceptanceCriteria.trim()
        ? obj.acceptanceCriteria.trim()
        : 'Implementation compiles and all relevant tests pass.';
    const priority =
      typeof obj.priority === 'number' && Number.isFinite(obj.priority)
        ? obj.priority
        : Math.max(0, rawItems.length - idx);
    const dependsOn = Array.isArray(obj.dependsOn)
      ? obj.dependsOn.map((d) => String(d).trim()).filter(Boolean)
      : [];

    return { key, title, description, type, acceptanceCriteria, priority, dependsOn };
  });

  // Validate dependency references exist and contain no cycles
  for (const item of items) {
    for (const dep of item.dependsOn ?? []) {
      if (dep === item.key) {
        throw new IntakeError(`Task "${item.key}" cannot depend on itself.`);
      }
      if (!seenKeys.has(dep)) {
        throw new IntakeError(`Task "${item.key}" depends on unknown key "${dep}".`);
      }
    }
  }

  detectIntakeCycles(items);
  return items;
}

function detectIntakeCycles(items: IntakeTaskItem[]): void {
  const adj = new Map<string, string[]>();
  for (const item of items) {
    adj.set(item.key, item.dependsOn ?? []);
  }
  const state = new Map<string, 'visiting' | 'visited'>();

  const dfs = (node: string): void => {
    const s = state.get(node);
    if (s === 'visiting') {
      throw new IntakeError(`Dependency cycle detected involving task "${node}".`);
    }
    if (s === 'visited') return;
    state.set(node, 'visiting');
    for (const dep of adj.get(node) ?? []) {
      dfs(dep);
    }
    state.set(node, 'visited');
  };

  for (const item of items) {
    dfs(item.key);
  }
}

export class SpecIntakeEngine {
  private readonly repos;
  private readonly taskEngine;

  constructor(private readonly db: DatabaseSync) {
    this.repos = createRepositories(db);
    this.taskEngine = new TaskEngine(db);
  }

  async intakeFromSpec(options: {
    projectId: string;
    specPath: string;
    adapter: AgentAdapter;
    model?: string;
    dryRun?: boolean;
    replace?: boolean;
    maxTasks?: number;
    timeoutMs?: number;
  }): Promise<IntakeResult> {
    if (!fs.existsSync(options.specPath)) {
      throw new IntakeError(`Spec file not found: ${options.specPath}`);
    }
    const specContent = fs.readFileSync(options.specPath, 'utf8').trim();
    if (!specContent) {
      throw new IntakeError(`Spec file is empty: ${options.specPath}`);
    }

    const project = this.repos.projects.findById(options.projectId);
    if (!project) {
      throw new IntakeError(`Project "${options.projectId}" not found.`);
    }

    const specHash = crypto.createHash('sha256').update(specContent).digest('hex');
    const maxTasks = options.maxTasks ?? 50;
    if (!options.dryRun && !options.replace) {
      const prior = this.db
        .prepare(
          `SELECT id FROM events
           WHERE event_type = 'intake.completed'
             AND json_extract(payload_json, '$.projectId') = ?
             AND json_extract(payload_json, '$.specHash') = ?
           LIMIT 1`
        )
        .get(project.id, specHash);
      if (prior) {
        throw new IntakeError(
          `Spec "${options.specPath}" has already been ingested into project "${project.name}" (pass --replace to re-ingest).`
        );
      }
    }

    const boundedSpec =
      specContent.length > 48_000
        ? specContent.slice(0, 48_000) + '\n...[truncated]'
        : specContent;

    const prompt = [
      'You are an expert engineering planner. Decompose the following project specification into small, bounded, verifiable engineering tasks.',
      'Return ONLY a valid JSON array (no prose) where each element has:',
      '  "key": short unique string like "t1", "t2", ...',
      '  "title": concise imperative task title',
      '  "description": clear implementation scope',
      '  "type": one of "feature", "bug-fix", "refactor", "test", "documentation", "research", "analysis"',
      '  "acceptanceCriteria": concrete testable criteria',
      '  "priority": integer (higher = earlier)',
      '  "dependsOn": array of earlier task keys (e.g. ["t1"])',
      '',
      `Project: ${project.name}`,
      project.profile_json ? `Profile: ${project.profile_json}` : '',
      '',
      'Specification:',
      boundedSpec,
    ]
      .filter(Boolean)
      .join('\n');

    const session = await options.adapter.startSession(project.root_path);
    const execRes = await options.adapter.executeTask({
      sessionId: session.id,
      prompt,
      workingDirectory: project.root_path,
      model: options.model,
      timeoutMs: options.timeoutMs ?? 120_000,
    });

    if (!execRes.success) {
      throw new IntakeError(
        `Agent failed during intake (exit ${execRes.exitCode}): ${execRes.errorOutput || execRes.output || 'unknown error'}`
      );
    }

    const items = parseIntakeJson(execRes.output);
    if (items.length > maxTasks) {
      throw new IntakeError(
        `Intake produced ${items.length} tasks, exceeding maxTasks limit (${maxTasks}).`
      );
    }
    if (options.dryRun) {
      return {
        projectId: project.id,
        specPath: options.specPath,
        dryRun: true,
        items,
        createdTasks: [],
      };
    }

    const createdTasks = withTransaction(this.db, () => {
      const keyToId = new Map<string, string>();
      const created: TaskRecord[] = [];

      for (const item of items) {
        const task = this.taskEngine.createTask({
          projectId: project.id,
          title: item.title,
          description: item.description,
          type: item.type,
          acceptanceCriteria: item.acceptanceCriteria,
          priority: item.priority,
        });
        keyToId.set(item.key, task.id);
        created.push(task);
      }

      for (const item of items) {
        const taskId = keyToId.get(item.key)!;
        for (const depKey of item.dependsOn ?? []) {
          const depId = keyToId.get(depKey)!;
          this.taskEngine.addDependency(taskId, depId);
        }
      }

      this.repos.events.append('intake.completed', {
        projectId: project.id,
        specPath: options.specPath,
        specHash,
        taskCount: created.length,
      });

      return created;
    });

    return {
      projectId: project.id,
      specPath: options.specPath,
      dryRun: false,
      items,
      createdTasks,
    };
  }
}
