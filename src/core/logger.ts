import { redactSecrets, redactValue } from './redact.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  context?: Record<string, unknown>;
}

export class Logger {
  private readonly minLevel: LogLevel;
  private readonly json: boolean;

  constructor(options?: { level?: LogLevel; json?: boolean }) {
    this.minLevel = options?.level ?? 'info';
    this.json = options?.json ?? false;
  }

  debug(message: string, context?: Record<string, unknown>): void {
    this.log('debug', message, context);
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.log('info', message, context);
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.log('warn', message, context);
  }

  error(message: string, context?: Record<string, unknown>): void {
    this.log('error', message, context);
  }

  private log(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[this.minLevel]) {
      return;
    }

    const safeContext =
      context && Object.keys(context).length > 0
        ? (redactValue(context) as Record<string, unknown>)
        : undefined;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message: redactSecrets(message),
      ...(safeContext ? { context: safeContext } : {}),
    };

    const line = this.json
      ? JSON.stringify(entry)
      : `[${entry.timestamp}] ${level.toUpperCase()}: ${entry.message}${entry.context ? ` ${JSON.stringify(entry.context)}` : ''}`;

    if (level === 'error' || level === 'warn') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }
  }
}
