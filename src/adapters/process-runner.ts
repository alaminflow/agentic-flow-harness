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
  onSpawn?: (pid: number) => void;
  env?: NodeJS.ProcessEnv;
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

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const KILL_GRACE_MS = 5_000;

function appendBounded(current: string, chunk: string, maxBytes: number = MAX_OUTPUT_BYTES): string {
  const combined = current + chunk;
  if (combined.length <= maxBytes) return combined;
  const half = Math.floor(maxBytes / 2);
  return `${combined.slice(0, half)}\n...[truncated]...\n${combined.slice(-half)}`;
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child kill
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited
  }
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
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(opts.binaryPath, opts.args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    if (child.pid) {
      opts.onSpawn?.(child.pid);
    }

    opts.activeProcesses.set(opts.sessionId, child);

    const terminate = () => {
      killGroup(child, 'SIGTERM');
      if (!killTimer) {
        killTimer = setTimeout(() => {
          killGroup(child, 'SIGKILL');
        }, KILL_GRACE_MS);
      }
    };

    const onAbort = () => {
      cancelled = true;
      terminate();
    };

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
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
      stderr = appendBounded(stderr, `\nExecution timed out after ${opts.timeoutMs}ms.`);
      terminate();
    }, opts.timeoutMs);

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
      } else {
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout = appendBounded(stdout, text);
      opts.onOutput?.(text);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr = appendBounded(stderr, text);
      opts.onOutput?.(text);
    });

    child.on('error', (err) => {
      stderr = appendBounded(stderr, err.message);
      finish(1);
    });

    child.on('close', (code) => {
      finish(code);
    });
  });
}
