import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ToolValidationError, type ToolRegistry } from './registry.js';
import type { ToolDefinition } from './types.js';

const execFileAsync = promisify(execFile);

function resolveInsideWorkspace(workingDir: string, targetPath: string): string {
  const root = path.resolve(workingDir);
  const resolved = path.resolve(root, targetPath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Path "${targetPath}" escapes workspace boundary "${root}".`);
  }
  return resolved;
}

export const readFileTool: ToolDefinition<
  { path: string; maxBytes?: number },
  { path: string; content: string; truncated: boolean }
> = {
  name: 'fs.read_file',
  description: 'Read a UTF-8 file inside the workspace directory.',
  riskLevel: 'read',
  validate(input) {
    if (!input || typeof input !== 'object') {
      throw new ToolValidationError('Input must be an object.');
    }
    const obj = input as Record<string, unknown>;
    if (typeof obj.path !== 'string' || obj.path.trim() === '') {
      throw new ToolValidationError('Field "path" must be a non-empty string.');
    }
    const maxBytes =
      obj.maxBytes !== undefined ? Number(obj.maxBytes) : 32_768;
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
      throw new ToolValidationError('Field "maxBytes" must be a positive number.');
    }
    return { path: obj.path, maxBytes };
  },
  async execute(input, ctx) {
    const fullPath = resolveInsideWorkspace(ctx.workingDirectory, input.path);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const maxBytes = input.maxBytes ?? 32_768;
    const rawBytes = Buffer.byteLength(raw, 'utf8');
    if (rawBytes > maxBytes) {
      const content = Buffer.from(raw, 'utf8').subarray(0, maxBytes).toString('utf8');
      return { path: input.path, content, truncated: true };
    }
    return { path: input.path, content: raw, truncated: false };
  },
};

export const gitStatusTool: ToolDefinition<Record<string, never>, { output: string }> = {
  name: 'git.status',
  description: 'Run git status --short in the workspace directory.',
  riskLevel: 'read',
  validate(input) {
    if (input !== undefined && input !== null && typeof input !== 'object') {
      throw new ToolValidationError('Input must be an object.');
    }
    return {};
  },
  async execute(_input, ctx) {
    const { stdout } = await execFileAsync('git', ['status', '--short'], {
      cwd: ctx.workingDirectory,
      timeout: ctx.timeoutMs ?? 5000,
    });
    return { output: stdout.trim() };
  },
};

export const terminalExecTool: ToolDefinition<
  { command: string; args?: string[] },
  { stdout: string; stderr: string }
> = {
  name: 'terminal.exec',
  description: 'Execute a bounded command without shell interpolation.',
  riskLevel: 'exec',
  validate(input) {
    if (!input || typeof input !== 'object') {
      throw new ToolValidationError('Input must be an object.');
    }
    const obj = input as Record<string, unknown>;
    if (typeof obj.command !== 'string' || obj.command.trim() === '') {
      throw new ToolValidationError('Field "command" must be a non-empty string.');
    }
    const args = Array.isArray(obj.args)
      ? obj.args.map((a) => String(a))
      : [];
    return { command: obj.command, args };
  },
  async execute(input, ctx) {
    const { stdout, stderr } = await execFileAsync(input.command, input.args ?? [], {
      cwd: ctx.workingDirectory,
      timeout: ctx.timeoutMs ?? 15_000,
      maxBuffer: 1024 * 1024,
    });
    return { stdout, stderr };
  },
};

export function registerBuiltinTools(registry: ToolRegistry): void {
  registry.register(readFileTool);
  registry.register(gitStatusTool);
  registry.register(terminalExecTool);
}
