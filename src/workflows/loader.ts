import fs from 'node:fs';
import path from 'node:path';
import type { WorkflowRegistry } from './registry.js';
import type { SkillDefinition } from './types.js';

const MAX_SKILL_BYTES = 64 * 1024;

function isSafeRegularPath(rootRealPath: string, targetPath: string): fs.Stats | undefined {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(targetPath);
  } catch {
    return undefined;
  }
  if (lstat.isSymbolicLink()) {
    return undefined;
  }
  try {
    const resolved = fs.realpathSync(targetPath);
    const prefix = rootRealPath.endsWith(path.sep) ? rootRealPath : rootRealPath + path.sep;
    if (resolved !== rootRealPath && !resolved.startsWith(prefix)) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return lstat;
}

function loadSkillsFromDir(dirPath: string, registry: WorkflowRegistry): number {
  let dirLstat: fs.Stats;
  try {
    dirLstat = fs.lstatSync(dirPath);
  } catch {
    return 0;
  }
  if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) {
    return 0;
  }
  const rootRealPath = fs.realpathSync(dirPath);

  let loaded = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    const stat = isSafeRegularPath(rootRealPath, fullPath);
    if (!stat) continue;

    if (stat.isDirectory()) {
      const skillMd = path.join(fullPath, 'SKILL.md');
      const mdStat = isSafeRegularPath(rootRealPath, skillMd);
      if (mdStat && mdStat.isFile() && mdStat.size <= MAX_SKILL_BYTES) {
        const instructions = fs.readFileSync(skillMd, 'utf8').trim();
        if (instructions) {
          registry.registerSkill({
            name: entry.name,
            description: `Skill loaded from ${entry.name}/SKILL.md`,
            instructions,
          });
          loaded++;
        }
      }
      continue;
    }

    if (!stat.isFile() || stat.size > MAX_SKILL_BYTES) continue;

    if (entry.name.endsWith('.json')) {
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as SkillDefinition;
        if (parsed.name && parsed.instructions) {
          registry.registerSkill(parsed);
          loaded++;
        }
      } catch {
        // Ignore malformed skill file
      }
    } else if (entry.name.endsWith('.md')) {
      const name = path.basename(entry.name, '.md');
      const instructions = fs.readFileSync(fullPath, 'utf8').trim();
      if (instructions) {
        registry.registerSkill({
          name,
          description: `Custom skill loaded from ${entry.name}`,
          instructions,
        });
        loaded++;
      }
    }
  }
  return loaded;
}

/** Discovers and loads custom skills from global (~/.afh/skills) and project (<repo>/.afh/skills) directories. */
export function loadSkillsFromDisk(
  registry: WorkflowRegistry,
  homeDir: string,
  projectRoot?: string
): number {
  let count = loadSkillsFromDir(path.join(homeDir, 'skills'), registry);
  if (projectRoot) {
    count += loadSkillsFromDir(path.join(projectRoot, '.afh', 'skills'), registry);
  }
  return count;
}
