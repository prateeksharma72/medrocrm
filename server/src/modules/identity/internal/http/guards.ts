import {
  Inject,
  Injectable,
  SetMetadata,
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ForbiddenError } from '../../../../shared-kernel/errors/problem.js';
import {
  can,
  type SecurityPrincipal,
} from '../../../../shared-kernel/security/principal.js';

/**
 * Route protection (FR-01.4).
 *
 * `JwtAuthGuard` establishes *who* is calling. `PermissionGuard` decides
 * *whether they may call this at all* — the first of the three checks in
 * TAD 2.5. The other two (record ACL, field mask) cannot live in a guard
 * because they need the record, so services apply them.
 *
 * A route with no `@RequirePermission` is authenticated but not capability
 * checked — correct for `/me` and `/auth/logout`, which every signed-in user
 * may call. It is deliberately not the case that a missing decorator means
 * "deny": that would make every new route fail closed in a way developers work
 * around by copying a permission that happens to pass.
 */
export const PERMISSION_KEY = 'medro:permission';

/** Names the capability a route requires, e.g. `@RequirePermission('user.manage')`. */
export const RequirePermission = (permission: string): MethodDecorator =>
  SetMetadata(PERMISSION_KEY, permission);

/** Marks a route as reachable without authentication (login, refresh). */
export const IS_PUBLIC_KEY = 'medro:public';
export const Public = (): MethodDecorator => SetMetadata(IS_PUBLIC_KEY, true);

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  // @Inject, because esbuild emits no design:paramtypes and Nest would
  // otherwise hand this an undefined Reflector (see identity.module.ts).
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {
    super();
  }

  override canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    return super.canActivate(context);
  }
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string | undefined>(
      PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required) return true;

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const principal = request.user;

    if (!principal || !can(principal, required)) {
      throw new ForbiddenError(
        `This role does not have the ${required} permission.`,
      );
    }

    return true;
  }
}

export interface RequestWithUser extends Request {
  user?: SecurityPrincipal;
}

/**
 * Injects the authenticated principal into a handler.
 *
 * Typed, so a controller cannot quietly receive `any` and start trusting a
 * field that is not there.
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): SecurityPrincipal => {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    if (!request.user) {
      // Reaching here means a handler asked for the principal on a route that
      // is not authenticated — a wiring bug, not a client error.
      throw new ForbiddenError('This route requires an authenticated user.');
    }
    return request.user;
  },
);
