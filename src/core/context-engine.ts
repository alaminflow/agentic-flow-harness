import fs from 'node:fs';
import path from 'node:path';

export interface ContextItem {
  relativePath: string;
  content: string;
  bytes: number;
  truncated: boolean;
  reason: string;
}

export interface ContextBundle {
  rootPath: string;
  totalBytes: number;
  maxBytes: number;
  items: ContextItem[];
}

export interface RetrieveContextOptions {
  query?: string;
  maxBytes?: number;
  maxFiles?: number;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.afh',
  'coverage',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.json',
  '.md',
  '.yaml',
  '.yml',
  '.toml',
  '.sql',
  '.txt',
]);

function collectCandidateFiles(dir: string, rootDir: string, out: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectCandidateFiles(fullPath, rootDir, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (TEXT_EXTENSIONS.has(ext) && entry.name !== 'package-lock.json') {
        out.push(path.relative(rootDir, fullPath));
      }
    }
  }
}

export function retrieveContext(
  rootPath: string,
  options: RetrieveContextOptions = {}
): ContextBundle {
  const maxBytes = options.maxBytes ?? 32_768;
  const maxFiles = options.maxFiles ?? 10;
  const queryTerms = (options.query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1);

  const candidates: string[] = [];
  collectCandidateFiles(rootPath, rootPath, candidates);

  const scored = candidates.map((relPath) => {
    const lower = relPath.toLowerCase();
    let score = 0;
    let reason = 'repository file';

    if (lower === 'readme.md' || lower === 'package.json' || lower === 'tasks.md') {
      score += 5;
      reason = 'core project metadata';
    }
    for (const term of queryTerms) {
      if (lower.includes(term)) {
        score += 10;
        reason = `matches query "${term}"`;
      }
    }
    return { relPath, score, reason };
  });

  scored.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));

  const items: ContextItem[] = [];
  let totalBytes = 0;

  for (const candidate of scored.slice(0, maxFiles)) {
    if (totalBytes >= maxBytes) {
      break;
    }

    const fullPath = path.join(rootPath, candidate.relPath);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const remaining = maxBytes - totalBytes;
    const rawBytes = Buffer.byteLength(raw, 'utf8');

    let content = raw;
    let truncated = false;
    let bytes = rawBytes;

    if (rawBytes > remaining) {
      content = Buffer.from(raw, 'utf8').subarray(0, remaining).toString('utf8');
      bytes = Buffer.byteLength(content, 'utf8');
      truncated = true;
    }

    totalBytes += bytes;
    items.push({
      relativePath: candidate.relPath,
      content,
      bytes,
      truncated,
      reason: candidate.reason,
    });
  }

  return {
    rootPath,
    totalBytes,
    maxBytes,
    items,
  };
}
