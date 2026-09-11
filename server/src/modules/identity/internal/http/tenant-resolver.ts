import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { isUuid, newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';

/**
 * Resolves the tenant for the three unauthenticated routes (login, refresh,
 * accept-invite).
 *
 * Everywhere else the tenant comes from the verified token and
 * `TenantContextMiddleware` opens the scope. These routes run *before* a token
 * exists, so the tenant has to come from somewhere else — and that somewhere
 * must not be caller-controlled, or anyone could point a login at another
 * tenant's user table.
 *
 * In v1 there is exactly one tenant (FRD 2.4), so it comes from configuration.
 * When productisation arrives (Phase 3) this is the single place that changes:
 * it will resolve the tenant from the request *host*, which the client cannot
 * forge past DNS and TLS. Deliberately never from a header or a body field.
 */
@Injectable()
export class TenantResolver {
  constructor(private readonly defaultTenantId: Uuid) {}

  resolve(_request: Request): Uuid {
    return this.defaultTenantId;
  }

  /** Reuses the gateway's correlation id so login joins the same trace. */
  correlationId(request: Request): Uuid {
    const header = request.header('x-correlation-id');
    return isUuid(header) ? (header as Uuid) : newId();
  }
}
