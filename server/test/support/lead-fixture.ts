import { Pool } from 'pg';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { AuditWriter } from '../../src/shared-kernel/audit/audit.writer.js';
import { createPool } from '../../src/shared-kernel/db/pools.js';
import { TenantDb } from '../../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../src/shared-kernel/ids/uuidv7.js';
import { AccountService } from '../../src/modules/account/internal/service/account.service.js';
import { ContactService } from '../../src/modules/account/internal/service/contact.service.js';
import { OpportunityService } from '../../src/modules/pipeline/internal/service/opportunity.service.js';
import { AccessService } from '../../src/modules/identity/internal/service/access.service.js';
import { CustomFieldService } from '../../src/modules/admin/internal/service/custom-field.service.js';
import { AssignmentService } from '../../src/modules/lead/internal/service/assignment.service.js';
import { BulkService } from '../../src/modules/lead/internal/service/bulk.service.js';
import { ConversionService } from '../../src/modules/lead/internal/service/conversion.service.js';
import { DedupeService } from '../../src/modules/lead/internal/service/dedupe.service.js';
import { InboundService } from '../../src/modules/lead/internal/service/inbound.service.js';
import { LeadListService } from '../../src/modules/lead/internal/service/lead-list.service.js';
import { LeadService } from '../../src/modules/lead/internal/service/lead.service.js';
import { MergeService } from '../../src/modules/lead/internal/service/merge.service.js';
import { ScoringService } from '../../src/modules/lead/internal/service/scoring.service.js';
import { SlaService } from '../../src/modules/lead/internal/service/sla.service.js';

/**
 * The lead module, wired against the real database.
 *
 * Built by hand rather than through Nest, so a test can reach any one service
 * directly. The wiring matches `lead.module.ts` — if it ever diverges, the
 * integration suite stops testing what ships, so it is worth keeping identical.
 */
export const SEEDED_TENANT = '01900000-0000-7000-8000-000000000001' as Uuid;

/** Seeded ids from migration 0009, so tests can name a source without a lookup. */
export const SOURCE = {
  outbound: '01900000-0010-7000-8000-000000000001' as Uuid,
  inbound: '01900000-0010-7000-8000-000000000002' as Uuid,
  product: '01900000-0010-7000-8000-000000000007' as Uuid,
  apolloUae: '01900000-0011-7000-8000-000000000001' as Uuid,
  website: '01900000-0011-7000-8000-000000000004' as Uuid,
  trial: '01900000-0011-7000-8000-00000000000c' as Uuid,
} as const;

export const TERRITORY = {
  india: '01900000-0003-7000-8000-000000000001' as Uuid,
  uae: '01900000-0003-7000-8000-000000000002' as Uuid,
} as const;

export const ASSIGNMENT_RULE = {
  trialToCsm: '01900000-0014-7000-8000-000000000001' as Uuid,
  medroworksIndia: '01900000-0014-7000-8000-000000000002' as Uuid,
  servicesIndia: '01900000-0014-7000-8000-000000000004' as Uuid,
  catchAll: '01900000-0014-7000-8000-00000000000f' as Uuid,
} as const;

export interface LeadHarness {
  readonly pool: Pool;
  readonly db: TenantDb;
  readonly redis: Redis;
  readonly leads: LeadService;
  readonly lists: LeadListService;
  readonly dedupe: DedupeService;
  readonly assignment: AssignmentService;
  readonly sla: SlaService;
  readonly scoring: ScoringService;
  readonly merges: MergeService;
  readonly conversions: ConversionService;
  readonly bulk: BulkService;
  readonly inbound: InboundService;
  readonly accounts: AccountService;
  readonly contacts: ContactService;
  readonly access: AccessService;
  close(): Promise<void>;
}

export function buildLeadHarness(): LeadHarness {
  const pool = createPool({
    connectionString: inject('databaseUrl'),
    role: 'app',
    runtime: 'web',
  });
  const db = new TenantDb(pool);
  const redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });

  const audit = new AuditWriter();
  const dedupe = new DedupeService(db);
  const assignment = new AssignmentService(db, redis);
  const sla = new SlaService(db);
  const scoring = new ScoringService(db);
  const access = new AccessService(db);
  const customFields = new CustomFieldService(db, audit);
  const accounts = new AccountService(db, audit, access, customFields);
  const contacts = new ContactService(db, audit, access, customFields, accounts);
  const opportunities = new OpportunityService(db, audit, access, customFields);

  const leads = new LeadService(db, dedupe, assignment, sla, scoring, audit);

  return {
    pool,
    db,
    redis,
    leads,
    lists: new LeadListService(db, access, customFields),
    dedupe,
    assignment,
    sla,
    scoring,
    merges: new MergeService(db, audit),
    conversions: new ConversionService(db, accounts, contacts, opportunities, audit),
    bulk: new BulkService(db, redis),
    inbound: new InboundService(db, leads),
    accounts,
    contacts,
    access,
    async close() {
      await redis.quit();
      await pool.end();
    },
  };
}

/**
 * A minimal valid lead input, so a test names only what it is actually about.
 *
 * Every FR-02.1 mandatory field is supplied: a company, one contact channel, a
 * source and a business line.
 */
export function leadInput(
  overrides: Partial<Parameters<LeadService['create']>[0]> = {},
): Parameters<LeadService['create']>[0] {
  return {
    company: 'Acme Industries',
    // Unique by default. A fixed address would make the SECOND test that used
    // the fixture hit the duplicate check and get a warning instead of a lead —
    // a test failure caused entirely by the fixture.
    emails: [`priya@${newId().slice(-12)}.test`],
    sourceId: SOURCE.website,
    businessLine: 'services',
    territoryId: TERRITORY.india,
    ...overrides,
  };
}
