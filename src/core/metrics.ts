import type { DatabaseSync } from 'node:sqlite';

export interface SystemMetrics {
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  cancelledTasks: number;
  totalRuns: number;
  toolCallCount: number;
  approvalCount: number;
  verificationPassRate: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCostUsd: number;
}

export class MetricsCollector {
  constructor(private readonly db: DatabaseSync) {}

  collect(): SystemMetrics {
    const count = (sql: string): number =>
      (this.db.prepare(sql).get() as { c: number }).c;

    const totalTasks = count('SELECT COUNT(*) AS c FROM tasks');
    const completedTasks = count("SELECT COUNT(*) AS c FROM tasks WHERE status = 'completed'");
    const failedTasks = count("SELECT COUNT(*) AS c FROM tasks WHERE status = 'failed'");
    const cancelledTasks = count("SELECT COUNT(*) AS c FROM tasks WHERE status = 'cancelled'");
    const totalRuns = count('SELECT COUNT(*) AS c FROM runs');
    const toolCallCount = count('SELECT COUNT(*) AS c FROM tool_calls');
    const approvalCount = count('SELECT COUNT(*) AS c FROM approvals');

    const totalVer = count('SELECT COUNT(*) AS c FROM verifications');
    const passedVer = count("SELECT COUNT(*) AS c FROM verifications WHERE status = 'passed'");
    const verificationPassRate = totalVer === 0 ? 0 : passedVer / totalVer;

    const usageRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(input_tokens), 0) AS in_tok,
                COALESCE(SUM(output_tokens), 0) AS out_tok,
                COALESCE(SUM(cache_read_tokens), 0) AS cache_tok,
                COALESCE(SUM(cost_usd), 0) AS cost
         FROM runs`
      )
      .get() as { in_tok: number; out_tok: number; cache_tok: number; cost: number };

    return {
      totalTasks,
      completedTasks,
      failedTasks,
      cancelledTasks,
      totalRuns,
      toolCallCount,
      approvalCount,
      verificationPassRate,
      totalInputTokens: usageRow.in_tok,
      totalOutputTokens: usageRow.out_tok,
      totalCacheReadTokens: usageRow.cache_tok,
      totalCostUsd: usageRow.cost,
    };
  }
}
