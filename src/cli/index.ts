#!/usr/bin/env node
import { loadConfig, ConfigError } from '../core/config.js';
import { Logger } from '../core/logger.js';
import { MetricsCollector } from '../core/metrics.js';
import { ProjectRegistry } from '../core/project-registry.js';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrator.js';

const VERSION = '0.1.0';

function printHelp(): void {
  process.stdout.write(`afh v${VERSION} — AlaminFlow Engineering Harness

Usage:
  afh <command> [options]

Commands:
  doctor     Verify configuration, SQLite database, and migrations
  status     Show system metrics from SQLite
  projects   List registered projects
  help       Show this help message
  version    Show version
`);
}

export function runCli(argv: string[] = process.argv.slice(2)): number {
  const command = argv[0] ?? 'help';

  if (command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return 0;
  }

  if (command === '--version' || command === '-v' || command === 'version') {
    process.stdout.write(`afh v${VERSION}\n`);
    return 0;
  }

  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configuration error: ${err.message}\n`);
      return 2;
    }
    throw err;
  }

  const logger = new Logger({ level: config.logLevel, json: config.logJson });

  if (command === 'doctor') {
    const db = openDatabase(config.dbPath);
    try {
      const applied = runMigrations(db);
      logger.info('AFH doctor check passed', {
        homeDir: config.homeDir,
        dbPath: config.dbPath,
        newlyAppliedMigrations: applied.length,
      });
      return 0;
    } finally {
      db.close();
    }
  }

  if (command === 'status') {
    const db = openDatabase(config.dbPath);
    try {
      runMigrations(db);
      const metrics = new MetricsCollector(db).collect();
      process.stdout.write(JSON.stringify(metrics, null, 2) + '\n');
      return 0;
    } finally {
      db.close();
    }
  }

  if (command === 'projects') {
    const db = openDatabase(config.dbPath);
    try {
      runMigrations(db);
      const projects = new ProjectRegistry(db).listProjects();
      process.stdout.write(JSON.stringify(projects, null, 2) + '\n');
      return 0;
    } finally {
      db.close();
    }
  }

  process.stderr.write(`Unknown command: ${command}\n`);
  printHelp();
  return 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const exitCode = runCli();
  process.exitCode = exitCode;
}
