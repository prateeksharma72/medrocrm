import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import { DomainEventType } from '@medro/shared';
import {
  appUser,
  role,
  team,
  territory,
  userInvitation,
  userTerritory,
} from '../domain/identity.schema.js';
import { PasswordService, sha256 } from './password.service.js';
import { SessionService } from './session.service.js';

/**
 * User lifecycle (FR-01.6).
 *
 * The requirement that shapes this file is ownership transfer: "deactivating a
 * user prompts for a reassignment target; all open records move; deactivated
 * user cannot log in but history remains attributed."
 *
 * Three consequences, each enforced here rather than left to a caller:
 *
 *   - Deactivation without a target is REFUSED, not defaulted. Silently leaving
 *     records on a departed user is how leads stop being followed up, which is
 *     the exact failure the CRM exists to prevent (FRD 2.2).
 *   - The user row survives. History stays attributed — the audit log and every
 *     activity keep pointing at the person who did the thing.
 *   - Every session is revoked in the same transaction, so "cannot log in" is
 *     true immediately rather than when their token happens to expire.
 *
 * The record transfer itself is published as a domain event. This module owns
 * users, not leads or opportunities, and reaching into another module's tables
 * to reassign them is exactly what ADR-03 forbids — so `UserDeactivated`
 * carries the new owner and each owning module moves its own records.
 */
export interface InviteUserInput {
  readonly email: string;
  readonly fullName: string;
  readonly roleId: Uuid;
  readonly teamId?: Uuid | null;
  readonly territoryIds?: readonly Uuid[];
  readonly timezone?: string;
}

export interface UserRow {
  id: string;
  email: string;
  fullName: string;
  roleId: string;
  roleKey: string;
  teamId: string | null;
  status: string;
  timezone: string;
  lastLoginAt: Date | null;
  deactivatedAt: Date | null;
  createdAt: Date;
}

@Injectable()
export class UserService {
  /** An invitation is single-use and short-lived. */
  private static readonly INVITE_TTL_HOURS = 72;

  constructor(
    private readonly db: TenantDb,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditWriter,
  ) {}

  async list(): Promise<UserRow[]> {
    const rows = await this.db.read('user.list', async ({ db }) =>
      db
        .select({
          id: appUser.id,
          email: appUser.email,
          fullName: appUser.fullName,
          roleId: appUser.roleId,
          roleKey: role.key,
          teamId: appUser.teamId,
          status: appUser.status,
          timezone: appUser.timezone,
          lastLoginAt: appUser.lastLoginAt,
          deactivatedAt: appUser.deactivatedAt,
          createdAt: appUser.createdAt,
        })
        .from(appUser)
        .innerJoin(role, eq(role.id, appUser.roleId))
        .where(isNull(appUser.deletedAt))
        .orderBy(asc(appUser.fullName)),
    );
    return rows as UserRow[];
  }

  /** Active users for pickers and avatars — no email, status history or login data. */
  async directory(): Promise<Array<{ id: string; fullName: string; teamId: string | null; roleKey: string }>> {
    return this.db.read('user.directory', async ({ db }) =>
      db
        .select({ id: appUser.id, fullName: appUser.fullName, teamId: appUser.teamId, roleKey: role.key })
        .from(appUser)
        .innerJoin(role, eq(role.id, appUser.roleId))
        .where(and(isNull(appUser.deletedAt), eq(appUser.status, 'active')))
        .orderBy(asc(appUser.fullName)),
    );
  }

  async byId(id: string): Promise<UserRow> {
    const rows = await this.db.read('user.byId', async ({ db }) =>
      db
        .select({
          id: appUser.id,
          email: appUser.email,
          fullName: appUser.fullName,
          roleId: appUser.roleId,
          roleKey: role.key,
          teamId: appUser.teamId,
          status: appUser.status,
          timezone: appUser.timezone,
          lastLoginAt: appUser.lastLoginAt,
          deactivatedAt: appUser.deactivatedAt,
          createdAt: appUser.createdAt,
        })
        .from(appUser)
        .innerJoin(role, eq(role.id, appUser.roleId))
        .where(and(eq(appUser.id, id), isNull(appUser.deletedAt)))
        .limit(1),
    );

    const user = rows[0];
    if (!user) throw new NotFoundError('User', id);
    return user as UserRow;
  }

  /**
   * The territory a user works in, and its timezone.
   *
   * Exposed because two other modules need a user's working calendar and
   * neither may read `user_territory`: playbook offsets land in the assignee's
   * business hours (FR-05.5) and SLA arithmetic already works this way
   * (FR-02.8). Returns the primary territory — a user assigned to several is
   * rare, and the first by name is a deterministic choice rather than an
   * arbitrary one.
   */
  async territoryOf(
    userId: string,
  ): Promise<{ territoryId: string; timezone: string } | null> {
    const result = await this.db.read('user.territory', async ({ client }) =>
      client.query<{ territory_id: string; timezone: string }>(
        `SELECT t.id AS territory_id, t.timezone
           FROM user_territory ut
           JOIN territory t ON t.id = ut.territory_id
          WHERE ut.user_id = $1
          ORDER BY t.name
          LIMIT 1`,
        [userId],
      ),
    );

    const row = result.rows[0];
    return row ? { territoryId: row.territory_id, timezone: row.timezone } : null;
  }

  /**
   * Invites a user (FR-01.6).
   *
   * Creates the account in `invited` status with no password and returns the
   * invitation token once. The token is stored hashed, so a database read
   * cannot be turned into an account takeover.
   */
  async invite(
    input: InviteUserInput,
  ): Promise<{ user: UserRow; inviteToken: string }> {
    const email = input.email.trim().toLowerCase();
    const inviteToken = randomBytes(32).toString('base64url');

    const userId = await this.db.transaction('user.invite', async (tx) => {
      const existing = await tx.db
        .select({ id: appUser.id, status: appUser.status })
        .from(appUser)
        .where(eq(appUser.email, email))
        .limit(1);

      if (existing[0]) {
        throw new ConflictError(`${email} already has an account.`);
      }

      const roles = await tx.db
        .select({ id: role.id })
        .from(role)
        .where(and(eq(role.id, input.roleId), isNull(role.deletedAt)))
        .limit(1);
      if (!roles[0]) {
        throw new ValidationError([
          { field: 'roleId', code: 'unknown_role', detail: 'No such role.' },
        ]);
      }

      const now = new Date();
      const id = newId();

      await tx.db.insert(appUser).values({
        id,
        tenantId: tx.context.tenantId,
        email,
        fullName: input.fullName.trim(),
        roleId: input.roleId,
        teamId: input.teamId ?? null,
        timezone: input.timezone ?? 'Asia/Kolkata',
        status: 'invited',
        passwordHash: null,
        mfaEnabled: false,
        sessionsValidFrom: now,
        createdAt: now,
        updatedAt: now,
        createdBy: tx.context.userId,
        updatedBy: tx.context.userId,
      });

      for (const territoryId of input.territoryIds ?? []) {
        await tx.db.insert(userTerritory).values({
          userId: id,
          territoryId,
          tenantId: tx.context.tenantId,
        });
      }

      await tx.db.insert(userInvitation).values({
        id: newId(),
        tenantId: tx.context.tenantId,
        userId: id,
        tokenHash: sha256(inviteToken),
        invitedBy: tx.context.userId,
        expiresAt: new Date(
          now.getTime() + UserService.INVITE_TTL_HOURS * 3600 * 1000,
        ),
        createdAt: now,
      });

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'app_user',
        objectId: id,
        after: { email, fullName: input.fullName, roleId: input.roleId, status: 'invited' },
      });

      await publish(tx, {
        type: DomainEventType.UserInvited,
        aggregateType: 'app_user',
        aggregateId: id,
        payload: { email, fullName: input.fullName, invitedBy: tx.context.userId },
      });

      return id;
    });

    return { user: await this.byId(userId), inviteToken };
  }

  /**
   * Accepts an invitation and sets the first password.
   *
   * The token is consumed in the same transaction that sets the password, so a
   * replayed invitation cannot set it twice.
   */
  async acceptInvitation(token: string, password: string): Promise<void> {
    await this.passwords.assertAcceptable(password);
    const passwordHash = await this.passwords.hash(password);

    await this.db.transaction('user.acceptInvite', async (tx) => {
      const now = new Date();
      const rows = await tx.db
        .select()
        .from(userInvitation)
        .where(eq(userInvitation.tokenHash, sha256(token)))
        .limit(1);

      const invitation = rows[0];
      if (!invitation || invitation.acceptedAt || invitation.expiresAt <= now) {
        throw new NotFoundError('Invitation');
      }

      await tx.db
        .update(userInvitation)
        .set({ acceptedAt: now })
        .where(eq(userInvitation.id, invitation.id));

      await tx.db
        .update(appUser)
        .set({
          passwordHash,
          status: 'active',
          sessionsValidFrom: now,
          updatedAt: now,
        })
        .where(eq(appUser.id, invitation.userId));

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'app_user',
        objectId: invitation.userId,
        before: { status: 'invited' },
        after: { status: 'active', passwordHash: '[redacted]' },
      });
    });
  }

  /**
   * Deactivates a user and transfers their open records (FR-01.6).
   *
   * `transferToUserId` is required by the signature, not defaulted — the
   * criterion is that deactivation *prompts* for a target, and a service that
   * accepts undefined would let a caller skip the prompt.
   */
  async deactivate(
    userId: Uuid,
    transferToUserId: Uuid,
  ): Promise<{ sessionsRevoked: number }> {
    if (userId === transferToUserId) {
      throw new ValidationError([
        {
          field: 'transferToUserId',
          code: 'invalid_transfer_target',
          detail: 'Records cannot be transferred to the user being deactivated.',
        },
      ]);
    }

    return this.db.transaction('user.deactivate', async (tx) => {
      const now = new Date();

      const subjects = await tx.db
        .select({ id: appUser.id, status: appUser.status, email: appUser.email })
        .from(appUser)
        .where(and(eq(appUser.id, userId), isNull(appUser.deletedAt)))
        .limit(1);

      const subject = subjects[0];
      if (!subject) throw new NotFoundError('User', userId);
      if (subject.status === 'deactivated') {
        throw new ConflictError('This user is already deactivated.');
      }

      const targets = await tx.db
        .select({ id: appUser.id, status: appUser.status })
        .from(appUser)
        .where(
          and(
            eq(appUser.id, transferToUserId),
            isNull(appUser.deletedAt),
            ne(appUser.status, 'deactivated'),
          ),
        )
        .limit(1);

      if (!targets[0]) {
        throw new ValidationError([
          {
            field: 'transferToUserId',
            code: 'invalid_transfer_target',
            detail: 'The transfer target must be an active user.',
          },
        ]);
      }

      await tx.db
        .update(appUser)
        .set({
          status: 'deactivated',
          deactivatedAt: now,
          deactivatedBy: tx.context.userId,
          recordsTransferredTo: transferToUserId,
          // Invalidates every access token already minted for this user, so
          // "cannot log in" takes effect now and not at token expiry.
          sessionsValidFrom: now,
          updatedAt: now,
          updatedBy: tx.context.userId,
        })
        .where(eq(appUser.id, userId));

      const sessionsRevoked = await this.sessions.revokeAllForUser(
        tx,
        userId,
        'deactivated',
      );

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'app_user',
        objectId: userId,
        before: { status: subject.status },
        after: {
          status: 'deactivated',
          recordsTransferredTo: transferToUserId,
          sessionsRevoked,
        },
      });

      // Each owning module moves its own records. Reaching into `lead` or
      // `opportunity` from here would be the cross-module write ADR-03 forbids,
      // and would put this module's transaction on their tables.
      await publish(tx, {
        type: DomainEventType.UserDeactivated,
        aggregateType: 'app_user',
        aggregateId: userId,
        payload: {
          userId,
          transferToUserId,
          deactivatedBy: tx.context.userId,
          email: subject.email,
        },
      });

      return { sessionsRevoked };
    });
  }

  async listRoles(): Promise<
    Array<{ id: string; key: string; name: string; isSystem: boolean }>
  > {
    return this.db.read('role.list', async ({ db }) =>
      db
        .select({
          id: role.id,
          key: role.key,
          name: role.name,
          isSystem: role.isSystem,
        })
        .from(role)
        .where(isNull(role.deletedAt))
        .orderBy(asc(role.name)),
    );
  }

  async listTeams(): Promise<
    Array<{ id: string; name: string; managerId: string | null }>
  > {
    return this.db.read('team.list', async ({ db }) =>
      db
        .select({ id: team.id, name: team.name, managerId: team.managerId })
        .from(team)
        .where(isNull(team.deletedAt))
        .orderBy(asc(team.name)),
    );
  }

  async listTerritories(): Promise<
    Array<{ id: string; name: string; code: string; timezone: string }>
  > {
    return this.db.read('territory.list', async ({ db }) =>
      db
        .select({
          id: territory.id,
          name: territory.name,
          code: territory.code,
          timezone: territory.timezone,
        })
        .from(territory)
        .where(isNull(territory.deletedAt))
        .orderBy(asc(territory.name)),
    );
  }

  async createTeam(name: string, managerId: Uuid | null): Promise<string> {
    return this.db.transaction('team.create', async (tx) => {
      const now = new Date();
      const id = newId();
      await tx.db.insert(team).values({
        id,
        tenantId: tx.context.tenantId,
        name: name.trim(),
        parentTeamId: null,
        managerId,
        createdAt: now,
        updatedAt: now,
      });
      await this.audit.write(tx, {
        action: 'create',
        objectType: 'team',
        objectId: id,
        after: { name, managerId },
      });
      return id;
    });
  }
}
