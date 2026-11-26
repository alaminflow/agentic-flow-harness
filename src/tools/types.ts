export type ToolRiskLevel = 'read' | 'write' | 'exec';

export interface ToolContext {
  workingDirectory: string;
  runId?: string;
  timeoutMs?: number;
  approvalId?: string;
}

export interface ToolResult<T = unknown> {
  success: boolean;
  output?: T;
  error?: string;
  durationMs: number;
}

export interface ToolDefinition<TInput = Record<string, unknown>, TOutput = unknown> {
  name: string;
  description: string;
  riskLevel: ToolRiskLevel;
  validate(input: unknown): TInput;
  execute(input: TInput, ctx: ToolContext): Promise<TOutput>;
}
