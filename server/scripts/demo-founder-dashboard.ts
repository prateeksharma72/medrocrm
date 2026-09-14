import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Client } from 'pg';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import { runInTenantContext } from '../src/shared-kernel/tenant/tenant-context.js';

/**
 * Prints a sample Founder dashboard (FR-09.1) from the local dev database.
 *
 * Seeds a small, clearly labelled demo dataset once (every name starts with
 * "Demo"), runs the hourly read-model rebuild through its real entry point, and
 * prints what `GET /api/v1/dashboards/founder` returns for a Super Admin.
 *
 * Local only: it writes through the superuser from docker-compose. Never point
 * it at a shared environment.
 *
 *   DEMO_SUPERUSER_URL=postgres://postgres:postgres@localhost:55432/medro_crm \
 *   DATABASE_URL=… DEFAULT_TENANT_ID=… JWT_SECRET=… tsx scripts/demo-founder-dashboard.ts
 */
const TENANT = '01900000-0000-7000-8000-000000000001';
const ROLE = { superAdmin: '01900000-0002-7000-8000-000000000001', salesRep: '01900000-0002-7000-8000-000000000003' };
const PIPELINE = { services: '01900000-0008-7000-8000-000000000001', medroworks: '01900000-0008-7000-8000-000000000002' };
const STAGE = {
  discovery: '01900000-0009-7000-8000-000000000001',
  proposalSent: '01900000-0009-7000-8000-000000000003',
  negotiation: '01900000-0009-7000-8000-000000000004',
  servicesWon: '01900000-0009-7000-8000-000000000006',
  servicesLost: '01900000-0009-7000-8000-000000000007',
  trialDemo: '01900000-0009-7000-8000-000000000011',
  mwProposal: '01900000-0009-7000-8000-000000000014',
  mwWon: '01900000-0009-7000-8000-000000000016',
};
const TERRITORY = { india: '01900000-0003-7000-8000-000000000001', uae: '01900000-0003-7000-8000-000000000002' };
const INBOUND_WEBSITE = '01900000-0011-7000-8000-000000000004';

async function seed(client: Client): Promise<Uuid> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM app_user WHERE email = 'demo.founder@medro.local' AND tenant_id = $1`,
    [TENANT],
  );
  if (existing.rows[0]) return existing.rows[0].id as Uuid;

  const user = async (email: string, name: string, role: string, team: string | null) => {
    const id = newId();
    await client.query(
      `INSERT INTO app_user (id, tenant_id, email, full_name, role_id, team_id, timezone, status, sessions_valid_from, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Asia/Kolkata', 'active', now(), now(), now())`,
      [id, TENANT, email, name, role, team],
    );
    return id;
  };
  const team = newId();
  await client.query(`INSERT INTO team (id, tenant_id, name, created_at, updated_at) VALUES ($1, $2, 'Demo Enterprise Sales', now(), now())`, [team, TENANT]);
  const founder = await user('demo.founder@medro.local', 'Demo Founder', ROLE.superAdmin, null);
  const priya = await user('demo.priya@medro.local', 'Priya Nair', ROLE.salesRep, team);
  const omar = await user('demo.omar@medro.local', 'Omar Haddad', ROLE.salesRep, team);

  const account = async (name: string, owner: string, territory: string, country: string) => {
    const id = newId();
    await client.query(
      `INSERT INTO account (id, tenant_id, owner_id, owner_team_id, territory_id, hq_country, name, type, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'customer', now(), now())`,
      [id, TENANT, owner, team, territory, country, name],
    );
    return id;
  };
  const northwind = await account('Demo Northwind Logistics', priya, TERRITORY.india, 'IN');
  const falcon = await account('Demo Falcon Retail LLC', omar, TERRITORY.uae, 'AE');
  const kaveri = await account('Demo Kaveri Textiles', priya, TERRITORY.india, 'IN');

  const reason = await client.query<{ id: string }>(
    `SELECT v.id FROM picklist_value v JOIN picklist p ON p.id = v.picklist_id WHERE p.key = 'loss_reason' AND v.tenant_id = $1 LIMIT 1`,
    [TENANT],
  );
  const competitor = newId();
  await client.query(`INSERT INTO competitor (id, tenant_id, name, active, created_at, updated_at) VALUES ($1, $2, 'Demo Rival Consulting', true, now(), now())`, [competitor, TENANT]);

  const deal = async (d: {
    name: string; owner: string; account: string; pipeline: string; stage: string; line: string;
    amount: number; probability: number; status?: string; close?: string; won?: boolean; lost?: boolean;
  }) =>
    client.query(
      `INSERT INTO opportunity
         (id, tenant_id, owner_id, owner_team_id, account_id, pipeline_id, stage_id, name, amount, currency,
          amount_base, probability, forecast_category, business_line, status, expected_close, won_at, lost_at,
          loss_reason_id, competitor_id, po_number, qualification, custom_fields, stage_entered_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'INR', $9, $10, 'pipeline', $11, $12, $13, $14, $15, $16, $17, $18,
               '{}', '{}', now(), now() - interval '35 days', now())`,
      [
        newId(), TENANT, d.owner, team, d.account, d.pipeline, d.stage, d.name, d.amount, d.probability, d.line,
        d.status ?? 'open', d.close ?? null,
        d.won ? new Date(Date.now() - 6 * 86_400_000) : null, d.lost ? new Date(Date.now() - 3 * 86_400_000) : null,
        d.lost ? reason.rows[0]!.id : null, d.lost ? competitor : null, d.won ? 'PO-DEMO-0042' : null,
      ],
    );
  const quarterEnd = `(date_trunc('quarter', current_date) + interval '3 months' - interval '1 day')::date`;
  const inQuarter = (await client.query<{ d: string }>(`SELECT (${quarterEnd} - 10)::text AS d`)).rows[0]!.d;

  await deal({ name: 'Demo Fleet platform rebuild', owner: priya, account: northwind, pipeline: PIPELINE.services, stage: STAGE.negotiation, line: 'services', amount: 2_450_000, probability: 65, close: inQuarter });
  await deal({ name: 'Demo POS data platform', owner: omar, account: falcon, pipeline: PIPELINE.services, stage: STAGE.proposalSent, line: 'services', amount: 1_620_000, probability: 45, close: inQuarter });
  await deal({ name: 'Demo Mobile ordering MVP', owner: omar, account: falcon, pipeline: PIPELINE.services, stage: STAGE.discovery, line: 'services', amount: 1_800_000, probability: 10, close: inQuarter });
  await deal({ name: 'Demo HRMS rollout 320 staff', owner: priya, account: kaveri, pipeline: PIPELINE.medroworks, stage: STAGE.mwProposal, line: 'medroworks', amount: 572_160, probability: 60, close: inQuarter });
  await deal({ name: 'Demo HRMS trial 90 staff', owner: omar, account: falcon, pipeline: PIPELINE.medroworks, stage: STAGE.trialDemo, line: 'medroworks', amount: 214_920, probability: 10, close: inQuarter });
  await deal({ name: 'Demo Warehouse integration', owner: priya, account: northwind, pipeline: PIPELINE.services, stage: STAGE.servicesWon, line: 'services', amount: 1_150_000, probability: 100, status: 'won', won: true });
  await deal({ name: 'Demo HRMS Kaveri pilot', owner: priya, account: kaveri, pipeline: PIPELINE.medroworks, stage: STAGE.mwWon, line: 'medroworks', amount: 358_800, probability: 100, status: 'won', won: true });
  await deal({ name: 'Demo Loyalty app', owner: omar, account: falcon, pipeline: PIPELINE.services, stage: STAGE.servicesLost, line: 'services', amount: 900_000, probability: 0, status: 'lost', lost: true });

  for (const [owner, target] of [[priya, 5_000_000], [omar, 4_000_000]] as const) {
    await client.query(
      `INSERT INTO quota (id, tenant_id, user_id, period_start, period_end, target_amount_base, metric, created_at, updated_at)
       VALUES ($1, $2, $3, date_trunc('quarter', current_date)::date, ${quarterEnd}, $4, 'revenue', now(), now())`,
      [newId(), TENANT, owner, target],
    );
  }

  const leads: Array<[string, string, string]> = [
    ['Demo Zenith Pharma', priya, `now() - interval '2 days'`],
    ['Demo Coastal Foods', omar, `now() - interval '1 day'`],
  ];
  for (const [company, owner, breached] of leads) {
    await client.query(
      `INSERT INTO lead (id, tenant_id, owner_id, owner_team_id, territory_id, company, source_id, business_line, status,
                         sla_due_at, sla_breached_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'services', 'new', ${breached} - interval '2 hours', ${breached}, ${breached} - interval '4 hours', now())`,
      [newId(), TENANT, owner, team, TERRITORY.india, company, INBOUND_WEBSITE],
    );
  }
  for (let i = 0; i < 6; i += 1) {
    await client.query(
      `INSERT INTO lead (id, tenant_id, owner_id, owner_team_id, territory_id, company, source_id, business_line, status,
                         sla_due_at, sla_first_touch_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'services', 'contacted', now() - interval '3 days',
               now() - interval '3 days' - interval '40 minutes', now() - interval '3 days' - interval '2 hours', now())`,
      [newId(), TENANT, i % 2 ? omar : priya, team, TERRITORY.india, `Demo Inbound Co ${i + 1}`, INBOUND_WEBSITE],
    );
  }

  return founder as Uuid;
}

async function main(): Promise<void> {
  const superuser = new Client({ connectionString: process.env.DEMO_SUPERUSER_URL });
  await superuser.connect();
  const founder = await seed(superuser);
  await superuser.end();

  const { AppModule } = await import('../src/bootstrap/app.module.js');
  const { ReadModelRefresher, DashboardService } = await import('../src/modules/reporting/index.js');
  const { AccessService } = await import('../src/modules/identity/index.js');
  const { reportFiltersSchema } = await import('../src/modules/reporting/index.js');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  await app.get(ReadModelRefresher).refreshAll();

  const payload = await runInTenantContext(
    { tenantId: TENANT as Uuid, userId: founder, correlationId: newId(), source: 'demo' },
    async () => {
      const principal = await app.get(AccessService).loadPrincipal(founder, newId());
      return app.get(DashboardService).dashboard(principal!, 'founder', reportFiltersSchema.parse({}));
    },
  );

  console.log(JSON.stringify(payload, null, 2));
  await app.close();
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
