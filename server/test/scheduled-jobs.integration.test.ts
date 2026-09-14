import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { AuditWriter } from '../src/shared-kernel/audit/audit.writer.js';
import { createPool } from '../src/shared-kernel/db/pools.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import { TenantDirectory } from '../src/shared-kernel/tenant/tenant-directory.js';
import { AccessService } from '../src/modules/identity/internal/service/access.service.js';
import { UserService } from '../src/modules/identity/internal/service/user.service.js';
import {
  LocalBreachChecker,
  PasswordService,
} from '../src/modules/identity/internal/service/password.service.js';
import { SessionService } from '../src/modules/identity/internal/service/session.service.js';
import { CustomFieldService } from '../src/modules/admin/internal/service/custom-field.service.js';
import { ConfigurationService } from '../src/modules/admin/internal/service/configuration.service.js';
import { AssignmentService } from '../src/modules/lead/internal/service/assignment.service.js';
import { BulkService } from '../src/modules/lead/internal/service/bulk.service.js';
import { DedupeService } from '../src/modules/lead/internal/service/dedupe.service.js';
import { LeadService } from '../src/modules/lead/internal/service/lead.service.js';
import { ScoringService } from '../src/modules/lead/internal/service/scoring.service.js';
import { SlaService } from '../src/modules/lead/internal/service/sla.service.js';
import { LeadJobs } from '../src/modules/lead/internal/jobs/lead.jobs.js';
import { SubscriptionService } from '../src/modules/account/internal/service/subscription.service.js';
import { AccountJobs } from '../src/modules/account/internal/jobs/account.jobs.js';
import { ActivityService } from '../src/modules/activity/internal/service/activity.service.js';
import { TaskService } from '../src/modules/activity/internal/service/task.service.js';
import { PlaybookService } from '../src/modules/activity/internal/service/playbook.service.js';
import { ActivityJobs } from '../src/modules/activity/internal/jobs/activity.jobs.js';
import { NotificationService } from '../src/modules/notification/internal/service/notification.service.js';
import { NotificationJobs } from '../src/modules/notification/internal/jobs/notification.jobs.js';
import { NullMailSender } from '../src/modules/notification/internal/adapter/smtp-mail.adapter.js';
import { AutomationEngine } from '../src/modules/automation/internal/service/automation.engine.js';
import { AutomationJobs } from '../src/modules/automation/internal/jobs/automation.jobs.js';
import { ReportingJobs } from '../src/modules/reporting/internal/jobs/reporting.jobs.js';
import { ReadModelRefresher } from '../src/modules/reporting/internal/service/read-model.refresher.js';
import { asSuperuser } from './support/identity-fixture.js';
import { removeTenant, seedSecondTenant, type SeededTenant } from './support/second-tenant.js';

/**
 * Every scheduled job, driven through its OUTER entry point, against TWO
 * tenants.
 *
 * This suite exists because of a specific failure. Day 4 found that every sweep
 * in the system was inert: each read its work with an unscoped cross-tenant
 * query, and outside a tenant scope every RLS policy evaluates to NULL, so the
 * query returned zero rows with no error. SLA breaches never fired. Nurtured
 * leads never reopened. Renewal deals were never created.
 *
 * Every one of those had tests. Every test called an INNER helper —
 * `dueTimers()`, `publishDueRenewals(tx)` — from inside a tenant scope the test
 * itself had opened, so the missing scope in the caller was invisible.
 *
 * Hence the convention, now recorded in CLAUDE.md:
 *
 *   **A scheduled job is tested through the function the scheduler calls, with
 *   no ambient tenant scope, against at least two tenants, asserting work
 *   happened in both.**
 *
 * Two tenants and not one, because with a single tenant a job that iterates
 * `TenantDirectory` is indistinguishable from one that hard-codes the first
 * tenant it finds — which is the bug in a different costume.
 *
 * The one exception is partition maintenance, which is DDL on shared tables and
 * genuinely has no tenant. It is tested for what it does instead.
 */
describe('scheduled jobs: every sweep, outer entry point, two tenants', () => {
  let pool: ReturnType<typeof createPool>;
  let db: TenantDb;
  let redis: Redis;
  let migratePool: ReturnType<typeof createPool>;

  let leadJobs: LeadJobs;
  let accountJobs: AccountJobs;
  let activityJobs: ActivityJobs;
  let notificationJobs: NotificationJobs;
  let automationJobs: AutomationJobs;
  let mail: NullMailSender;

  let second: SeededTenant;
  let first: SeededTenant;

  const PRIMARY = '01900000-0000-7000-8000-000000000001' as Uuid;

  beforeAll(async () => {
    pool = createPool({
      connectionString: inject('databaseUrl'),
      role: 'app',
      runtime: 'worker',
    });
    migratePool = createPool({
      connectionString: inject('superuserUrl'),
      role: 'migrate',
      runtime: 'worker',
      max: 2,
    });
    db = new TenantDb(pool);
    redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });

    // Two tenants, both of which the directory knows about. This is the whole
    // point: a job that only ever looks at `tenants.all()[0]` fails here.
    second = await seedSecondTenant();
    first = await seedSecondTenant();

    const tenants = new TenantDirectory([first.tenantId, second.tenantId]);

    const audit = new AuditWriter();
    const access = new AccessService(db);
    const users = new UserService(
      db,
      new PasswordService(new LocalBreachChecker()),
      new SessionService(db),
      audit,
    );
    const customFields = new CustomFieldService(db, audit);
    const configuration = new ConfigurationService(db, audit);

    const sla = new SlaService(db);
    const leads = new LeadService(
      db,
      new DedupeService(db),
      new AssignmentService(db, redis),
      sla,
      new ScoringService(db),
      audit,
    );

    leadJobs = new LeadJobs(
      db,
      redis,
      sla,
      leads,
      new BulkService(db, redis),
      audit,
      tenants,
    );

    accountJobs = new AccountJobs(
      db,
      redis,
      new SubscriptionService(db, audit, access),
      tenants,
    );

    const activities = new ActivityService(db, access);
    const tasks = new TaskService(db, audit, access, activities);
    activityJobs = new ActivityJobs(db, redis, tasks, tenants, migratePool);

    mail = new NullMailSender();
    notificationJobs = new NotificationJobs(db, redis, mail, tenants);

    const notifications = new NotificationService(db, redis);
    const playbooks = new PlaybookService(db, access, users, configuration, tasks);
    automationJobs = new AutomationJobs(
      db,
      redis,
      new AutomationEngine(db, users, leads, tasks, playbooks, notifications),
      tenants,
    );

    void customFields;
    void PRIMARY;
  }, 180_000);

  afterAll(async () => {
    await removeTenant(first.tenantId);
    await removeTenant(second.tenantId);
    await redis.quit();
    await migratePool.end();
    await pool.end();
  }, 120_000);

  /** Rows belonging to one tenant, read as the superuser to bypass RLS. */
  const countFor = async (sql: string, tenantId: string): Promise<number> => {
    const result = await asSuperuser((client) =>
      client.query<{ total: string }>(sql, [tenantId]),
    );
    return Number(result.rows[0]!.total);
  };

  // --- FR-02.8 -------------------------------------------------------------

  it('FR-02.8: the SLA sweep fires timers in BOTH tenants', async () => {
    // No ambient tenant scope — exactly as BullMQ calls it.
    const result = await leadJobs.sweepSlaTimers();
    expect(result.fired).toBeGreaterThanOrEqual(2);

    for (const tenant of [first, second]) {
      const fired = await countFor(
        `SELECT count(*)::text AS total FROM sla_timer
          WHERE tenant_id = $1 AND fired_at IS NOT NULL`,
        tenant.tenantId,
      );
      expect(fired).toBeGreaterThanOrEqual(1);

      const breached = await countFor(
        `SELECT count(*)::text AS total FROM lead
          WHERE tenant_id = $1 AND sla_breached_at IS NOT NULL`,
        tenant.tenantId,
      );
      expect(breached).toBeGreaterThanOrEqual(1);
    }
  });

  // --- FR-02.6 -------------------------------------------------------------

  it('FR-02.6: the nurture sweep reopens leads in BOTH tenants', async () => {
    const result = await leadJobs.reopenNurturedLeads();
    expect(result.reopened).toBeGreaterThanOrEqual(2);

    for (const tenant of [first, second]) {
      const status = await asSuperuser((client) =>
        client.query<{ status: string }>(
          `SELECT status FROM lead WHERE id = $1`,
          [tenant.nurturedLead],
        ),
      );
      expect(status.rows[0]!.status).toBe('new');
    }
  });

  // --- FR-03.5 -------------------------------------------------------------

  it('FR-03.5: the renewal sweep publishes in BOTH tenants', async () => {
    const published = await accountJobs.sweep();
    expect(published).toBeGreaterThanOrEqual(2);

    for (const tenant of [first, second]) {
      const events = await countFor(
        `SELECT count(*)::text AS total FROM outbox
          WHERE tenant_id = $1
            AND event_type = 'account.SubscriptionRenewalDue'`,
        tenant.tenantId,
      );
      expect(events).toBeGreaterThanOrEqual(1);
    }
  });

  // --- FR-05.4 -------------------------------------------------------------

  it('FR-05.4: the reminder sweep fires in BOTH tenants', async () => {
    const fired = await activityJobs.sweepReminders();
    expect(fired).toBeGreaterThanOrEqual(2);

    for (const tenant of [first, second]) {
      const claimed = await asSuperuser((client) =>
        client.query<{ fired_at: Date | null }>(
          `SELECT fired_at FROM task_reminder WHERE id = $1`,
          [tenant.reminderId],
        ),
      );
      expect(claimed.rows[0]!.fired_at).not.toBeNull();
    }
  });

  // --- FR-13.1 -------------------------------------------------------------

  it('FR-13.1: the digest sweep emails users in BOTH tenants', async () => {
    const before = mail.sent.length;
    await notificationJobs.sweep();
    expect(mail.sent.length - before).toBeGreaterThanOrEqual(2);

    for (const tenant of [first, second]) {
      const emailed = await countFor(
        `SELECT count(*)::text AS total FROM notification
          WHERE tenant_id = $1 AND emailed_at IS NOT NULL`,
        tenant.tenantId,
      );
      expect(emailed).toBeGreaterThanOrEqual(1);
    }
  });

  // --- FR-08 ---------------------------------------------------------------

  it('FR-08: the idle-deal sweep fires in BOTH tenants', async () => {
    const fired = await automationJobs.sweep();
    expect(fired).toBeGreaterThanOrEqual(2);

    for (const tenant of [first, second]) {
      const tasks = await countFor(
        `SELECT count(*)::text AS total FROM task
          WHERE tenant_id = $1 AND title = 'Sweep idle follow-up'`,
        tenant.tenantId,
      );
      expect(tasks).toBeGreaterThanOrEqual(1);
    }
  });

  it('FR-08: running the idle sweep twice in a day does not duplicate', async () => {
    await automationJobs.sweep();

    for (const tenant of [first, second]) {
      const tasks = await countFor(
        `SELECT count(*)::text AS total FROM task
          WHERE tenant_id = $1 AND title = 'Sweep idle follow-up'`,
        tenant.tenantId,
      );
      // The synthetic event id is derived from (deal, day), so the engine's
      // (rule_id, event_id) guard refuses the second run.
      expect(tasks).toBe(1);
    }
  });

  // --- TAD 3.1 -------------------------------------------------------------

  it('TAD 3.1: partition maintenance runs with no tenant scope at all', async () => {
    // The documented exception to the two-tenant rule: this is DDL on shared
    // tables, and partitions are not tenant-specific. It still has to be driven
    // through its outer entry point, because that is where the wrong database
    // role would show up — `crm_app` holds no CREATE on the schema.
    const result = await activityJobs.maintainPartitions();

    expect(Array.isArray(result.created)).toBe(true);
    expect(Array.isArray(result.dropped)).toBe(true);

    const partitions = await asSuperuser((client) =>
      client.query<{ total: string }>(
        `SELECT count(*)::text AS total
           FROM pg_inherits i
           JOIN pg_class parent ON parent.oid = i.inhparent
          WHERE parent.relname = 'activity'`,
      ),
    );
    // The current month plus three ahead, at least.
    expect(Number(partitions.rows[0]!.total)).toBeGreaterThanOrEqual(4);
  });

  it('FR-14.1: audit retention drops only whole expired partitions', async () => {
    // A partition entirely older than the 36-month window, and one inside it.
    const expired = 'audit_event_2019_01';
    const recent = `audit_event_${new Date().getUTCFullYear()}_01`;

    await asSuperuser(async (client) => {
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${expired} PARTITION OF audit_event
           FOR VALUES FROM ('2019-01-01') TO ('2019-02-01')`,
      );
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${recent} PARTITION OF audit_event
           FOR VALUES FROM ('${new Date().getUTCFullYear()}-01-01')
                        TO ('${new Date().getUTCFullYear()}-02-01')`,
      );
    });

    const result = await activityJobs.maintainPartitions();

    expect(result.dropped).toContain(expired);
    expect(result.dropped).not.toContain(recent);

    const stillThere = await asSuperuser((client) =>
      client.query(`SELECT 1 FROM pg_class WHERE relname = $1`, [recent]),
    );
    expect(stillThere.rowCount).toBe(1);
  });

  it('FR-09.1: the hourly read-model rebuild writes rows for BOTH tenants', async () => {
    const reportingJobs = new ReportingJobs(
      redis,
      new ReadModelRefresher(db, new TenantDirectory([first.tenantId, second.tenantId])),
    );

    const result = await reportingJobs.refreshReadModels();

    expect(result.tenants).toBe(2);
    for (const tenant of [first, second]) {
      // Each tenant's fixture has leads, an open deal and a subscription.
      expect(result.rows[tenant.tenantId]?.lead_funnel_daily).toBeGreaterThan(0);
      expect(result.rows[tenant.tenantId]?.pipeline_daily).toBeGreaterThan(0);
      expect(result.rows[tenant.tenantId]?.mrr_monthly).toBeGreaterThan(0);

      expect(
        await countFor(
          `SELECT count(*) AS total FROM report_pipeline_daily WHERE tenant_id = $1`,
          tenant.tenantId,
        ),
      ).toBeGreaterThan(0);
      expect(
        await countFor(
          `SELECT count(*) AS total FROM report_refresh WHERE tenant_id = $1`,
          tenant.tenantId,
        ),
      ).toBe(5);
    }

    // A rebuild replaces rather than appends: running it again leaves the same
    // number of rows.
    const before = await countFor(
      `SELECT count(*) AS total FROM report_lead_funnel_daily WHERE tenant_id = $1`,
      first.tenantId,
    );
    await reportingJobs.refreshReadModels();
    expect(
      await countFor(
        `SELECT count(*) AS total FROM report_lead_funnel_daily WHERE tenant_id = $1`,
        first.tenantId,
      ),
    ).toBe(before);
  });

  // --- The convention itself ----------------------------------------------

  it('the convention: a sweep with an empty directory is refused, not silent', () => {
    // The failure mode this whole suite exists for is a job that does nothing
    // and says it succeeded. A directory with no tenants is that, at the
    // configuration level, so it throws rather than iterating zero times.
    expect(() => new TenantDirectory([])).toThrow(/at least one tenant/i);
  });
});
