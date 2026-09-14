import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { isUuid, newId, type Uuid } from '../ids/uuidv7.js';
import { runInTenantContext } from './tenant-context.js';

/**
 * Opens the tenant scope for the rest of the request (TAD 2.3, ADR-05).
 *
 * **An interceptor, not middleware.** Nest runs middleware before guards, so a
 * middleware here would need the authenticated principal before authentication
 * had happened — it would reject every request, including the valid ones.
 * Interceptors run after guards, which is precisely when the principal exists.
 *
 * The tenant comes from the verified access token (via the guard), never from a
 * header or a query parameter. Getting that wrong is how cross-tenant reads
 * happen.
 *
 * The handler observable is *subscribed* inside the AsyncLocalStorage scope.
 * Merely creating it inside is not enough: the work happens on subscription,
 * and if that occurred outside, every query in the handler would throw
 * `MissingTenantContextError`. Values are forwarded as they arrive rather than
 * collapsed to the last one, so a streaming response (the notification SSE
 * stream, FR-13.1) flows instead of waiting for a completion that never comes.
 *
 * A request with no principal is passed straight through. That is not a hole:
 * it only happens on `@Public()` routes, and those either open their own scope
 * (login, refresh) or touch no tenant data at all (health). Any handler that
 * reaches the database without a scope still throws.
 */
@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const principal = request.user;

    if (!principal) return next.handle();

    const scope = {
      tenantId: principal.tenantId,
      userId: principal.userId,
      correlationId: correlationIdOf(request),
      source: `${request.method} ${request.path}`,
    };

    // The returned subscription is the teardown: a closed client ends the handler's stream.
    return new Observable<unknown>((subscriber) =>
      runInTenantContext(scope, () => next.handle().subscribe(subscriber)),
    );
  }
}

/**
 * What the authentication guard attaches. Declared here rather than as a global
 * Express augmentation: a global one would let any handler read `request.user`
 * as if it were always present, and the whole point is that it is only there
 * after authentication has run.
 */
interface RequestWithPrincipal extends Request {
  user?: { tenantId: Uuid; userId: Uuid };
}

/**
 * Reuses the gateway's trace id where there is one, so an event published by
 * this request can be traced back to it and the whole causation chain shares
 * one identifier (TAD 5.1).
 */
function correlationIdOf(request: Request): Uuid {
  const header = request.header('x-correlation-id');
  return isUuid(header) ? (header as Uuid) : newId();
}
