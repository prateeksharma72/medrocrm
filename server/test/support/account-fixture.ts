import { Pool } from 'pg';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { AuditWriter } from '../../src/shared-kernel/audit/audit.writer.js';
import { createPool } from '../../src/shared-kernel/db/pools.js';
import { TenantDb } from '../../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../src/shared-kernel/ids/uuidv7.js';
import { TenantDirectory } from '../../src/shared-kernel/tenant/tenant-directory.js';
import { AccessService } from '../../src/modules/identity/internal/service/access.service.js';
import { CustomFieldService } from '../../src/modules/admin/internal/service/custom-field.service.js';
import { AccountService } from '../../src/modules/account/internal/service/account.service.js';
import { AccountViewService } from '../../src/modules/account/internal/service/account-view.service.js';
import { ContactService } from '../../src/modules/account/internal/service/contact.service.js';
import { SubscriptionService } from '../../src/modules/account/internal/service/subscription.service.js';
import { AccountEventHandlers } from '../../src/modules/account/internal/jobs/account.handlers.js';
import { AccountJobs } from '../../src/modules/account/internal/jobs/account.jobs.js';
import { BoardService } from '../../src/modules/pipeline/internal/service/board.service.js';
import { CatalogService } from '../../src/modules/pipeline/internal/service/catalog.service.js';
import { ForecastService } from '../../src/modules/pipeline/internal/service/forecast.service.js';
import { LineItemService } from '../../src/modules/pipeline/internal/service/line-item.service.js';
import { OpportunityService } from '../../src/modules/pipeline/internal/service/opportunity.service.js';
import { StageService } from '../../src/modules/pipeline/internal/service/stage.service.js';
import { OpportunityAccountPanel } from '../../src/modules/pipeline/internal/service/account-panel.provider.js';
import { PipelineEventHandlers } from '../../src/modules/pipeline/internal/jobs/pipeline.handlers.js';
import type {
  TaskCreator,
  TaskRequest,
} from '../../src/modules/pipeline/dto/task-port.contract.js';

/**
 * The `account` and `pipeline` modules, wired against the real database.
 *
 * One harness for both because FR-03 and FR-04 are not separable in practice: a
 * conversion writes to both, the 360 view reads across them, and a renewal
 * starts in one and lands in the other. The wiring mirrors `account.module.ts`
 * and `pipeline.module.ts` — if it diverges, the suite stops testing what
 * ships.
 */
export const SEEDED_TENANT = '01900000-0000-7000-8000-000000000001' as Uuid;

export const PIPELINE = {
  services: '01900000-0008-7000-8000-000000000001' as Uuid,
  medroworks: '01900000-0008-7000-8000-000000000002' as Uuid,
  renewal: '01900000-0008-7000-8000-000000000003' as Uuid,
} as const;

/** Seeded stages, so a test can name one without a lookup (migration 0005). */
export const STAGE = {
  servicesDiscovery: '01900000-0009-7000-8000-000000000001' as Uuid,
  servicesProposal: '01900000-0009-7000-8000-000000000003' as Uuid,
  servicesWon: '01900000-0009-7000-8000-000000000006' as Uuid,
  servicesLost: '01900000-0009-7000-8000-000000000007' as Uuid,
  medroworksTrial: '01900000-0009-7000-8000-000000000011' as Uuid,
  medroworksWon: '01900000-0009-7000-8000-000000000016' as Uuid,
  renewalUpcoming: '01900000-0009-7000-8000-000000000021' as Uuid,
} as const;

export const TERRITORY = {
  india: '01900000-0003-7000-8000-000000000001' as Uuid,
  uae: '01900000-0003-7000-8000-000000000002' as Uuid,
} as const;

/** Records what the FR-04.9 handoff asked for, so a test can assert on it. */
export class RecordingTaskCreator implements TaskCreator {
  readonly requested: TaskRequest[] = [];

  async createTasks(tasks: readonly TaskRequest[]): Promise<readonly string[]> {
    this.requested.push(...tasks);
    return tasks.map(() => newId());
  }
}

export interface AccountHarness {
  readonly pool: Pool;
  readonly db: TenantDb;
  readonly redis: Redis;
  readonly accounts: AccountService;
  readonly contacts: ContactService;
  readonly subscriptions: SubscriptionService;
  readonly view: AccountViewService;
  readonly accountHandlers: AccountEventHandlers;
  readonly accountJobs: AccountJobs;
  readonly opportunities: OpportunityService;
  readonly stages: StageService;
  readonly lineItems: LineItemService;
  readonly boards: BoardService;
  readonly forecast: ForecastService;
  readonly catalog: CatalogService;
  readonly pipelineHandlers: PipelineEventHandlers;
  readonly tasks: RecordingTaskCreator;
  readonly access: AccessService;
  close(): Promise<void>;
}

export function buildAccountHarness(): AccountHarness {
  const pool = createPool({
    connectionString: inject('databaseUrl'),
    role: 'app',
    runtime: 'web',
  });
  const db = new TenantDb(pool);
  const redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });

  const audit = new AuditWriter();
  const access = new AccessService(db);
  const customFields = new CustomFieldService(db, audit);

  const accounts = new AccountService(db, audit, access, customFields);
  const contacts = new ContactService(db, audit, access, customFields, accounts);
  const subscriptions = new SubscriptionService(db, audit, access);

  const opportunities = new OpportunityService(db, audit, access, customFields);
  const tasks = new RecordingTaskCreator();
  const stages = new StageService(db, audit, access, contacts, tasks);
  const lineItems = new LineItemService(db, audit, access, opportunities);
  const boards = new BoardService(db, access);
  const forecast = new ForecastService(db, audit, access);
  const catalog = new CatalogService(db, audit, access);

  // The 360 view gets the same provider the composition root binds, so the
  // opportunities tab under test is the one that ships.
  const panel = new OpportunityAccountPanel(opportunities);
  const view = new AccountViewService(accounts, contacts, subscriptions, access, [
    panel,
  ]);

  return {
    pool,
    db,
    redis,
    accounts,
    contacts,
    subscriptions,
    view,
    accountHandlers: new AccountEventHandlers(),
    accountJobs: new AccountJobs(db, redis, subscriptions, new TenantDirectory([SEEDED_TENANT])),
    opportunities,
    stages,
    lineItems,
    boards,
    forecast,
    catalog,
    pipelineHandlers: new PipelineEventHandlers(opportunities),
    tasks,
    access,
    async close() {
      await redis.quit();
      await pool.end();
    },
  };
}

/** A unique company domain, so two tests never collide on `uq_account_domain`. */
export function uniqueDomain(prefix = 'acme'): string {
  return `${prefix}-${newId().slice(-12)}.test`;
}

/** A minimal valid account input, so a test names only what it is about. */
export function accountInput(
  overrides: Partial<Parameters<AccountService['create']>[1]> = {},
): Parameters<AccountService['create']>[1] {
  return {
    name: 'Acme Industries',
    domains: [uniqueDomain()],
    industry: 'manufacturing',
    territoryId: TERRITORY.india,
    ...overrides,
  };
}
