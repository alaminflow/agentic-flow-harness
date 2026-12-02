#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AdapterRegistry } from '../adapters/registry.js';
import { loadConfig, ConfigError } from '../core/config.js';
import { Logger } from '../core/logger.js';
import { reconcileDoctor } from '../core/orchestrator.js';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrator.js';
import { findUnknownFlags, getBoolFlag, parseArgs } from './args.js';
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
  handleTrust,
  handleUi,
  handleUndo,
  handleVerify,
  handleWorkflow,
  handleWorkspaceOp,
  type CliContext,
} from './commands.js';

const VERSION = '0.2.0';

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
  land <runId> [--force] [--commit]    Apply worktree changes to repo and clean up
  undo <runId>                         Revert a landed commit for a run
  discard <runId>                      Discard worktree changes and clean up
  approve list|accept|deny             Manage pending policy approvals

Knowledge, Logs & UI:
  memory add|approve|search|list|delete  Manage project knowledge & conventions
  workflow list|show                     List workflows and loaded skills
  mcp list|add|remove|sync               Manage MCP servers & sync to runtime config
  logs [taskId]                          Show recent event logs
  report <runId>                         Print Markdown run report
  status                                 Show system metrics
  doctor [--fix]                         Verify DB, migrations, and installed agent runtimes
  audit                                  Audit current repo for AI-harness readiness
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

  const unknownFlags = findUnknownFlags(args.flags);
  if (unknownFlags.length > 0) {
    process.stderr.write(`Unknown flag(s): ${unknownFlags.map((f) => `--${f}`).join(', ')}\n`);
    return 2;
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
    process.stderr.write(`Configuration error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  let db: ReturnType<typeof openDatabase>;
  let applied: number[] = [];

  try {
    db = openDatabase(config.dbPath);
    applied = runMigrations(db);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (command === 'doctor') {
      if (json) {
        process.stdout.write(JSON.stringify({ ok: false, dbPath: config.dbPath, error: msg }, null, 2) + '\n');
      } else {
        process.stderr.write(`AFH Doctor Report\n  DB (${config.dbPath}): FAIL (${msg})\n`);
      }
      return 1;
    }
    process.stderr.write(`Database error (${config.dbPath}): ${msg}\n`);
    return 1;
  }

  const logger = new Logger({ level: config.logLevel, json: config.logJson });

  try {

    if (command === 'audit') {
      const cwd = process.cwd();
      const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
      checks.push({
        name: 'git',
        ok: fs.existsSync(path.join(cwd, '.git')),
        detail: fs.existsSync(path.join(cwd, '.git')) ? 'Git repository detected' : 'Missing .git directory',
      });
      checks.push({
        name: 'afh_init',
        ok: fs.existsSync(path.join(cwd, '.afh', 'config.json')),
        detail: fs.existsSync(path.join(cwd, '.afh', 'config.json')) ? '.afh/config.json present' : 'Run "afh init" to initialize',
      });
      const hasInstructions = fs.existsSync(path.join(cwd, 'AGENTS.md')) || fs.existsSync(path.join(cwd, 'CLAUDE.md'));
      checks.push({
        name: 'repo_instructions',
        ok: hasInstructions,
        detail: hasInstructions ? 'AGENTS.md / CLAUDE.md found' : 'Add AGENTS.md or CLAUDE.md for repo-native rules',
      });
      const gitignorePath = path.join(cwd, '.gitignore');
      const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
      const ignoresArtifacts = gitignore.includes('node_modules') && gitignore.includes('dist');
      checks.push({
        name: 'gitignore',
        ok: ignoresArtifacts,
        detail: ignoresArtifacts ? '.gitignore excludes node_modules and dist' : 'Ensure .gitignore excludes node_modules and dist',
      });
      const pkgPath = path.join(cwd, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
        const scripts = pkg.scripts ?? {};
        const hasVerifyScripts = Boolean(scripts.typecheck && scripts.lint && scripts.test);
        checks.push({
          name: 'verify_scripts',
          ok: hasVerifyScripts,
          detail: hasVerifyScripts ? 'typecheck, lint, and test scripts present' : 'Add typecheck, lint, and test scripts in package.json',
        });
      }
      if (Boolean(args.flags['json'])) {
        process.stdout.write(`${JSON.stringify({ cwd, checks }, null, 2)}\n`);
      } else {
        for (const c of checks) {
          process.stdout.write(`  ${c.ok ? '[PASS]' : '[WARN]'} ${c.name}: ${c.detail}\n`);
        }
      }
      return 0;
    }

    if (command === 'doctor') {
      const fix = getBoolFlag(args.flags, 'fix');
      const fixActions = fix ? await reconcileDoctor(db, config.homeDir) : undefined;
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
              ...(fixActions !== undefined ? { fixActions } : {}),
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
        if (fixActions !== undefined) {
          if (fixActions.length === 0) {
            process.stdout.write('  fix: no stale runs, orphan PIDs, or missing workspaces found.\n');
          } else {
            for (const a of fixActions) {
              process.stdout.write(`  fix [${a.type}]: ${a.detail}\n`);
            }
          }
        }
      }
      return 0;
    }

    const ctx: CliContext = { db, config, cwd, args, json };

    switch (command) {
      case 'init':
        return await handleInit(ctx);
      case 'trust':
        return await handleTrust(ctx);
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
      case 'undo':
        return await handleUndo(ctx);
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
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(0);
  });
  runCli().then((code) => {
    process.exitCode = code;
  });
}
