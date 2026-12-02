import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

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
  gitStatusSummary?: string;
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
  '.next',
  '.nuxt',
  '.afh',
  'coverage',
  '__pycache__',
  'target',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.json',
  '.md',
  '.yaml',
  '.yml',
  '.toml',
  '.sql',
  '.txt',
  '.css',
  '.html',
  '.prisma',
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
      if (TEXT_EXTENSIONS.has(ext) && entry.name !== 'package-lock.json' && entry.name !== 'pnpm-lock.yaml') {
        out.push(path.relative(rootDir, fullPath));
      }
    }
  }
}

function getModifiedGitFiles(rootPath: string): { summary?: string; modified: Set<string> } {
  if (!fs.existsSync(path.join(rootPath, '.git'))) {
    return { modified: new Set() };
  }
  try {
    const out = execFileSync('git', ['status', '--short'], {
      cwd: rootPath,
      encoding: 'utf8',
      timeout: 3000,
    }).trim();
    if (!out) return { modified: new Set() };
    const modified = new Set<string>();
    for (const line of out.split(/\r?\n/)) {
      const filePart = line.slice(3).trim();
      if (filePart) modified.add(filePart);
    }
    return { summary: out, modified };
  } catch {
    return { modified: new Set() };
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
  const gitInfo = getModifiedGitFiles(rootPath);

  const scored = candidates.map((relPath) => {
    const lower = relPath.toLowerCase();
    let score = 0;
    let reason = 'repository file';

    if (lower === 'readme.md' || lower === 'package.json' || lower === 'tasks.md') {
      score += 5;
      reason = 'core project metadata';
    }
    if (gitInfo.modified.has(relPath)) {
      score += 8;
      reason = 'modified in git working tree';
    }
    for (const term of queryTerms) {
      if (lower.includes(term)) {
        score += 30;
        reason = `matches query "${term}"`;
      }
    }
    if (queryTerms.length > 0) {
      try {
        const full = path.join(rootPath, relPath);
        const st = fs.statSync(full);
        if (st.isFile() && st.size > 0 && st.size <= 64 * 1024) {
          const buf = fs.readFileSync(full);
          if (!buf.includes(0)) {
            const textLower = buf.toString('utf8').toLowerCase();
            let contentHits = 0;
            for (const term of queryTerms) {
              if (textLower.includes(term)) {
                contentHits += 8;
                if (reason === 'repository file') {
                  reason = `matches content "${term}"`;
                }
              }
            }
            score += Math.min(16, contentHits);
          }
        }
      } catch {
        // Ignore unreadable file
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
    ...(gitInfo.summary ? { gitStatusSummary: gitInfo.summary } : {}),
    items,
  };
}

/** Formats retrieved context items into a clean prompt section with file provenance. */
export function formatContextForPrompt(bundle: ContextBundle): string {
  const parts: string[] = [];
  if (bundle.gitStatusSummary) {
    parts.push(`Git working tree status:\n${bundle.gitStatusSummary}`);
  }
  for (const item of bundle.items) {
    const note = item.truncated ? ' [truncated]' : '';
    parts.push(
      `--- File: ${item.relativePath} (${item.reason}${note}) ---\n${item.content}`
    );
  }
  return parts.join('\n\n');
}
