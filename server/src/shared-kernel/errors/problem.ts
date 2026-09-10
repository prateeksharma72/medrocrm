/**
 * RFC 9457 problem+json (TAD 2.9).
 *
 * Every error the API returns has this shape, including the ones NestJS raises
 * on its own. Clients get a stable machine-readable `type` and, for validation
 * failures, a field-level `errors` array they can attach to form controls.
 */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** Base URI for our problem types; resolves to the public error reference. */
const TYPE_BASE = 'https://errors.medro.dev/crm';

export interface FieldError {
  /** Dotted path into the request body, e.g. `contact.emails.0` or `cf.region`. */
  readonly field: string;
  /** Stable machine code the SPA maps to a localised message. */
  readonly code: string;
  readonly detail: string;
}

export interface ProblemDocument {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail?: string;
  /** The request path. */
  readonly instance?: string;
  /** Trace id, so a user-reported error can be found in the logs. */
  readonly traceId?: string;
  readonly errors?: readonly FieldError[];
  readonly [extension: string]: unknown;
}

/**
 * Application errors carry their own HTTP status and problem type, so a service
 * can fail meaningfully without importing anything HTTP-shaped. The filter at
 * the edge turns these into documents.
 */
export abstract class AppError extends Error {
  abstract readonly status: number;
  abstract readonly problemType: string;
  abstract readonly title: string;
  readonly fieldErrors?: readonly FieldError[];

  constructor(detail: string, options?: { cause?: unknown }) {
    super(detail, options as ErrorOptions);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  readonly status = 400;
  readonly problemType = `${TYPE_BASE}/validation-failed`;
  readonly title = 'Request validation failed';
  override readonly fieldErrors: readonly FieldError[];

  constructor(fieldErrors: readonly FieldError[], detail = 'One or more fields are invalid.') {
    super(detail);
    this.fieldErrors = fieldErrors;
  }
}

/**
 * A write that tried to set a field the role cannot see (TAD 2.5). Deliberately
 * 400 and not 403: the response must not confirm the field exists.
 */
export class HiddenFieldWriteError extends AppError {
  readonly status = 400;
  readonly problemType = `${TYPE_BASE}/unknown-field`;
  readonly title = 'Unknown field';

  constructor(field: string) {
    super(`Unknown field: ${field}`);
  }
}

export class UnauthenticatedError extends AppError {
  readonly status = 401;
  readonly problemType = `${TYPE_BASE}/unauthenticated`;
  readonly title = 'Authentication required';
}

export class ForbiddenError extends AppError {
  readonly status = 403;
  readonly problemType = `${TYPE_BASE}/forbidden`;
  readonly title = 'Not permitted';
}

export class NotFoundError extends AppError {
  readonly status = 404;
  readonly problemType = `${TYPE_BASE}/not-found`;
  readonly title = 'Resource not found';

  constructor(what: string, id?: string) {
    super(id ? `${what} ${id} does not exist.` : `${what} does not exist.`);
  }
}

export class ConflictError extends AppError {
  readonly status = 409;
  readonly problemType = `${TYPE_BASE}/conflict`;
  readonly title = 'Conflicting state';
}

/** An illegal state-machine transition, e.g. lead New to Converted (FR-02.6). */
export class IllegalTransitionError extends AppError {
  readonly status = 409;
  readonly problemType = `${TYPE_BASE}/illegal-transition`;
  readonly title = 'Illegal state transition';

  constructor(entity: string, from: string, to: string) {
    super(`A ${entity} cannot move from ${from} to ${to}.`);
  }
}

export class RateLimitedError extends AppError {
  readonly status = 429;
  readonly problemType = `${TYPE_BASE}/rate-limited`;
  readonly title = 'Rate limit exceeded';

  constructor(readonly retryAfterSeconds: number) {
    super(`Too many requests. Retry after ${retryAfterSeconds}s.`);
  }
}

/**
 * Raised when code reaches the database with no tenant in scope. It is a
 * programming error, never a user error, so it is 500 and its detail is not
 * echoed to the client.
 */
export class MissingTenantContextError extends AppError {
  readonly status = 500;
  readonly problemType = `${TYPE_BASE}/internal`;
  readonly title = 'Internal server error';

  constructor(operation: string) {
    super(
      `Refusing to run "${operation}" with no tenant in scope. ` +
        'Every query must run inside runInTenantContext or a system task ' +
        'that names its tenant (ADR-05).',
    );
  }
}
