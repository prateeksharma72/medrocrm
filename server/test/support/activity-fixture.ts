import { Pool } from 'pg';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { AuditWriter } from '../../src/shared-kernel/audit/audit.writer.js';
import { createPool } from '../../src/shared-kernel/db/pools.js';
import { TenantDb } from '../../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../src/shared-kernel/ids/uuidv7.js';
import { TenantDirectory } from '../../src/shared-kernel/tenant/tenant-directory.js';
import { AccessService } from '../../src/modules/identity/internal/service/access.service.js';
import { UserService } from '../../src/modules/identity/internal/service/user.service.js';
import { PasswordService } from '../../src/modules/identity/internal/service/password.service.js';
import { SessionService } from '../../src/modules/identity/internal/service/session.service.js';
import { LocalBreachChecker } from '../../src/modules/identity/internal/service/password.service.js';
import { CustomFieldService } from '../../src/modules/admin/internal/service/custom-field.service.js';
import { ConfigurationService } from '../../src/modules/admin/internal/service/configuration.service.js';
import { ActivityService } from '../../src/modules/activity/internal/service/activity.service.js';
import { AttachmentService } from '../../src/modules/activity/internal/service/attachment.service.js';
import { NoteService } from '../../src/modules/activity/internal/service/note.service.js';
import { PlaybookService } from '../../src/modules/activity/internal/service/playbook.service.js';
import { TaskService } from '../../src/modules/activity/internal/service/task.service.js';
import {
  ActivityTaskCreator,
  PartitionGuard,
  TimelineAccountPanel,
} from '../../src/modules/activity/internal/service/ports.js';
import { ActivityEventHandlers } from '../../src/modules/activity/internal/jobs/activity.handlers.js';
import { ActivityJobs } from '../../src/modules/activity/internal/jobs/activity.jobs.js';
import { NotificationService } from '../../src/modules/notification/internal/service/notification.service.js';
import { NotificationEventHandlers } from '../../src/modules/notification/internal/jobs/notification.handlers.js';
import { NotificationJobs } from '../../src/modules/notification/internal/jobs/notification.jobs.js';
import { NullMailSender } from '../../src/modules/notification/internal/adapter/smtp-mail.adapter.js';
import { AutomationEngine } from '../../src/modules/automation/internal/service/automation.engine.js';
import { AutomationService } from '../../src/modules/automation/internal/service/automation.service.js';
import { AutomationEventHandlers } from '../../src/modules/automation/internal/jobs/automation.handlers.js';
import { AutomationJobs } from '../../src/modules/automation/internal/jobs/automation.jobs.js';
import { AuditService } from '../../src/modules/audit/internal/service/audit.service.js';
import type {
  PresignedUpload,
  StorageProvider,
} from '../../src/modules/activity/dto/storage.contract.js';
import { LeadService } from '../../src/modules/lead/internal/service/lead.service.js';
import { AssignmentService } from '../../src/modules/lead/internal/service/assignment.service.js';
import { DedupeService } from '../../src/modules/lead/internal/service/dedupe.service.js';
import { ScoringService } from '../../src/modules/lead/internal/service/scoring.service.js';
import { SlaService } from '../../src/modules/lead/internal/service/sla.service.js';

/**
 * The Day 4 modules, wired against the real database.
 *
 * One harness for `activity`, `notification`, `automation` and `audit` because
 * they are not separable in practice: an automation rule applies a playbook
 * that creates tasks that raise notifications, and every one of those writes a
 * timeline entry. Testing them apart would mean four harnesses that each had to
 * stub the other three.
 *
 * The wiring mirrors the four modules' `*.module.ts` files. If it diverges, the
 * suite stops testing what ships.
 */
export const SEEDED_TENANT = '01900000-0000-7000-8000-000000000001' as Uuid;

export const PLAYBOOK = {
  inboundFollowUp: '01900000-0017-7000-8000-000000000001' as Uuid,
  medroworksTrial: '01900000-0017-7000-8000-000000000002' as Uuid,
} as const;

export const AUTOMATION_RULE = {
  trialToCsm: '01900000-0019-7000-8000-000000000001' as Uuid,
  trialPlaybook: '01900000-0019-7000-8000-000000000002' as Uuid,
  inboundPlaybook: '01900000-0019-7000-8000-000000000003' as Uuid,
  idleTask: '01900000-0019-7000-8000-000000000004' as Uuid,
  idleNotify: '01900000-0019-7000-8000-000000000005' as Uuid,
  slaNotify: '01900000-0019-7000-8000-000000000006' as Uuid,
} as const;

/**
 * A storage provider that signs nothing and talks to nobody.
 *
 * The real adapter's `presignUpload` is local computation — it never calls S3 —
 * so the only thing a live MinIO would add to these tests is a dependency that
 * can be down. What matters here is that the service validates before it mints,
 * and that the key is generated rather than taken from the filename.
 */
export class FakeStorage implements StorageProvider {
  readonly uploads: Array<{ storageKey: string; filename: string }> = [];
  readonly removed: string[] = [];

  async presignUpload(input: {
    tenantId: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<PresignedUpload> {
    const storageKey = `${input.tenantId}/${newId()}`;
    this.uploads.push({ storageKey, filename: input.filename });

    return {
      url: `https://storage.test/${storageKey}?signed=1`,
      storageKey,
      expiresInSeconds: 900,
      requiredHeaders: {
        'content-type': input.contentType,
        'content-length': String(input.sizeBytes),
      },
    };
  }

  /** Bytes the server generated, kept in memory so a test can inspect them. */
  readonly stored = new Map<string, Uint8Array>();

  async put(input: {
    tenantId: string;
    filename: string;
    contentType: string;
    body: Uint8Array;
  }): Promise<{ storageKey: string; sizeBytes: number }> {
    const storageKey = `${input.tenantId}/${newId()}`;
    this.stored.set(storageKey, input.body);
    return { storageKey, sizeBytes: input.body.byteLength };
  }

  async presignDownload(
    storageKey: string,
    filename: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    return `https://storage.test/${storageKey}?download=${encodeURIComponent(filename)}&expires=${expiresInSeconds}`;
  }

  async get(storageKey: string): Promise<Uint8Array> {
    const body = this.stored.get(storageKey);
    if (!body) throw new Error(`No object ${storageKey}`);
    return body;
  }

  async remove(storageKey: string): Promise<void> {
    this.removed.push(storageKey);
  }

  async head(): Promise<{ exists: boolean; sizeBytes: number }> {
    return { exists: true, sizeBytes: 1 };
  }
}

export interface ActivityHarness {
  readonly pool: Pool;
  readonly db: TenantDb;
  readonly redis: Redis;
  readonly activities: ActivityService;
  readonly tasks: TaskService;
  readonly playbooks: PlaybookService;
  readonly notes: NoteService;
  readonly attachments: AttachmentService;
  readonly storage: FakeStorage;
  readonly timelinePanel: TimelineAccountPanel;
  readonly taskCreator: ActivityTaskCreator;
  readonly partitions: PartitionGuard;
  readonly activityHandlers: ActivityEventHandlers;
  readonly activityJobs: ActivityJobs;
  readonly notifications: NotificationService;
  readonly notificationHandlers: NotificationEventHandlers;
  readonly notificationJobs: NotificationJobs;
  readonly mail: NullMailSender;
  readonly automation: AutomationService;
  readonly engine: AutomationEngine;
  readonly automationHandlers: AutomationEventHandlers;
  readonly automationJobs: AutomationJobs;
  readonly audit: AuditService;
  readonly leads: LeadService;
  readonly access: AccessService;
  close(): Promise<void>;
}

export function buildActivityHarness(): ActivityHarness {
  const pool = createPool({
    connectionString: inject('databaseUrl'),
    role: 'app',
    runtime: 'web',
  });
  const db = new TenantDb(pool);
  const redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });

  const auditWriter = new AuditWriter();
  const access = new AccessService(db);
  const users = new UserService(
    db,
    new PasswordService(new LocalBreachChecker()),
    new SessionService(db),
    auditWriter,
  );
  const customFields = new CustomFieldService(db, auditWriter);
  const configuration = new ConfigurationService(db, auditWriter);

  const activities = new ActivityService(db, access);
  const tasks = new TaskService(db, auditWriter, access, activities);
  const playbooks = new PlaybookService(db, access, users, configuration, tasks);
  const notes = new NoteService(db, access, activities);
  const storage = new FakeStorage();
  const attachments = new AttachmentService(db, access, storage);

  const notifications = new NotificationService(db, redis);
  const mail = new NullMailSender();
  const tenants = new TenantDirectory([SEEDED_TENANT]);
  // Partition maintenance is DDL and needs the role that owns it.
  const migratePool = createPool({
    connectionString: inject('superuserUrl'),
    role: 'migrate',
    runtime: 'worker',
    max: 2,
  });

  const leads = new LeadService(
    db,
    new DedupeService(db),
    new AssignmentService(db, redis),
    new SlaService(db),
    new ScoringService(db),
    auditWriter,
  );

  const engine = new AutomationEngine(
    db,
    users,
    leads,
    tasks,
    playbooks,
    notifications,
  );

  return {
    pool,
    db,
    redis,
    activities,
    tasks,
    playbooks,
    notes,
    attachments,
    storage,
    timelinePanel: new TimelineAccountPanel(activities),
    taskCreator: new ActivityTaskCreator(db, tasks),
    partitions: new PartitionGuard(db),
    activityHandlers: new ActivityEventHandlers(activities),
    activityJobs: new ActivityJobs(db, redis, tasks, tenants, migratePool),
    notifications,
    notificationHandlers: new NotificationEventHandlers(notifications),
    notificationJobs: new NotificationJobs(db, redis, mail, tenants),
    mail,
    automation: new AutomationService(db, auditWriter, access, engine),
    engine,
    automationHandlers: new AutomationEventHandlers(engine),
    automationJobs: new AutomationJobs(db, redis, engine, tenants),
    audit: new AuditService(db, access),
    leads,
    access,
    close: async () => {
      await redis.quit();
      await migratePool.end();
      await pool.end();
    },
  };
}
