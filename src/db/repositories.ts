import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  EventRecord,
  ProjectRecord,
  RunRecord,
  RunStatus,
  SessionRecord,
  TaskRecord,
  TaskStatus,
  TaskType,
} from './types.js';

export interface CreateProjectInput {
  id?: string;
  name: string;
  rootPath: string;
  description?: string | null;
  profileJson?: string | null;
}

export interface CreateTaskInput {
  id?: string;
  projectId: string;
  parentTaskId?: string | null;
  title: string;
  description: string;
  type: TaskType;
  priority?: number;
  scope?: string | null;
  nonGoals?: string | null;
  acceptanceCriteria?: string | null;
  constraints?: string | null;
  retryBudget?: number;
}

export class ProjectRepository {
  constructor(private readonly db: DatabaseSync) {}

  create(input: CreateProjectInput): ProjectRecord {
    const id = input.id ?? crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, description, profile_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.rootPath,
        input.description ?? null,
        input.profileJson ?? null
      );
    return this.findById(id)!;
  }

  findById(id: string): ProjectRecord | undefined {
    return this.db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as ProjectRecord | undefined;
  }

  findByRootPath(rootPath: string): ProjectRecord | undefined {
    return this.db
      .prepare('SELECT * FROM projects WHERE root_path = ?')
      .get(rootPath) as ProjectRecord | undefined;
  }

  list(): ProjectRecord[] {
    return this.db
      .prepare('SELECT * FROM projects ORDER BY created_at DESC')
      .all() as unknown as ProjectRecord[];
  }

  updateProfile(id: string, profileJson: string): ProjectRecord | undefined {
    this.db
      .prepare(`UPDATE projects SET profile_json = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(profileJson, id);
    return this.findById(id);
  }
}

export class TaskRepository {
  constructor(private readonly db: DatabaseSync) {}

  create(input: CreateTaskInput): TaskRecord {
    const id = input.id ?? crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO tasks (
          id, project_id, parent_task_id, title, description, type,
          priority, scope, non_goals, acceptance_criteria, constraints, retry_budget
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.parentTaskId ?? null,
        input.title,
        input.description,
        input.type,
        input.priority ?? 0,
        input.scope ?? null,
        input.nonGoals ?? null,
        input.acceptanceCriteria ?? null,
        input.constraints ?? null,
        input.retryBudget ?? 2
      );
    return this.findById(id)!;
  }

  findById(id: string): TaskRecord | undefined {
    return this.db
      .prepare('SELECT * FROM tasks WHERE id = ?')
      .get(id) as TaskRecord | undefined;
  }

  listByProject(projectId: string, status?: TaskStatus): TaskRecord[] {
    if (status) {
      return this.db
        .prepare(
          'SELECT * FROM tasks WHERE project_id = ? AND status = ? ORDER BY priority DESC, created_at ASC'
        )
        .all(projectId, status) as unknown as TaskRecord[];
    }
    return this.db
      .prepare(
        'SELECT * FROM tasks WHERE project_id = ? ORDER BY priority DESC, created_at ASC'
      )
      .all(projectId) as unknown as TaskRecord[];
  }

  updateStatus(id: string, status: TaskStatus): TaskRecord | undefined {
    this.db
      .prepare(
        `UPDATE tasks SET status = ?, updated_at = datetime('now') WHERE id = ?`
      )
      .run(status, id);
    return this.findById(id);
  }
}

export class RunRepository {
  constructor(private readonly db: DatabaseSync) {}

  create(taskId: string, adapterName?: string): RunRecord {
    const id = crypto.randomUUID();
    const row = this.db
      .prepare('SELECT COALESCE(MAX(attempt), 0) + 1 AS next_attempt FROM runs WHERE task_id = ?')
      .get(taskId) as { next_attempt: number };

    this.db
      .prepare(
        `INSERT INTO runs (id, task_id, attempt, adapter_name) VALUES (?, ?, ?, ?)`
      )
      .run(id, taskId, row.next_attempt, adapterName ?? null);
    return this.findById(id)!;
  }

  findById(id: string): RunRecord | undefined {
    return this.db
      .prepare('SELECT * FROM runs WHERE id = ?')
      .get(id) as RunRecord | undefined;
  }

  updateStatus(id: string, status: RunStatus, errorMessage?: string): RunRecord | undefined {
    this.db
      .prepare(
        `UPDATE runs
         SET status = ?,
             error_message = COALESCE(?, error_message),
             started_at = CASE WHEN ? = 'running' AND started_at IS NULL THEN datetime('now') ELSE started_at END,
             heartbeat_at = CASE WHEN ? = 'running' THEN datetime('now') ELSE heartbeat_at END,
             finished_at = CASE WHEN ? IN ('completed', 'failed', 'cancelled') THEN datetime('now') ELSE finished_at END
         WHERE id = ?`
      )
      .run(status, errorMessage ?? null, status, status, status, id);
    return this.findById(id);
  }

  touchHeartbeat(id: string): void {
    this.db
      .prepare(`UPDATE runs SET heartbeat_at = datetime('now') WHERE id = ?`)
      .run(id);
  }

  updateUsage(
    id: string,
    usage: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; costUsd?: number }
  ): void {
    this.db
      .prepare(
        `UPDATE runs
         SET input_tokens = COALESCE(?, input_tokens),
             output_tokens = COALESCE(?, output_tokens),
             cache_read_tokens = COALESCE(?, cache_read_tokens),
             cost_usd = COALESCE(?, cost_usd)
         WHERE id = ?`
      )
      .run(
        usage.inputTokens ?? null,
        usage.outputTokens ?? null,
        usage.cacheReadTokens ?? null,
        usage.costUsd ?? null,
        id
      );
  }
}

export class EventRepository {
  constructor(private readonly db: DatabaseSync) {}

  append(eventType: string, payload: Record<string, unknown>, ids?: { taskId?: string; runId?: string }): EventRecord {
    const result = this.db
      .prepare(
        `INSERT INTO events (task_id, run_id, event_type, payload_json) VALUES (?, ?, ?, ?)`
      )
      .run(
        ids?.taskId ?? null,
        ids?.runId ?? null,
        eventType,
        JSON.stringify(payload)
      );
    return this.db
      .prepare('SELECT * FROM events WHERE id = ?')
      .get(Number(result.lastInsertRowid)) as unknown as EventRecord;
  }

  listByTask(taskId: string): EventRecord[] {
    return this.db
      .prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id ASC')
      .all(taskId) as unknown as EventRecord[];
  }
}

export class SessionRepository {
  constructor(private readonly db: DatabaseSync) {}

  create(runId: string, runtimeName: string, externalSessionId?: string): SessionRecord {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO sessions (id, run_id, runtime_name, external_session_id, status)
         VALUES (?, ?, ?, ?, 'active')`
      )
      .run(id, runId, runtimeName, externalSessionId ?? null);
    return this.findById(id)!;
  }

  findById(id: string): SessionRecord | undefined {
    return this.db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(id) as SessionRecord | undefined;
  }

  update(id: string, status: string, externalSessionId?: string): SessionRecord | undefined {
    this.db
      .prepare(
        `UPDATE sessions
         SET status = ?,
             external_session_id = COALESCE(?, external_session_id),
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(status, externalSessionId ?? null, id);
    return this.findById(id);
  }

  listByRun(runId: string): SessionRecord[] {
    return this.db
      .prepare('SELECT * FROM sessions WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as unknown as SessionRecord[];
  }
}

export function createRepositories(db: DatabaseSync) {
  return {
    projects: new ProjectRepository(db),
    tasks: new TaskRepository(db),
    runs: new RunRepository(db),
    sessions: new SessionRepository(db),
    events: new EventRepository(db),
  };
}
