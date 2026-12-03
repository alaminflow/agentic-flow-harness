import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AdapterRegistry } from '../adapters/registry.js';
import type { AgentAdapter } from '../adapters/types.js';
import { loadConfig, trustRepoConfig, type AfhConfig, type WorkspaceMode } from '../core/config.js';
import { SpecIntakeEngine } from '../core/intake.js';
import { MemoryStore, type MemoryEntry } from '../core/memory-store.js';
import { MetricsCollector } from '../core/metrics.js';
import { Orchestrator } from '../core/orchestrator.js';
import { analyzeRepository, ProjectRegistry } from '../core/project-registry.js';
import { TaskEngine } from '../core/task-engine.js';
import { WorkspaceManager } from '../core/workspace-manager.js';
import { createRepositories } from '../db/repositories.js';
import { ALL_TASK_TYPES, type ArtifactRecord, type ProjectRecord, type TaskRecord, type TaskStatus, type TaskType } from '../db/types.js';
import { MCP_TEMPLATES, McpRegistry } from '../mcp/registry.js';
import { PolicyEngine } from '../policy/policy-engine.js';
import { createUiServer } from '../ui/server.js';
import { Verifier } from '../verification/verifier.js';
import { loadSkillsFromDisk } from '../workflows/loader.js';
import { registerDefaultWorkflows, WorkflowRegistry } from '../workflows/registry.js';
import { getBoolFlag, getStringFlag, type ParsedArgs } from './args.js';

export interface CliContext {
  db: DatabaseSync;
  config: AfhConfig;
  cwd: string;
  args: ParsedArgs;
  json: boolean;
}

function outJson(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

function resolveProject(db: DatabaseSync, cwd: string, projectArg?: string): ProjectRecord {
  const reg = new ProjectRegistry(db);
  if (projectArg) {
    const found = reg.findByNameOrId(projectArg);
    if (!found) throw new Error(`Project "${projectArg}" not found. Run "afh project list" or "afh init".`);
    return found;
  }
  const canonicalCwd = fs.existsSync(cwd) ? fs.realpathSync(cwd) : cwd;
  const byPath = createRepositories(db).projects.findByRootPath(canonicalCwd);
  if (byPath) return byPath;

  const all = reg.listProjects();
  if (all.length === 1) return all[0]!;
  throw new Error('No AFH project found for current directory. Run "afh init" or pass --project <name|id>.');
}

function resolveByPrefix<T extends { id: string }>(
  rows: T[],
  idOrPrefix: string,
  label: string
): T {
  const exact = rows.find((r) => r.id === idOrPrefix);
  if (exact) return exact;
  const matches = rows.filter((r) => r.id.startsWith(idOrPrefix));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new Error(`Ambiguous ${label} prefix "${idOrPrefix}" (${matches.length} matches).`);
  }
  throw new Error(`${label} "${idOrPrefix}" not found.`);
}

function findTaskByIdOrPrefix(db: DatabaseSync, idOrPrefix: string): TaskRecord {
  const rows = db
    .prepare(`SELECT * FROM tasks WHERE id = ? OR id LIKE ? || '%' LIMIT 2`)
    .all(idOrPrefix, idOrPrefix) as unknown as TaskRecord[];
  return resolveByPrefix(rows, idOrPrefix, 'Task');
}

function findRunByIdOrPrefix(db: DatabaseSync, idOrPrefix: string) {
  const rows = db
    .prepare(`SELECT * FROM runs WHERE id = ? OR id LIKE ? || '%' LIMIT 2`)
    .all(idOrPrefix, idOrPrefix) as unknown as Array<{
    id: string;
    task_id: string;
    status: string;
    attempt: number;
    adapter_name: string | null;
    error_message: string | null;
  }>;
  return resolveByPrefix(rows, idOrPrefix, 'Run');
}

export async function handleInit(ctx: CliContext): Promise<number> {
  const target = getStringFlag(ctx.args.flags, 'path') ?? ctx.cwd;
  const name = getStringFlag(ctx.args.flags, 'name');
  const res = new ProjectRegistry(ctx.db).initProject(target, { name });
  if (res.createdConfig) {
    trustRepoConfig(ctx.config.homeDir, res.project.root_path);
  }
  if (ctx.json) {
    outJson(res);
  } else {
    process.stdout.write(
      `Initialized project "${res.project.name}" (${res.project.id})\n` +
        `  Root: ${res.project.root_path}\n` +
        `  Config: ${res.configPath} (${res.createdConfig ? 'created' : 'existing'})\n` +
        `  Frameworks: ${res.profile.frameworks.join(', ') || 'none detected'}\n` +
        `  Checks: ${res.profile.suggestedChecks.map((c) => c.name).join(', ') || 'none detected'}\n`
    );
  }
  return 0;
}

export async function handleTrust(ctx: CliContext): Promise<number> {
  const target = getStringFlag(ctx.args.flags, 'path') ?? ctx.cwd;
  const canonical = fs.existsSync(target) ? fs.realpathSync(target) : path.resolve(target);
  const fp = trustRepoConfig(ctx.config.homeDir, canonical);
  const reloaded = loadConfig(process.env, canonical);
  if (ctx.json) {
    outJson({
      trusted: true,
      projectRoot: canonical,
      fingerprint: fp,
      verificationChecks: reloaded.verificationChecks,
      workspaceSetup: reloaded.workspaceSetup ?? null,
      defaultWorkspaceMode: reloaded.defaultWorkspaceMode,
    });
  } else {
    process.stdout.write(`Trusted .afh/config.json for "${canonical}" (fingerprint: ${fp.slice(0, 12)})\n`);
    if (reloaded.verificationChecks.length > 0) {
      process.stdout.write(`  Verification checks: ${reloaded.verificationChecks.map((c) => `${c.name}: ${c.command} ${(c.args ?? []).join(' ')}`).join('; ')}\n`);
    }
    if (reloaded.workspaceSetup?.commands?.length) {
      process.stdout.write(`  Workspace setup commands: ${reloaded.workspaceSetup.commands.length}\n`);
    }
  }
  return 0;
}

export async function handleProject(ctx: CliContext): Promise<number> {
  const sub = ctx.args.positionals[1] ?? 'list';
  const reg = new ProjectRegistry(ctx.db);

  if (sub === 'list') {
    const list = reg.listProjects();
    if (ctx.json) {
      outJson(list);
    } else if (list.length === 0) {
      process.stdout.write('No projects registered. Run "afh init" inside a project.\n');
    } else {
      for (const p of list) {
        process.stdout.write(`${p.id.slice(0, 8)}  ${p.name}  (${p.root_path})\n`);
      }
    }
    return 0;
  }

  if (sub === 'add') {
    const target = ctx.args.positionals[2] ?? ctx.cwd;
    const name = getStringFlag(ctx.args.flags, 'name') ?? path.basename(path.resolve(target));
    const proj = reg.registerProject(name, target);
    if (ctx.json) outJson(proj);
    else process.stdout.write(`Registered project "${proj.name}" (${proj.id})\n`);
    return 0;
  }

  if (sub === 'show') {
    const key = ctx.args.positionals[2];
    const proj = resolveProject(ctx.db, ctx.cwd, key);
    if (ctx.json) outJson(proj);
    else process.stdout.write(JSON.stringify(proj, null, 2) + '\n');
    return 0;
  }

  if (sub === 'analyze') {
    const target = ctx.args.positionals[2] ?? ctx.cwd;
    const profile = analyzeRepository(path.resolve(target));
    if (ctx.json) outJson(profile);
    else process.stdout.write(JSON.stringify(profile, null, 2) + '\n');
    return 0;
  }

  process.stderr.write(`Unknown project subcommand: ${sub}\n`);
  return 2;
}

export async function handleTask(ctx: CliContext): Promise<number> {
  const sub = ctx.args.positionals[1] ?? 'list';
  const engine = new TaskEngine(ctx.db);

  if (sub === 'create') {
    const title = getStringFlag(ctx.args.flags, 'title');
    if (!title) {
      process.stderr.write('Missing required flag: --title "<title>"\n');
      return 2;
    }
    const proj = resolveProject(ctx.db, ctx.cwd, getStringFlag(ctx.args.flags, 'project'));
    const description = getStringFlag(ctx.args.flags, 'description') ?? title;
    const rawType = getStringFlag(ctx.args.flags, 'type') ?? 'feature';
    if (!ALL_TASK_TYPES.has(rawType as TaskType)) {
      process.stderr.write(
        `Invalid task type "${rawType}". Allowed: ${[...ALL_TASK_TYPES].join(', ')}\n`
      );
      return 2;
    }
    const type = rawType as TaskType;
    const criteria = getStringFlag(ctx.args.flags, 'criteria');
    const priority = Number(getStringFlag(ctx.args.flags, 'priority') ?? 0);
    const retryBudget = Number(getStringFlag(ctx.args.flags, 'retry') ?? ctx.config.defaultRetryBudget);

    const task = engine.createTask({
      projectId: proj.id,
      title,
      description,
      type,
      acceptanceCriteria: criteria,
      priority: Number.isFinite(priority) ? priority : 0,
      retryBudget: Number.isFinite(retryBudget) ? retryBudget : 2,
    });

    const depend = getStringFlag(ctx.args.flags, 'depend');
    if (depend) {
      const depTask = findTaskByIdOrPrefix(ctx.db, depend);
      engine.addDependency(task.id, depTask.id);
    }

    if (ctx.json) outJson(task);
    else process.stdout.write(`Created task ${task.id.slice(0, 8)} (${task.status}): ${task.title}\n`);
    return 0;
  }

  if (sub === 'list') {
    const projectArg = getStringFlag(ctx.args.flags, 'project');
    const status = getStringFlag(ctx.args.flags, 'status') as TaskStatus | undefined;
    const includeAll = getBoolFlag(ctx.args.flags, 'all');
    let tasks: TaskRecord[];
    if (projectArg) {
      const proj = resolveProject(ctx.db, ctx.cwd, projectArg);
      tasks = engine.listTasks(proj.id, status);
    } else {
      tasks = (status
        ? ctx.db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY created_at DESC').all(status)
        : ctx.db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all()) as unknown as TaskRecord[];
    }
    if (!includeAll) {
      tasks = tasks.filter((t) => t.title !== 'Standalone verification');
    }
    if (ctx.json) {
      outJson(tasks);
    } else if (tasks.length === 0) {
      process.stdout.write('No tasks found.\n');
    } else {
      for (const t of tasks) {
        process.stdout.write(`${t.id.slice(0, 8)}  [${t.status}]  (${t.type})  ${t.title}\n`);
      }
    }
    return 0;
  }

  if (sub === 'show') {
    const id = ctx.args.positionals[2];
    if (!id) {
      process.stderr.write('Usage: afh task show <taskId>\n');
      return 2;
    }
    const task = findTaskByIdOrPrefix(ctx.db, id);
    if (ctx.json) outJson(task);
    else process.stdout.write(JSON.stringify(task, null, 2) + '\n');
    return 0;
  }

  if (sub === 'cancel') {
    const id = ctx.args.positionals[2];
    if (!id) {
      process.stderr.write('Usage: afh task cancel <taskId>\n');
      return 2;
    }
    const task = findTaskByIdOrPrefix(ctx.db, id);
    const updated = engine.cancelTask(task.id);
    if (ctx.json) outJson(updated);
    else process.stdout.write(`Cancelled task ${updated.id.slice(0, 8)}\n`);
    return 0;
  }

  if (sub === 'depend') {
    const id = ctx.args.positionals[2];
    const depId = ctx.args.positionals[3];
    if (!id || !depId) {
      process.stderr.write('Usage: afh task depend <taskId> <dependsOnTaskId>\n');
      return 2;
    }
    const task = findTaskByIdOrPrefix(ctx.db, id);
    const dep = findTaskByIdOrPrefix(ctx.db, depId);
    engine.addDependency(task.id, dep.id);
    if (ctx.json) outJson({ taskId: task.id, dependsOn: dep.id });
    else process.stdout.write(`Task ${task.id.slice(0, 8)} now depends on ${dep.id.slice(0, 8)}\n`);
    return 0;
  }

  process.stderr.write(`Unknown task subcommand: ${sub}\n`);
  return 2;
}

export async function handlePlan(ctx: CliContext): Promise<number> {
  const id = ctx.args.positionals[1];
  if (!id) {
    process.stderr.write('Usage: afh plan <taskId>\n');
    return 2;
  }
  const task = findTaskByIdOrPrefix(ctx.db, id);
  const plan = new Orchestrator(ctx.db).planTask(task.id);
  if (ctx.json) outJson(plan);
  else process.stdout.write(`${plan.summary}\nContext: ${plan.contextFiles.join(', ')}\n`);
  return 0;
}

export async function handleIntake(ctx: CliContext): Promise<number> {
  const specArg = ctx.args.positionals[1];
  if (!specArg) {
    process.stderr.write('Usage: afh intake <spec-file> [--dry-run] [--adapter agy|opencode|claude|mock]\n');
    return 2;
  }
  const specPath = path.resolve(ctx.cwd, specArg);
  const proj = resolveProject(ctx.db, ctx.cwd, getStringFlag(ctx.args.flags, 'project'));
  const adapterName = getStringFlag(ctx.args.flags, 'adapter') ?? ctx.config.defaultAdapter;
  const model = getStringFlag(ctx.args.flags, 'model') ?? ctx.config.defaultModel;
  const dryRun = getBoolFlag(ctx.args.flags, 'dry-run');
  const replace = getBoolFlag(ctx.args.flags, 'replace');
  const maxTasksRaw = getStringFlag(ctx.args.flags, 'max-tasks');
  const maxTasks = maxTasksRaw !== undefined ? Number(maxTasksRaw) : 50;
  if (!Number.isInteger(maxTasks) || maxTasks < 1) {
    process.stderr.write(`Invalid --max-tasks value "${maxTasksRaw}". Expected a positive integer.\n`);
    return 2;
  }
  const adapter = new AdapterRegistry().get(adapterName);

  const res = await new SpecIntakeEngine(ctx.db).intakeFromSpec({
    projectId: proj.id,
    specPath,
    adapter,
    model,
    dryRun,
    replace,
    maxTasks,
  });

  if (ctx.json) {
    outJson(res);
  } else if (dryRun) {
    process.stdout.write(`Dry-run preview (${res.items.length} task(s) from ${specArg}):\n`);
    for (const item of res.items) {
      const deps = item.dependsOn?.length ? ` (depends: ${item.dependsOn.join(', ')})` : '';
      process.stdout.write(`  [${item.key}] (${item.type}) ${item.title}${deps}\n`);
    }
  } else {
    process.stdout.write(`Created ${res.createdTasks.length} task(s) from ${specArg}:\n`);
    for (const t of res.createdTasks) {
      process.stdout.write(`  ${t.id.slice(0, 8)}  (${t.type})  ${t.title}\n`);
    }
  }
  return 0;
}

function getWorkspaceModeFlag(ctx: CliContext): WorkspaceMode | undefined {
  if (getBoolFlag(ctx.args.flags, 'worktree')) return 'worktree';
  if (getBoolFlag(ctx.args.flags, 'in-place')) return 'in-place';
  return undefined;
}

export async function handleRunOrQuick(ctx: CliContext, isQuick: boolean): Promise<number> {
  const adapterName = getStringFlag(ctx.args.flags, 'adapter') ?? ctx.config.defaultAdapter;
  const model = getStringFlag(ctx.args.flags, 'model') ?? ctx.config.defaultModel;
  const workflowName = getStringFlag(ctx.args.flags, 'workflow');
  const workspaceMode = getWorkspaceModeFlag(ctx);
  const review = getBoolFlag(ctx.args.flags, 'review');
  if (getBoolFlag(ctx.args.flags, 'trust-repo-config')) {
    const proj = resolveProject(ctx.db, ctx.cwd, getStringFlag(ctx.args.flags, 'project'));
    trustRepoConfig(ctx.config.homeDir, proj.root_path);
  }
  if (review && workspaceMode === 'in-place') {
    process.stderr.write('--review requires worktree isolation and cannot be used with --in-place.\n');
    return 2;
  }
  const adapter = new AdapterRegistry().get(adapterName);

  let taskId: string;
  if (isQuick) {
    const desc = ctx.args.positionals.slice(1).join(' ').trim();
    if (!desc) {
      process.stderr.write('Usage: afh quick "<task description>"\n');
      return 2;
    }
    const proj = resolveProject(ctx.db, ctx.cwd, getStringFlag(ctx.args.flags, 'project'));
    const title = getStringFlag(ctx.args.flags, 'title') ?? desc.slice(0, 72);
    const rawType = getStringFlag(ctx.args.flags, 'type') ?? workflowName ?? 'feature';
    if (!ALL_TASK_TYPES.has(rawType as TaskType)) {
      process.stderr.write(
        `Invalid task type "${rawType}". Allowed: ${[...ALL_TASK_TYPES].join(', ')}\n`
      );
      return 2;
    }
    const type = rawType as TaskType;
    const task = new TaskEngine(ctx.db).createTask({
      projectId: proj.id,
      title,
      description: desc,
      type,
      retryBudget: ctx.config.defaultRetryBudget,
    });
    taskId = task.id;
  } else {
    const rawId = ctx.args.positionals[1];
    if (rawId) {
      taskId = findTaskByIdOrPrefix(ctx.db, rawId).id;
    } else {
      const proj = resolveProject(ctx.db, ctx.cwd, getStringFlag(ctx.args.flags, 'project'));
      const next = new TaskEngine(ctx.db).getNextReadyTask(proj.id);
      if (!next) {
        if (ctx.json) outJson({ message: 'No ready tasks in queue.' });
        else process.stdout.write('No ready tasks in queue (all completed or blocked by dependencies).\n');
        return 0;
      }
      if (!ctx.json) {
        process.stdout.write(`Auto-selected next ready task: ${next.id.slice(0, 8)} (${next.title})\n`);
      }
      taskId = next.id;
    }
  }

  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const res = await new Orchestrator(ctx.db).runTask({
      taskId,
      adapter,
      model,
      workflowName,
      workspaceMode,
      review,
      homeDir: ctx.config.homeDir,
      signal: controller.signal,
      onOutput: ctx.json ? undefined : (chunk) => process.stdout.write(chunk),
    });

    if (ctx.json) {
      outJson(res);
    } else {
      process.stdout.write(
        `\n--- AFH Run Result ---\n` +
          `Status: ${res.status} (${res.attempts} attempt(s))\n` +
          `Run ID: ${res.runId}\n` +
          (res.workspaceId ? `Workspace: ${res.workspaceId} (review: "afh diff ${res.runId.slice(0, 8)}", merge: "afh land ${res.runId.slice(0, 8)}")\n` : '') +
          (res.reportPath ? `Report: ${res.reportPath}\n` : '')
      );
    }
    return res.status === 'completed' ? 0 : 1;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

export async function handleResume(ctx: CliContext): Promise<number> {
  const rawRunId = ctx.args.positionals[1];
  if (!rawRunId) {
    process.stderr.write('Usage: afh resume <runId> [--adapter opencode|claude|agy|mock]\n');
    return 2;
  }
  const run = findRunByIdOrPrefix(ctx.db, rawRunId);
  const adapterName = getStringFlag(ctx.args.flags, 'adapter') ?? run.adapter_name ?? ctx.config.defaultAdapter;
  const adapter = new AdapterRegistry().get(adapterName);

  const res = await new Orchestrator(ctx.db).resumeRun(run.id, adapter, {
    homeDir: ctx.config.homeDir,
    model: getStringFlag(ctx.args.flags, 'model'),
    review: getBoolFlag(ctx.args.flags, 'review'),
  });
  if (ctx.json) outJson(res);
  else process.stdout.write(`Resumed run ${res.runId.slice(0, 8)}: ${res.status} — ${res.summary}\n`);
  return res.status === 'completed' ? 0 : 1;
}

export async function handleStop(ctx: CliContext): Promise<number> {
  const rawRunId = ctx.args.positionals[1];
  if (!rawRunId) {
    process.stderr.write('Usage: afh stop <runId>\n');
    return 2;
  }
  const run = findRunByIdOrPrefix(ctx.db, rawRunId);
  await new Orchestrator(ctx.db).stopRun(run.id, undefined, ctx.config.homeDir);
  if (ctx.json) outJson({ runId: run.id, status: 'cancelled' });
  else process.stdout.write(`Stopped run ${run.id.slice(0, 8)}\n`);
  return 0;
}

export async function handleVerify(
  ctx: CliContext,
  options?: { silent?: boolean }
): Promise<number> {
  const proj = resolveProject(ctx.db, ctx.cwd, getStringFlag(ctx.args.flags, 'project'));
  const checks =
    ctx.config.verificationChecks.length > 0
      ? ctx.config.verificationChecks
      : (JSON.parse(proj.profile_json ?? '{}').suggestedChecks ?? []);

  if (!Array.isArray(checks) || checks.length === 0) {
    process.stderr.write('No verification checks configured in .afh/config.json or package.json.\n');
    return 2;
  }

  const engine = new TaskEngine(ctx.db);
  const task = engine.createTask({
    projectId: proj.id,
    title: 'Standalone verification',
    description: 'afh verify',
    type: 'test',
  });
  engine.transitionStatus(task.id, 'running', 'afh verify');
  const repos = createRepositories(ctx.db);
  const run = repos.runs.create(task.id, 'verifier');
  const res = await new Verifier(ctx.db).runProfile(task.id, run.id, proj.root_path, {
    name: 'cli-verify',
    checks,
  });
  repos.runs.updateStatus(run.id, res.passed ? 'completed' : 'failed', res.passed ? undefined : res.feedback);
  engine.transitionStatus(task.id, res.passed ? 'completed' : 'failed', res.feedback);

  if (!options?.silent) {
    if (ctx.json) outJson(res);
    else process.stdout.write(`${res.feedback}\n`);
  }
  return res.passed ? 0 : 1;
}

export async function handleWorkspaceOp(
  ctx: CliContext,
  op: 'diff' | 'land' | 'discard'
): Promise<number> {
  const rawRunId = ctx.args.positionals[1];
  if (!rawRunId) {
    process.stderr.write(`Usage: afh ${op} <runId>\n`);
    return 2;
  }
  const run = findRunByIdOrPrefix(ctx.db, rawRunId);
  const wsMgr = new WorkspaceManager(ctx.db, ctx.config.worktreeBaseDir);
  const ws = wsMgr.getByRunId(run.id);
  if (!ws) {
    process.stderr.write(`No worktree workspace found for run ${run.id.slice(0, 8)}.\n`);
    return 1;
  }
  const proj = createRepositories(ctx.db).projects.findById(ws.project_id);
  if (!proj) {
    process.stderr.write('Associated project not found.\n');
    return 1;
  }

  if (op === 'diff') {
    const diff = await wsMgr.getDiff(ws.id);
    if (ctx.json) outJson({ workspaceId: ws.id, diff });
    else process.stdout.write(diff || '(no changes in worktree)\n');
    return 0;
  }

  if (op === 'land') {
    const force = getBoolFlag(ctx.args.flags, 'force');
    const allowDirty = getBoolFlag(ctx.args.flags, 'allow-dirty');
    const allowTampered = getBoolFlag(ctx.args.flags, 'allow-tampered');
    const allowSecrets = getBoolFlag(ctx.args.flags, 'allow-secrets');
    const allowUnverified = getBoolFlag(ctx.args.flags, 'allow-unverified');
    if (force && !ctx.json) {
      process.stderr.write(
        'Warning: --force bypasses dirty-tree, unverified-run, tampered-config, and secret-scan gates.\n'
      );
    }
    const commit = getBoolFlag(ctx.args.flags, 'commit');
    const task = createRepositories(ctx.db).tasks.findById(run.task_id);
    const commitMessage = commit ? `feat(afh): ${task?.title ?? run.id.slice(0, 8)}` : undefined;
    const res = await wsMgr.landWorktree(ws.id, proj.root_path, {
      force,
      allowDirty,
      allowTampered,
      allowSecrets,
      allowUnverified,
      commitMessage,
    });
    if (ctx.json) outJson(res);
    else {
      process.stdout.write(`${res.message}\n`);
      if (res.commitSha) {
        process.stdout.write(`Undo: afh undo ${run.id.slice(0, 8)}\n`);
      }
    }
    return 0;
  }

  await wsMgr.cleanupWorktree(ws.id, proj.root_path);
  if (ctx.json) outJson({ workspaceId: ws.id, status: 'cleaned' });
  else process.stdout.write(`Discarded worktree ${ws.id.slice(0, 8)}\n`);
  return 0;
}

export async function handleUndo(ctx: CliContext): Promise<number> {
  const rawRunId = ctx.args.positionals[1];
  if (!rawRunId) {
    process.stderr.write('Usage: afh undo <runId>\n');
    return 2;
  }

  const run = findRunByIdOrPrefix(ctx.db, rawRunId);
  const wsMgr = new WorkspaceManager(ctx.db, ctx.config.worktreeBaseDir);
  const ws = wsMgr.getByRunId(run.id);
  if (!ws) {
    process.stderr.write(`No worktree workspace found for run ${run.id.slice(0, 8)}.\n`);
    return 1;
  }
  if (!ws.land_commit_sha) {
    process.stderr.write(`Run ${run.id.slice(0, 8)} was not landed with a commit (no land_commit_sha recorded).\n`);
    return 1;
  }

  const proj = createRepositories(ctx.db).projects.findById(ws.project_id);
  if (!proj) {
    process.stderr.write('Associated project not found.\n');
    return 1;
  }

  if (await wsMgr.hasUncommittedChanges(proj.root_path)) {
    process.stderr.write(`Target repository "${proj.root_path}" has uncommitted tracked changes. Commit or stash them before running undo.\n`);
    return 1;
  }

  const revertSha = await wsMgr.undoCommit(ws.land_commit_sha, proj.root_path);
  if (ctx.json) {
    outJson({ runId: run.id, revertedCommitSha: ws.land_commit_sha, revertSha });
  } else {
    process.stdout.write(`Reverted ${ws.land_commit_sha} via commit ${revertSha}\n`);
  }
  return 0;
}

export async function handleApprove(ctx: CliContext): Promise<number> {
  const sub = ctx.args.positionals[1] ?? 'list';
  const policy = new PolicyEngine(ctx.db);

  if (sub === 'list') {
    const pending = policy.listPendingApprovals();
    if (ctx.json) outJson(pending);
    else if (pending.length === 0) process.stdout.write('No pending approvals.\n');
    else {
      for (const a of pending) {
        process.stdout.write(`${a.id.slice(0, 8)}  [run ${a.run_id.slice(0, 8)}]  ${a.action_summary}\n`);
      }
    }
    return 0;
  }

  if (sub === 'accept' || sub === 'deny') {
    const idPrefix = ctx.args.positionals[2];
    if (!idPrefix) {
      process.stderr.write(`Usage: afh approve ${sub} <approvalId>\n`);
      return 2;
    }
    const pending = policy.listApprovals(200);
    const target = resolveByPrefix(pending, idPrefix, 'Approval');
    const updated = policy.decideApproval(target.id, sub === 'accept' ? 'approved' : 'denied', 'cli-user');
    if (ctx.json) outJson(updated);
    else process.stdout.write(`Approval ${updated.id.slice(0, 8)} marked ${updated.status}.\n`);
    return 0;
  }

  process.stderr.write(`Unknown approve subcommand: ${sub}\n`);
  return 2;
}

export async function handleMemory(ctx: CliContext): Promise<number> {
  const sub = ctx.args.positionals[1] ?? 'list';
  const store = new MemoryStore(ctx.db);

  if (sub === 'add') {
    const kind = (ctx.args.positionals[2] ?? 'convention') as MemoryEntry['kind'];
    const content = ctx.args.positionals.slice(3).join(' ').trim();
    if (!content) {
      process.stderr.write('Usage: afh memory add <decision|convention|fact|lesson> "<content>"\n');
      return 2;
    }
    const provenance = getStringFlag(ctx.args.flags, 'provenance') ?? 'cli-user';
    const projArg = getStringFlag(ctx.args.flags, 'project');
    const projectId = projArg ? resolveProject(ctx.db, ctx.cwd, projArg).id : undefined;
    const entry = store.add(kind, content, provenance, projectId);
    if (getBoolFlag(ctx.args.flags, 'force')) {
      store.approve(entry.id);
    }
    if (ctx.json) outJson(entry);
    else process.stdout.write(`Added memory ${entry.id.slice(0, 8)} [${entry.kind}]\n`);
    return 0;
  }

  if (sub === 'approve') {
    const prefix = ctx.args.positionals[2];
    if (!prefix) {
      process.stderr.write('Usage: afh memory approve <id>\n');
      return 2;
    }
    const target = resolveByPrefix(store.exportAll(), prefix, 'Memory');
    store.approve(target.id);
    if (ctx.json) outJson({ id: target.id, approved: true });
    else process.stdout.write(`Approved memory ${target.id.slice(0, 8)}\n`);
    return 0;
  }

  if (sub === 'search' || sub === 'list') {
    const query = sub === 'search' ? (ctx.args.positionals[2] ?? '') : '';
    const rows = sub === 'list' ? store.exportAll() : store.search(query);
    if (ctx.json) outJson(rows);
    else if (rows.length === 0) process.stdout.write('No memory entries found.\n');
    else {
      for (const m of rows) {
        process.stdout.write(`${m.id.slice(0, 8)}  [${m.approved ? 'approved' : 'pending'}]  (${m.kind})  ${m.content}\n`);
      }
    }
    return 0;
  }

  if (sub === 'delete') {
    const prefix = ctx.args.positionals[2];
    if (!prefix) {
      process.stderr.write('Usage: afh memory delete <id>\n');
      return 2;
    }
    const target = resolveByPrefix(store.exportAll(), prefix, 'Memory');
    store.delete(target.id);
    if (ctx.json) outJson({ deleted: target.id });
    else process.stdout.write(`Deleted memory ${target.id.slice(0, 8)}\n`);
    return 0;
  }

  process.stderr.write(`Unknown memory subcommand: ${sub}\n`);
  return 2;
}

export async function handleWorkflow(ctx: CliContext): Promise<number> {
  const sub = ctx.args.positionals[1] ?? 'list';
  const reg = new WorkflowRegistry();
  registerDefaultWorkflows(reg);
  loadSkillsFromDisk(reg, ctx.config.homeDir, ctx.cwd);

  if (sub === 'list') {
    const workflows = reg.listWorkflows();
    const skills = reg.listSkills();
    if (ctx.json) outJson({ workflows, skills });
    else {
      process.stdout.write('Workflows:\n');
      for (const w of workflows) process.stdout.write(`  ${w.name} (v${w.version}) — ${w.description}\n`);
      process.stdout.write(`Skills (${skills.length}): ${skills.map((s) => s.name).join(', ') || 'none'}\n`);
    }
    return 0;
  }

  if (sub === 'show') {
    const name = ctx.args.positionals[2];
    if (!name) {
      process.stderr.write('Usage: afh workflow show <name>\n');
      return 2;
    }
    const wf = reg.getWorkflow(name);
    if (!wf) {
      process.stderr.write(`Workflow "${name}" not found.\n`);
      return 1;
    }
    if (ctx.json) outJson(wf);
    else process.stdout.write(JSON.stringify(wf, null, 2) + '\n');
    return 0;
  }

  return 2;
}

export async function handleLogs(ctx: CliContext): Promise<number> {
  const idPrefix = ctx.args.positionals[1];
  let rows;
  if (idPrefix) {
    const task = findTaskByIdOrPrefix(ctx.db, idPrefix);
    rows = createRepositories(ctx.db).events.listByTask(task.id);
  } else {
    rows = ctx.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 30').all();
  }
  if (ctx.json) outJson(rows);
  else process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
  return 0;
}

export async function handleReport(ctx: CliContext): Promise<number> {
  const rawRunId = ctx.args.positionals[1];
  if (!rawRunId) {
    process.stderr.write('Usage: afh report <runId>\n');
    return 2;
  }
  const run = findRunByIdOrPrefix(ctx.db, rawRunId);
  const artifact = ctx.db
    .prepare(`SELECT * FROM artifacts WHERE run_id = ? AND kind = 'run_report' ORDER BY created_at DESC LIMIT 1`)
    .get(run.id) as unknown as ArtifactRecord | undefined;

  if (!artifact || !fs.existsSync(artifact.path)) {
    process.stderr.write(`No run report found for run ${run.id.slice(0, 8)}.\n`);
    return 1;
  }

  const content = fs.readFileSync(artifact.path, 'utf8');
  if (ctx.json) outJson({ path: artifact.path, content });
  else process.stdout.write(content);
  return 0;
}

export async function handleStatus(ctx: CliContext): Promise<number> {
  const metrics = new MetricsCollector(ctx.db).collect();
  outJson(metrics);
  return 0;
}

export async function handleUi(ctx: CliContext): Promise<number> {
  const portRaw = getStringFlag(ctx.args.flags, 'port');
  const port = portRaw !== undefined ? Number(portRaw) : ctx.config.uiPort;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write(`Invalid --port value "${portRaw}". Expected 0..65535.\n`);
    return 2;
  }
  const server = createUiServer(ctx.db, { homeDir: ctx.config.homeDir });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    process.stderr.write(`Failed to start UI server on 127.0.0.1:${port}: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
  process.stdout.write(`AFH Dashboard running at http://127.0.0.1:${port} (Press Ctrl+C to stop)\n`);

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
  return 0;
}

export async function handleMcp(ctx: CliContext): Promise<number> {
  const sub = ctx.args.positionals[1] ?? 'list';
  const scope = getBoolFlag(ctx.args.flags, 'local') ? 'project' : 'global';
  const reg = new McpRegistry(ctx.config.homeDir, ctx.cwd);

  if (sub === 'list') {
    const servers = reg.listServers();
    if (ctx.json) {
      outJson({ servers, templates: Object.keys(MCP_TEMPLATES) });
    } else {
      const entries = Object.entries(servers);
      process.stdout.write(`Configured MCP Servers (${entries.length}):\n`);
      for (const [name, cfg] of entries) {
        process.stdout.write(
          `  ${name}  [${cfg.disabled ? 'disabled' : 'enabled'}]  ${cfg.command} ${(cfg.args ?? []).join(' ')}\n`
        );
      }
      process.stdout.write(`Available Templates: ${Object.keys(MCP_TEMPLATES).join(', ')}\n`);
    }
    return 0;
  }

  if (sub === 'add') {
    const name = ctx.args.positionals[2];
    if (!name) {
      process.stderr.write('Usage: afh mcp add <templateOrName> [--command <cmd> --args "..."] [--local]\n');
      return 2;
    }
    const customCmd = getStringFlag(ctx.args.flags, 'command');
    let savedPath: string;
    if (customCmd) {
      const rawArgs = getStringFlag(ctx.args.flags, 'args');
      savedPath = reg.addServer(
        name,
        { command: customCmd, args: rawArgs ? rawArgs.split(/\s+/).filter(Boolean) : [] },
        scope
      );
    } else {
      savedPath = reg.addFromTemplate(name, scope);
    }
    if (ctx.json) outJson({ name, savedPath });
    else process.stdout.write(`Added MCP server "${name}" to ${savedPath}\n`);
    return 0;
  }

  if (sub === 'remove') {
    const name = ctx.args.positionals[2];
    if (!name) {
      process.stderr.write('Usage: afh mcp remove <name> [--local]\n');
      return 2;
    }
    const removed = reg.removeServer(name, scope);
    if (ctx.json) outJson({ name, removed });
    else process.stdout.write(removed ? `Removed MCP server "${name}".\n` : `MCP server "${name}" not found in ${scope} config.\n`);
    return removed ? 0 : 1;
  }

  if (sub === 'sync') {
    const target =
      getStringFlag(ctx.args.flags, 'target') ??
      path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
    const includeProject = getBoolFlag(ctx.args.flags, 'include-project');
    const res = reg.syncToRuntimeConfig(target, { includeProject });
    if (ctx.json) outJson(res);
    else process.stdout.write(`Synced ${res.synced.length} MCP server(s) (${res.synced.join(', ')}) to ${res.targetPath}\n`);
    return 0;
  }

  process.stderr.write(`Unknown mcp subcommand: ${sub}\n`);
  return 2;
}

export async function handleNext(ctx: CliContext): Promise<number> {
  const proj = resolveProject(ctx.db, ctx.cwd, getStringFlag(ctx.args.flags, 'project'));
  const engine = new TaskEngine(ctx.db);
  const next = engine.getNextReadyTask(proj.id);
  if (!next) {
    const blockedCount = engine.listTasks(proj.id, 'blocked').length;
    if (ctx.json) outJson(null);
    else process.stdout.write(blockedCount > 0 ? `No ready tasks in queue (${blockedCount} blocked by failed/cancelled dependencies).\n` : 'No ready tasks in queue.\n');
    return 0;
  }
  if (ctx.json) outJson(next);
  else process.stdout.write(`${next.id.slice(0, 8)}  [${next.status}]  (${next.type})  ${next.title}\n`);
  return 0;
}

export async function handleAuto(ctx: CliContext, adapterOverride?: AgentAdapter): Promise<number> {
  const proj = resolveProject(ctx.db, ctx.cwd, getStringFlag(ctx.args.flags, 'project'));
  if (getBoolFlag(ctx.args.flags, 'trust-repo-config')) {
    trustRepoConfig(ctx.config.homeDir, proj.root_path);
  }
  const adapterName = getStringFlag(ctx.args.flags, 'adapter') ?? ctx.config.defaultAdapter;
  const model = getStringFlag(ctx.args.flags, 'model') ?? ctx.config.defaultModel;
  const workspaceMode = getWorkspaceModeFlag(ctx);
  const autoLand = getBoolFlag(ctx.args.flags, 'land');
  const autoCommit = autoLand || getBoolFlag(ctx.args.flags, 'commit');
  const limitRaw = getStringFlag(ctx.args.flags, 'limit');
  const limit = limitRaw !== undefined ? Number(limitRaw) : 50;
  if (!Number.isInteger(limit) || limit < 1) {
    process.stderr.write(`Invalid --limit value "${limitRaw}". Expected a positive integer.\n`);
    return 2;
  }
  const parallelRaw = getStringFlag(ctx.args.flags, 'parallel');
  const parallel = parallelRaw !== undefined ? Number(parallelRaw) : 1;
  if (!Number.isInteger(parallel) || parallel < 1) {
    process.stderr.write(`Invalid --parallel value "${parallelRaw}". Expected a positive integer.\n`);
    return 2;
  }
  const effectiveMode = workspaceMode ?? ctx.config.defaultWorkspaceMode;
  if (parallel > 1 && effectiveMode === 'in-place') {
    process.stderr.write(
      'Parallel execution (--parallel > 1) requires worktree isolation and cannot be used with --in-place.\n'
    );
    return 2;
  }

  const adapter = adapterOverride ?? new AdapterRegistry().get(adapterName);
  const taskEngine = new TaskEngine(ctx.db);
  const orchestrator = new Orchestrator(ctx.db);
  const wsMgr = new WorkspaceManager(ctx.db, ctx.config.worktreeBaseDir);
  const repos = createRepositories(ctx.db);

  const ac = new AbortController();
  const onSignal = () => {
    ac.abort();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const results: Array<{ taskId: string; title: string; runId: string; status: string; landed?: boolean }> = [];
  let stopReason = 'queue_empty';
  let startedCount = 0;
  let stopped = false;
  const review = Boolean(ctx.args.flags['review']);
  const inFlight = new Map<string, Promise<void>>();
  let landChain: Promise<void> = Promise.resolve();

  const fillSlots = () => {
    while (!stopped && !ac.signal.aborted && inFlight.size < parallel && startedCount < limit) {
      const next = taskEngine.getNextReadyTask(proj.id);
      if (!next || inFlight.has(next.id)) {
        break;
      }
      startedCount++;
      const idx = startedCount;
      if (!ctx.json) {
        process.stdout.write(`\n=== [${idx}] Running ${next.id.slice(0, 8)}: ${next.title} ===\n`);
      }

      const taskPromise = (async () => {
        const res = await orchestrator.runTask({
          taskId: next.id,
          adapter,
          model,
          workspaceMode,
          homeDir: ctx.config.homeDir,
          review,
          signal: ac.signal,
          onOutput: ctx.json || parallel > 1 ? undefined : (chunk) => process.stdout.write(chunk),
        });

        await (landChain = landChain.then(async () => {
          let landed = false;
          let finalStatus = res.status;
          if (res.status === 'completed' && autoLand && res.workspaceId) {
            const commitMessage = autoCommit ? `feat(afh): ${next.title}` : undefined;
            try {
              const landRes = await wsMgr.landWorktree(res.workspaceId, proj.root_path, {
                commitMessage,
              });
              landed = landRes.applied;
              if (!ctx.json) {
                process.stdout.write(`Landed (${next.id.slice(0, 8)}): ${landRes.message}\n`);
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              // The task itself is verified and completed; only landing failed.
              // Keep the run/task completed so the user can fix the blocker and
              // run `afh land <runId>` without redoing the agent work.
              repos.events.append(
                'land.failed',
                { error: msg, runId: res.runId },
                { taskId: next.id, runId: res.runId }
              );
              stopped = true;
              if (!stopReason.startsWith('task_failed:') && !stopReason.startsWith('land_failed:')) {
                stopReason = `land_failed:${next.id.slice(0, 8)}`;
              }
              process.stderr.write(
                `Land failed (${next.id.slice(0, 8)}): ${msg}\n` +
                  `  Run ${res.runId.slice(0, 8)} stays completed. Fix the blocker, then: afh land ${res.runId} --commit\n`
              );
              for (const lr of results.filter((r) => r.landed)) {
                process.stderr.write(`  Undo: afh undo ${lr.runId.slice(0, 8)}\n`);
              }
            }
          }

          results.push({
            taskId: next.id,
            title: next.title,
            runId: res.runId,
            status: finalStatus,
            ...(autoLand ? { landed } : {}),
          });

          if (finalStatus !== 'completed' && !stopped) {
            stopped = true;
            stopReason = `task_failed:${next.id.slice(0, 8)}`;
          }
        }));
      })()
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          results.push({
            taskId: next.id,
            title: next.title,
            runId: '',
            status: 'failed',
          });
          if (!stopped) {
            stopped = true;
            stopReason = `task_failed:${next.id.slice(0, 8)}`;
          }
          process.stderr.write(`Task crashed (${next.id.slice(0, 8)}): ${msg}\n`);
        })
        .finally(() => {
        inFlight.delete(next.id);
        if (!stopped && startedCount < limit) {
          fillSlots();
        }
      });

      inFlight.set(next.id, taskPromise);
    }
  };

  try {
    fillSlots();
    while (inFlight.size > 0) {
      await Promise.race(inFlight.values());
    }
    if (!stopped && startedCount >= limit && taskEngine.getNextReadyTask(proj.id)) {
      stopReason = 'limit_reached';
    } else if (stopReason === 'queue_empty' && taskEngine.listTasks(proj.id, 'blocked').length > 0) {
      stopReason = 'blocked';
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }

  const projChecks =
    ctx.config.verificationChecks.length > 0
      ? ctx.config.verificationChecks
      : (JSON.parse(proj.profile_json ?? '{}').suggestedChecks ?? []);
  let postLandFailed = false;
  if (autoLand && results.some((r) => r.landed) && Array.isArray(projChecks) && projChecks.length > 0) {
    if (!ctx.json) {
      process.stdout.write(`\nRunning post-land verification on ${proj.root_path}...\n`);
    }
    const verifyCode = await handleVerify(ctx, { silent: ctx.json });
    if (verifyCode !== 0) {
      postLandFailed = true;
      const landedRuns = results.filter((r) => r.landed);
      process.stderr.write(`POST-LAND VERIFICATION FAILED (exit code ${verifyCode}).\n`);
      for (const lr of landedRuns) {
        process.stderr.write(`  Undo: afh undo ${lr.runId.slice(0, 8)}\n`);
      }
    }
  }

  if (ctx.json) {
    outJson({
      processed: results.length,
      stopReason,
      results,
      ...(postLandFailed ? { postLandVerificationFailed: true } : {}),
    });
  } else {
    process.stdout.write(`\nAuto queue finished (${results.length} task(s), reason: ${stopReason}).\n`);
  }

  return stopReason === 'blocked' ||
    stopReason.startsWith('task_failed:') ||
    stopReason.startsWith('land_failed:') ||
    postLandFailed
    ? 1
    : 0;
}
