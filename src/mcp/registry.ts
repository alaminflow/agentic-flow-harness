import fs from 'node:fs';
import path from 'node:path';

export interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  disabled?: boolean;
  description?: string;
}

export interface McpConfigFile {
  mcpServers: Record<string, McpServerConfig>;
}

export const MCP_TEMPLATES: Record<string, McpServerConfig> = {
  context7: {
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp'],
    description: 'Live, version-accurate library & framework documentation',
  },
  playwright: {
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    description: 'Browser automation & E2E UI verification',
  },
  postgres: {
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://readonly_user:pass@localhost:5432/mydb'],
    description: 'Read-only PostgreSQL schema & query inspector',
  },
  sqlite: {
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sqlite', '--db-path', './dev.sqlite'],
    description: 'Local SQLite database inspector',
  },
  github: {
    command: 'docker',
    args: ['run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'ghcr.io/github/github-mcp-server'],
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${GITHUB_PERSONAL_ACCESS_TOKEN}' },
    description: 'GitHub issues, PRs & CI logs',
  },
};

function readMcpFile(filePath: string): McpConfigFile {
  if (!fs.existsSync(filePath)) {
    return { mcpServers: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<McpConfigFile>;
    if (parsed && typeof parsed === 'object' && parsed.mcpServers && typeof parsed.mcpServers === 'object') {
      return { mcpServers: parsed.mcpServers };
    }
    return { mcpServers: {} };
  } catch {
    return { mcpServers: {} };
  }
}

function writeMcpFile(filePath: string, data: McpConfigFile): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export class McpRegistry {
  constructor(
    private readonly homeDir: string,
    private readonly projectRoot?: string
  ) {}

  private globalPath(): string {
    return path.join(this.homeDir, 'mcp.json');
  }

  private projectPath(): string | undefined {
    return this.projectRoot ? path.join(this.projectRoot, '.afh', 'mcp.json') : undefined;
  }

  /** Returns merged enabled + disabled MCP servers (project overrides global). */
  listServers(): Record<string, McpServerConfig> {
    const globalCfg = readMcpFile(this.globalPath());
    const projPath = this.projectPath();
    const projCfg = projPath ? readMcpFile(projPath) : { mcpServers: {} };
    return {
      ...globalCfg.mcpServers,
      ...projCfg.mcpServers,
    };
  }

  listEnabledServers(): Array<{ name: string; config: McpServerConfig }> {
    return Object.entries(this.listServers())
      .filter(([, cfg]) => !cfg.disabled)
      .map(([name, config]) => ({ name, config }));
  }

  addServer(name: string, config: McpServerConfig, scope: 'global' | 'project' = 'global'): string {
    const targetPath = scope === 'project' ? this.projectPath() : this.globalPath();
    if (!targetPath) {
      throw new Error('Cannot add project-scoped MCP server without a project root.');
    }
    const current = readMcpFile(targetPath);
    current.mcpServers[name] = config;
    writeMcpFile(targetPath, current);
    return targetPath;
  }

  addFromTemplate(templateName: string, scope: 'global' | 'project' = 'global'): string {
    const tpl = MCP_TEMPLATES[templateName];
    if (!tpl) {
      throw new Error(
        `Unknown MCP template "${templateName}". Available: ${Object.keys(MCP_TEMPLATES).join(', ')}`
      );
    }
    return this.addServer(templateName, { ...tpl }, scope);
  }

  removeServer(name: string, scope: 'global' | 'project' = 'global'): boolean {
    const targetPath = scope === 'project' ? this.projectPath() : this.globalPath();
    if (!targetPath || !fs.existsSync(targetPath)) return false;
    const current = readMcpFile(targetPath);
    if (!(name in current.mcpServers)) return false;
    delete current.mcpServers[name];
    writeMcpFile(targetPath, current);
    return true;
  }

  /** Merges enabled AFH MCP servers into a target runtime config (e.g. ~/.gemini/config/mcp_config.json) without removing existing servers. */
  syncToRuntimeConfig(
    targetConfigPath: string,
    options: { includeProject?: boolean } = {}
  ): { synced: string[]; targetPath: string } {
    const existing = readMcpFile(targetConfigPath);
    const enabled = options.includeProject
      ? this.listEnabledServers()
      : Object.entries(readMcpFile(this.globalPath()).mcpServers)
          .filter(([, cfg]) => !cfg.disabled)
          .map(([name, config]) => ({ name, config }));
    const synced: string[] = [];

    for (const { name, config } of enabled) {
      const { description: _desc, disabled: _dis, ...runtimeEntry } = config;
      existing.mcpServers[name] = runtimeEntry;
      synced.push(name);
    }

    writeMcpFile(targetConfigPath, existing);
    return { synced, targetPath: targetConfigPath };
  }
}
