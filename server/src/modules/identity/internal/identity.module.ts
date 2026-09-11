import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import type { Redis } from 'ioredis';
import { APP_GUARD } from '@nestjs/core';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../shared-kernel/di/tokens.js';
import type { Uuid } from '../../../shared-kernel/ids/uuidv7.js';
import { AccessService } from './service/access.service.js';
import { AuthService } from './service/auth.service.js';
import { FeatureFlagReader } from './service/feature-flag.reader.js';
import { LockoutService } from './service/lockout.service.js';
import {
  BREACH_CHECKER,
  LocalBreachChecker,
  PasswordService,
} from './service/password.service.js';
import { SessionService } from './service/session.service.js';
import { TokenService } from './service/token.service.js';
import { UserService } from './service/user.service.js';
import { AuthController } from './http/auth.controller.js';
import { UsersController } from './http/users.controller.js';
import { FieldMaskInterceptor } from './http/field-mask.interceptor.js';
import { JwtAuthGuard, PermissionGuard } from './http/guards.js';
import { JwtStrategy } from './http/jwt.strategy.js';
import { TenantResolver } from './http/tenant-resolver.js';

/**
 * Wiring for `identity` (FR-01).
 *
 * Two decisions worth naming:
 *
 * **The guards are global (`APP_GUARD`), not per-controller.** Authentication
 * that has to be remembered on every new controller is authentication that will
 * eventually be forgotten, and the route that forgets it is the one nobody
 * tests. Routes that must be reachable without a token opt out explicitly with
 * `@Public()`, which is visible in review; the default is closed.
 *
 * **Every dependency is named with an explicit token.** `tsx` compiles with
 * esbuild, which does not implement `emitDecoratorMetadata`, so a type-only
 * constructor parameter resolves to `undefined` in development. Naming the
 * provider keeps injection identical under `tsx` and `tsc`.
 */
export interface IdentityModuleOptions {
  readonly jwtSecret: string;
  readonly defaultTenantId: Uuid;
}

@Module({})
export class IdentityModule {
  static register(options: IdentityModuleOptions) {
    return {
      module: IdentityModule,
      // Global because the guards are global and AccessService is the
      // authorization every module composes. The alternative is every feature
      // module importing identity, which is bookkeeping that will eventually
      // be forgotten on the one module where it matters.
      global: true,
      imports: [PassportModule.register({ defaultStrategy: 'jwt' })],
      controllers: [AuthController, UsersController],
      providers: [
        {
          provide: TokenService,
          useFactory: (): TokenService => new TokenService(options.jwtSecret),
        },
        {
          provide: TenantResolver,
          useFactory: (): TenantResolver =>
            new TenantResolver(options.defaultTenantId),
        },
        { provide: BREACH_CHECKER, useClass: LocalBreachChecker },
        {
          provide: PasswordService,
          inject: [BREACH_CHECKER],
          useFactory: (breach: LocalBreachChecker): PasswordService =>
            new PasswordService(breach),
        },
        {
          provide: LockoutService,
          inject: [REDIS],
          useFactory: (redis: Redis): LockoutService => new LockoutService(redis),
        },
        {
          provide: SessionService,
          inject: [TenantDb],
          useFactory: (db: TenantDb): SessionService => new SessionService(db),
        },
        {
          provide: AccessService,
          inject: [TenantDb],
          useFactory: (db: TenantDb): AccessService => new AccessService(db),
        },
        { provide: AuditWriter, useClass: AuditWriter },
        {
          provide: FeatureFlagReader,
          inject: [TenantDb],
          useFactory: (db: TenantDb): FeatureFlagReader =>
            new FeatureFlagReader(db),
        },
        {
          provide: AuthService,
          inject: [
            TenantDb,
            PasswordService,
            LockoutService,
            SessionService,
            TokenService,
            AuditWriter,
          ],
          useFactory: (
            db: TenantDb,
            passwords: PasswordService,
            lockout: LockoutService,
            sessions: SessionService,
            tokens: TokenService,
            audit: AuditWriter,
          ): AuthService =>
            new AuthService(db, passwords, lockout, sessions, tokens, audit),
        },
        {
          provide: UserService,
          inject: [TenantDb, PasswordService, SessionService, AuditWriter],
          useFactory: (
            db: TenantDb,
            passwords: PasswordService,
            sessions: SessionService,
            audit: AuditWriter,
          ): UserService => new UserService(db, passwords, sessions, audit),
        },
        JwtStrategy,
        FieldMaskInterceptor,
        // Closed by default: authenticate, then check the capability. A route
        // opts out of the first with @Public() and out of the second by simply
        // not declaring @RequirePermission.
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
      ],
      exports: [AccessService, UserService, SessionService, AuditWriter],
    };
  }
}
