import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { createRepositories } from '../db/repositories.js';
import type { ProjectRecord } from '../db/types.js';

export interface ProjectProfile {
  hasGit: boolean;
  languages: string[];
  manifests: string[];
  scripts: Record<string, string>;
  docs: string[];
  testDirs: string[];
}

export class ProjectRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectRegistryError';
  }
}

export function analyzeRepository(rootPath: string): ProjectProfile {
  const hasGit = fs.existsSync(path.join(rootPath, '.git'));
  const languages = new Set<string>();
  const manifests: string[] = [];
  let scripts: Record<string, string> = {};
  const docs: string[] = [];
  const testDirs: string[] = [];

  const pkgPath = path.join(rootPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    manifests.push('package.json');
    languages.add('javascript/typescript');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
      };
      if (pkg.scripts && typeof pkg.scripts === 'object') {
        scripts = pkg.scripts;
      }
    } catch {
      // Ignore malformed package.json during discovery
    }
  }

  if (fs.existsSync(path.join(rootPath, 'tsconfig.json'))) {
    manifests.push('tsconfig.json');
    languages.add('typescript');
  }
  if (fs.existsSync(path.join(rootPath, 'pyproject.toml'))) {
    manifests.push('pyproject.toml');
    languages.add('python');
  }
  if (fs.existsSync(path.join(rootPath, 'Cargo.toml'))) {
    manifests.push('Cargo.toml');
    languages.add('rust');
  }
  if (fs.existsSync(path.join(rootPath, 'go.mod'))) {
    manifests.push('go.mod');
    languages.add('go');
  }

  for (const docName of ['README.md', 'TASKS.md', 'CONTRIBUTING.md']) {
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
    languages: [...languages],
    manifests,
    scripts,
    docs,
    testDirs,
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
    const existing = this.repos.projects.findByRootPath(canonicalPath);
    if (existing) {
      return existing;
    }

    const profile = analyzeRepository(canonicalPath);
    return this.repos.projects.create({
      name,
      rootPath: canonicalPath,
      description: description ?? null,
      profileJson: JSON.stringify(profile),
    });
  }

  getProject(id: string): ProjectRecord | undefined {
    return this.repos.projects.findById(id);
  }

  listProjects(): ProjectRecord[] {
    return this.repos.projects.list();
  }
}
