import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  RateLimitedError,
  UnauthenticatedError,
  ValidationError,
} from '../src/shared-kernel/errors/problem.js';
import type { Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import { LockoutService } from '../src/modules/identity/internal/service/lockout.service.js';
import { TokenService } from '../src/modules/identity/internal/service/token.service.js';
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
 * FR-01.1 (login, password policy, lockout) and FR-01.5 (sessions).
 *
 * One test per acceptance criterion, named by FR ID so coverage is greppable.
 */
describe.runIf(inject('containersAvailable'))('identity: authentication', () => {
  let h: IdentityHarness;
  let repId: Uuid;
  const password = 'correct-horse-battery-staple-42';
  const email = 'auth.rep@medro.test';

  beforeAll(async () => {
    h = buildHarness();
    repId = await seedUser({ email, roleId: ROLE.salesRep, password });
  });

  afterAll(async () => {
    await h.close();
  });

  // --- FR-01.1 password policy -------------------------------------------

  it('FR-01.1: rejects a password under 12 characters with an inline reason', async () => {
    await expect(h.passwords.assertAcceptable('short1!')).rejects.toThrow(
      ValidationError,
    );

    try {
      await h.passwords.assertAcceptable('short1!');
    } catch (error) {
      const fields = (error as ValidationError).fieldErrors ?? [];
      expect(fields[0]?.field).toBe('password');
      expect(fields[0]?.code).toBe('password_too_short');
      // "inline reason": the message has to be usable next to the control.
      expect(fields[0]?.detail).toContain('12');
    }
  });

  it('FR-01.1: rejects a password on the breach list', async () => {
    await expect(
      h.passwords.assertAcceptable('password123456'),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-01.1: decorating a breached password does not make it acceptable', async () => {
    // `Password123!` normalises to a breached value; users add exactly these
    // decorations to get past a naive policy.
    await expect(
      h.passwords.assertAcceptable('Password123!!!'),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-01.1: accepts a long passphrase that is not breached', async () => {
    await expect(
      h.passwords.assertAcceptable('mango-trellis-quiet-ledger'),
    ).resolves.toBeUndefined();
  });

  it('FR-01.1: the breach check is behind a mockable interface', async () => {
    // FR-01.1 names a breach-list check, which in production is a network call.
    // Swapping it must not require touching PasswordService.
    const { PasswordService } = await import(
      '../src/modules/identity/internal/service/password.service.js'
    );
    const alwaysBreached = new PasswordService({
      isBreached: () => Promise.resolve(true),
    });
    await expect(
      alwaysBreached.assertAcceptable('an-otherwise-fine-passphrase'),
    ).rejects.toThrow(ValidationError);

    const neverBreached = new PasswordService({
      isBreached: () => Promise.resolve(false),
    });
    await expect(
      neverBreached.assertAcceptable('password123456'),
    ).resolves.toBeUndefined();
  });

  // --- FR-01.1 login and lockout -----------------------------------------

  it('FR-01.1: a correct password returns an access and refresh token', async () => {
    const pair = await asUser(repId, () =>
      h.auth.login(SEEDED_TENANT, { email, password }),
    );

    expect(pair.accessToken).toBeTruthy();
    expect(pair.refreshToken).toBeTruthy();
    expect(pair.expiresIn).toBe(TokenService.ACCESS_TTL_SECONDS);
  });

  it('FR-01.1: a wrong password is refused without revealing which half was wrong', async () => {
    await h.lockout.clear(SEEDED_TENANT, email);
    await expect(
      asUser(repId, () =>
        h.auth.login(SEEDED_TENANT, { email, password: 'wrong-password-here' }),
      ),
    ).rejects.toThrow(UnauthenticatedError);
  });

  it('FR-01.1: an unknown email fails exactly like a wrong password', async () => {
    // Same error type and same message: the endpoint must not answer "does
    // this email have an account?".
    const unknown = asUser(repId, () =>
      h.auth.login(SEEDED_TENANT, {
        email: 'nobody@medro.test',
        password: 'wrong-password-here',
      }),
    );
    await expect(unknown).rejects.toThrow(UnauthenticatedError);
    await expect(unknown).rejects.toThrow(/Email or password is incorrect/);
  });

  it('FR-01.1: the 6th failed attempt locks the account for 15 minutes', async () => {
    const lockEmail = 'lockme@medro.test';
    const lockId = await seedUser({
      email: lockEmail,
      roleId: ROLE.salesRep,
      password,
    });
    await h.lockout.clear(SEEDED_TENANT, lockEmail);

    // Five failures: still refused, but not locked.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        asUser(lockId, () =>
          h.auth.login(SEEDED_TENANT, { email: lockEmail, password: 'nope-nope-nope' }),
        ),
      ).rejects.toThrow(UnauthenticatedError);
    }
    expect(await h.lockout.lockedForSeconds(SEEDED_TENANT, lockEmail)).toBe(0);

    // The sixth locks it.
    await expect(
      asUser(lockId, () =>
        h.auth.login(SEEDED_TENANT, { email: lockEmail, password: 'nope-nope-nope' }),
      ),
    ).rejects.toThrow(UnauthenticatedError);

    const remaining = await h.lockout.lockedForSeconds(SEEDED_TENANT, lockEmail);
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThanOrEqual(LockoutService.LOCK_DURATION_SECONDS);
    expect(LockoutService.LOCK_DURATION_SECONDS).toBe(15 * 60);
  });

  it('FR-01.1: a locked account refuses even the CORRECT password', async () => {
    const lockEmail = 'lockme2@medro.test';
    const lockId = await seedUser({
      email: lockEmail,
      roleId: ROLE.salesRep,
      password,
    });
    await h.lockout.clear(SEEDED_TENANT, lockEmail);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await expect(
        asUser(lockId, () =>
          h.auth.login(SEEDED_TENANT, { email: lockEmail, password: 'nope-nope-nope' }),
        ),
      ).rejects.toThrow();
    }

    // 429 with Retry-After, not 401: the credentials were never checked.
    await expect(
      asUser(lockId, () =>
        h.auth.login(SEEDED_TENANT, { email: lockEmail, password }),
      ),
    ).rejects.toThrow(RateLimitedError);
  });

  it('FR-01.1: the lockout is written to the audit log', async () => {
    const lockEmail = 'lockme3@medro.test';
    const lockId = await seedUser({
      email: lockEmail,
      roleId: ROLE.salesRep,
      password,
    });
    await h.lockout.clear(SEEDED_TENANT, lockEmail);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await expect(
        asUser(lockId, () =>
          h.auth.login(SEEDED_TENANT, { email: lockEmail, password: 'nope-nope-nope' }),
        ),
      ).rejects.toThrow();
    }

    // The Redis counter is ephemeral by design; the audit entry is not, so a
    // credential-stuffing run is still visible after the lock expires.
    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT after FROM audit_event
          WHERE action = 'login' AND after->>'outcome' = 'locked'
            AND after->>'email' = $1`,
        [lockEmail],
      ),
    );
    expect(rows.rowCount).toBe(1);
  });

  it('FR-01.1: a successful login clears the failure count', async () => {
    const clearEmail = 'clearme@medro.test';
    const clearId = await seedUser({
      email: clearEmail,
      roleId: ROLE.salesRep,
      password,
    });
    await h.lockout.clear(SEEDED_TENANT, clearEmail);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        asUser(clearId, () =>
          h.auth.login(SEEDED_TENANT, { email: clearEmail, password: 'nope-nope-nope' }),
        ),
      ).rejects.toThrow();
    }

    await asUser(clearId, () =>
      h.auth.login(SEEDED_TENANT, { email: clearEmail, password }),
    );

    // Five more failures must not lock: the counter restarted.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        asUser(clearId, () =>
          h.auth.login(SEEDED_TENANT, { email: clearEmail, password: 'nope-nope-nope' }),
        ),
      ).rejects.toThrow();
    }
    expect(await h.lockout.lockedForSeconds(SEEDED_TENANT, clearEmail)).toBe(0);
  });

  // --- FR-01.5 sessions ---------------------------------------------------

  it('FR-01.5: a session carries an 8 h idle and a 24 h absolute deadline', async () => {
    const pair = await asUser(repId, () =>
      h.auth.login(SEEDED_TENANT, { email, password }),
    );
    const claims = await h.tokens.verifyAccessToken(pair.accessToken);
    const session = await asUser(repId, () => h.sessions.validate(claims.sid));

    expect(session).not.toBeNull();
    const idleHours =
      (session!.idleExpiresAt.getTime() - session!.createdAt.getTime()) / 3_600_000;
    const absoluteHours =
      (session!.absoluteExpiresAt.getTime() - session!.createdAt.getTime()) /
      3_600_000;

    expect(Math.round(idleHours)).toBe(8);
    expect(Math.round(absoluteHours)).toBe(24);
  });

  it('FR-01.5: refresh rotates the token and slides idle but not absolute', async () => {
    const first = await asUser(repId, () =>
      h.auth.login(SEEDED_TENANT, { email, password }),
    );
    const claims = await h.tokens.verifyAccessToken(first.accessToken);
    const before = await asUser(repId, () => h.sessions.validate(claims.sid));

    const second = await asUser(repId, () => h.auth.refresh(first.refreshToken));
    expect(second.refreshToken).not.toBe(first.refreshToken);

    const after = await asUser(repId, () => h.sessions.validate(claims.sid));
    expect(after!.idleExpiresAt.getTime()).toBeGreaterThanOrEqual(
      before!.idleExpiresAt.getTime(),
    );
    // The absolute deadline never moves, however active the session is.
    expect(after!.absoluteExpiresAt.getTime()).toBe(
      before!.absoluteExpiresAt.getTime(),
    );
  });

  it('FR-01.5: a rotated-away refresh token stops working', async () => {
    const first = await asUser(repId, () =>
      h.auth.login(SEEDED_TENANT, { email, password }),
    );
    await asUser(repId, () => h.auth.refresh(first.refreshToken));

    // Replaying the old token is the signal that it was captured.
    await expect(
      asUser(repId, () => h.auth.refresh(first.refreshToken)),
    ).rejects.toThrow(UnauthenticatedError);
  });

  it('FR-01.5: the device list shows active sessions and marks the current one', async () => {
    const listEmail = 'devices@medro.test';
    const listId = await seedUser({
      email: listEmail,
      roleId: ROLE.salesRep,
      password,
    });

    const laptop = await asUser(listId, () =>
      h.auth.login(SEEDED_TENANT, {
        email: listEmail,
        password,
        deviceLabel: 'Chrome on Windows',
      }),
    );
    await asUser(listId, () =>
      h.auth.login(SEEDED_TENANT, {
        email: listEmail,
        password,
        deviceLabel: 'Safari on iPhone',
      }),
    );

    const sessions = await asUser(listId, () => h.sessions.listActive(listId));
    expect(sessions).toHaveLength(2);
    expect(sessions.map((s) => s.deviceLabel).sort()).toEqual([
      'Chrome on Windows',
      'Safari on iPhone',
    ]);

    const claims = await h.tokens.verifyAccessToken(laptop.accessToken);
    expect(sessions.some((s) => s.id === claims.sid)).toBe(true);
  });

  it('FR-01.5: remote logout invalidates that session immediately', async () => {
    const remoteEmail = 'remote@medro.test';
    const remoteId = await seedUser({
      email: remoteEmail,
      roleId: ROLE.salesRep,
      password,
    });

    const phone = await asUser(remoteId, () =>
      h.auth.login(SEEDED_TENANT, { email: remoteEmail, password, deviceLabel: 'phone' }),
    );
    const claims = await h.tokens.verifyAccessToken(phone.accessToken);

    expect(await asUser(remoteId, () => h.sessions.validate(claims.sid))).not.toBeNull();

    await asUser(remoteId, () =>
      h.sessions.revoke(claims.sid, remoteId, 'remote'),
    );

    // "within 60 seconds" — it is immediate, because every request checks the
    // session registry rather than trusting the JWT's own expiry.
    expect(await asUser(remoteId, () => h.sessions.validate(claims.sid))).toBeNull();
  });

  it('FR-01.5: a revoked session cannot be refreshed either', async () => {
    const revokeEmail = 'revoked@medro.test';
    const revokeId = await seedUser({
      email: revokeEmail,
      roleId: ROLE.salesRep,
      password,
    });

    const pair = await asUser(revokeId, () =>
      h.auth.login(SEEDED_TENANT, { email: revokeEmail, password }),
    );
    const claims = await h.tokens.verifyAccessToken(pair.accessToken);
    await asUser(revokeId, () => h.sessions.revoke(claims.sid, revokeId, 'remote'));

    await expect(
      asUser(revokeId, () => h.auth.refresh(pair.refreshToken)),
    ).rejects.toThrow(UnauthenticatedError);
  });

  it('FR-01.5: one user cannot revoke another user session', async () => {
    const victimId = await seedUser({
      email: 'victim@medro.test',
      roleId: ROLE.salesRep,
      password,
    });
    const attackerId = await seedUser({
      email: 'attacker@medro.test',
      roleId: ROLE.salesRep,
      password,
    });

    const victimSession = await asUser(victimId, () =>
      h.auth.login(SEEDED_TENANT, { email: 'victim@medro.test', password }),
    );
    const claims = await h.tokens.verifyAccessToken(victimSession.accessToken);

    const revoked = await asUser(attackerId, () =>
      h.sessions.revoke(claims.sid, attackerId, 'remote'),
    );
    expect(revoked).toBe(false);

    // And the victim's session is untouched.
    expect(await asUser(victimId, () => h.sessions.validate(claims.sid))).not.toBeNull();
  });

  it('FR-01.5: an access token is rejected once its signature key changes', async () => {
    const pair = await asUser(repId, () =>
      h.auth.login(SEEDED_TENANT, { email, password }),
    );

    // Rotating JWT_SECRET is the emergency control that logs everyone out.
    const rotated = new TokenService('a-completely-different-secret-value-32ch');
    await expect(rotated.verifyAccessToken(pair.accessToken)).rejects.toThrow(
      UnauthenticatedError,
    );
  });

  it('FR-01.1: login is recorded in the audit log', async () => {
    const auditEmail = 'audited@medro.test';
    const auditId = await seedUser({
      email: auditEmail,
      roleId: ROLE.salesRep,
      password,
    });

    await asUser(auditId, () =>
      h.auth.login(SEEDED_TENANT, { email: auditEmail, password }),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT after FROM audit_event
          WHERE action = 'login' AND object_id = $1
            AND after->>'outcome' = 'success'`,
        [auditId],
      ),
    );
    expect(rows.rowCount).toBe(1);
  });
});
