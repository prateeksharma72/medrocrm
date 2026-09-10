import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { UnauthenticatedError } from '../errors/problem.js';
import { isUuid, newId, type Uuid } from '../ids/uuidv7.js';
import { runInTenantContext } from './tenant-context.js';

/**
 * Opens the tenant scope for the rest of the request (TAD 2.3).
 *
 * Runs after authentication, and reads the tenant from the *verified* JWT
 * claims that the Passport strategy attached to the request — never from a
 * header or a query parameter, which a caller controls. Getting that wrong is
 * how cross-tenant reads happen.
 *
 * Everything downstream (`next()` and every await inside it) executes inside
 * the AsyncLocalStorage scope, so services never receive a tenant argument and
 * so cannot be called without one.
 */
export interface AuthenticatedPrincipal {
  readonly tenantId: string;
  readonly userId: string;
}

/**
 * What the Passport strategy attaches. Declared as our own type rather than by
 * augmenting Express globally: a global augmentation would let any handler
 * anywhere read `request.principal` as if it were always present, and the
 * whole point is that it is only there after authentication has run.
 */
export interface RequestWithPrincipal extends Request {
  principal?: AuthenticatedPrincipal;
}

@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  use(request: RequestWithPrincipal, _response: Response, next: NextFunction): void {
    const principal = request.principal;

    if (!principal || !isUuid(principal.tenantId) || !isUuid(principal.userId)) {
      // No verified principal means no tenant. Refuse rather than guess: a
      // default tenant here would be a cross-tenant leak waiting to happen.
      throw new UnauthenticatedError('A valid access token is required.');
    }

    runInTenantContext(
      {
        tenantId: principal.tenantId as Uuid,
        userId: principal.userId as Uuid,
        correlationId: correlationIdOf(request),
        source: `${request.method} ${request.path}`,
      },
      () => next(),
    );
  }
}

/**
 * Reuses the gateway's trace id where there is one, so an event published by
 * this request can be traced back to it, and the whole causation chain shares
 * one identifier (TAD 5.1).
 */
function correlationIdOf(request: Request): Uuid {
  const header = request.header('x-correlation-id');
  return isUuid(header) ? (header as Uuid) : newId();
}
