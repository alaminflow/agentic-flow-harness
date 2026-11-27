import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface CliProbeResult {
  available: boolean;
  version?: string;
}

export async function probeCliVersion(
  binaryPath: string,
  args: string[] = ['--version']
): Promise<CliProbeResult> {
  try {
    const { stdout } = await execFileAsync(binaryPath, args, { timeout: 4000 });
    return { available: true, version: stdout.trim().split('\n')[0] };
  } catch {
    return { available: false };
  }
}

export interface SpawnCliOptions {
  binaryPath: string;
  args: string[];
  cwd: string;
  sessionId: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
  activeProcesses: Map<string, ChildProcess>;
}

export interface SpawnCliOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  cancelled: boolean;
  timedOut: boolean;
  durationMs: number;
}

/** Spawns a non-interactive CLI runtime with bounded timeout, streaming output, and AbortSignal cancellation. */
export function spawnCliProcess(opts: SpawnCliOptions): Promise<SpawnCliOutput> {
  const start = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let cancelled = false;
    let timedOut = false;
    let settled = false;

    const child = spawn(opts.binaryPath, opts.args, {
      cwd: opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    opts.activeProcesses.set(opts.sessionId, child);

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.activeProcesses.delete(opts.sessionId);
      resolve({
        stdout,
        stderr,
        exitCode,
        cancelled,
        timedOut,
        durationMs: Date.now() - start,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      stderr += `\nExecution timed out after ${opts.timeoutMs}ms.`;
      finish(null);
    }, opts.timeoutMs);

    if (opts.signal) {
      if (opts.signal.aborted) {
        cancelled = true;
        child.kill('SIGTERM');
        finish(null);
        return;
      }
      opts.signal.addEventListener(
        'abort',
        () => {
          cancelled = true;
          child.kill('SIGTERM');
          finish(null);
        },
        { once: true }
      );
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      opts.onOutput?.(text);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      opts.onOutput?.(text);
    });

    child.on('error', (err) => {
      stderr += err.message;
      finish(1);
    });

    child.on('close', (code) => {
      finish(code);
    });
  });
}
