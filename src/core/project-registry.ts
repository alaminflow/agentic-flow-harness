import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { createRepositories } from '../db/repositories.js';
import type { ProjectRecord } from '../db/types.js';
import type { VerificationCheck } from '../verification/verifier.js';
import type { ProjectConfigFile } from './config.js';

export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm' | 'pip' | 'cargo' | 'go';

export interface ProjectProfile {
  hasGit: boolean;
  packageManager: PackageManager | null;
  languages: string[];
  frameworks: string[];
  manifests: string[];
  workspaces: string[];
  scripts: Record<string, string>;
  docs: string[];
  testDirs: string[];
  suggestedChecks: VerificationCheck[];
}

export interface InitProjectResult {
  project: ProjectRecord;
  profile: ProjectProfile;
  configPath: string;
  createdConfig: boolean;
}

export class ProjectRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectRegistryError';
  }
}

const KNOWN_FRAMEWORKS: Array<[string, string]> = [
  ['next', 'nextjs'],
  ['react', 'react'],
  ['vue', 'vue'],
  ['svelte', 'svelte'],
  ['express', 'express'],
  ['fastify', 'fastify'],
  ['@nestjs/core', 'nestjs'],
  ['hono', 'hono'],
  ['prisma', 'prisma'],
  ['@prisma/client', 'prisma'],
  ['drizzle-orm', 'drizzle'],
  ['tailwindcss', 'tailwindcss'],
  ['vitest', 'vitest'],
  ['jest', 'jest'],
];

function detectPackageManager(rootPath: string): PackageManager | null {
  if (fs.existsSync(path.join(rootPath, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(rootPath, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(rootPath, 'bun.lockb')) || fs.existsSync(path.join(rootPath, 'bun.lock'))) return 'bun';
  if (fs.existsSync(path.join(rootPath, 'package.json'))) return 'npm';
  if (fs.existsSync(path.join(rootPath, 'pyproject.toml'))) return 'pip';
  if (fs.existsSync(path.join(rootPath, 'Cargo.toml'))) return 'cargo';
  if (fs.existsSync(path.join(rootPath, 'go.mod'))) return 'go';
  return null;
}

function buildScriptCheck(pm: PackageManager, scriptName: string): VerificationCheck {
  if (pm === 'npm' || pm === 'pnpm' || pm === 'yarn' || pm === 'bun') {
    const args = pm === 'npm' && scriptName !== 'test' ? ['run', scriptName] : [scriptName];
    return { name: scriptName, command: pm, args };
  }
  return { name: scriptName, command: 'npm', args: ['run', scriptName] };
}

/** Analyzes a repository for languages, frameworks, monorepo workspaces, scripts, and suggested verification checks. */
export function analyzeRepository(rootPath: string): ProjectProfile {
  const hasGit = fs.existsSync(path.join(rootPath, '.git'));
  const packageManager = detectPackageManager(rootPath);
  const languages = new Set<string>();
  const frameworks = new Set<string>();
  const manifests: string[] = [];
  let workspaces: string[] = [];
  let scripts: Record<string, string> = {};
  const docs: string[] = [];
  const testDirs: string[] = [];
  const suggestedChecks: VerificationCheck[] = [];

  const pkgPath = path.join(rootPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    manifests.push('package.json');
    languages.add('javascript/typescript');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        workspaces?: string[] | { packages?: string[] };
      };
      if (pkg.scripts && typeof pkg.scripts === 'object') {
        scripts = pkg.scripts;
      }
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      for (const [dep, label] of KNOWN_FRAMEWORKS) {
        if (dep in allDeps) {
          frameworks.add(label);
        }
      }
      if (Array.isArray(pkg.workspaces)) {
        workspaces = pkg.workspaces;
      } else if (pkg.workspaces && Array.isArray(pkg.workspaces.packages)) {
        workspaces = pkg.workspaces.packages;
      }
    } catch {
      // Ignore malformed package.json during discovery
    }

    const pm = packageManager ?? 'npm';
    for (const candidate of ['typecheck', 'lint', 'build', 'test']) {
      if (scripts[candidate]) {
        suggestedChecks.push(buildScriptCheck(pm, candidate));
      }
    }
  }

  if (fs.existsSync(path.join(rootPath, 'pnpm-workspace.yaml'))) {
    manifests.push('pnpm-workspace.yaml');
  }
  if (fs.existsSync(path.join(rootPath, 'tsconfig.json'))) {
    manifests.push('tsconfig.json');
    languages.add('typescript');
  }
  if (fs.existsSync(path.join(rootPath, 'pyproject.toml'))) {
    manifests.push('pyproject.toml');
    languages.add('python');
    const pyText = fs.readFileSync(path.join(rootPath, 'pyproject.toml'), 'utf8');
    if (pyText.includes('fastapi')) frameworks.add('fastapi');
    if (pyText.includes('django')) frameworks.add('django');
    if (suggestedChecks.length === 0) {
      suggestedChecks.push({ name: 'pytest', command: 'pytest', args: [] });
    }
  }
  if (fs.existsSync(path.join(rootPath, 'Cargo.toml'))) {
    manifests.push('Cargo.toml');
    languages.add('rust');
    if (suggestedChecks.length === 0) {
      suggestedChecks.push({ name: 'cargo-test', command: 'cargo', args: ['test'] });
    }
  }
  if (fs.existsSync(path.join(rootPath, 'go.mod'))) {
    manifests.push('go.mod');
    languages.add('go');
    if (suggestedChecks.length === 0) {
      suggestedChecks.push({ name: 'go-test', command: 'go', args: ['test', './...'] });
    }
  }

  for (const docName of ['README.md', 'TASKS.md', 'CONTRIBUTING.md', 'CLAUDE.md', 'AGENTS.md']) {
    if (fs.existsSync(path.join(rootPath, docName))) {
      docs.push(docName);
    }
  }
  if (fs.existsSync(path.join(rootPath, 'docs'))) {
    docs.push('docs/');
  }

  for (const testDir of ['test', 'tests', '__tests__', 'spec']) {
    if (fs.existsSync(path.join(rootPath, testDir))) {
      testDirs.push(testDir);
    }
  }

  return {
    hasGit,
    packageManager,
    languages: [...languages],
    frameworks: [...frameworks],
    manifests,
    workspaces,
    scripts,
    docs,
    testDirs,
    suggestedChecks,
  };
}

export class ProjectRegistry {
  private readonly repos;

  constructor(db: DatabaseSync) {
    this.repos = createRepositories(db);
  }

  registerProject(name: string, rootPath: string, description?: string): ProjectRecord {
    if (!fs.existsSync(rootPath)) {
      throw new ProjectRegistryError(`Project path does not exist: ${rootPath}`);
    }
    const stat = fs.statSync(rootPath);
    if (!stat.isDirectory()) {
      throw new ProjectRegistryError(`Project path is not a directory: ${rootPath}`);
    }

    const canonicalPath = fs.realpathSync(rootPath);
    const profile = analyzeRepository(canonicalPath);
    const existing = this.repos.projects.findByRootPath(canonicalPath);
    if (existing) {
      return this.repos.projects.updateProfile(existing.id, JSON.stringify(profile)) ?? existing;
    }

    return this.repos.projects.create({
      name,
      rootPath: canonicalPath,
      description: description ?? null,
      profileJson: JSON.stringify(profile),
    });
  }

  /** Initializes a repository for AFH: registers it, scaffolds .afh/config.json, and ensures .afh/ is gitignored. */
  initProject(rootPath: string, options?: { name?: string; description?: string }): InitProjectResult {
    const resolvedName = options?.name?.trim() || path.basename(path.resolve(rootPath));
    const project = this.registerProject(resolvedName, rootPath, options?.description);
    const profile = JSON.parse(project.profile_json ?? '{}') as ProjectProfile;

    const afhDir = path.join(project.root_path, '.afh');
    const configPath = path.join(afhDir, 'config.json');
    let createdConfig = false;

    if (!fs.existsSync(configPath)) {
      fs.mkdirSync(afhDir, { recursive: true });
      const initialConfig: ProjectConfigFile = {
        defaultAdapter: 'agy',
        defaultWorkspaceMode: 'worktree',
        defaultRetryBudget: 2,
        verificationChecks: profile.suggestedChecks ?? [],
      };
      fs.writeFileSync(configPath, JSON.stringify(initialConfig, null, 2) + '\n', 'utf8');
      createdConfig = true;
    }

    const gitignorePath = path.join(project.root_path, '.gitignore');
    // Only extend an existing .gitignore. Creating one would leave the repo
    // dirty immediately after `afh init` and block `afh land` until committed.
    if (fs.existsSync(gitignorePath)) {
      const current = fs.readFileSync(gitignorePath, 'utf8');
      const lines = current.split(/\r?\n/).map((l) => l.trim());
      if (!lines.includes('.afh/') && !lines.includes('.afh')) {
        const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
        fs.writeFileSync(gitignorePath, `${current}${prefix}.afh/\n`, 'utf8');
      }
    }

    return { project, profile, configPath, createdConfig };
  }

  getProject(id: string): ProjectRecord | undefined {
    return this.repos.projects.findById(id);
  }

  findByNameOrId(idOrName: string): ProjectRecord | undefined {
    const byId = this.repos.projects.findById(idOrName);
    if (byId) return byId;
    return this.repos.projects
      .list()
      .find((p) => p.name.toLowerCase() === idOrName.toLowerCase());
  }

  listProjects(): ProjectRecord[] {
    return this.repos.projects.list();
  }
}
