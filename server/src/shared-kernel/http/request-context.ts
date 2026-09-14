import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { newId } from '../ids/uuidv7.js';

/**
 * The request id (NFR-04, TAD 5.1): one identifier on the response header, on
 * every log line the request produces, and on the error document.
 *
 * Separate from the tenant context on purpose. The tenant scope opens only
 * after authentication; the request id has to exist before it, so that a
 * rejected login or a rate-limited call is still traceable.
 *
 * An incoming `x-request-id` is honoured when it looks like an id — the load
 * balancer sets one — and replaced when it does not, so a caller cannot inject
 * newlines or megabytes into every log line we write.
 */
export const REQUEST_ID_HEADER = 'x-request-id';
const ACCEPTABLE = /^[A-Za-z0-9._-]{8,128}$/;

interface RequestContext {
  readonly requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

export function requestIdMiddleware(request: Request, response: Response, next: NextFunction): void {
  const incoming = request.header(REQUEST_ID_HEADER);
  const requestId = incoming && ACCEPTABLE.test(incoming) ? incoming : newId();

  // Written onto the request too, so the error filter can read it without
  // depending on AsyncLocalStorage having survived every await in between.
  request.headers[REQUEST_ID_HEADER] = requestId;
  response.setHeader(REQUEST_ID_HEADER, requestId);
  storage.run({ requestId }, () => next());
}
