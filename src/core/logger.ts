export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  ts: number;
  level: LogLevel;
  scope: string;
  msg: string;
  data?: unknown;
}

/**
 * Logs to stdout AND keeps the last N entries in memory so the web dashboard
 * can render a live copy-activity feed without a database.
 */
export class Logger {
  private buffer: LogEntry[] = [];
  private readonly max: number;

  constructor(max = 500) {
    this.max = max;
  }

  private push(level: LogLevel, scope: string, msg: string, data?: unknown) {
    const entry: LogEntry = { ts: Date.now(), level, scope, msg, data };
    this.buffer.push(entry);
    if (this.buffer.length > this.max) this.buffer.shift();
    const line = `[${new Date(entry.ts).toISOString()}] ${level.toUpperCase()} (${scope}) ${msg}`;
    if (level === "error") console.error(line, data ?? "");
    else if (level === "warn") console.warn(line, data ?? "");
    else console.log(line, data ?? "");
  }

  debug(scope: string, msg: string, data?: unknown) { this.push("debug", scope, msg, data); }
  info(scope: string, msg: string, data?: unknown) { this.push("info", scope, msg, data); }
  warn(scope: string, msg: string, data?: unknown) { this.push("warn", scope, msg, data); }
  error(scope: string, msg: string, data?: unknown) { this.push("error", scope, msg, data); }

  recent(limit = 100): LogEntry[] {
    return this.buffer.slice(-limit);
  }
}

export const logger = new Logger();
