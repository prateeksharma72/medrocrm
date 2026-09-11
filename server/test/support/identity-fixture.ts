import { Client, Pool } from 'pg';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { AuditWriter } from '../../src/shared-kernel/audit/audit.writer.js';
import { createPool } from '../../src/shared-kernel/db/pools.js';
import { TenantDb } from '../../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../src/shared-kernel/ids/uuidv7.js';
import { runInTenantContext } from '../../src/shared-kernel/tenant/tenant-context.js';
import { AccessService } from '../../src/modules/identity/internal/service/access.service.js';
import { AuthService } from '../../src/modules/identity/internal/service/auth.service.js';
import { LockoutService } from '../../src/modules/identity/internal/service/lockout.service.js';
import {
  LocalBreachChecker,
  PasswordService,
} from '../../src/modules/identity/internal/service/password.service.js';
import { SessionService } from '../../src/modules/identity/internal/service/session.service.js';
import { TokenService } from '../../src/modules/identity/internal/service/token.service.js';
import { UserService } from '../../src/modules/identity/internal/service/user.service.js';

/**
 * Shared wiring for the identity integration suites.
 *
 * Builds the real services against the real database — no mocks except the
 * breach checker's network call, which is behind an interface precisely so a
 * test does not depend on it (FR-01.1).
 *
 * The seeded tenant and roles come from migration 0005, so these tests exercise
 * the same seed a fresh environment gets rather than a fixture that could drift
 * from it.
 */
export const SEEDED_TENANT = '01900000-0000-7000-8000-000000000001' as Uuid;

export const ROLE = {
  superAdmin: '01900000-0002-7000-8000-000000000001' as Uuid,
  salesManager: '01900000-0002-7000-8000-000000000002' as Uuid,
  salesRep: '01900000-0002-7000-8000-000000000003' as Uuid,
  customerSuccess: '01900000-0002-7000-8000-000000000004' as Uuid,
  readOnly: '01900000-0002-7000-8000-000000000005' as Uuid,
} as const;

export interface IdentityHarness {
  readonly pool: Pool;
  readonly db: TenantDb;
  readonly redis: Redis;
  readonly auth: AuthService;
  readonly users: UserService;
  readonly sessions: SessionService;
  readonly access: AccessService;
  readonly passwords: PasswordService;
  readonly lockout: LockoutService;
  readonly tokens: TokenService;
  close(): Promise<void>;
}

export function buildHarness(): IdentityHarness {
  const pool = createPool({
    connectionString: inject('databaseUrl'),
    role: 'app',
    runtime: 'web',
  });
  const db = new TenantDb(pool);
  const redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });

  const passwords = new PasswordService(new LocalBreachChecker());
  const lockout = new LockoutService(redis);
  const sessions = new SessionService(db);
  const audit = new AuditWriter();
  const tokens = new TokenService(
    'test-secret-at-least-thirty-two-characters-long',
  );
  const access = new AccessService(db);
  const auth = new AuthService(db, passwords, lockout, sessions, tokens, audit);
  const users = new UserService(db, passwords, sessions, audit);

  return {
    pool,
    db,
    redis,
    auth,
    users,
    sessions,
    access,
    passwords,
    lockout,
    tokens,
    async close() {
      await redis.quit();
      await pool.end();
    },
  };
}

/** Runs `fn` as a given user of the seeded tenant. */
export function asUser<T>(userId: Uuid, fn: () => Promise<T>): Promise<T> {
  return runInTenantContext(
    {
      tenantId: SEEDED_TENANT,
      userId,
      correlationId: newId(),
      source: 'test',
    },
    fn,
  );
}

/**
 * Creates an active user directly, bypassing the invitation flow.
 *
 * Superuser, because these rows are the fixture the tests then act *as* — and
 * because creating the first user is the bootstrap problem every system has:
 * there is nobody to authorise it.
 */
export async function seedUser(input: {
  email: string;
  roleId: Uuid;
  teamId?: Uuid | null;
  password?: string;
  status?: string;
}): Promise<Uuid> {
  const id = newId();
  const admin = new Client({ connectionString: inject('superuserUrl') });
  await admin.connect();

  try {
    // Argon2 through the real service, so a seeded user's password verifies by
    // the same path a real one does.
    const passwords = new PasswordService(new LocalBreachChecker());
    const hash = input.password ? await passwords.hash(input.password) : null;

    await admin.query(
      `INSERT INTO app_user
         (id, tenant_id, email, full_name, role_id, team_id, timezone, status,
          password_hash, sessions_valid_from, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Asia/Kolkata', $7, $8, now(), now(), now())`,
      [
        id,
        SEEDED_TENANT,
        input.email,
        input.email.split('@')[0],
        input.roleId,
        input.teamId ?? null,
        input.status ?? 'active',
        hash,
      ],
    );
  } finally {
    await admin.end();
  }

  return id;
}

export async function seedTeam(name: string): Promise<Uuid> {
  const id = newId();
  const admin = new Client({ connectionString: inject('superuserUrl') });
  await admin.connect();
  try {
    await admin.query(
      `INSERT INTO team (id, tenant_id, name, created_at, updated_at)
       VALUES ($1, $2, $3, now(), now())`,
      [id, SEEDED_TENANT, name],
    );
  } finally {
    await admin.end();
  }
  return id;
}

/** Runs arbitrary SQL as the superuser, for fixture setup only. */
export async function asSuperuser<T>(
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const admin = new Client({ connectionString: inject('superuserUrl') });
  await admin.connect();
  try {
    return await fn(admin);
  } finally {
    await admin.end();
  }
}
