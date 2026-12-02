export interface RuntimeCapabilities {
  name: string;
  available: boolean;
  version?: string;
  supportsStreaming: boolean;
  supportsCancellation: boolean;
}

export interface AgentSession {
  id: string;
  runtimeName: string;
  workingDirectory: string;
  startedAt: string;
  externalSessionId?: string;
}

export interface AgentExecutionRequest {
  sessionId: string;
  prompt: string;
  workingDirectory: string;
  model?: string;
  externalSessionId?: string;
  isolatedWorkspace?: boolean;
  allowSkipPermissions?: boolean;
  sandbox?: boolean;
  readOnly?: boolean;
  jsonSchema?: object;
  timeoutMs?: number;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
  onSpawn?: (pid: number) => void;
  env?: NodeJS.ProcessEnv;
}

export interface AgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

export interface AgentExecutionResult {
  sessionId: string;
  externalSessionId?: string;
  success: boolean;
  output: string;
  errorOutput: string;
  exitCode: number | null;
  cancelled: boolean;
  quotaExceeded?: boolean;
  durationMs: number;
  usage?: AgentUsage;
  structuredOutput?: unknown;
}

export interface AgentAdapter {
  readonly name: string;
  detectRuntime(): Promise<RuntimeCapabilities>;
  startSession(workingDirectory: string): Promise<AgentSession>;
  executeTask(request: AgentExecutionRequest): Promise<AgentExecutionResult>;
  cancelSession(sessionId: string): Promise<boolean>;
}
