import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  RateLimitedError,
  UnauthenticatedError,
} from '../../../../shared-kernel/errors/problem.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { appUser, role } from '../domain/identity.schema.js';
import { LockoutService } from './lockout.service.js';
import { PasswordService } from './password.service.js';
import { SessionService } from './session.service.js';
import { TokenService, type TokenPair } from './token.service.js';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';

/**
 * Login, refresh and logout (FR-01.1, FR-01.5).
 *
 * The ordering in `login` is deliberate and is the part worth reading twice:
 * lockout is checked BEFORE the user is looked up, and a missing account still
 * pays for a password verification. Both exist to stop the endpoint answering
 * "does this email have an account?", which it would otherwise do through
 * timing and through which errors it can produce.
 */
export interface LoginInput {
  readonly email: string;
  readonly password: string;
  readonly userAgent?: string | null;
  readonly ip?: string | null;
  readonly deviceLabel?: string | null;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: TenantDb,
    private readonly passwords: PasswordService,
    private readonly lockout: LockoutService,
    private readonly sessions: SessionService,
    @Inject(TokenService) private readonly tokens: TokenService,
    private readonly audit: AuditWriter,
  ) {}

  async login(tenantId: Uuid, input: LoginInput): Promise<TokenPair> {
    const email = input.email.trim().toLowerCase();

    // 1. Lockout first. Checking it before the lookup means a locked account
    //    and a non-existent one are indistinguishable in both timing and
    //    response, and it also means a locked account costs no database read.
    const lockedFor = await this.lockout.lockedForSeconds(tenantId, email);
    if (lockedFor > 0) {
      throw new RateLimitedError(lockedFor);
    }

    const users = await this.db.read('auth.findByEmail', async ({ db }) =>
      db
        .select({
          id: appUser.id,
          tenantId: appUser.tenantId,
          email: appUser.email,
          passwordHash: appUser.passwordHash,
          status: appUser.status,
          roleId: appUser.roleId,
          roleKey: role.key,
          deletedAt: appUser.deletedAt,
        })
        .from(appUser)
        .innerJoin(role, eq(role.id, appUser.roleId))
        .where(eq(appUser.email, email))
        .limit(1),
    );

    const user = users[0];

    // 2. No account: still verify against a dummy hash so the response time
    //    matches a real failure. Returning early here is the classic
    //    enumeration oracle.
    if (!user || user.deletedAt || user.status !== 'active') {
      await this.passwords.burnTime(input.password);
      await this.registerFailure(tenantId, email);
      throw new UnauthenticatedError('Email or password is incorrect.');
    }

    const valid = await this.passwords.verify(user.passwordHash, input.password);
    if (!valid) {
      await this.registerFailure(tenantId, email);
      throw new UnauthenticatedError('Email or password is incorrect.');
    }

    await this.lockout.clear(tenantId, email);

    return this.issueSession(tenantId, {
      userId: user.id as Uuid,
      roleId: user.roleId as Uuid,
      roleKey: user.roleKey,
      userAgent: input.userAgent ?? null,
      ip: input.ip ?? null,
      deviceLabel: input.deviceLabel ?? null,
    });
  }

  /**
   * Records the failure and, on the sixth, locks the account and emits the
   * event the notification worker turns into the email FR-01.1 requires.
   *
   * The audit entry is written whether or not the account exists, so a
   * credential-stuffing run against unknown emails is still visible.
   */
  private async registerFailure(tenantId: Uuid, email: string): Promise<void> {
    const { attempts, locked } = await this.lockout.recordFailure(
      tenantId,
      email,
    );

    if (locked) {
      await this.db.transaction('auth.lockout', async (tx) => {
        await this.audit.write(tx, {
          action: 'login',
          objectType: 'app_user',
          objectId: null,
          after: {
            outcome: 'locked',
            email,
            attempts,
            lockedForSeconds: LockoutService.LOCK_DURATION_SECONDS,
          },
        });
      });
    }
  }

  private async issueSession(
    tenantId: Uuid,
    claims: {
      userId: Uuid;
      roleId: Uuid;
      roleKey: string;
      userAgent: string | null;
      ip: string | null;
      deviceLabel: string | null;
    },
  ): Promise<TokenPair> {
    const refreshToken = this.tokens.newRefreshToken();

    const sessionId = await this.db.transaction('auth.session', async (tx) => {
      const id = await this.sessions.create(tx, {
        userId: claims.userId,
        tenantId,
        refreshToken,
        userAgent: claims.userAgent,
        ip: claims.ip,
        deviceLabel: claims.deviceLabel,
      });

      await tx.db
        .update(appUser)
        .set({ lastLoginAt: new Date() })
        .where(eq(appUser.id, claims.userId));

      await this.audit.write(tx, {
        action: 'login',
        objectType: 'app_user',
        objectId: claims.userId,
        after: { outcome: 'success', sessionId: id },
      });

      return id;
    });

    const accessToken = await this.tokens.signAccessToken({
      userId: claims.userId,
      tenantId,
      sessionId,
      roleId: claims.roleId,
      roleKey: claims.roleKey,
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: TokenService.ACCESS_TTL_SECONDS,
    };
  }

  /**
   * Exchanges a refresh token for a new pair.
   *
   * The new refresh token is generated before rotation so the swap is a single
   * UPDATE — there is no window in which the session has no valid token.
   */
  async refresh(refreshToken: string): Promise<TokenPair> {
    const nextRefreshToken = this.tokens.newRefreshToken();
    const session = await this.sessions.rotate(refreshToken, nextRefreshToken);

    const users = await this.db.read('auth.refreshUser', async ({ db }) =>
      db
        .select({
          id: appUser.id,
          tenantId: appUser.tenantId,
          roleId: appUser.roleId,
          roleKey: role.key,
          status: appUser.status,
          deletedAt: appUser.deletedAt,
        })
        .from(appUser)
        .innerJoin(role, eq(role.id, appUser.roleId))
        .where(eq(appUser.id, session.userId))
        .limit(1),
    );

    const user = users[0];
    // A user deactivated mid-session must not be able to refresh, even though
    // their session row is still technically live for another few minutes.
    if (!user || user.deletedAt || user.status !== 'active') {
      throw new UnauthenticatedError('This account is no longer active.');
    }

    const accessToken = await this.tokens.signAccessToken({
      userId: user.id as Uuid,
      tenantId: user.tenantId as Uuid,
      sessionId: session.id as Uuid,
      roleId: user.roleId as Uuid,
      roleKey: user.roleKey,
    });

    return {
      accessToken,
      refreshToken: nextRefreshToken,
      expiresIn: TokenService.ACCESS_TTL_SECONDS,
    };
  }

  async logout(sessionId: Uuid, userId: Uuid): Promise<void> {
    await this.sessions.revoke(sessionId, userId, 'logout');
    await this.db.transaction('auth.logout', async (tx) => {
      await this.audit.write(tx, {
        action: 'login',
        objectType: 'app_user',
        objectId: userId,
        after: { outcome: 'logout', sessionId },
      });
    });
  }
}
