import { redact, type RedactOptions } from './redact';

/** Everything written to the Output channel is redacted, emails included. */
export const LOG_REDACTION: RedactOptions = { redactEmail: true };

export interface OutputChannelLike {
  appendLine(value: string): void;
  show?(preserveFocus?: boolean): void;
  dispose?(): void;
}

export class Logger {
  constructor(
    private channel?: OutputChannelLike,
    private prefix: string = '[Switchyard]'
  ) {}

  info(...args: unknown[]): void {
    this.log('INFO', args);
  }

  warn(...args: unknown[]): void {
    this.log('WARN', args);
  }

  error(...args: unknown[]): void {
    this.log('ERROR', args);
  }

  debug(...args: unknown[]): void {
    this.log('DEBUG', args);
  }

  private static stringify(arg: unknown): string {
    if (typeof arg === 'string') return arg;
    if (arg instanceof Error) return arg.stack || arg.message;
    try {
      const json = JSON.stringify(arg);
      if (json !== undefined) return json;
    } catch {
      // circular or BigInt: fall through
    }
    return String(arg);
  }

  private log(level: string, args: unknown[]): void {
    const timestamp = new Date().toISOString();
    const formatted = args.map((arg) => redact(Logger.stringify(arg), LOG_REDACTION)).join(' ');

    const line = `${timestamp} ${this.prefix} [${level}] ${formatted}`;

    if (this.channel) {
      this.channel.appendLine(line);
    } else {
      if (level === 'ERROR') {
        console.error(line);
      } else if (level === 'WARN') {
        console.warn(line);
      } else {
        console.log(line);
      }
    }
  }
}
