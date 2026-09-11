import { isUuid, type Uuid } from '../shared-kernel/ids/uuidv7.js';

/**
 * Process configuration, read once at boot (TAD 2.12).
 *
 * One deployable, two roles. `MEDRO_ROLE` is the only thing that differs
 * between the HTTP tier and the workers — same image, same code (ADR-01), so
 * a worker cannot drift from the web tier's version of the domain.
 *
 * Everything here is validated at startup rather than at first use. A missing
 * DATABASE_URL should stop the container from reporting healthy, not surface
 * as a 500 on the first request that happens to touch the database.
 */
export type MedroRole = 'web' | 'worker';

export interface AppConfig {
  readonly role: MedroRole;
  readonly nodeEnv: string;
  readonly port: number;
  readonly databaseUrl: string;
  readonly migrateUrl: string;
  /** The relay's own role — BYPASSRLS, and privileged on `outbox` alone. */
  readonly relayUrl: string;
  /** HMAC key for access and refresh tokens (FR-01.5). */
  readonly jwtSecret: string;
  /**
   * The tenant unauthenticated routes resolve to (FRD 2.4: one tenant in v1).
   * Phase 3 replaces this with host-based resolution; see TenantResolver.
   */
  readonly defaultTenantId: Uuid;
  readonly redisUrl: string;
  /** Object storage for attachments (FR-05.3). MinIO locally, S3 deployed. */
  readonly storage: StorageConfig;
  /** Outbound mail (FR-13.1). MailHog locally, SES deployed. */
  readonly mail: MailConfig;
}

export interface StorageConfig {
  readonly endpoint: string | undefined;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
}

export interface MailConfig {
  readonly host: string | undefined;
  readonly port: number;
  readonly user: string | undefined;
  readonly password: string | undefined;
  readonly from: string;
  /**
   * Rewrite every recipient to `sandboxRecipient`.
   *
   * On unless `NODE_ENV=production`, deliberately defaulting to the safe side:
   * CLAUDE.md says no real email leaves a local or staging environment, and a
   * flag that has to be remembered is a flag that will be forgotten the day a
   * production dataset is restored into staging.
   */
  readonly sandbox: boolean;
  readonly sandboxRecipient: string | undefined;
}

const DEFAULT_PORT = 8080;

export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const role = env.MEDRO_ROLE ?? 'web';
  if (role !== 'web' && role !== 'worker') {
    throw new Error(
      `MEDRO_ROLE must be "web" or "worker", not "${role}". It selects what ` +
        'this process runs; there is no third mode and no default that would ' +
        'silently start the wrong half of the system.',
    );
  }

  const databaseUrl = required(env, 'DATABASE_URL');
  const redisUrl = env.REDIS_URL ?? 'redis://localhost:6379';

  return {
    role,
    nodeEnv: env.NODE_ENV ?? 'development',
    port: Number(env.PORT ?? DEFAULT_PORT),
    databaseUrl,
    // Only the migration step uses this. It falls back to the app URL so a
    // fresh clone runs, but every deployed environment sets both because the
    // roles genuinely differ (TAD 3.9).
    migrateUrl: env.DATABASE_MIGRATE_URL ?? databaseUrl,
    relayUrl: env.DATABASE_RELAY_URL ?? databaseUrl,
    jwtSecret: required(env, 'JWT_SECRET'),
    defaultTenantId: readTenantId(env),
    redisUrl,
    storage: {
      endpoint: env.S3_ENDPOINT ?? 'http://localhost:9000',
      region: env.S3_REGION ?? 'ap-south-1',
      bucket: env.S3_BUCKET ?? 'medro-attachments',
      accessKeyId: env.S3_ACCESS_KEY_ID ?? 'medro',
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? 'medro-local-secret',
      // MinIO needs path-style addressing; real S3 does not. Derived from
      // whether an endpoint was configured rather than set separately, because
      // the two always agree in practice.
      forcePathStyle: env.S3_FORCE_PATH_STYLE
        ? env.S3_FORCE_PATH_STYLE === 'true'
        : Boolean(env.S3_ENDPOINT ?? true),
    },
    mail: {
      host: env.SMTP_HOST ?? 'localhost',
      port: Number(env.SMTP_PORT ?? 1025),
      user: env.SMTP_USER,
      password: env.SMTP_PASSWORD,
      from: env.MAIL_FROM ?? 'Medro CRM <crm@medro.local>',
      sandbox: (env.NODE_ENV ?? 'development') !== 'production',
      sandboxRecipient: env.MAIL_SANDBOX_RECIPIENT ?? 'sandbox@medro.local',
    },
  };
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`${key} is not set.`);
  return value;
}

/**
 * The single tenant of v1 (FRD 2.4).
 *
 * Validated as a real UUIDv7 at boot rather than trusted: it is compared
 * against `tenant.id` on every unauthenticated request, and a malformed value
 * would fail as a confusing cast error on the first login instead of here.
 */
function readTenantId(env: NodeJS.ProcessEnv): Uuid {
  const value = env.DEFAULT_TENANT_ID;
  if (!value) throw new Error('DEFAULT_TENANT_ID is not set.');
  if (!isUuid(value)) {
    throw new Error(
      `DEFAULT_TENANT_ID is not a valid UUID: ${value}. It must match the ` +
        'tenant seeded by migration 0005.',
    );
  }
  return value;
}
