import type { DatabaseSync } from 'node:sqlite';

export interface SystemMetrics {
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  totalRuns: number;
  toolCallCount: number;
  approvalCount: number;
  verificationPassRate: number;
}

export class MetricsCollector {
  constructor(private readonly db: DatabaseSync) {}

  collect(): SystemMetrics {
    const count = (sql: string): number =>
      (this.db.prepare(sql).get() as { c: number }).c;

    const totalTasks = count('SELECT COUNT(*) AS c FROM tasks');
    const completedTasks = count("SELECT COUNT(*) AS c FROM tasks WHERE status = 'completed'");
    const failedTasks = count("SELECT COUNT(*) AS c FROM tasks WHERE status = 'failed'");
    const totalRuns = count('SELECT COUNT(*) AS c FROM runs');
    const toolCallCount = count('SELECT COUNT(*) AS c FROM tool_calls');
    const approvalCount = count('SELECT COUNT(*) AS c FROM approvals');

    const totalVer = count('SELECT COUNT(*) AS c FROM verifications');
    const passedVer = count("SELECT COUNT(*) AS c FROM verifications WHERE status = 'passed'");
    const verificationPassRate = totalVer === 0 ? 1 : passedVer / totalVer;

    return {
      totalTasks,
      completedTasks,
      failedTasks,
      totalRuns,
      toolCallCount,
      approvalCount,
      verificationPassRate,
    };
  }
}
