#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { AdapterRegistry } from '../adapters/registry.js';
import { loadConfig, ConfigError } from '../core/config.js';
import { Logger } from '../core/logger.js';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrator.js';
import { getBoolFlag, parseArgs } from './args.js';
import {
  handleApprove,
  handleAuto,
  handleInit,
  handleIntake,
  handleLogs,
  handleMcp,
  handleMemory,
  handleNext,
  handlePlan,
  handleProject,
  handleReport,
  handleResume,
  handleRunOrQuick,
  handleStatus,
  handleStop,
  handleTask,
  handleUi,
  handleVerify,
  handleWorkflow,
  handleWorkspaceOp,
  type CliContext,
} from './commands.js';

const VERSION = '0.1.0';

function printHelp(): void {
  process.stdout.write(`afh v${VERSION} — AlaminFlow Engineering Harness

Usage:
  afh <command> [options]

Setup & Projects:
  init [--name <name>]                 Initialize current repo (.afh/config.json)
  project add|list|show|analyze        Manage registered repositories

Tasks & Execution:
  intake <spec-file> [--dry-run]       Decompose an approved spec/plan into tasks & dependencies
  task create|list|show|cancel|depend  Manage bounded tasks & dependencies
  plan <taskId>                        Analyze context & plan verification checks
  next                                 Show the next ready task (dependencies satisfied)
  run [taskId] [options]               Run task (omit taskId to auto-run next ready task)
  auto [--limit N] [--land] [--commit] Run all ready tasks in sequence until done or failure
  quick "<prompt>" [options]           Create and run a bounded task in one command
  resume <runId>                       Resume an interrupted or failed run
  stop <runId>                         Stop an active run
  verify [--project <name>]            Run verification checks standalone

Worktrees & Safety:
  diff <runId>                         Inspect git diff inside run's worktree
  land <runId> [--force]               Apply worktree changes to repo and clean up
  discard <runId>                      Discard worktree changes and clean up
  approve list|accept|deny             Manage pending policy approvals

Knowledge, Logs & UI:
  memory add|approve|search|list|delete  Manage project knowledge & conventions
  workflow list|show                     List workflows and loaded skills
  mcp list|add|remove|sync               Manage MCP servers & sync to runtime config
  logs [taskId]                          Show recent event logs
  report <runId>                         Print Markdown run report
  status                                 Show system metrics
  doctor                                 Verify DB, migrations, and installed agent runtimes
  ui [--port 4310]                       Start local web dashboard (127.0.0.1)
  help | version                         Show help or version

Global Options:
  --json                                 Format output as JSON
`);
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  const command = args.positionals[0] ?? 'help';
  const json = getBoolFlag(args.flags, 'json');

  if (command === '--help' || command === '-h' || command === 'help' || getBoolFlag(args.flags, 'help') || getBoolFlag(args.flags, 'h')) {
    printHelp();
    return 0;
  }

  if (command === '--version' || command === '-v' || command === 'version' || getBoolFlag(args.flags, 'version') || getBoolFlag(args.flags, 'v')) {
    process.stdout.write(`afh v${VERSION}\n`);
    return 0;
  }

  const cwd = process.cwd();
  let config;
  try {
    config = loadConfig(process.env, cwd);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configuration error: ${err.message}\n`);
      return 2;
    }
    throw err;
  }

  const logger = new Logger({ level: config.logLevel, json: config.logJson });
  const db = openDatabase(config.dbPath);

  try {
    const applied = runMigrations(db);

    if (command === 'doctor') {
      const runtimes = await new AdapterRegistry().detectAll();
      if (json) {
        process.stdout.write(
          JSON.stringify(
            {
              homeDir: config.homeDir,
              dbPath: config.dbPath,
              defaultAdapter: config.defaultAdapter,
              defaultWorkspaceMode: config.defaultWorkspaceMode,
              newlyAppliedMigrations: applied.length,
              runtimes,
            },
            null,
            2
          ) + '\n'
        );
      } else {
        logger.info('AFH doctor check passed', {
          homeDir: config.homeDir,
          dbPath: config.dbPath,
          defaultAdapter: config.defaultAdapter,
          newlyAppliedMigrations: applied.length,
        });
        for (const r of runtimes) {
          process.stdout.write(
            `  runtime ${r.name}: ${r.available ? `available (${r.version ?? 'ok'})` : 'not found'}\n`
          );
        }
      }
      return 0;
    }

    const ctx: CliContext = { db, config, cwd, args, json };

    switch (command) {
      case 'init':
        return await handleInit(ctx);
      case 'intake':
        return await handleIntake(ctx);
      case 'project':
        return await handleProject(ctx);
      case 'task':
        return await handleTask(ctx);
      case 'plan':
        return await handlePlan(ctx);
      case 'next':
        return await handleNext(ctx);
      case 'run':
        return await handleRunOrQuick(ctx, false);
      case 'auto':
        return await handleAuto(ctx);
      case 'quick':
        return await handleRunOrQuick(ctx, true);
      case 'resume':
        return await handleResume(ctx);
      case 'stop':
        return await handleStop(ctx);
      case 'verify':
        return await handleVerify(ctx);
      case 'diff':
        return await handleWorkspaceOp(ctx, 'diff');
      case 'land':
        return await handleWorkspaceOp(ctx, 'land');
      case 'discard':
        return await handleWorkspaceOp(ctx, 'discard');
      case 'approve':
        return await handleApprove(ctx);
      case 'memory':
        return await handleMemory(ctx);
      case 'workflow':
        return await handleWorkflow(ctx);
      case 'mcp':
        return await handleMcp(ctx);
      case 'logs':
        return await handleLogs(ctx);
      case 'report':
        return await handleReport(ctx);
      case 'status':
        return await handleStatus(ctx);
      case 'ui':
        return await handleUi(ctx);
      default:
        process.stderr.write(`Unknown command: ${command}\n`);
        printHelp();
        return 1;
    }
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  } finally {
    db.close();
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;

if (isDirectRun) {
  runCli().then((code) => {
    process.exitCode = code;
  });
}
