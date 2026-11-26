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
}

export interface AgentExecutionRequest {
  sessionId: string;
  prompt: string;
  workingDirectory: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface AgentExecutionResult {
  sessionId: string;
  success: boolean;
  output: string;
  errorOutput: string;
  exitCode: number | null;
  cancelled: boolean;
  durationMs: number;
}

export interface AgentAdapter {
  readonly name: string;
  detectRuntime(): Promise<RuntimeCapabilities>;
  startSession(workingDirectory: string): Promise<AgentSession>;
  executeTask(request: AgentExecutionRequest): Promise<AgentExecutionResult>;
  cancelSession(sessionId: string): Promise<boolean>;
}
