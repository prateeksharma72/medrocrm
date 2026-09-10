import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  AppError,
  PROBLEM_CONTENT_TYPE,
  RateLimitedError,
  type FieldError,
  type ProblemDocument,
} from './problem.js';

/**
 * Turns every thrown thing into an RFC 9457 document (TAD 2.9).
 *
 * Three rules it exists to enforce:
 *  1. One response shape. A client parses errors one way, whether the failure
 *     came from our domain, from Nest, or from an unhandled throw.
 *  2. 5xx details never reach the client. An unexpected error may carry a
 *     connection string or a row of customer data in its message; the client
 *     gets a trace id and the detail goes to the log.
 *  3. Zod failures become field errors, so the SPA can attach each one to the
 *     control that produced it.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request>();

    const traceId = this.traceIdOf(request);
    const problem = this.toProblem(exception, request, traceId);

    if (problem.status >= 500) {
      this.logger.error(
        { traceId, path: request.url, err: exception },
        'Unhandled error',
      );
    }

    if (exception instanceof RateLimitedError) {
      response.setHeader('Retry-After', String(exception.retryAfterSeconds));
    }

    response
      .status(problem.status)
      .setHeader('Content-Type', PROBLEM_CONTENT_TYPE)
      .json(problem);
  }

  private toProblem(
    exception: unknown,
    request: Request,
    traceId: string | undefined,
  ): ProblemDocument {
    const instance = request.url;

    if (exception instanceof AppError) {
      return {
        type: exception.problemType,
        title: exception.title,
        status: exception.status,
        // A 5xx AppError (MissingTenantContextError) still hides its detail.
        ...(exception.status < 500 ? { detail: exception.message } : {}),
        instance,
        ...(traceId ? { traceId } : {}),
        ...(exception.fieldErrors?.length
          ? { errors: exception.fieldErrors }
          : {}),
      };
    }

    if (exception instanceof ZodError) {
      return {
        type: 'https://errors.medro.dev/crm/validation-failed',
        title: 'Request validation failed',
        status: 400,
        detail: 'One or more fields are invalid.',
        instance,
        ...(traceId ? { traceId } : {}),
        errors: toFieldErrors(exception),
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const detail =
        typeof body === 'string'
          ? body
          : ((body as { message?: unknown }).message ?? exception.message);

      return {
        type: `https://errors.medro.dev/crm/http-${status}`,
        title: exception.name.replace(/Exception$/, ''),
        status,
        ...(status < 500
          ? { detail: Array.isArray(detail) ? detail.join('; ') : String(detail) }
          : {}),
        instance,
        ...(traceId ? { traceId } : {}),
      };
    }

    return {
      type: 'https://errors.medro.dev/crm/internal',
      title: 'Internal server error',
      status: 500,
      instance,
      ...(traceId ? { traceId } : {}),
    };
  }

  /** W3C trace context, falling back to the gateway request id (TAD 2.3). */
  private traceIdOf(request: Request): string | undefined {
    const traceparent = request.header('traceparent');
    if (traceparent) {
      const parts = traceparent.split('-');
      if (parts.length >= 3 && parts[1]) return parts[1];
    }
    return request.header('x-request-id') ?? undefined;
  }
}

export function toFieldErrors(error: ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || '(root)',
    code: issue.code,
    detail: issue.message,
  }));
}
