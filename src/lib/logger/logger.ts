import {injectable} from 'tsyringe';

type LogLevel = 'info' | 'error' | 'warn' | 'debug';

// Structured-JSON logger. One line per event. Never log passwords, tokens,
// secrets, clinical data, or PII (see CLAUDE.md §8).
@injectable()
export class Logger {
  log(level: LogLevel, message: string, metadata: Record<string, unknown> = {}) {
    const logObject = {
      level,
      message,
      timestamp: new Date().toISOString(),
      ...metadata,
    };
    // Sink is stdout; a real deployment ships these to a log aggregator.
    console.log(JSON.stringify(logObject));
  }

  info(message: string, metadata: Record<string, unknown> = {}) {
    this.log('info', message, metadata);
  }

  error(message: string, metadata: Record<string, unknown> = {}) {
    this.log('error', message, metadata);
  }

  warn(message: string, metadata: Record<string, unknown> = {}) {
    this.log('warn', message, metadata);
  }

  debug(message: string, metadata: Record<string, unknown> = {}) {
    this.log('debug', message, metadata);
  }
}

// Shared singleton for non-DI call sites (middleware, bootstrap).
export const logger = new Logger();
