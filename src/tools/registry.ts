import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PolicyEngine } from '../policy/policy-engine.js';
import type { ToolContext, ToolDefinition, ToolResult } from './types.js';

export class ToolValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolValidationError';
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition<any, any>>();

  constructor(
    private readonly db?: DatabaseSync,
    private readonly policyEngine?: PolicyEngine
  ) {}

  register<TInput, TOutput>(tool: ToolDefinition<TInput, TOutput>): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered.`);
    }
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): Array<Pick<ToolDefinition, 'name' | 'description' | 'riskLevel'>> {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      riskLevel: t.riskLevel,
    }));
  }

  async execute<TOutput = unknown>(
    name: string,
    rawInput: unknown,
    ctx: ToolContext
  ): Promise<ToolResult<TOutput>> {
    const start = Date.now();
    const tool = this.tools.get(name);
    if (!tool) {
      return {
        success: false,
        error: `Unknown tool: ${name}`,
        durationMs: Date.now() - start,
      };
    }

    let validatedInput: unknown;
    try {
      validatedInput = tool.validate(rawInput);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
      };
    }

    if (this.policyEngine) {
      const evaluation = this.policyEngine.evaluate(
        tool.name,
        tool.riskLevel,
        validatedInput
      );
      if (evaluation.decision === 'deny') {
        return {
          success: false,
          error: `Policy denied: ${evaluation.reason}`,
          durationMs: Date.now() - start,
        };
      }
      if (
        evaluation.decision === 'require_approval' &&
        (!ctx.approvalId || !this.policyEngine.isApproved(ctx.approvalId))
      ) {
        return {
          success: false,
          error: `Approval required: ${evaluation.reason}`,
          durationMs: Date.now() - start,
        };
      }
    }

    const callId = crypto.randomUUID();
    if (this.db && ctx.runId) {
      this.db
        .prepare(
          `INSERT INTO tool_calls (id, run_id, tool_name, input_json, status)
           VALUES (?, ?, ?, ?, 'pending')`
        )
        .run(callId, ctx.runId, name, JSON.stringify(validatedInput));
    }

    try {
      const output = (await tool.execute(validatedInput, ctx)) as TOutput;
      const durationMs = Date.now() - start;

      if (this.db && ctx.runId) {
        this.db
          .prepare(
            `UPDATE tool_calls SET status = 'completed', output_json = ?, duration_ms = ? WHERE id = ?`
          )
          .run(JSON.stringify(output ?? null), durationMs, callId);
      }

      return { success: true, output, durationMs };
    } catch (err) {
      const durationMs = Date.now() - start;
      const error = err instanceof Error ? err.message : String(err);

      if (this.db && ctx.runId) {
        this.db
          .prepare(
            `UPDATE tool_calls SET status = 'failed', output_json = ?, duration_ms = ? WHERE id = ?`
          )
          .run(JSON.stringify({ error }), durationMs, callId);
      }

      return { success: false, error, durationMs };
    }
  }
}
