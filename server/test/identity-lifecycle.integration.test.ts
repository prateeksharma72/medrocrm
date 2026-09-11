import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  ConflictError,
  UnauthenticatedError,
  ValidationError,
} from '../src/shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import {
  asSuperuser,
  asUser,
  buildHarness,
  ROLE,
  seedUser,
  SEEDED_TENANT,
  type IdentityHarness,
} from './support/identity-fixture.js';

/**
 * FR-01.6 — invitation, deactivation and ownership transfer.
 *
 * "Deactivating a user prompts for a reassignment target; all open records
 * move; deactivated user cannot log in but history remains attributed."
 *
 * The third clause is the one most easily got wrong: it rules out deleting the
 * row, so every assertion about history below is checking that the user record
 * survived.
 */
describe.runIf(inject('containersAvailable'))('identity: user lifecycle', () => {
  let h: IdentityHarness;
  let admin: Uuid;
  let successor: Uuid;

  beforeAll(async () => {
    h = buildHarness();
    admin = await seedUser({
      email: 'lifecycle.admin@medro.test',
      roleId: ROLE.superAdmin,
      password: 'admin-passphrase-long-enough',
    });
    successor = await seedUser({
      email: 'successor@medro.test',
      roleId: ROLE.salesRep,
    });
  });

  afterAll(async () => {
    await h.close();
  });

  // --- invitation ---------------------------------------------------------

  it('FR-01.6: inviting a user creates an account with no password', async () => {
    const { user, inviteToken } = await asUser(admin, () =>
      h.users.invite({
        email: 'invited@medro.test',
        fullName: 'Invited Person',
        roleId: ROLE.salesRep,
      }),
    );

    expect(user.status).toBe('invited');
    expect(inviteToken).toBeTruthy();

    const row = await asSuperuser((client) =>
      client
        .query('SELECT password_hash FROM app_user WHERE id = $1', [user.id])
        .then((result) => result.rows[0]),
    );
    expect(row.password_hash).toBeNull();
  });

  it('FR-01.6: an invited user cannot log in until the invitation is accepted', async () => {
    const { user } = await asUser(admin, () =>
      h.users.invite({
        email: 'notyet@medro.test',
        fullName: 'Not Yet',
        roleId: ROLE.salesRep,
      }),
    );

    await expect(
      asUser(user.id as Uuid, () =>
        h.auth.login(SEEDED_TENANT, {
          email: 'notyet@medro.test',
          password: 'anything-at-all-here',
        }),
      ),
    ).rejects.toThrow(UnauthenticatedError);
  });

  it('FR-01.6: accepting the invitation sets the password and activates the account', async () => {
    const { user, inviteToken } = await asUser(admin, () =>
      h.users.invite({
        email: 'accepts@medro.test',
        fullName: 'Accepts Invite',
        roleId: ROLE.salesRep,
      }),
    );

    const password = 'chosen-by-the-invited-user';
    await asUser(user.id as Uuid, () =>
      h.users.acceptInvitation(inviteToken, password),
    );

    const after = await asUser(admin, () => h.users.byId(user.id));
    expect(after.status).toBe('active');

    const pair = await asUser(user.id as Uuid, () =>
      h.auth.login(SEEDED_TENANT, { email: 'accepts@medro.test', password }),
    );
    expect(pair.accessToken).toBeTruthy();
  });

  it('FR-01.6: an invitation is single-use', async () => {
    const { user, inviteToken } = await asUser(admin, () =>
      h.users.invite({
        email: 'onceonly@medro.test',
        fullName: 'Once Only',
        roleId: ROLE.salesRep,
      }),
    );

    await asUser(user.id as Uuid, () =>
      h.users.acceptInvitation(inviteToken, 'first-password-chosen-here'),
    );

    await expect(
      asUser(user.id as Uuid, () =>
        h.users.acceptInvitation(inviteToken, 'second-password-attempt'),
      ),
    ).rejects.toThrow();
  });

  it('FR-01.1: an invitation cannot set a password that fails the policy', async () => {
    const { user, inviteToken } = await asUser(admin, () =>
      h.users.invite({
        email: 'weakpass@medro.test',
        fullName: 'Weak Pass',
        roleId: ROLE.salesRep,
      }),
    );

    await expect(
      asUser(user.id as Uuid, () => h.users.acceptInvitation(inviteToken, 'short')),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-01.6: inviting an email that already has an account is refused', async () => {
    await asUser(admin, () =>
      h.users.invite({
        email: 'duplicate@medro.test',
        fullName: 'First',
        roleId: ROLE.salesRep,
      }),
    );

    await expect(
      asUser(admin, () =>
        h.users.invite({
          email: 'duplicate@medro.test',
          fullName: 'Second',
          roleId: ROLE.salesRep,
        }),
      ),
    ).rejects.toThrow(ConflictError);
  });

  it('FR-01.6: an invitation is audited', async () => {
    const { user } = await asUser(admin, () =>
      h.users.invite({
        email: 'audited.invite@medro.test',
        fullName: 'Audited Invite',
        roleId: ROLE.salesRep,
      }),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT action, actor_id FROM audit_event
          WHERE object_type = 'app_user' AND object_id = $1 AND action = 'create'`,
        [user.id],
      ),
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].actor_id).toBe(admin);
  });

  it('FR-01.6: an invitation publishes UserInvited for the notification worker', async () => {
    const { user } = await asUser(admin, () =>
      h.users.invite({
        email: 'evented@medro.test',
        fullName: 'Evented',
        roleId: ROLE.salesRep,
      }),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT event_type FROM outbox
          WHERE aggregate_id = $1 AND event_type = 'identity.UserInvited'`,
        [user.id],
      ),
    );
    expect(rows.rowCount).toBe(1);
  });

  // --- deactivation and ownership transfer --------------------------------

  it('FR-01.6: deactivation requires a transfer target', async () => {
    // The signature makes it mandatory; this proves the service refuses the
    // degenerate value rather than accepting it as "transfer to self".
    const leaver = await seedUser({
      email: 'selftransfer@medro.test',
      roleId: ROLE.salesRep,
    });

    await expect(
      asUser(admin, () => h.users.deactivate(leaver, leaver)),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-01.6: the transfer target must be an active user', async () => {
    const leaver = await seedUser({
      email: 'leaver1@medro.test',
      roleId: ROLE.salesRep,
    });
    const alreadyGone = await seedUser({
      email: 'alreadygone@medro.test',
      roleId: ROLE.salesRep,
      status: 'deactivated',
    });

    await expect(
      asUser(admin, () => h.users.deactivate(leaver, alreadyGone)),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-01.6: deactivation records where the records went', async () => {
    const leaver = await seedUser({
      email: 'leaver2@medro.test',
      roleId: ROLE.salesRep,
    });

    await asUser(admin, () => h.users.deactivate(leaver, successor));

    const row = await asSuperuser((client) =>
      client
        .query(
          `SELECT status, deactivated_at, deactivated_by, records_transferred_to
             FROM app_user WHERE id = $1`,
          [leaver],
        )
        .then((result) => result.rows[0]),
    );

    expect(row.status).toBe('deactivated');
    expect(row.deactivated_at).not.toBeNull();
    expect(row.deactivated_by).toBe(admin);
    expect(row.records_transferred_to).toBe(successor);
  });

  it('FR-01.6: history remains attributed — the user row survives', async () => {
    const leaver = await seedUser({
      email: 'leaver3@medro.test',
      roleId: ROLE.salesRep,
    });
    await asUser(admin, () => h.users.deactivate(leaver, successor));

    // Not deleted and not soft-deleted: an activity logged by this person must
    // still say who logged it.
    const row = await asSuperuser((client) =>
      client
        .query('SELECT id, deleted_at, full_name FROM app_user WHERE id = $1', [
          leaver,
        ])
        .then((result) => result.rows[0]),
    );

    expect(row).toBeDefined();
    expect(row.deleted_at).toBeNull();
    expect(row.full_name).toBeTruthy();
  });

  it('FR-01.6: a deactivated user cannot log in', async () => {
    const password = 'still-knows-the-password-x';
    const leaver = await seedUser({
      email: 'leaver4@medro.test',
      roleId: ROLE.salesRep,
      password,
    });

    await asUser(admin, () => h.users.deactivate(leaver, successor));

    await expect(
      asUser(leaver, () =>
        h.auth.login(SEEDED_TENANT, { email: 'leaver4@medro.test', password }),
      ),
    ).rejects.toThrow(UnauthenticatedError);
  });

  it('FR-01.5/01.6: deactivation revokes every live session immediately', async () => {
    const password = 'logged-in-right-now-here';
    const leaver = await seedUser({
      email: 'leaver5@medro.test',
      roleId: ROLE.salesRep,
      password,
    });

    const laptop = await asUser(leaver, () =>
      h.auth.login(SEEDED_TENANT, { email: 'leaver5@medro.test', password }),
    );
    const phone = await asUser(leaver, () =>
      h.auth.login(SEEDED_TENANT, { email: 'leaver5@medro.test', password }),
    );

    const { sessionsRevoked } = await asUser(admin, () =>
      h.users.deactivate(leaver, successor),
    );
    expect(sessionsRevoked).toBe(2);

    const laptopClaims = await h.tokens.verifyAccessToken(laptop.accessToken);
    expect(await asUser(leaver, () => h.sessions.validate(laptopClaims.sid))).toBeNull();

    // And the refresh token cannot mint a new access token either.
    await expect(
      asUser(leaver, () => h.auth.refresh(phone.refreshToken)),
    ).rejects.toThrow(UnauthenticatedError);
  });

  it('FR-01.6: deactivation publishes UserDeactivated carrying the transfer target', async () => {
    // This module owns users, not leads. Each owning module moves its own
    // records when it consumes the event — reaching into their tables from
    // here is the cross-module write ADR-03 forbids.
    const leaver = await seedUser({
      email: 'leaver6@medro.test',
      roleId: ROLE.salesRep,
    });
    await asUser(admin, () => h.users.deactivate(leaver, successor));

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT payload FROM outbox
          WHERE aggregate_id = $1 AND event_type = 'identity.UserDeactivated'`,
        [leaver],
      ),
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].payload.transferToUserId).toBe(successor);
    expect(rows.rows[0].payload.userId).toBe(leaver);
  });

  it('FR-01.6: deactivating an already-deactivated user is refused', async () => {
    const leaver = await seedUser({
      email: 'leaver7@medro.test',
      roleId: ROLE.salesRep,
    });
    await asUser(admin, () => h.users.deactivate(leaver, successor));

    await expect(
      asUser(admin, () => h.users.deactivate(leaver, successor)),
    ).rejects.toThrow(ConflictError);
  });

  it('FR-14.1: deactivation is audited with before and after', async () => {
    const leaver = await seedUser({
      email: 'leaver8@medro.test',
      roleId: ROLE.salesRep,
    });
    await asUser(admin, () => h.users.deactivate(leaver, successor));

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT before, after FROM audit_event
          WHERE object_type = 'app_user' AND object_id = $1 AND action = 'update'`,
        [leaver],
      ),
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].before.status).toBe('active');
    expect(rows.rows[0].after.status).toBe('deactivated');
    expect(rows.rows[0].after.recordsTransferredTo).toBe(successor);
  });

  it('FR-14.1: the audit log never records a password hash', async () => {
    const { user, inviteToken } = await asUser(admin, () =>
      h.users.invite({
        email: 'redacted@medro.test',
        fullName: 'Redacted',
        roleId: ROLE.salesRep,
      }),
    );
    await asUser(user.id as Uuid, () =>
      h.users.acceptInvitation(inviteToken, 'a-perfectly-good-passphrase'),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT after FROM audit_event
          WHERE object_type = 'app_user' AND object_id = $1 AND action = 'update'`,
        [user.id],
      ),
    );

    expect(rows.rows[0].after.passwordHash).toBe('[redacted]');
  });

  it('FR-01.6: an unknown user cannot be deactivated', async () => {
    await expect(
      asUser(admin, () => h.users.deactivate(newId(), successor)),
    ).rejects.toThrow();
  });
});
