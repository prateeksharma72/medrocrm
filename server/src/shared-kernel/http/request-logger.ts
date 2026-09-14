import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { currentRequestId } from './request-context.js';

/**
 * A Nest logger that stamps the request id on every line (NFR-04).
 *
 * JSON in production, so Loki can index `requestId` as a field; readable text
 * locally. Outside a request (boot, workers) there is no id and none is
 * invented — a fake id would join unrelated lines in a search.
 */
export class RequestAwareLogger extends ConsoleLogger {
  constructor(options: { json: boolean; logLevels?: LogLevel[] }) {
    super({
      json: options.json,
      ...(options.logLevels ? { logLevels: options.logLevels } : {}),
    });
  }

  override log(message: unknown, ...rest: unknown[]): void {
    super.log(this.tag(message), ...rest);
  }

  override error(message: unknown, ...rest: unknown[]): void {
    super.error(this.tag(message), ...rest);
  }

  override warn(message: unknown, ...rest: unknown[]): void {
    super.warn(this.tag(message), ...rest);
  }

  override debug(message: unknown, ...rest: unknown[]): void {
    super.debug(this.tag(message), ...rest);
  }

  override verbose(message: unknown, ...rest: unknown[]): void {
    super.verbose(this.tag(message), ...rest);
  }

  private tag(message: unknown): unknown {
    const requestId = currentRequestId();
    if (!requestId) return message;
    if (message && typeof message === 'object' && !(message instanceof Error)) {
      return { requestId, ...(message as Record<string, unknown>) };
    }
    return `[req ${requestId}] ${message instanceof Error ? message.message : String(message)}`;
  }
}

/**
 * One access-log line per request, written when the response finishes, so
 * even a request that logs nothing else is findable by its id.
 */
export function accessLogMiddleware(logger: RequestAwareLogger) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const started = process.hrtime.bigint();
    response.on('finish', () => {
      logger.log(
        {
          msg: 'request',
          method: request.method,
          // The path, never the query string: a query can carry a search term
          // that is a customer's name or email.
          path: request.path,
          status: response.statusCode,
          durationMs: Number((process.hrtime.bigint() - started) / 1_000_000n),
        },
        'http',
      );
    });
    next();
  };
}
