import {
  Inject,
  Injectable,
  SetMetadata,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, switchMap, type Observable } from 'rxjs';
import { AccessService, FieldMask } from '../service/access.service.js';
import type { RequestWithUser } from './guards.js';

/**
 * Applies the field mask to every response (FR-01.4, TAD 2.5).
 *
 * The acceptance criterion is exact: "hidden field is absent from API payload,
 * not just UI". Doing it in an interceptor rather than in each service is what
 * makes that true of every route on the object — a service-by-service mask is
 * one forgotten call away from leaking, and the forgotten one is never the
 * route anybody tests.
 *
 * It masks the response shapes the API actually returns: a single object, an
 * array, or `{ items: [...] }` from a list endpoint. Anything else passes
 * through untouched, because guessing at an unknown shape risks deleting a key
 * that was not a field at all.
 *
 * Writes are checked in the services via `FieldMask.assertWritable`, not here:
 * an interceptor sees the body before validation and would have to duplicate
 * the DTO's knowledge of which keys are fields.
 */
export const MASKED_OBJECT_KEY = 'medro:masked-object';

/** Declares which object type's field permissions apply to this controller. */
export const MaskFieldsOf = (objectType: string): ClassDecorator & MethodDecorator =>
  SetMetadata(MASKED_OBJECT_KEY, objectType);

@Injectable()
export class FieldMaskInterceptor implements NestInterceptor {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const objectType = this.reflector.getAllAndOverride<string | undefined>(
      MASKED_OBJECT_KEY,
      [context.getHandler(), context.getClass()],
    );

    const principal = context.switchToHttp().getRequest<RequestWithUser>().user;
    if (!objectType || !principal) return next.handle();

    return from(this.access.fieldMaskFor(principal, objectType)).pipe(
      switchMap((mask) =>
        next.handle().pipe(
          switchMap((payload) => {
            // Nothing restricted for this role: return the original object
            // rather than a rebuilt copy.
            if (!mask.hasRestrictions) return from([payload]);
            return from([applyMask(payload, mask)]);
          }),
        ),
      ),
    );
  }
}

function applyMask(payload: unknown, mask: FieldMask): unknown {
  if (Array.isArray(payload)) {
    return payload.map((entry) => applyMask(entry, mask));
  }

  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;

    // A paginated list: mask the items and leave the envelope alone, so
    // `nextCursor` survives.
    if (Array.isArray(record.items)) {
      return {
        ...record,
        items: record.items.map((entry) => applyMask(entry, mask)),
      };
    }

    return mask.apply(record);
  }

  return payload;
}
