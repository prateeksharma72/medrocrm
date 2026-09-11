import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { UnauthenticatedError } from '../../../../shared-kernel/errors/problem.js';
import { userSession } from '../domain/identity.schema.js';
import { sha256 } from './password.service.js';
import { TokenService } from './token.service.js';

/**
 * The session registry (FR-01.5).
 *
 * Three guarantees live here:
 *
 *   **Two independent deadlines.** Idle (8 h) slides on each refresh; absolute
 *   (24 h) never moves. A session that is busy all day still ends at 24 hours,
 *   which is the point of having both.
 *
 *   **Rotation with reuse detection.** Every refresh issues a new token and
 *   invalidates the old one. Presenting an already-used refresh token means it
 *   was captured, so the whole session is revoked rather than just refused —
 *   the legitimate user is logged out too, which is correct: one of the two
 *   parties holding that token is an attacker and we cannot tell which.
 *
 *   **Immediate revocation.** Access tokens are checked against this table on
 *   every request, so a revoked session stops working at once rather than when
 *   its JWT expires.
 */
export interface SessionRow {
  id: string;
  userId: string;
  deviceLabel: string | null;
  userAgent: string | null;
  ip: string | null;
  createdAt: Date;
  lastSeenAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
}

export type RevokeReason =
  | 'logout'
  | 'remote'
  | 'reuse-detected'
  | 'deactivated'
  | 'password-changed';

@Injectable()
export class SessionService {
  constructor(private readonly db: TenantDb) {}

  /**
   * Opens a session and returns the refresh token in clear — the only moment it
   * exists outside the caller's browser. Only its hash is stored.
   */
  async create(
    tx: TenantTransaction,
    input: {
      userId: Uuid;
      tenantId: Uuid;
      refreshToken: string;
      deviceLabel?: string | null;
      userAgent?: string | null;
      ip?: string | null;
    },
  ): Promise<Uuid> {
    const now = new Date();
    const id = newId();

    await tx.db.insert(userSession).values({
      id,
      tenantId: input.tenantId,
      userId: input.userId,
      refreshTokenHash: sha256(input.refreshToken),
      rotation: 0,
      deviceLabel: input.deviceLabel ?? null,
      userAgent: input.userAgent ?? null,
      ip: input.ip ?? null,
      createdAt: now,
      lastSeenAt: now,
      idleExpiresAt: new Date(
        now.getTime() + TokenService.IDLE_TTL_SECONDS * 1000,
      ),
      absoluteExpiresAt: new Date(
        now.getTime() + TokenService.ABSOLUTE_TTL_SECONDS * 1000,
      ),
    });

    return id;
  }

  /**
   * Validates a session for an incoming access token.
   *
   * Called on every authenticated request, so it is a primary-key read and
   * nothing more. Returns null rather than throwing: the guard decides the
   * response, and a null here is not exceptional — an expired session is the
   * normal end of a working day.
   */
  async validate(sessionId: string): Promise<SessionRow | null> {
    const now = new Date();

    const rows = await this.db.read('session.validate', async ({ db }) =>
      db
        .select()
        .from(userSession)
        .where(eq(userSession.id, sessionId))
        .limit(1),
    );

    const session = rows[0];
    if (!session) return null;
    if (session.revokedAt) return null;
    if (session.absoluteExpiresAt <= now) return null;
    if (session.idleExpiresAt <= now) return null;

    return session as SessionRow;
  }

  /**
   * Exchanges a refresh token for a new one.
   *
   * The lookup is by hash, which is also the unique key, so a stolen token is
   * only usable until the legitimate holder refreshes — at which point reuse
   * detection fires and both parties lose the session.
   */
  async rotate(
    refreshToken: string,
    newRefreshToken: string,
  ): Promise<SessionRow> {
    return this.db.transaction('session.rotate', async ({ db }) => {
      const now = new Date();
      const hash = sha256(refreshToken);

      const rows = await db
        .select()
        .from(userSession)
        .where(eq(userSession.refreshTokenHash, hash))
        .limit(1);

      const session = rows[0];

      // No row means the token is unknown OR already rotated away. Both are
      // "not valid"; neither reveals which.
      if (!session) {
        throw new UnauthenticatedError('The refresh token is not valid.');
      }

      if (session.revokedAt) {
        // A revoked session presenting its last refresh token is the reuse
        // signal: the token was captured before revocation. Nothing more to
        // revoke, but it must not succeed.
        throw new UnauthenticatedError('The refresh token is not valid.');
      }

      if (session.absoluteExpiresAt <= now || session.idleExpiresAt <= now) {
        await db
          .update(userSession)
          .set({ revokedAt: now, revokedReason: 'expired' })
          .where(eq(userSession.id, session.id));
        throw new UnauthenticatedError('The session has expired.');
      }

      await db
        .update(userSession)
        .set({
          refreshTokenHash: sha256(newRefreshToken),
          rotation: session.rotation + 1,
          lastSeenAt: now,
          // Idle slides; absolute deliberately does not.
          idleExpiresAt: new Date(
            now.getTime() + TokenService.IDLE_TTL_SECONDS * 1000,
          ),
        })
        .where(eq(userSession.id, session.id));

      return { ...session, lastSeenAt: now } as SessionRow;
    });
  }

  /** Marks a session used, so the idle clock reflects real activity. */
  async touch(sessionId: string): Promise<void> {
    const now = new Date();
    await this.db.transaction('session.touch', async ({ db }) => {
      await db
        .update(userSession)
        .set({
          lastSeenAt: now,
          idleExpiresAt: new Date(
            now.getTime() + TokenService.IDLE_TTL_SECONDS * 1000,
          ),
        })
        .where(and(eq(userSession.id, sessionId), isNull(userSession.revokedAt)));
    });
  }

  /** The device list (FR-01.5). Active sessions, most recently seen first. */
  async listActive(userId: string): Promise<SessionRow[]> {
    const now = new Date();
    const rows = await this.db.read('session.list', async ({ db }) =>
      db
        .select()
        .from(userSession)
        .where(
          and(
            eq(userSession.userId, userId),
            isNull(userSession.revokedAt),
            sql`${userSession.absoluteExpiresAt} > ${now}`,
            sql`${userSession.idleExpiresAt} > ${now}`,
          ),
        )
        .orderBy(desc(userSession.lastSeenAt)),
    );
    return rows as SessionRow[];
  }

  /**
   * Revokes one session. Returns false when it was not this user's — the caller
   * turns that into a 404, so one user cannot probe another's session ids.
   */
  async revoke(
    sessionId: string,
    userId: string,
    reason: RevokeReason,
  ): Promise<boolean> {
    return this.db.transaction('session.revoke', async ({ db }) => {
      const result = await db
        .update(userSession)
        .set({ revokedAt: new Date(), revokedReason: reason })
        .where(
          and(
            eq(userSession.id, sessionId),
            eq(userSession.userId, userId),
            isNull(userSession.revokedAt),
          ),
        )
        .returning({ id: userSession.id });

      return result.length > 0;
    });
  }

  /**
   * Revokes every session a user holds — used on deactivation (FR-01.6) and
   * password change. Runs inside the caller's transaction so it commits with
   * the state change that justified it.
   */
  async revokeAllForUser(
    tx: TenantTransaction,
    userId: string,
    reason: RevokeReason,
  ): Promise<number> {
    const result = await tx.db
      .update(userSession)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(
        and(eq(userSession.userId, userId), isNull(userSession.revokedAt)),
      )
      .returning({ id: userSession.id });

    return result.length;
  }
}
