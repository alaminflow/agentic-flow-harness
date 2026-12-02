export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const BOOLEAN_FLAGS = new Set([
  'json',
  'worktree',
  'in-place',
  'force',
  'allow-dirty',
  'allow-tampered',
  'allow-secrets',
  'allow-unverified',
  'review',
  'trust-repo-config',
  'include-project',
  'all',
  'fix',
  'dry-run',
  'replace',
  'local',
  'land',
  'commit',
  'help',
  'h',
  'version',
  'v',
]);

const STRING_FLAGS = new Set([
  'project',
  'adapter',
  'model',
  'workflow',
  'title',
  'description',
  'type',
  'criteria',
  'priority',
  'retry',
  'depend',
  'status',
  'limit',
  'parallel',
  'path',
  'name',
  'target',
  'port',
  'worktree-dir',
  'max-tasks',
  'reason',
]);

export function findUnknownFlags(flags: Record<string, string | boolean>): string[] {
  return Object.keys(flags).filter((k) => !BOOLEAN_FLAGS.has(k) && !STRING_FLAGS.has(k));
}

/** Parses CLI arguments into positional tokens and --flag values. */
export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        flags[key] = val;
        continue;
      }
      const key = token.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith('-') && token.length === 2) {
      flags[token.slice(1)] = true;
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

export function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

export function getBoolFlag(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true || flags[key] === 'true';
}
