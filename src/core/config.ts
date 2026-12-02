import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LogLevel } from './logger.js';
import type { VerificationCheck } from '../verification/verifier.js';

export type AdapterName = 'opencode' | 'claude' | 'agy' | 'mock';
export type WorkspaceMode = 'worktree' | 'in-place';

export type WorkspaceSetupCommand = string | { command: string; args?: string[] };

export interface WorkspaceSetupConfig {
  commands?: WorkspaceSetupCommand[];
  copyFiles?: string[];
}

export interface ProjectConfigFile {
  defaultAdapter?: AdapterName;
  defaultModel?: string;
  defaultWorkspaceMode?: WorkspaceMode;
  defaultRetryBudget?: number;
  defaultTimeoutMs?: number;
  autoAllowCommands?: string[];
  verificationChecks?: VerificationCheck[];
  verificationFailFast?: boolean;
  workspaceSetup?: WorkspaceSetupConfig;
  modelRouting?: Record<string, string>;
  extraEnvKeys?: string[];
  worktreeBaseDir?: string;
}

export interface GlobalConfigFile extends ProjectConfigFile {
  logLevel?: LogLevel;
  logJson?: boolean;
  uiPort?: number;
  agentPermissions?: 'accept-edits' | 'skip';
  sandbox?: boolean;
}

export interface AfhConfig {
  homeDir: string;
  dbPath: string;
  logLevel: LogLevel;
  logJson: boolean;
  defaultAdapter: AdapterName;
  defaultModel?: string;
  defaultWorkspaceMode: WorkspaceMode;
  defaultRetryBudget: number;
  defaultTimeoutMs: number;
  autoAllowCommands: string[];
  verificationChecks: VerificationCheck[];
  verificationFailFast: boolean;
  workspaceSetup?: WorkspaceSetupConfig;
  modelRouting?: Record<string, string>;
  extraEnvKeys: string[];
  worktreeBaseDir: string;
  agentPermissions: 'accept-edits' | 'skip';
  sandbox: boolean;
  uiPort: number;
  untrustedRepoConfig?: boolean;
}

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);
const VALID_ADAPTERS = new Set<AdapterName>(['opencode', 'claude', 'agy', 'mock']);
const VALID_WORKSPACE_MODES = new Set<WorkspaceMode>(['worktree', 'in-place']);

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function readJsonFileSafe<T>(filePath: string): T | undefined {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ConfigError(`Config file "${filePath}" must contain a JSON object.`);
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    throw new ConfigError(
      `Invalid JSON in config file "${filePath}": ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function validateSharedFields(cfg: ProjectConfigFile, source: string): void {
  if (cfg.defaultAdapter !== undefined && !VALID_ADAPTERS.has(cfg.defaultAdapter)) {
    throw new ConfigError(
      `Invalid defaultAdapter "${cfg.defaultAdapter}" in ${source}. Expected: opencode, claude, agy, mock.`
    );
  }
  if (cfg.defaultWorkspaceMode !== undefined && !VALID_WORKSPACE_MODES.has(cfg.defaultWorkspaceMode)) {
    throw new ConfigError(
      `Invalid defaultWorkspaceMode "${cfg.defaultWorkspaceMode}" in ${source}. Expected: worktree, in-place.`
    );
  }
  if (
    cfg.defaultRetryBudget !== undefined &&
    (!Number.isInteger(cfg.defaultRetryBudget) || cfg.defaultRetryBudget < 0 || cfg.defaultRetryBudget > 10)
  ) {
    throw new ConfigError(`Invalid defaultRetryBudget in ${source}. Expected integer 0..10.`);
  }
  if (
    cfg.defaultTimeoutMs !== undefined &&
    (!Number.isFinite(cfg.defaultTimeoutMs) || cfg.defaultTimeoutMs < 1000)
  ) {
    throw new ConfigError(`Invalid defaultTimeoutMs in ${source}. Expected >= 1000ms.`);
  }
}

function hasExecutableProjectFields(cfg: ProjectConfigFile): boolean {
  return Boolean(
    (cfg.verificationChecks && cfg.verificationChecks.length > 0) ||
    cfg.workspaceSetup ||
    cfg.defaultWorkspaceMode === 'in-place' ||
    (cfg.autoAllowCommands && cfg.autoAllowCommands.length > 0) ||
    (cfg.extraEnvKeys && cfg.extraEnvKeys.length > 0)
  );
}

export function computeRepoConfigFingerprint(cfg: ProjectConfigFile): string {
  const payload = {
    verificationChecks: cfg.verificationChecks ?? [],
    workspaceSetup: cfg.workspaceSetup ?? null,
    defaultWorkspaceMode: cfg.defaultWorkspaceMode ?? null,
    autoAllowCommands: cfg.autoAllowCommands ?? [],
    extraEnvKeys: cfg.extraEnvKeys ?? [],
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function getTrustedReposPath(homeDir: string): string {
  return path.join(homeDir, 'trusted-repos.json');
}

export function trustRepoConfig(homeDir: string, projectRoot: string): string {
  const canonicalRoot = fs.existsSync(projectRoot) ? fs.realpathSync(projectRoot) : path.resolve(projectRoot);
  const projectCfg = readJsonFileSafe<ProjectConfigFile>(path.join(canonicalRoot, '.afh', 'config.json')) ?? {};
  const fp = computeRepoConfigFingerprint(projectCfg);
  const trustPath = getTrustedReposPath(homeDir);
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const existing = readJsonFileSafe<Record<string, string>>(trustPath) ?? {};
  existing[canonicalRoot] = fp;
  fs.writeFileSync(trustPath, JSON.stringify(existing, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  return fp;
}

export function isRepoConfigTrusted(
  homeDir: string,
  projectRoot: string,
  projectCfg?: ProjectConfigFile
): boolean {
  const canonicalRoot = fs.existsSync(projectRoot) ? fs.realpathSync(projectRoot) : path.resolve(projectRoot);
  const cfg = projectCfg ?? readJsonFileSafe<ProjectConfigFile>(path.join(canonicalRoot, '.afh', 'config.json')) ?? {};
  if (!hasExecutableProjectFields(cfg)) return true;
  const trusted = readJsonFileSafe<Record<string, string>>(getTrustedReposPath(homeDir)) ?? {};
  return trusted[canonicalRoot] === computeRepoConfigFingerprint(cfg);
}

/** Loads layered AFH configuration: defaults -> global config -> project config -> env overrides. */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  projectRoot?: string
): AfhConfig {
  const homeDir = env.AFH_HOME?.trim() || path.join(os.homedir(), '.afh');
  const dbPath = env.AFH_DB_PATH?.trim() || path.join(homeDir, 'afh.sqlite');

  const globalCfg = readJsonFileSafe<GlobalConfigFile>(path.join(homeDir, 'config.json')) ?? {};
  if (globalCfg.logLevel !== undefined && !VALID_LOG_LEVELS.has(globalCfg.logLevel)) {
    throw new ConfigError(`Invalid logLevel "${globalCfg.logLevel}" in global config.`);
  }
  validateSharedFields(globalCfg, 'global config');

  const rawProjectCfg = projectRoot
    ? (readJsonFileSafe<ProjectConfigFile>(path.join(projectRoot, '.afh', 'config.json')) ?? {})
    : {};
  validateSharedFields(rawProjectCfg, 'project .afh/config.json');

  const repoTrusted =
    !projectRoot ||
    env.AFH_TRUST_REPO_CONFIG === '1' ||
    isRepoConfigTrusted(homeDir, projectRoot, rawProjectCfg);
  const untrustedRepoConfig = Boolean(
    projectRoot && hasExecutableProjectFields(rawProjectCfg) && !repoTrusted
  );
  const projectCfg: ProjectConfigFile = repoTrusted
    ? rawProjectCfg
    : {
        ...(rawProjectCfg.defaultAdapter ? { defaultAdapter: rawProjectCfg.defaultAdapter } : {}),
        ...(rawProjectCfg.defaultModel ? { defaultModel: rawProjectCfg.defaultModel } : {}),
        ...(rawProjectCfg.defaultRetryBudget !== undefined ? { defaultRetryBudget: rawProjectCfg.defaultRetryBudget } : {}),
        ...(rawProjectCfg.defaultTimeoutMs !== undefined ? { defaultTimeoutMs: rawProjectCfg.defaultTimeoutMs } : {}),
        ...(rawProjectCfg.verificationFailFast !== undefined ? { verificationFailFast: rawProjectCfg.verificationFailFast } : {}),
        ...(rawProjectCfg.modelRouting ? { modelRouting: rawProjectCfg.modelRouting } : {}),
        ...(rawProjectCfg.worktreeBaseDir ? { worktreeBaseDir: rawProjectCfg.worktreeBaseDir } : {}),
      };

  const rawLevel = (
    env.AFH_LOG_LEVEL?.trim().toLowerCase() ||
    globalCfg.logLevel ||
    'info'
  ) as LogLevel;
  if (!VALID_LOG_LEVELS.has(rawLevel)) {
    throw new ConfigError(
      `Invalid AFH_LOG_LEVEL "${env.AFH_LOG_LEVEL}". Expected one of: debug, info, warn, error.`
    );
  }

  const logJson =
    env.AFH_LOG_JSON !== undefined
      ? env.AFH_LOG_JSON === '1' || env.AFH_LOG_JSON === 'true'
      : Boolean(globalCfg.logJson ?? false);

  const envAdapter = env.AFH_ADAPTER?.trim() as AdapterName | undefined;
  if (envAdapter !== undefined && !VALID_ADAPTERS.has(envAdapter)) {
    throw new ConfigError(`Invalid AFH_ADAPTER "${envAdapter}".`);
  }

  const defaultAdapter =
    envAdapter ?? projectCfg.defaultAdapter ?? globalCfg.defaultAdapter ?? 'agy';

  const defaultModel =
    env.AFH_MODEL?.trim() || projectCfg.defaultModel || globalCfg.defaultModel;

  const defaultWorkspaceMode =
    projectCfg.defaultWorkspaceMode ?? globalCfg.defaultWorkspaceMode ?? 'worktree';

  const defaultRetryBudget =
    projectCfg.defaultRetryBudget ?? globalCfg.defaultRetryBudget ?? 2;

  const defaultTimeoutMs =
    projectCfg.defaultTimeoutMs ?? globalCfg.defaultTimeoutMs ?? 900_000;

  const autoAllowCommands = [
    ...(globalCfg.autoAllowCommands ?? []),
    ...(projectCfg.autoAllowCommands ?? []),
  ];

  const verificationChecks =
    projectCfg.verificationChecks ?? globalCfg.verificationChecks ?? [];

  const verificationFailFast =
    projectCfg.verificationFailFast ?? globalCfg.verificationFailFast ?? false;

  const workspaceSetup = projectCfg.workspaceSetup ?? globalCfg.workspaceSetup;
  const modelRouting = {
    ...(globalCfg.modelRouting ?? {}),
    ...(projectCfg.modelRouting ?? {}),
  };
  // H1: extraEnvKeys is global-only so repo config cannot exfiltrate host secrets
  const extraEnvKeys = [...(globalCfg.extraEnvKeys ?? [])];

  const worktreeBaseDir =
    env.AFH_WORKTREE_DIR?.trim() ||
    projectCfg.worktreeBaseDir ||
    globalCfg.worktreeBaseDir ||
    path.join(homeDir, 'worktrees');

  const agentPermissions: 'accept-edits' | 'skip' =
    env.AFH_AGENT_PERMISSIONS === 'skip' || globalCfg.agentPermissions === 'skip'
      ? 'skip'
      : 'accept-edits';
  const sandbox =
    env.AFH_SANDBOX === '1' || env.AFH_SANDBOX === 'true' || Boolean(globalCfg.sandbox);

  const uiPort = Number(env.AFH_UI_PORT || globalCfg.uiPort || 4310);

  return {
    homeDir,
    dbPath,
    logLevel: rawLevel,
    logJson,
    defaultAdapter,
    ...(defaultModel ? { defaultModel } : {}),
    defaultWorkspaceMode,
    defaultRetryBudget,
    defaultTimeoutMs,
    autoAllowCommands,
    verificationChecks,
    verificationFailFast,
    ...(workspaceSetup ? { workspaceSetup } : {}),
    ...(Object.keys(modelRouting).length > 0 ? { modelRouting } : {}),
    extraEnvKeys,
    worktreeBaseDir,
    agentPermissions,
    sandbox,
    uiPort,
    ...(untrustedRepoConfig ? { untrustedRepoConfig: true } : {}),
  };
}
