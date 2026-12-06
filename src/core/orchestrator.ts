import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Parses JSONC (comments + trailing commas) without corrupting glob strings. */
function parseJsonc(raw: string): Record<string, unknown> {
  let withoutComments = '';
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        withoutComments += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      withoutComments += ch;
      if (ch === '\\') {
        withoutComments += next ?? '';
        i++;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      withoutComments += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    withoutComments += ch;
  }

  let cleaned = '';
  inString = false;
  for (let i = 0; i < withoutComments.length; i++) {
    const ch = withoutComments[i];
    if (inString) {
      cleaned += ch;
      if (ch === '\\') {
        cleaned += withoutComments[i + 1] ?? '';
        i++;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let lookahead = i + 1;
      while (lookahead < withoutComments.length && /\s/.test(withoutComments[lookahead] ?? '')) {
        lookahead++;
      }
      const following = withoutComments[lookahead];
      if (following === '}' || following === ']') continue;
    }
    cleaned += ch;
  }

  return JSON.parse(cleaned) as Record<string, unknown>;
}

const TSCONFIG_STRICT_FLAGS = [
  'strict',
  'noImplicitAny',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'noImplicitThis',
  'alwaysStrict',
  'strictBuiltinIteratorReturn',
  'noUncheckedIndexedAccess',
  'exactOptionalPropertyTypes',
  'noImplicitOverride',
  'useUnknownInCatchVariables',
  'noPropertyAccessFromIndexSignature',
];

/**
 * Returns true when a tsconfig.json change weakens type safety or narrows the
 * files that typechecking covers. Build tools (Next.js, etc.) freely reformat
 * tsconfig.json and add benign options such as `allowJs`, which must not be
 * reported as verification tampering.
 */
export function isTsconfigTampered(baseRaw: string | undefined, currentRaw: string): boolean {
  const current = (() => {
    try {
      return parseJsonc(currentRaw);
    } catch {
      return undefined;
    }
  })();
  if (!current) return true;
  if (baseRaw === undefined) return true;
  let base: Record<string, unknown>;
  try {
    base = parseJsonc(baseRaw);
  } catch {
    return true;
  }
  const baseCo = (base.compilerOptions ?? {}) as Record<string, unknown>;
  const curCo = (current.compilerOptions ?? {}) as Record<string, unknown>;
  for (const flag of TSCONFIG_STRICT_FLAGS) {
    if (baseCo[flag] === true && curCo[flag] !== true) return true;
  }
  const normalise = (value: unknown): string => (Array.isArray(value) ? JSON.stringify(value) : '');
  if (normalise(base.include) !== normalise(current.include)) return true;
  if (normalise(base.exclude) !== normalise(current.exclude)) return true;
  return false;
}

const NON_CODE_TASK_TYPES = new Set(['documentation', 'research', 'analysis', 'code-review']);

export function tokenizeCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let inToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        current += input[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      inToken = true;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
    } else if (ch === '\\' && i + 1 < input.length) {
      current += input[++i];
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
    } else {
      current += ch;
      inToken = true;
    }
  }

  if (quote !== null) {
    throw new Error(`Unterminated quote in command: ${input}`);
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens;
}

function getPidStartTime(pid: number): string | undefined {
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = stat.lastIndexOf(')');
      if (rparen === -1) return undefined;
      const fields = stat.slice(rparen + 2).trim().split(/\s+/);
      return fields[19]; // Field 22 (starttime) minus 3 (pid, comm, state-index)
    } catch {
      return undefined;
    }
  }
  if (process.platform === 'darwin' || process.platform === 'freebsd' || process.platform === 'openbsd' || process.platform === 'netbsd') {
    try {
      const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
        encoding: 'utf8',
        timeout: 2000,
      })
        .trim()
        .replace(/\s+/g, ' ');
      return out || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function parsePidFile(pidFile: string): { pid: number; startTime?: string } | undefined {
  if (!fs.existsSync(pidFile)) return undefined;
  const raw = fs.readFileSync(pidFile, 'utf8').trim();
  const colonIdx = raw.indexOf(':');
  const pidStr = colonIdx === -1 ? raw : raw.slice(0, colonIdx);
  const startTime = colonIdx === -1 ? undefined : raw.slice(colonIdx + 1).trim();
  const pid = Number(pidStr);
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  return { pid, ...(startTime ? { startTime } : {}) };
}

function isPidFileAlive(pidFile: string): boolean {
  const parsed = parsePidFile(pidFile);
  if (!parsed) return false;
  try {
    process.kill(parsed.pid, 0);
  } catch {
    return false;
  }
  if (parsed.startTime) {
    const actualStart = getPidStartTime(parsed.pid);
    if (actualStart && actualStart !== parsed.startTime) {
      return false; // Recycled PID
    }
  }
  return true;
}

function killPidFile(pidFile: string): boolean {
  const parsed = parsePidFile(pidFile);
  let killed = false;
  if (parsed) {
    const actualStart = parsed.startTime ? getPidStartTime(parsed.pid) : undefined;
    const recycled = Boolean(parsed.startTime && actualStart && actualStart !== parsed.startTime);
    if (!recycled) {
      const killPid = (sig: NodeJS.Signals) => {
        if (process.platform !== 'win32') {
          try {
            process.kill(-parsed.pid, sig);
            return true;
          } catch {
            // Fall back to direct PID
          }
        }
        try {
          process.kill(parsed.pid, sig);
          return true;
        } catch {
          return false;
        }
      };
      killed = killPid('SIGTERM');
      if (killed) {
        setTimeout(() => killPid('SIGKILL'), 2000).unref();
      }
    }
  }
  fs.rmSync(pidFile, { force: true });
  return killed;
}
import type { AgentAdapter } from '../adapters/types.js';
import { createRepositories } from '../db/repositories.js';
import type { ArtifactRecord, CheckpointRecord, ProjectRecord, TaskRecord } from '../db/types.js';
import { loadConfig, type WorkspaceMode, type WorkspaceSetupConfig } from './config.js';
import { retrieveContext } from './context-engine.js';
import { MemoryStore } from './memory-store.js';
import { buildExecutionPrompt } from './prompt-builder.js';
import type { ProjectProfile } from './project-registry.js';
import { redactSecrets } from './redact.js';
import { RunReporter } from './reporter.js';
import { TaskEngine } from './task-engine.js';
import { WorkspaceManager } from './workspace-manager.js';
import { Verifier, type CheckEvidence, type VerificationCheck, type VerificationProfile } from '../verification/verifier.js';
import { loadSkillsFromDisk } from '../workflows/loader.js';
import { registerDefaultWorkflows, WorkflowRegistry } from '../workflows/registry.js';
import { McpRegistry } from '../mcp/registry.js';

export interface OrchestrateOptions {
  taskId: string;
  adapter: AgentAdapter;
  model?: string;
  workflowName?: string;
  workspaceMode?: WorkspaceMode;
  verificationProfile?: VerificationProfile;
  maxContextBytes?: number;
  timeoutMs?: number;
  homeDir?: string;
  worktreeBaseDir?: string;
  onOutput?: (chunk: string) => void;
  signal?: AbortSignal;
  review?: boolean;
  heartbeatIntervalMs?: number;
}

export interface PlanResult {
  taskId: string;
  projectId: string;
  contextFiles: string[];
  suggestedChecks: VerificationCheck[];
  summary: string;
}

export interface OrchestrateResult {
  taskId: string;
  runId: string;
  attempts: number;
  status: 'completed' | 'failed' | 'cancelled';
  summary: string;
  workspaceId?: string;
  reportPath?: string;
  changedFiles?: string[];
}

export class Orchestrator {
  private readonly repos;
  private readonly taskEngine;
  private readonly verifier;
  private readonly memoryStore;
  private readonly reporter;

  constructor(private readonly db: DatabaseSync) {
    this.repos = createRepositories(db);
    this.taskEngine = new TaskEngine(db);
    this.verifier = new Verifier(db);
    this.memoryStore = new MemoryStore(db);
    this.reporter = new RunReporter(db);
  }

  /** Inspects project & context, prepares verification checks, and transitions task to 'planned'. */
  planTask(taskId: string): PlanResult {
    const task = this.taskEngine.getTask(taskId);
    if (!task) throw new Error(`Task "${taskId}" not found.`);
    const project = this.repos.projects.findById(task.project_id);
    if (!project) throw new Error(`Project "${task.project_id}" not found.`);

    const bundle = retrieveContext(project.root_path, {
      query: `${task.title} ${task.description}`,
      maxBytes: 16_384,
    });
    const cfg = loadConfig(process.env, project.root_path);
    const profile = this.resolveVerificationProfile(project, cfg.verificationChecks, true);
    const suggestedChecks = profile?.checks ?? [];
    const contextFiles = bundle.items.map((i) => i.relativePath);

    if (task.status === 'pending') {
      this.taskEngine.transitionStatus(task.id, 'planned', 'Planned by Orchestrator');
    }

    this.repos.events.append(
      'task.planned',
      { contextFiles, checks: suggestedChecks.map((c) => c.name) },
      { taskId: task.id }
    );

    return {
      taskId: task.id,
      projectId: project.id,
      contextFiles,
      suggestedChecks,
      summary: `Planned with ${contextFiles.length} context file(s) and ${suggestedChecks.length} check(s).`,
    };
  }

  async runTask(options: OrchestrateOptions): Promise<OrchestrateResult> {
    const task = this.taskEngine.getTask(options.taskId);
    if (!task) {
      throw new Error(`Task "${options.taskId}" not found.`);
    }
    const project = this.repos.projects.findById(task.project_id);
    if (!project) {
      throw new Error(`Project "${task.project_id}" not found.`);
    }
    // B1: Validate config before claiming task so ConfigError never wedges task in 'running'
    loadConfig(
      options.homeDir ? { ...process.env, AFH_HOME: options.homeDir } : process.env,
      project.root_path
    );
    if (!this.taskEngine.claimForRun(options.taskId)) {
      throw new Error(
        `Task "${options.taskId}" is already running or cannot be claimed (status: ${task.status}).`
      );
    }
    const claimedTask = this.taskEngine.getTask(options.taskId) ?? { ...task, status: 'running' as const };

    return this.executeLoop(claimedTask, project, options, 1, '');
  }

  /** Resumes a failed or paused run from its last checkpoint and existing workspace. */
  async resumeRun(
    runId: string,
    adapter: AgentAdapter,
    overrides?: Partial<Omit<OrchestrateOptions, 'taskId' | 'adapter'>>
  ): Promise<OrchestrateResult> {
    const prevRun = this.repos.runs.findById(runId);
    if (!prevRun) throw new Error(`Run "${runId}" not found.`);

    const task = this.taskEngine.getTask(prevRun.task_id);
    if (!task) throw new Error(`Task "${prevRun.task_id}" not found.`);
    if (task.status === 'completed' || task.status === 'cancelled') {
      throw new Error(`Task "${task.id}" is already ${task.status} and cannot be resumed.`);
    }

    const project = this.repos.projects.findById(task.project_id);
    if (!project) throw new Error(`Project "${task.project_id}" not found.`);
    const cfgForResume = loadConfig(
      overrides?.homeDir ? { ...process.env, AFH_HOME: overrides.homeDir } : process.env,
      project.root_path
    );
    if (!this.taskEngine.claimForRun(task.id)) {
      throw new Error(
        `Task "${task.id}" is already running or cannot be claimed for resume (status: ${task.status}).`
      );
    }
    const claimedTask = this.taskEngine.getTask(task.id) ?? { ...task, status: 'running' as const };

    const resumeHomeDir = overrides?.homeDir ?? cfgForResume.homeDir;
    const resumeWtBase = overrides?.worktreeBaseDir ?? cfgForResume.worktreeBaseDir ?? path.join(resumeHomeDir, 'worktrees');
    const wsMgr = new WorkspaceManager(this.db, resumeWtBase);
    const existingWs = wsMgr.getByRunId(runId);

    const lastCheckpoint = this.db
      .prepare('SELECT * FROM checkpoints WHERE run_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(runId) as unknown as CheckpointRecord | undefined;

    const prevSessions = this.repos.sessions.listByRun(runId);
    const lastExternalSessionId = prevSessions.at(-1)?.external_session_id ?? undefined;
    const prevFeedback = prevRun.error_message || (lastCheckpoint ? `Resumed after checkpoint: ${lastCheckpoint.step_name}` : '');

    return this.executeLoop(
      claimedTask,
      project,
      {
        taskId: task.id,
        adapter,
        ...overrides,
      },
      1,
      prevFeedback,
      existingWs?.status === 'active' ? existingWs.id : undefined,
      lastExternalSessionId
    );
  }

  /** Cancels a running task/run cleanly, including cross-process PID termination. */
  async stopRun(runId: string, adapter?: AgentAdapter, homeDir?: string): Promise<void> {
    const run = this.repos.runs.findById(runId);
    if (!run) throw new Error(`Run "${runId}" not found.`);
    if (run.status === 'completed' || run.status === 'cancelled' || run.status === 'failed') {
      return;
    }

    const resolvedHome = homeDir ?? loadConfig(process.env).homeDir;
    const pidFile = path.join(resolvedHome, 'pids', `${runId}.pid`);
    killPidFile(pidFile);

    const sessions = this.repos.sessions.listByRun(runId);
    for (const s of sessions) {
      if (s.status === 'active') {
        if (adapter) {
          await adapter.cancelSession(s.id);
        }
        this.repos.sessions.update(s.id, 'cancelled');
      }
    }
    this.repos.runs.updateStatus(runId, 'cancelled', 'Stopped by user');

    const task = this.taskEngine.getTask(run.task_id);
    if (task && task.status !== 'completed' && task.status !== 'cancelled') {
      this.taskEngine.transitionStatus(task.id, 'cancelled', 'Run stopped by user');
    }
  }

  private async executeLoop(
    task: TaskRecord,
    project: ProjectRecord,
    options: OrchestrateOptions,
    startAttempt: number,
    initialFeedback: string,
    existingWorkspaceId?: string,
    initialExternalSessionId?: string
  ): Promise<OrchestrateResult> {
    const cfg = loadConfig(
      options.homeDir ? { ...process.env, AFH_HOME: options.homeDir } : process.env,
      project.root_path
    );
    const homeDir = options.homeDir ?? cfg.homeDir;
    const verificationProfile =
      options.verificationProfile ?? this.resolveVerificationProfile(project, cfg.verificationChecks, true);

    // Default to 'in-place' for mock adapter unless explicitly requested, so unit tests never mutate live repo
    const effectiveWorkspaceMode: WorkspaceMode =
      options.workspaceMode ??
      (options.adapter.name === 'mock' ? 'in-place' : cfg.defaultWorkspaceMode);

    if (task.status !== 'running') {
      this.taskEngine.transitionStatus(task.id, 'running', 'Orchestrator started');
    }

    const wfReg = new WorkflowRegistry();
    registerDefaultWorkflows(wfReg);
    loadSkillsFromDisk(wfReg, homeDir, project.root_path);
    const resolvedWorkflowName =
      options.workflowName ??
      (task.type === 'code-review' ? 'review' : task.type);
    const workflow =
      wfReg.getWorkflow(resolvedWorkflowName) ??
      wfReg.listWorkflows().find((w) => w.taskType === task.type);

    const worktreeBaseDir = options.worktreeBaseDir ?? cfg.worktreeBaseDir ?? path.join(homeDir, 'worktrees');
    const wsMgr = new WorkspaceManager(this.db, worktreeBaseDir);
    let workspaceId = existingWorkspaceId;
    let workingDir = project.root_path;

    const maxAttempts = Math.max(1, task.retry_budget + 1);
    let lastFeedback = initialFeedback;
    let repairMode = false;
    let lastRunId = '';
    let lastOutput = '';
    let lastChecks: CheckEvidence[] = [];
    let externalSessionId = initialExternalSessionId;
    let currentAttempt = startAttempt;

    try {
      if (cfg.untrustedRepoConfig) {
        throw new Error(
          `Repo .afh/config.json has untrusted executable settings. Inspect it and run "afh trust" or pass --trust-repo-config.`
        );
      }
      if (options.review && effectiveWorkspaceMode === 'in-place' && options.adapter.name !== 'mock') {
        throw new Error('--review requires worktree isolation and cannot be used with --in-place.');
      }
      if (
        !NON_CODE_TASK_TYPES.has(task.type) &&
        (!verificationProfile || verificationProfile.checks.length === 0)
      ) {
        throw new Error('No verification checks resolvable — add verificationChecks to .afh/config.json');
      }

      for (let attempt = startAttempt; attempt <= maxAttempts; attempt++) {
        currentAttempt = attempt;
        const run = this.repos.runs.create(task.id, options.adapter.name);
        lastRunId = run.id;
        this.repos.runs.updateStatus(run.id, 'running');
        this.repos.runs.touchHeartbeat(run.id);
        const heartbeatTimer = setInterval(() => {
          try {
            this.repos.runs.touchHeartbeat(run.id);
          } catch {
            // Ignore if DB closed
          }
        }, options.heartbeatIntervalMs ?? 15_000);
        heartbeatTimer.unref?.();
        try {

      // Set up isolated git worktree on first attempt if in worktree mode inside a git repo
      if (workspaceId) {
        const existing = wsMgr.getById(workspaceId);
        if (existing && fs.existsSync(existing.path)) {
          workingDir = existing.path;
          wsMgr.attachRun(workspaceId, run.id);
        } else if (
          effectiveWorkspaceMode === 'worktree' &&
          fs.existsSync(path.join(project.root_path, '.git'))
        ) {
          const branchName = `afh/${task.id.slice(0, 8)}-${run.id.slice(0, 6)}`;
          const ws = await wsMgr.createWorktree(project.id, project.root_path, branchName, run.id);
          workspaceId = ws.id;
          workingDir = ws.path;
          await this.bootstrapWorktree(project.root_path, ws.path, cfg.workspaceSetup, options.onOutput, cfg.extraEnvKeys);
        } else {
          throw new Error(`Workspace "${workspaceId}" is missing on disk and cannot be recreated.`);
        }
      } else if (
        effectiveWorkspaceMode === 'worktree' &&
        fs.existsSync(path.join(project.root_path, '.git'))
      ) {
        const branchName = `afh/${task.id.slice(0, 8)}-${run.id.slice(0, 6)}`;
        const ws = await wsMgr.createWorktree(project.id, project.root_path, branchName, run.id);
        workspaceId = ws.id;
        workingDir = ws.path;
        await this.bootstrapWorktree(project.root_path, ws.path, cfg.workspaceSetup, options.onOutput, cfg.extraEnvKeys);
      }

      const context = retrieveContext(workingDir, {
        query: `${task.title} ${task.description}`,
        maxBytes: repairMode ? 4_096 : (options.maxContextBytes ?? 24_576),
      });

      this.saveCheckpoint(run.id, `attempt_${attempt}_context_assembled`, {
        workingDir,
        workspaceId: workspaceId ?? null,
        contextBytes: context.totalBytes,
      });

      const memories = this.memoryStore.search('', project.id);
      const selectedSkills = this.selectSkillsForWorkflow(
        wfReg,
        workflow?.requiredSkills ?? [],
        `${task.title} ${task.description} ${task.scope ?? ''}`
      );
      const mcpServers = new McpRegistry(homeDir, project.root_path)
        .listEnabledServers()
        .map((m) => ({ name: m.name, description: m.config.description }));
      const repoInstructions = this.loadRepoInstructions(workingDir);
      const prompt = buildExecutionPrompt({
        project,
        task,
        context,
        memories,
        workflow,
        skills: selectedSkills,
        mcpServers,
        repoInstructions,
        previousFeedback: lastFeedback || undefined,
        workingDirectory: workingDir,
        verificationChecks: verificationProfile?.checks,
        requireChanges: !NON_CODE_TASK_TYPES.has(task.type),
      });

      const session = await options.adapter.startSession(workingDir);
      const sessionRow = this.repos.sessions.create(run.id, options.adapter.name, externalSessionId);

      const pidDir = path.join(homeDir, 'pids');
      const pidFile = path.join(pidDir, `${run.id}.pid`);
      let execResult;
      let outputBuffer = '';
      let outputTimer: NodeJS.Timeout | undefined;
      const flushOutput = (final = false) => {
        if (!outputBuffer) return;
        let toFlush = outputBuffer;
        if (!final) {
          const nlIdx = outputBuffer.lastIndexOf('\n');
          if (nlIdx !== -1) {
            toFlush = outputBuffer.slice(0, nlIdx + 1);
            outputBuffer = outputBuffer.slice(nlIdx + 1);
          } else if (outputBuffer.length > 256) {
            toFlush = outputBuffer.slice(0, outputBuffer.length - 256);
            outputBuffer = outputBuffer.slice(outputBuffer.length - 256);
          } else {
            return;
          }
        } else {
          outputBuffer = '';
        }
        const chunk = redactSecrets(toFlush);
        if (!chunk) return;
        try {
          this.repos.events.append('run.output', { chunk }, { taskId: task.id, runId: run.id });
          this.db
            .prepare(
              `DELETE FROM events
               WHERE run_id = ? AND event_type = 'run.output'
                 AND id NOT IN (
                   SELECT id FROM events
                   WHERE run_id = ? AND event_type = 'run.output'
                   ORDER BY id DESC LIMIT 500
                 )`
            )
            .run(run.id, run.id);
        } catch {
          // Ignore if DB closed
        }
      };
      const wrappedOnOutput = (chunk: string) => {
        options.onOutput?.(redactSecrets(chunk));
        outputBuffer += chunk;
        if (outputBuffer.length >= 4096) {
          if (outputTimer) {
            clearTimeout(outputTimer);
            outputTimer = undefined;
          }
          flushOutput(false);
        } else if (!outputTimer) {
          outputTimer = setTimeout(() => {
            outputTimer = undefined;
            flushOutput(false);
          }, 250);
          outputTimer.unref?.();
        }
      };
      try {
        execResult = await options.adapter.executeTask({
          sessionId: session.id,
          prompt,
          workingDirectory: workingDir,
          model: options.model ?? cfg.modelRouting?.[task.type] ?? cfg.defaultModel,
          externalSessionId,
          isolatedWorkspace: Boolean(workspaceId),
          allowSkipPermissions: cfg.agentPermissions === 'skip',
          sandbox: cfg.sandbox,
          timeoutMs: options.timeoutMs ?? cfg.defaultTimeoutMs,
          signal: options.signal,
          onOutput: wrappedOnOutput,
          env: this.buildSanitizedEnv(options.adapter.name, cfg.extraEnvKeys),
          onSpawn: (pid) => {
            fs.mkdirSync(pidDir, { recursive: true });
            const st = getPidStartTime(pid);
            fs.writeFileSync(pidFile, st ? `${pid}:${st}` : String(pid), 'utf8');
          },
        });
      } finally {
        if (outputTimer) clearTimeout(outputTimer);
        flushOutput(true);
        fs.rmSync(pidFile, { force: true });
      }

      if (execResult.externalSessionId) {
        externalSessionId = execResult.externalSessionId;
      }
      if (execResult.usage) {
        this.repos.runs.updateUsage(run.id, execResult.usage);
      }
      lastOutput = execResult.output || execResult.errorOutput;

      this.repos.sessions.update(
        sessionRow.id,
        execResult.cancelled ? 'cancelled' : execResult.success ? 'completed' : 'failed',
        externalSessionId
      );

      this.saveCheckpoint(run.id, `attempt_${attempt}_agent_executed`, {
        success: execResult.success,
        exitCode: execResult.exitCode,
        cancelled: execResult.cancelled,
        externalSessionId: externalSessionId ?? null,
      });

      if (execResult.cancelled || this.repos.runs.findById(run.id)?.status === 'cancelled') {
        this.repos.runs.updateStatus(run.id, 'cancelled', 'Execution cancelled');
        const currentTask = this.taskEngine.getTask(task.id);
        if (currentTask && currentTask.status !== 'cancelled' && currentTask.status !== 'completed') {
          this.taskEngine.transitionStatus(task.id, 'cancelled', 'Execution cancelled');
        }
        const report = this.safeWriteReport(homeDir, project, task, run.id, options.adapter.name, attempt, 'cancelled', 'Execution cancelled.', workspaceId, wsMgr, lastChecks, lastOutput);
        return {
          taskId: task.id,
          runId: run.id,
          attempts: attempt,
          status: 'cancelled',
          summary: 'Execution cancelled.',
          workspaceId,
          ...(report ? { reportPath: report.path } : {}),
        };
      }

      if (!execResult.success) {
        lastFeedback = redactSecrets(execResult.errorOutput || execResult.output || 'Agent execution failed.');
        this.repos.runs.updateStatus(run.id, 'failed', lastFeedback);
        if (execResult.quotaExceeded) {
          break;
        }
        continue;
      }

      if (verificationProfile && verificationProfile.checks.length > 0) {
        this.taskEngine.transitionStatus(task.id, 'verifying', `Attempt ${attempt}`);
        const verResult = await this.verifier.runProfile(
          task.id,
          run.id,
          workingDir,
          {
            ...verificationProfile,
            failFast: verificationProfile.failFast ?? cfg.verificationFailFast,
          },
          {
            env: this.buildSanitizedEnv(undefined, cfg.extraEnvKeys),
            signal: options.signal,
          }
        );
        lastChecks = verResult.checks;

        this.saveCheckpoint(run.id, `attempt_${attempt}_verified`, {
          passed: verResult.passed,
          verificationId: verResult.record.id,
        });

        if (!verResult.passed) {
          const touched = workspaceId ? await this.collectChangedList(wsMgr, workspaceId) : [];
          const touchedNote = touched.length > 0 ? `\nChanged files:\n${touched.slice(0, 20).map((f) => `- ${f}`).join('\n')}` : '';
          const tailLines = verResult.feedback.split('\n').slice(-100).join('\n');
          const cappedFeedback = tailLines.length > 6000 ? tailLines.slice(-6000) : tailLines;
          lastFeedback = `${cappedFeedback}${touchedNote}`;
          repairMode = true;
          this.repos.runs.updateStatus(run.id, 'failed', lastFeedback);
          if (attempt < maxAttempts) {
            this.taskEngine.transitionStatus(task.id, 'running', 'Retrying after verification failure');
          }
          continue;
        }
      }

      if (options.review && workspaceId) {
        const diff = await wsMgr.getDiff(workspaceId).catch(() => '');
        if (diff.trim().length > 0) {
          const preReviewStatus = (
            await execFileAsync(
              'git',
              ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
              { cwd: workingDir, maxBuffer: 20 * 1024 * 1024 }
            )
          ).stdout;
          const preReviewDiffHash = crypto.createHash('sha256').update(diff).digest('hex');

          const reviewPrompt = [
            `# Fresh-Context Code & Integration Review`,
            `Task: ${task.title}`,
            task.acceptance_criteria ? `Acceptance Criteria:\n${task.acceptance_criteria}` : '',
            `Check the diff below for: (1) missing acceptance criteria, (2) frontend/backend route or proxy mismatches, (3) E2E tests mocking first-party routes that should be real.`,
            `If everything looks good, reply with REVIEW_APPROVED. If there are blocking issues, reply starting with REVIEW_REJECTED: followed by concise fixes needed.`,
            `## Diff (truncated to 16KB)\n\`\`\`diff\n${diff.slice(0, 16_384)}\n\`\`\``,
          ].filter(Boolean).join('\n\n');
          const revSession = await options.adapter.startSession(workingDir);
          let revResult;
          try {
            revResult = await options.adapter.executeTask({
              sessionId: revSession.id,
              prompt: reviewPrompt,
              workingDirectory: workingDir,
              model: options.model ?? cfg.modelRouting?.[task.type] ?? cfg.defaultModel,
              isolatedWorkspace: false,
              readOnly: true,
              jsonSchema: {
                type: 'object',
                properties: {
                  approved: { type: 'boolean' },
                  issues: { type: 'array', items: { type: 'string' } },
                },
                required: ['approved', 'issues'],
              },
              timeoutMs: Math.min(options.timeoutMs ?? 300_000, 300_000),
              signal: options.signal,
              env: this.buildSanitizedEnv(options.adapter.name, cfg.extraEnvKeys),
              onSpawn: (pid) => {
                fs.mkdirSync(pidDir, { recursive: true });
                const st = getPidStartTime(pid);
                fs.writeFileSync(pidFile, st ? `${pid}:${st}` : String(pid), 'utf8');
              },
            });
          } finally {
            fs.rmSync(pidFile, { force: true });
          }

          const postReviewStatus = (
            await execFileAsync(
              'git',
              ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
              { cwd: workingDir, maxBuffer: 20 * 1024 * 1024 }
            )
          ).stdout;
          const postReviewDiff = await wsMgr.getDiff(workspaceId).catch(() => '');
          const postReviewDiffHash = crypto.createHash('sha256').update(postReviewDiff).digest('hex');
          if (postReviewStatus !== preReviewStatus || postReviewDiffHash !== preReviewDiffHash) {
            this.repos.events.append(
              'review.worktree_modified',
              { preReviewDiffHash, postReviewDiffHash },
              { taskId: task.id, runId: run.id }
            );
            throw new Error('Read-only review modified the worktree — failing closed.');
          }
          const rejectedIdx = revResult.output.indexOf('REVIEW_REJECTED:');
          let approved: boolean;
          let structuredIssues: string[] = [];
          if (revResult.structuredOutput && typeof revResult.structuredOutput === 'object') {
            const so = revResult.structuredOutput as { approved?: unknown; issues?: unknown };
            approved = revResult.success && so.approved === true;
            if (Array.isArray(so.issues)) {
              structuredIssues = so.issues.map((x) => String(x));
            }
          } else {
            approved = revResult.success && revResult.output.includes('REVIEW_APPROVED') && rejectedIdx === -1;
          }
          if (!approved) {
            lastFeedback =
              structuredIssues.length > 0
                ? `REVIEW_REJECTED: ${structuredIssues.join('; ')}`
                : rejectedIdx !== -1
                  ? revResult.output.slice(rejectedIdx).trim()
                  : `Review gate failed closed (missing REVIEW_APPROVED): ${revResult.errorOutput || revResult.output || 'no output'}`.slice(0, 1000);
            repairMode = true;
            this.repos.runs.updateStatus(run.id, 'failed', lastFeedback);
            if (attempt < maxAttempts) {
              this.taskEngine.transitionStatus(task.id, 'running', 'Retrying after review gate');
            }
            continue;
          }
        }
      }

      const changedFiles = workspaceId ? await this.collectChangedList(wsMgr, workspaceId) : [];
      if (
        options.adapter.name !== 'mock' &&
        workspaceId &&
        changedFiles.length === 0 &&
        !NON_CODE_TASK_TYPES.has(task.type)
      ) {
        lastFeedback = 'No files were modified in the worktree (empty diff).';
        this.repos.runs.updateStatus(run.id, 'failed', lastFeedback);
        if (attempt < maxAttempts) {
          this.taskEngine.transitionStatus(task.id, 'running', 'Retrying after empty diff');
          continue;
        }
        break;
      }

      const tamperFiles = workspaceId
        ? await this.detectTamperedFiles(wsMgr, workspaceId, changedFiles)
        : [];
      if (tamperFiles.length > 0) {
        this.repos.events.append(
          'verification.config_modified',
          { files: tamperFiles },
          { taskId: task.id, runId: run.id }
        );
        if (!options.review) {
          lastFeedback = `Verification config modified (${tamperFiles.join(', ')}) — verification config modified — re-run with --review or revert these changes.`;
          this.repos.runs.updateStatus(run.id, 'failed', lastFeedback);
          if (attempt < maxAttempts) {
            this.taskEngine.transitionStatus(task.id, 'running', 'Retrying after verification config tamper');
            continue;
          }
          break;
        } else {
          this.db.prepare(`UPDATE runs SET requires_force_land = 1 WHERE id = ?`).run(run.id);
        }
      }

      this.repos.runs.updateStatus(run.id, 'completed');
      this.taskEngine.transitionStatus(task.id, 'completed', `Succeeded on attempt ${attempt}`);

      if (attempt > 1 && lastFeedback) {
        const lessonSummary = `Task "${task.title}" failed earlier and was fixed: ${lastFeedback.slice(0, 300)}`;
        this.memoryStore.add('lesson', lessonSummary, `run:${run.id}`, project.id);
      }

      const summary = `Completed in ${attempt} attempt(s).`;
      const report = this.safeWriteReport(homeDir, project, task, run.id, options.adapter.name, attempt, 'completed', summary, workspaceId, wsMgr, lastChecks, lastOutput, changedFiles);

      return {
        taskId: task.id,
        runId: run.id,
        attempts: attempt,
        status: 'completed',
        summary,
        ...(workspaceId ? { workspaceId } : {}),
        ...(report ? { reportPath: report.path } : {}),
        changedFiles,
      };
      } finally {
        clearInterval(heartbeatTimer);
      }
    }

    const failSummary = lastFeedback || 'Retry budget exhausted.';
    if (this.taskEngine.getTask(task.id)?.status !== 'failed') {
      this.taskEngine.transitionStatus(task.id, 'failed', failSummary);
    }
    const changedFiles = workspaceId ? await this.collectChangedList(wsMgr, workspaceId) : [];
    if (workspaceId && changedFiles.length === 0) {
      await wsMgr.cleanupWorktree(workspaceId, project.root_path).catch(() => {});
      workspaceId = undefined;
    }
    const report = this.safeWriteReport(homeDir, project, task, lastRunId, options.adapter.name, maxAttempts, 'failed', failSummary, workspaceId, wsMgr, lastChecks, lastOutput, changedFiles);

    return {
      taskId: task.id,
      runId: lastRunId,
      attempts: maxAttempts,
      status: 'failed',
      summary: failSummary,
      ...(workspaceId ? { workspaceId } : {}),
      ...(report ? { reportPath: report.path } : {}),
      changedFiles,
    };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      if (!lastRunId) {
        const fallbackRun = this.repos.runs.create(task.id, options.adapter.name);
        lastRunId = fallbackRun.id;
      }
      const existingRun = this.repos.runs.findById(lastRunId);
      if (!existingRun || (existingRun.status !== 'completed' && existingRun.status !== 'cancelled')) {
        this.repos.runs.updateStatus(lastRunId, 'failed', msg);
      }
      const currentTask = this.taskEngine.getTask(task.id);
      if (currentTask && currentTask.status !== 'failed' && currentTask.status !== 'completed' && currentTask.status !== 'cancelled') {
        try {
          this.taskEngine.transitionStatus(task.id, 'failed', msg);
        } catch {
          // Guard against invalid transition if already terminal
        }
      }
      this.repos.events.append('run.crashed', { error: msg }, { taskId: task.id, runId: lastRunId });
      fs.rmSync(path.join(homeDir, 'pids', `${lastRunId}.pid`), { force: true });
      return {
        taskId: task.id,
        runId: lastRunId,
        attempts: currentAttempt,
        status: 'failed',
        summary: `Run crashed: ${msg}`,
        ...(workspaceId ? { workspaceId } : {}),
      };
    }
  }

  buildSanitizedEnv(adapterName?: string, extraEnvKeys: string[] = []): NodeJS.ProcessEnv {
    const BASE_ALLOWED_EXACT = new Set([
      'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TERM',
      'TMPDIR', 'TEMP', 'TMP', 'NODE_ENV', 'PNPM_HOME', 'NVM_DIR',
      'CHROMIUM_PATH',
    ]);
    const PROVIDER_ENV: Record<string, string[]> = {
      agy: [],
      claude: ['ANTHROPIC_API_KEY'],
      opencode: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'TOKENROUTER_API_KEY'],
      mock: [],
    };
    const allowedExact = new Set(BASE_ALLOWED_EXACT);
    if (adapterName && PROVIDER_ENV[adapterName]) {
      for (const k of PROVIDER_ENV[adapterName]) {
        allowedExact.add(k);
      }
    }
    for (const k of extraEnvKeys) {
      if (k) allowedExact.add(k);
    }
    const ALLOWED_PREFIXES = ['AFH_', 'XDG_', 'LC_', ...(adapterName === 'opencode' ? ['OPENCODE_'] : [])];
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined) continue;
      if (allowedExact.has(k) || ALLOWED_PREFIXES.some((p) => k.startsWith(p))) {
        env[k] = v;
      }
    }
    return env;
  }

  async bootstrapWorktree(
    repoPath: string,
    wsPath: string,
    setup?: WorkspaceSetupConfig,
    onOutput?: (chunk: string) => void,
    extraEnvKeys: string[] = []
  ): Promise<void> {
    if (!setup) return;
    const resolvedRepo = path.resolve(repoPath);
    const resolvedWs = path.resolve(wsPath);
    const repoPrefix = resolvedRepo.endsWith(path.sep) ? resolvedRepo : resolvedRepo + path.sep;
    const wsPrefix = resolvedWs.endsWith(path.sep) ? resolvedWs : resolvedWs + path.sep;

    for (const relFile of setup.copyFiles ?? []) {
      const src = path.resolve(resolvedRepo, relFile);
      const dest = path.resolve(resolvedWs, relFile);
      if (!src.startsWith(repoPrefix) || !dest.startsWith(wsPrefix)) {
        throw new Error(`Invalid copyFiles path "${relFile}": path traversal outside repository is not allowed.`);
      }
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      }
    }
    for (const entry of setup.commands ?? []) {
      let command: string;
      let args: string[];
      if (typeof entry === 'string') {
        const parts = tokenizeCommand(entry);
        if (parts.length === 0 || !parts[0]) continue;
        command = parts[0];
        args = parts.slice(1);
      } else {
        if (!entry.command) continue;
        command = entry.command;
        args = entry.args ?? [];
      }
      const display = [command, ...args].join(' ');
      onOutput?.(`[bootstrap] running: ${display}\n`);
      try {
        await execFileAsync(command, args, {
          cwd: wsPath,
          timeout: 300_000,
          env: this.buildSanitizedEnv(undefined, extraEnvKeys),
        });
      } catch (err: unknown) {
        const execErr = err as { stdout?: string; stderr?: string; message?: string };
        const stderrTail = (execErr.stderr ?? '').trim().slice(-2000);
        const stdoutTail = (execErr.stdout ?? '').trim().slice(-2000);
        const detail = [
          execErr.message ?? 'Command failed',
          stderrTail ? `stderr: ${stderrTail}` : '',
          stdoutTail ? `stdout: ${stdoutTail}` : '',
        ]
          .filter(Boolean)
          .join(' | ');
        throw new Error(`Bootstrap command "${display}" failed: ${detail}`);
      }
    }
  }

  private loadRepoInstructions(workingDir: string): string | undefined {
    const MAX_CHARS = 6000;
    for (const fileName of ['AGENTS.md', 'CLAUDE.md']) {
      const fullPath = path.join(workingDir, fileName);
      if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath, 'utf8').trim();
        if (content) {
          return content.length > MAX_CHARS
            ? content.slice(0, MAX_CHARS) + '\n...[truncated]'
            : content;
        }
      }
    }
    return undefined;
  }

  private selectSkillsForWorkflow(
    wfReg: WorkflowRegistry,
    requiredNames: string[],
    taskText: string = ''
  ) {
    const MAX_SKILL_CHARS = 4000;
    const all = wfReg.listSkills();
    const text = taskText.toLowerCase();

    const inferredNames: string[] = [];
    if (/\b(ui|page|component|react|css|tailwind|html|form|modal|preview|layout|frontend|web|e2e|playwright|a11y)\b/.test(text)) {
      inferredNames.push('modern-web-guidance', 'agency-frontend-developer', 'unslop', 'a11y-debugging');
    }
    if (/\b(api|route|endpoint|express|database|sql|postgres|sqlite|migration)\b/.test(text)) {
      inferredNames.push('agency-backend-architect', 'agency-api-tester', 'agency-database-optimizer');
    }
    if (/\b(security|auth|rate[- ]limit|xss|csrf|secret|token|privacy)\b/.test(text)) {
      inferredNames.push('agency-application-security-engineer');
    }
    if (/\b(deploy|deployment|devops|ci\/cd|github actions|docker|dockerfile|kubernetes|k8s|terraform|cloud|aws|gcp|azure|cloudflare|netlify|vercel|smoke[- ]test|rollback|monitoring)\b/.test(text)) {
      inferredNames.push('agency-devops-automator', 'agency-cloud-security-architect', 'agency-api-tester');
    }

    const orderedNames = [...new Set([...inferredNames, ...requiredNames])];
    const matched = orderedNames
      .map((name) => wfReg.getSkill(name))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));

    // Also include non-agency project-local skills (skills not starting with "agency-")
    const customSkills = all.filter(
      (s) => !s.name.startsWith('agency-') && !matched.some((m) => m.name === s.name)
    );

    return [...matched, ...customSkills].slice(0, 5).map((s) => ({
      ...s,
      instructions:
        s.instructions.length > MAX_SKILL_CHARS
          ? s.instructions.slice(0, MAX_SKILL_CHARS) + '\n...[truncated]'
          : s.instructions,
    }));
  }

  private resolveVerificationProfile(
    project: ProjectRecord,
    configChecks?: VerificationCheck[],
    includeSuggested: boolean = false
  ): VerificationProfile | undefined {
    if (configChecks && configChecks.length > 0) {
      return { name: 'project-config', checks: configChecks };
    }
    if (includeSuggested && project.profile_json) {
      try {
        const parsed = JSON.parse(project.profile_json) as Partial<ProjectProfile>;
        if (parsed.suggestedChecks && parsed.suggestedChecks.length > 0) {
          return { name: 'auto-detected', checks: parsed.suggestedChecks };
        }
      } catch {
        // Ignore invalid profile_json
      }
    }
    return undefined;
  }

  private async collectChangedList(wsMgr: WorkspaceManager, workspaceId: string): Promise<string[]> {
    const summary = await wsMgr.getChangedFiles(workspaceId);
    return [...summary.modified, ...summary.untracked];
  }

  private async detectTamperedFiles(
    wsMgr: WorkspaceManager,
    workspaceId: string,
    changedFiles: string[]
  ): Promise<string[]> {
    const ws = wsMgr.getById(workspaceId);
    if (!ws || !fs.existsSync(ws.path)) return [];

    const summary = await wsMgr.getChangedFiles(workspaceId);
    const modifiedSet = new Set(summary.modified);
    const tampered = new Set<string>();
    const criticalConfigRe =
      /(^|\/)(\.afh\/config\.json|vitest\.(config|setup)\.[^/]+|jest\.(config|setup)\.[^/]+|playwright\.config\.[^/]+|\.mocharc\.[^/]+|pytest\.ini|conftest\.py|Makefile|scripts\/test\.[^/]+|tsconfig\.json)$/;
    const testPathRe =
      /(\.(test|spec)\.[jt]sx?$)|(^|\/)(test|tests|__tests__|spec|specs)\/|(^|\/)test_[^/]+\.py$|[^/]+_test\.(py|go|rs)$/;

    for (const file of changedFiles) {
      if (criticalConfigRe.test(file)) {
        if (file.endsWith('tsconfig.json')) {
          const baseRef = ws.base_commit ?? 'HEAD';
          try {
            const { stdout: baseRaw } = await execFileAsync(
              'git',
              ['show', `${baseRef}:${file}`],
              { cwd: ws.path }
            );
            const curRaw = fs.readFileSync(path.join(ws.path, file), 'utf8');
            if (isTsconfigTampered(baseRaw, curRaw)) tampered.add(file);
          } catch {
            tampered.add(file);
          }
          continue;
        }
        tampered.add(file);
        continue;
      }
      if (modifiedSet.has(file) && testPathRe.test(file)) {
        const baseRef = ws.base_commit ?? 'HEAD';
        try {
          await execFileAsync('git', ['cat-file', '-e', `${baseRef}:${file}`], { cwd: ws.path });
          tampered.add(file);
        } catch {
          // Brand-new test file (e.g. intent-to-add from `git add -N` during --review getDiff)
          // did not exist at baseRef and must not be flagged as tampering.
        }
        continue;
      }
      if (file === 'package.json' || file.endsWith('/package.json')) {
        const baseRef = ws.base_commit ?? 'HEAD';
        try {
          const { stdout: baseRaw } = await execFileAsync(
            'git',
            ['show', `${baseRef}:${file}`],
            { cwd: ws.path }
          );
          const curRaw = fs.readFileSync(path.join(ws.path, file), 'utf8');
          const baseScripts = (JSON.parse(baseRaw) as { scripts?: Record<string, string> }).scripts ?? {};
          const curScripts = (JSON.parse(curRaw) as { scripts?: Record<string, string> }).scripts ?? {};
          const allKeys = new Set([...Object.keys(baseScripts), ...Object.keys(curScripts)]);
          for (const k of allKeys) {
            if (baseScripts[k] !== curScripts[k]) {
              tampered.add(file);
              break;
            }
          }
        } catch {
          tampered.add(file);
        }
      }
    }

    // Check deleted test files via git status --porcelain=v1 -z
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['status', '--porcelain=v1', '-z'],
        { cwd: ws.path }
      );
      const entries = stdout.split('\0').filter(Boolean);
      for (const entry of entries) {
        const xy = entry.slice(0, 2);
        const filePath = entry.slice(3);
        if ((xy[0] === 'D' || xy[1] === 'D') && testPathRe.test(filePath)) {
          tampered.add(filePath);
        }
      }
    } catch {
      // Ignore status errors
    }

    return [...tampered];
  }

  private safeWriteReport(
    homeDir: string,
    project: ProjectRecord,
    task: TaskRecord,
    runId: string,
    adapterName: string,
    attempts: number,
    status: 'completed' | 'failed' | 'cancelled',
    summary: string,
    workspaceId: string | undefined,
    wsMgr: WorkspaceManager,
    checks: CheckEvidence[] = [],
    agentOutput?: string,
    changedFiles?: string[]
  ): ArtifactRecord | undefined {
    try {
      return this.writeReport(
        homeDir,
        project,
        task,
        runId,
        adapterName,
        attempts,
        status,
        summary,
        workspaceId,
        wsMgr,
        checks,
        agentOutput ?? '',
        changedFiles
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      try {
        this.repos.events.append('report.write_failed', { error: msg }, { taskId: task.id, runId });
      } catch {
        // Ignore DB error
      }
      return undefined;
    }
  }

  private writeReport(
    homeDir: string,
    project: ProjectRecord,
    task: TaskRecord,
    runId: string,
    adapterName: string,
    attempts: number,
    status: 'completed' | 'failed' | 'cancelled',
    summary: string,
    workspaceId: string | undefined,
    _wsMgr: WorkspaceManager,
    checks: CheckEvidence[],
    agentOutput: string,
    changedFiles?: string[]
  ) {
    return this.reporter.writeRunReport({
      homeDir,
      project,
      task,
      runId,
      adapterName,
      attempts,
      status,
      summary,
      workspaceId,
      changedFiles,
      checks,
      agentOutput,
    });
  }

  private saveCheckpoint(
    runId: string,
    stepName: string,
    state: Record<string, unknown>
  ): void {
    this.db
      .prepare(
        `INSERT INTO checkpoints (id, run_id, step_name, state_json) VALUES (?, ?, ?, ?)`
      )
      .run(crypto.randomUUID(), runId, stepName, JSON.stringify(state));
  }
}

export interface DoctorFixAction {
  type: 'stale_run' | 'stale_pid' | 'worktree_prune' | 'workspace_cleaned';
  detail: string;
  runId?: string;
  taskId?: string;
  projectId?: string;
  workspaceId?: string;
  path?: string;
}

export async function reconcileDoctor(
  db: DatabaseSync,
  homeDir: string
): Promise<DoctorFixAction[]> {
  const actions: DoctorFixAction[] = [];
  const repos = createRepositories(db);
  const taskEngine = new TaskEngine(db);
  const pidDir = path.join(homeDir, 'pids');

  // 1. Reconcile stale running runs (heartbeat_at NULL or older than 90s)
  const staleRuns = db
    .prepare(
      `SELECT id, task_id FROM runs
       WHERE status = 'running'
         AND (heartbeat_at IS NULL OR heartbeat_at < datetime('now', '-90 seconds'))`
    )
    .all() as Array<{ id: string; task_id: string }>;

  for (const run of staleRuns) {
    const pidFile = path.join(pidDir, `${run.id}.pid`);
    if (isPidFileAlive(pidFile)) {
      continue;
    }
    const killed = killPidFile(pidFile);
    repos.runs.updateStatus(run.id, 'failed', 'stale run reconciled');
    const task = taskEngine.getTask(run.task_id);
    if (task && task.status !== 'completed' && task.status !== 'cancelled' && task.status !== 'failed') {
      try {
        taskEngine.transitionStatus(task.id, 'failed', 'stale run reconciled');
      } catch {
        // Ignore if transition is invalid
      }
    }
    actions.push({
      type: 'stale_run',
      runId: run.id,
      taskId: run.task_id,
      detail: `stale run reconciled${killed ? ' (killed PID)' : ''}`,
    });
  }

  // 1b. Reconcile wedged tasks in running/verifying with no active running run (B1)
  const wedgedTasks = db
    .prepare(
      `SELECT id FROM tasks
       WHERE status IN ('running', 'verifying')
         AND id NOT IN (SELECT task_id FROM runs WHERE status = 'running')`
    )
    .all() as Array<{ id: string }>;

  for (const wt of wedgedTasks) {
    try {
      taskEngine.transitionStatus(wt.id, 'failed', 'wedged task with no active run reconciled');
      actions.push({
        type: 'stale_run',
        taskId: wt.id,
        detail: 'wedged task with no active run reconciled',
      });
    } catch {
      // Ignore if invalid transition
    }
  }

  // 2. Delete PID files whose runs are terminal or missing
  if (fs.existsSync(pidDir)) {
    for (const entry of fs.readdirSync(pidDir)) {
      if (!entry.endsWith('.pid')) continue;
      const runId = entry.slice(0, -4);
      const run = repos.runs.findById(runId);
      if (!run || run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
        const pidFile = path.join(pidDir, entry);
        fs.rmSync(pidFile, { force: true });
        actions.push({
          type: 'stale_pid',
          runId,
          path: pidFile,
          detail: `removed terminal/orphan PID file ${entry}`,
        });
      }
    }
  }

  // 3. Run git worktree prune in each registered project
  for (const proj of repos.projects.list()) {
    if (fs.existsSync(path.join(proj.root_path, '.git'))) {
      try {
        await execFileAsync('git', ['worktree', 'prune'], { cwd: proj.root_path });
        actions.push({
          type: 'worktree_prune',
          projectId: proj.id,
          path: proj.root_path,
          detail: `ran git worktree prune in ${proj.root_path}`,
        });
      } catch {
        // Ignore git prune failures
      }
    }
  }

  // 4. Mark workspaces.status='cleaned' for rows whose path no longer exists
  const activeWorkspaces = db
    .prepare(`SELECT id, path FROM workspaces WHERE status != 'cleaned'`)
    .all() as Array<{ id: string; path: string }>;

  for (const ws of activeWorkspaces) {
    if (!fs.existsSync(ws.path)) {
      db.prepare(`UPDATE workspaces SET status = 'cleaned' WHERE id = ?`).run(ws.id);
      actions.push({
        type: 'workspace_cleaned',
        workspaceId: ws.id,
        path: ws.path,
        detail: `marked missing workspace ${ws.id.slice(0, 8)} as cleaned`,
      });
    }
  }

  return actions;
}
