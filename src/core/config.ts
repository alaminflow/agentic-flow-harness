import path from 'node:path';
import os from 'node:os';
import type { LogLevel } from './logger.js';

export interface AfhConfig {
  homeDir: string;
  dbPath: string;
  logLevel: LogLevel;
  logJson: boolean;
}

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AfhConfig {
  const homeDir = env.AFH_HOME?.trim() || path.join(os.homedir(), '.afh');
  const dbPath = env.AFH_DB_PATH?.trim() || path.join(homeDir, 'afh.sqlite');

  const rawLevel = (env.AFH_LOG_LEVEL?.trim().toLowerCase() || 'info') as LogLevel;
  if (!VALID_LOG_LEVELS.has(rawLevel)) {
    throw new ConfigError(
      `Invalid AFH_LOG_LEVEL "${env.AFH_LOG_LEVEL}". Expected one of: debug, info, warn, error.`
    );
  }

  const logJson = env.AFH_LOG_JSON === '1' || env.AFH_LOG_JSON === 'true';

  return {
    homeDir,
    dbPath,
    logLevel: rawLevel,
    logJson,
  };
}
