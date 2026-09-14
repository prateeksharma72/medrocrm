import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Client } from 'pg';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { runInTenantContext } from '../src/shared-kernel/tenant/tenant-context.js';
import { LocalBreachChecker, PasswordService } from '../src/modules/identity/internal/service/password.service.js';

/**
 * Seeds a demo tenant for the web app (local development only).
 *
 *   DEMO_SUPERUSER_URL=postgres://postgres:postgres@localhost:55432/medro_crm \
 *   DATABASE_URL=… DEFAULT_TENANT_ID=… JWT_SECRET=… tsx scripts/seed-demo.ts
 *
 * Everything that has business rules goes through the real services — lead
 * creation (dedupe, assignment, SLA), stage moves (gates, history), quotes
 * (pricing, tax, approval), subscriptions (price book) — so every screen shows
 * data the product could actually have produced. Only three things are written
 * directly: the users (there is nobody to invite the first one), lead scores
 * and SLA deadlines in the past (so the Hot and SLA-at-risk views have rows
 * without waiting hours for the timers).
 *
 * Idempotent: it stops if the demo founder already exists.
 */
const TENANT = '01900000-0000-7000-8000-000000000001' as Uuid;
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Medro-Demo-2026!';
const ROLE = {
  superAdmin: '01900000-0002-7000-8000-000000000001',
  salesRep: '01900000-0002-7000-8000-000000000003',
  customerSuccess: '01900000-0002-7000-8000-000000000004',
};
const TERRITORY = { IN: '01900000-0003-7000-8000-000000000001', AE: '01900000-0003-7000-8000-000000000002', US: '01900000-0003-7000-8000-000000000003' } as const;
const SOURCE = {
  inbound: '01900000-0010-7000-8000-000000000002',
  outbound: '01900000-0010-7000-8000-000000000001',
  marketplace: '01900000-0010-7000-8000-000000000003',
  partner: '01900000-0010-7000-8000-000000000004',
  referral: '01900000-0010-7000-8000-000000000005',
  product: '01900000-0010-7000-8000-000000000007',
};
const SUB_SOURCE: Array<{ source: string; sub: string | null; weight: number }> = [
  { source: SOURCE.inbound, sub: '01900000-0011-7000-8000-000000000004', weight: 30 },
  { source: SOURCE.inbound, sub: '01900000-0011-7000-8000-000000000005', weight: 10 },
  { source: SOURCE.outbound, sub: '01900000-0011-7000-8000-000000000002', weight: 20 },
  { source: SOURCE.outbound, sub: '01900000-0011-7000-8000-000000000001', weight: 12 },
  { source: SOURCE.outbound, sub: '01900000-0011-7000-8000-000000000003', weight: 8 },
  { source: SOURCE.marketplace, sub: '01900000-0011-7000-8000-000000000006', weight: 6 },
  { source: SOURCE.partner, sub: '01900000-0011-7000-8000-00000000000b', weight: 4 },
  { source: SOURCE.referral, sub: null, weight: 4 },
  { source: SOURCE.product, sub: '01900000-0011-7000-8000-00000000000c', weight: 16 },
];

const FIRST = ['Aarav', 'Ananya', 'Rohan', 'Isha', 'Vikram', 'Meera', 'Arjun', 'Kavya', 'Rahul', 'Sneha', 'Fatima', 'Omar', 'Layla', 'Yusuf', 'Noor', 'Daniel', 'Sarah', 'Michael', 'Emily', 'Karthik', 'Divya', 'Sanjay', 'Priyanka', 'Hassan', 'Aisha', 'Nikhil', 'Pooja', 'Tariq', 'Rania', 'James'];
const LAST = ['Sharma', 'Iyer', 'Menon', 'Reddy', 'Kapoor', 'Nair', 'Gupta', 'Rao', 'Khan', 'Al Mansoori', 'Haddad', 'Farouk', 'Patel', 'Joshi', 'Bose', 'Das', 'Mehta', 'Singh', 'Chen', 'Walker', 'Thomas', 'Pillai', 'Verma', 'Qureshi', 'Saleh'];
const COMPANY_A = ['Northwind', 'Kaveri', 'Falcon', 'Zenith', 'Coastal', 'Indus', 'Sahara', 'Pinnacle', 'BluePeak', 'Marina', 'Summit', 'Evergreen', 'Crescent', 'Orbit', 'Lotus', 'Redwood', 'Harbor', 'Aurora', 'Vertex', 'Monsoon', 'Silverline', 'Deccan', 'Oasis', 'Granite', 'Nimbus'];
const COMPANY_B = ['Logistics', 'Textiles', 'Retail', 'Pharma', 'Foods', 'Fintech', 'Hospitality', 'Auto Parts', 'Analytics', 'Realty', 'Healthcare', 'Engineering', 'Media', 'Energy', 'Education', 'Insurance'];
const INDUSTRIES = ['manufacturing', 'retail', 'bfsi', 'healthcare', 'it_services', 'logistics', 'hospitality', 'education'];

let seed = 42;
const random = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
const weighted = <T extends { weight: number }>(list: readonly T[]): T => {
  const total = list.reduce((n, item) => n + item.weight, 0);
  let roll = random() * total;
  for (const item of list) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return list[list.length - 1]!;
};
const isoDaysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function main(): Promise<void> {
  const superuser = new Client({ connectionString: process.env.DEMO_SUPERUSER_URL });
  await superuser.connect();

  const existing = await superuser.query(`SELECT 1 FROM app_user WHERE email = 'shami@demo.medro.local' AND tenant_id = $1`, [TENANT]);
  if (existing.rowCount) {
    console.log('Demo tenant already seeded (shami@demo.medro.local exists). Nothing to do.');
    await superuser.end();
    return;
  }

  // --- users, written directly: someone has to exist before anyone can invite
  const passwords = new PasswordService(new LocalBreachChecker());
  const hash = await passwords.hash(PASSWORD);
  const teamId = newId();
  await superuser.query(`INSERT INTO team (id, tenant_id, name, created_at, updated_at) VALUES ($1, $2, 'Demo — Sales', now(), now())`, [teamId, TENANT]);
  const user = async (email: string, fullName: string, roleId: string, team: string | null, timezone: string) => {
    const id = newId();
    await superuser.query(
      `INSERT INTO app_user (id, tenant_id, email, full_name, role_id, team_id, timezone, status, password_hash, sessions_valid_from, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, now(), now(), now())`,
      [id, TENANT, email, fullName, roleId, team, timezone, hash],
    );
    return id as Uuid;
  };
  const founderId = await user('shami@demo.medro.local', 'Shami Sharma', ROLE.superAdmin, null, 'Asia/Kolkata');
  const repId = await user('priya@demo.medro.local', 'Priya Nair', ROLE.salesRep, teamId, 'Asia/Kolkata');
  const csmId = await user('anita@demo.medro.local', 'Anita Menon', ROLE.customerSuccess, teamId, 'Asia/Dubai');

  const lossReasons = (await superuser.query<{ id: string }>(
    `SELECT v.id FROM picklist_value v JOIN picklist p ON p.id = v.picklist_id WHERE p.key = 'loss_reason' AND v.tenant_id = $1 AND v.active`,
    [TENANT],
  )).rows.map((r) => r.id);
  const unqualifiedReasons = (await superuser.query<{ id: string }>(
    `SELECT v.id FROM picklist_value v JOIN picklist p ON p.id = v.picklist_id WHERE p.key IN ('unqualified_reason', 'lead_unqualified_reason') AND v.tenant_id = $1 AND v.active`,
    [TENANT],
  )).rows.map((r) => r.id);
  const competitorIds: string[] = [];
  for (const name of ['Keka', 'greytHR', 'Northstar Consulting']) {
    const found = await superuser.query<{ id: string }>(`SELECT id FROM competitor WHERE tenant_id = $1 AND name = $2`, [TENANT, name]);
    if (found.rows[0]) competitorIds.push(found.rows[0].id);
    else {
      const id = newId();
      await superuser.query(`INSERT INTO competitor (id, tenant_id, name, active, created_at, updated_at) VALUES ($1, $2, $3, true, now(), now())`, [id, TENANT, name]);
      competitorIds.push(id);
    }
  }
  const stagesOf = async (pipelineKey: string) =>
    (await superuser.query<{ key: string; kind: string; checklist: string[] | null; position: number }>(
      `SELECT s.key, s.kind, s.checklist, s.position FROM stage s JOIN pipeline p ON p.id = s.pipeline_id
        WHERE p.key = $1 AND p.tenant_id = $2 AND s.deleted_at IS NULL ORDER BY s.position`,
      [pipelineKey, TENANT],
    )).rows;

  // --- the application, for everything with rules
  const { AppModule } = await import('../src/bootstrap/app.module.js');
  const identity = await import('../src/modules/identity/index.js');
  const account = await import('../src/modules/account/index.js');
  const lead = await import('../src/modules/lead/index.js');
  const pipeline = await import('../src/modules/pipeline/index.js');
  const activity = await import('../src/modules/activity/index.js');
  const quote = await import('../src/modules/quote/index.js');
  const reporting = await import('../src/modules/reporting/index.js');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const get = <T>(token: new (...args: never[]) => T): T => app.get(token as never, { strict: false }) as T;
  const access = get(identity.AccessService);
  const accounts = get(account.AccountService);
  const contacts = get(account.ContactService);
  const subscriptions = get(account.SubscriptionService);
  const leads = get(lead.LeadService);
  const opportunities = get(pipeline.OpportunityService);
  const stages = get(pipeline.StageService);
  const tasks = get(activity.TaskService);
  const notes = get(activity.NoteService);
  const quotes = get(quote.QuoteService);

  const as = async <T>(userId: Uuid, fn: (principal: SecurityPrincipal) => Promise<T>): Promise<T> =>
    runInTenantContext({ tenantId: TENANT, userId, correlationId: newId(), source: 'seed-demo' }, async () => {
      const principal = await access.loadPrincipal(userId, newId());
      if (!principal) throw new Error(`No principal for ${userId}`);
      return fn(principal);
    });

  const counters = { accounts: 0, contacts: 0, leads: 0, deals: 0, subscriptions: 0, tasks: 0, notes: 0, quotes: 0 };

  // --- 40 accounts, each with one or two contacts
  const accountRows: Array<{ id: string; name: string; country: 'IN' | 'AE' | 'US'; owner: Uuid }> = [];
  for (let i = 0; i < 40; i += 1) {
    const name = `${COMPANY_A[i % COMPANY_A.length]} ${COMPANY_B[(i * 7) % COMPANY_B.length]}${i >= COMPANY_A.length ? ' Group' : ''}`;
    const country = i % 5 === 0 ? 'AE' : i % 11 === 0 ? 'US' : 'IN';
    const owner = i % 4 === 0 ? csmId : repId;
    const created = await as(founderId, (principal) =>
      accounts.create(principal, {
        name,
        domains: [`${slug(name)}.example`],
        industry: pick(INDUSTRIES),
        territoryId: TERRITORY[country],
        hqCountry: country,
        employeeCount: 40 + Math.floor(random() * 900),
        ownerId: owner,
      } as never),
    );
    if (!created.accountId) continue;
    accountRows.push({ id: created.accountId, name, country, owner });
    counters.accounts += 1;

    for (let c = 0; c < (i % 3 === 0 ? 2 : 1); c += 1) {
      const firstName = pick(FIRST);
      const lastName = pick(LAST);
      await as(owner, (principal) =>
        contacts.create(principal, {
          accountId: created.accountId!,
          firstName,
          lastName,
          title: pick(['CTO', 'Head of HR', 'VP Engineering', 'CFO', 'Operations Director', 'Founder']),
          emails: [`${slug(firstName)}.${slug(lastName)}.${i}${c}@${slug(name)}.example`],
          phones: [country === 'AE' ? `+97150${String(1000000 + i * 97 + c).slice(0, 7)}` : `+9198${String(10000000 + i * 131 + c).slice(0, 8)}`],
        }),
      );
      counters.contacts += 1;
    }
  }

  // --- 300 leads, through the lead service
  const leadIds: Array<{ id: string; status: string; owner: Uuid }> = [];
  for (let i = 0; i < 300; i += 1) {
    const src = weighted(SUB_SOURCE);
    const trial = src.source === SOURCE.product;
    const firstName = pick(FIRST);
    const lastName = pick(LAST);
    const company = `${pick(COMPANY_A)} ${pick(COMPANY_B)} ${['Pvt Ltd', 'LLC', 'Solutions', 'Industries', 'Group'][i % 5]}`;
    const country = i % 6 === 0 ? 'AE' : i % 17 === 0 ? 'US' : 'IN';
    const owner = trial ? csmId : repId;
    const result = await as(founderId, (principal) =>
      leads.create(
        {
          firstName,
          lastName,
          company,
          emails: [`${slug(firstName)}.${slug(lastName)}.${i}@${slug(company)}.example`],
          phones: i % 3 === 0 ? [country === 'AE' ? `+97155${String(2000000 + i * 13).slice(0, 7)}` : `+9199${String(20000000 + i * 17).slice(0, 8)}`] : [],
          sourceId: src.source,
          subSourceId: src.sub,
          businessLine: trial ? 'medroworks' : i % 9 === 0 ? 'both' : i % 3 === 0 ? 'medroworks' : 'services',
          territoryId: TERRITORY[country],
          campaign: i % 7 === 0 ? 'Q3 HRMS webinar' : null,
          // A tenth are left to the assignment rules, the rest are routed to the demo reps.
          ownerId: i % 10 === 0 ? null : owner,
        },
        { createAnyway: true, canOverrideDuplicates: principal.roleKey === 'super_admin' },
      ),
    );
    if ('blocked' in result) continue;
    leadIds.push({ id: result.leadId, status: 'new', owner: (result.ownerId as Uuid) ?? owner });
    counters.leads += 1;
  }

  // Status spread through the real state machine.
  const moveLead = async (row: { id: string; owner: Uuid }, path: string[], extra: Record<string, unknown> = {}) => {
    for (const to of path) {
      await as(row.owner, async () => {
        if (to === 'qualified') {
          await leads.updateQualification(row.id, {
            budget: pick(['₹10–25L', '₹25–50L', 'AED 150k', 'Approved for FY27']),
            authority: pick(['CTO signs off', 'Founder decides', 'HR Head + CFO']),
            need: pick(['Replace Excel payroll', 'Rebuild fleet platform', 'Data platform on Databricks', 'Mobile ordering app']),
            timeline: pick(['This quarter', 'Before March', '60 days']),
          } as never);
        }
        await leads.changeStatus(row.id, to as never, extra as never);
      });
    }
  };
  for (const [index, row] of leadIds.entries()) {
    try {
      if (index < 60) await moveLead(row, ['contacted']);
      else if (index < 110) await moveLead(row, ['contacted', 'working']);
      else if (index < 140) await moveLead(row, ['contacted', 'working', 'qualified']);
      else if (index < 155 && unqualifiedReasons[0]) await moveLead(row, ['contacted', 'unqualified'], { unqualifiedReasonId: pick(unqualifiedReasons) });
      else if (index < 170) await moveLead(row, ['contacted', 'nurture'], { nurtureUntil: isoDaysFromNow(30 + index) });
    } catch (error) {
      console.warn(`lead ${row.id}: ${(error as Error).message}`);
    }
  }
  // Scores and some SLA deadlines already passed, so Hot and SLA-at-risk have rows.
  await superuser.query(
    `UPDATE lead SET score = (abs(hashtext(id::text)) % 96)
      WHERE id = ANY($1::uuid[])`,
    [leadIds.map((l) => l.id)],
  );
  await superuser.query(
    `UPDATE lead SET sla_due_at = now() + ((abs(hashtext(id::text)) % 180) - 120) * interval '1 minute'
      WHERE id = ANY($1::uuid[]) AND status = 'new' AND sla_due_at IS NOT NULL`,
    [leadIds.map((l) => l.id)],
  );

  // --- 60 deals across the three pipelines, moved through the real gates
  const plan: Array<{ pipeline: string; line: 'services' | 'medroworks'; count: number }> = [
    { pipeline: 'services', line: 'services', count: 30 },
    { pipeline: 'medroworks', line: 'medroworks', count: 18 },
    { pipeline: 'renewal', line: 'medroworks', count: 12 },
  ];
  const openDeals: Array<{ id: string; owner: Uuid; line: string; accountCountry: string; pipeline: string }> = [];
  let dealIndex = 0;
  for (const group of plan) {
    const pipelineStages = await stagesOf(group.pipeline);
    const openStages = pipelineStages.filter((s) => s.kind === 'open');
    const won = pipelineStages.find((s) => s.kind === 'won');
    const lost = pipelineStages.find((s) => s.kind === 'lost');
    for (let i = 0; i < group.count; i += 1, dealIndex += 1) {
      const acct = accountRows[dealIndex % accountRows.length]!;
      const owner = group.line === 'medroworks' ? csmId : repId;
      const employees = 60 + Math.floor(random() * 500);
      const amount = group.line === 'services' ? 300_000 + Math.floor(random() * 30) * 100_000 : employees * 199 * 12;
      const name =
        group.pipeline === 'renewal'
          ? `${acct.name} — renewal`
          : group.line === 'services'
            ? `${acct.name} — ${pick(['platform rebuild', 'data platform', 'mobile app', 'DevOps retainer', 'ML pilot', 'ERP integration'])}`
            : `${acct.name} — HRMS ${employees} staff`;
      try {
        const created = await as(owner, (principal) =>
          opportunities.create(principal, {
            name,
            accountId: acct.id,
            pipelineKey: group.pipeline,
            businessLine: group.line,
            amount,
            currency: acct.country === 'AE' ? 'AED' : acct.country === 'US' ? 'USD' : 'INR',
            expectedClose: isoDaysFromNow(-10 + Math.floor(random() * 120)),
            dealType: group.pipeline === 'renewal' ? 'renewal' : 'new',
            nextStep: pick(['Send revised quote', 'Demo to HR team', 'Scoping call with CTO', 'Security questionnaire', 'Pricing sign-off']),
            nextStepDate: isoDaysFromNow(Math.floor(random() * 14)),
          }),
        );
        counters.deals += 1;

        // Target: most open across the stages, a few won, a few lost.
        const outcome = i % 10 === 7 ? 'won' : i % 10 === 9 ? 'lost' : 'open';
        const targetIndex = outcome === 'open' ? i % openStages.length : openStages.length;
        const path = [...openStages.slice(1, Math.min(targetIndex + 1, openStages.length)).map((s) => s.key)];
        if (outcome === 'won' && won) path.push(won.key);
        if (outcome === 'lost' && lost) path.push(lost.key);
        const confirmed = pipelineStages.flatMap((s) => s.checklist ?? []);
        for (const stageKey of path) {
          await as(owner, (principal) =>
            stages.move(principal, created.opportunityId, {
              stageKey,
              checklistConfirmed: confirmed,
              ...(stageKey === won?.key ? { poNumber: `PO-${2026}${String(dealIndex).padStart(4, '0')}` } : {}),
              ...(stageKey === lost?.key ? { lossReasonId: pick(lossReasons), competitorId: pick(competitorIds) } : {}),
            } as never),
          );
        }
        if (outcome === 'open') openDeals.push({ id: created.opportunityId, owner, line: group.line, accountCountry: acct.country, pipeline: group.pipeline });
      } catch (error) {
        console.warn(`deal ${name}: ${(error as Error).message}`);
      }
    }
  }

  // --- MedroWorks subscriptions, priced from the price book
  for (const [i, acct] of accountRows.filter((a) => a.owner === csmId).entries()) {
    try {
      await as(csmId, (principal) =>
        subscriptions.create(principal, {
          accountId: acct.id,
          plan: 'growth',
          employeeCount: 80 + i * 45,
          startDate: isoDaysFromNow(-300 + i * 12),
          foundingPartner: i === 0,
        } as never),
      );
      counters.subscriptions += 1;
    } catch (error) {
      console.warn(`subscription ${acct.name}: ${(error as Error).message}`);
    }
  }

  // --- tasks: overdue, today and upcoming, on leads and deals
  const TASK_TYPES = ['call', 'email', 'follow_up', 'demo', 'proposal'];
  for (let i = 0; i < 80; i += 1) {
    const onDeal = i % 2 === 0 && openDeals.length > 0;
    const target = onDeal ? openDeals[i % openDeals.length]! : leadIds[i % leadIds.length]!;
    const dueOffsetHours = [-72, -26, -3, 2, 6, 30, 70, 150][i % 8]!;
    try {
      await as(target.owner, (principal) =>
        tasks.create(principal, {
          title: pick(['Call back about pricing', 'Send case study', 'Book demo with HR head', 'Follow up on proposal', 'Share security docs', 'Confirm headcount']),
          type: TASK_TYPES[i % TASK_TYPES.length],
          priority: i % 5 === 0 ? 'high' : 'normal',
          relatedType: onDeal ? 'opportunity' : 'lead',
          relatedId: target.id,
          dueAt: new Date(Date.now() + dueOffsetHours * 3_600_000),
        } as never),
      );
      counters.tasks += 1;
    } catch (error) {
      console.warn(`task: ${(error as Error).message}`);
    }
  }

  // --- notes, some mentioning the founder
  for (let i = 0; i < 40; i += 1) {
    const onDeal = i % 2 === 1 && openDeals.length > 0;
    const target = onDeal ? openDeals[i % openDeals.length]! : leadIds[(i * 7) % leadIds.length]!;
    try {
      await as(target.owner, (principal) =>
        notes.create(principal, {
          relatedType: onDeal ? 'opportunity' : 'lead',
          relatedId: target.id,
          bodyHtml:
            i % 4 === 0
              ? `<p>Discussed scope and budget. <span data-type="mention" data-id="${founderId}">@Shami Sharma</span> can you review the commercials?</p>`
              : `<p>${pick(['Spoke with the CTO — keen on a phased rollout.', 'They currently run payroll on Excel and greytHR for attendance.', 'Asked for a UAE VAT-inclusive quote.', 'Decision expected after the board meeting next month.'])}</p>`,
          pinned: i % 9 === 0,
          mentions: i % 4 === 0 ? [founderId] : [],
        }),
      );
      counters.notes += 1;
    } catch (error) {
      console.warn(`note: ${(error as Error).message}`);
    }
  }

  // --- five quotes: sent, pending approval, approved then sent, MedroWorks plan, AED draft
  const PRODUCT = {
    java: '01900000-0021-7000-8000-000000000001',
    devops: '01900000-0021-7000-8000-000000000002',
    mvp: '01900000-0021-7000-8000-000000000005',
    growth: '01900000-0021-7000-8000-000000000011',
    implementation: '01900000-0021-7000-8000-000000000013',
  };
  const servicesDeals = openDeals.filter((d) => d.pipeline === 'services' && d.accountCountry === 'IN');
  const mwDeals = openDeals.filter((d) => d.pipeline === 'medroworks' && d.accountCountry === 'IN');
  const aedDeal = openDeals.find((d) => d.pipeline === 'services' && d.accountCountry === 'AE');
  const quotePlan: Array<{ deal: (typeof openDeals)[number] | undefined; input: Record<string, unknown>; send?: boolean; approve?: boolean }> = [
    {
      deal: servicesDeals[0],
      input: { lines: [{ productId: PRODUCT.java, quantity: 40 }, { productId: PRODUCT.devops, quantity: 15 }], validUntil: isoDaysFromNow(30), paymentTerms: 'Net 30', milestones: [{ name: 'Kick-off', percent: 30 }, { name: 'UAT', percent: 40 }, { name: 'Go-live', percent: 30 }] },
      send: true,
    },
    { deal: servicesDeals[1], input: { discountPct: 20, lines: [{ productId: PRODUCT.java, quantity: 25 }], validUntil: isoDaysFromNow(21), paymentTerms: 'Net 15' }, send: true },
    { deal: servicesDeals[2], input: { lines: [{ productId: PRODUCT.mvp, quantity: 1 }], validUntil: isoDaysFromNow(45), paymentTerms: '50% advance, 50% on delivery' }, send: true, approve: true },
    { deal: mwDeals[0], input: { lines: [{ productId: PRODUCT.growth, quantity: 320 }, { productId: PRODUCT.implementation, quantity: 1 }], validUntil: isoDaysFromNow(30), paymentTerms: 'Annual, in advance' }, send: true },
    { deal: aedDeal, input: { lines: [{ productId: PRODUCT.devops, quantity: 20 }], validUntil: isoDaysFromNow(20), notes: 'VAT-inclusive pricing requested.' } },
  ];
  for (const item of quotePlan) {
    if (!item.deal) continue;
    try {
      // Customer Success holds no quote.write (FRD 3.3), so MedroWorks quotes are raised by the founder.
      const author = item.deal.owner === csmId ? founderId : item.deal.owner;
      const created = await as(author, (principal) => quotes.create(principal, { opportunityId: item.deal!.id, ...item.input } as never));
      counters.quotes += 1;
      if (item.send) {
        const sent = await as(author, (principal) => quotes.send(principal, created.quoteId));
        if (sent.status === 'pending_approval' && item.approve) {
          await as(founderId, (principal) => quotes.decide(principal, created.quoteId, { decision: 'approve', comment: 'Approved — strategic account.' }));
          await as(author, (principal) => quotes.send(principal, created.quoteId));
        }
      }
    } catch (error) {
      console.warn(`quote: ${(error as Error).message}`);
    }
  }

  await app.get(reporting.ReadModelRefresher, { strict: false }).refreshAll();
  await app.close();
  await superuser.end();

  console.log(JSON.stringify({ seeded: counters, logins: ['shami@demo.medro.local (Super Admin)', 'priya@demo.medro.local (Sales Rep)', 'anita@demo.medro.local (Customer Success)'], password: PASSWORD }, null, 2));
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
