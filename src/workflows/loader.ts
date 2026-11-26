import fs from 'node:fs';
import path from 'node:path';
import type { WorkflowRegistry } from './registry.js';
import type { SkillDefinition } from './types.js';

function loadSkillsFromDir(dirPath: string, registry: WorkflowRegistry): number {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    return 0;
  }

  let loaded = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(dirPath, entry.name);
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
