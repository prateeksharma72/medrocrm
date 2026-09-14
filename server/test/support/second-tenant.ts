import { Client } from 'pg';
import { inject } from 'vitest';
import { newId, type Uuid } from '../../src/shared-kernel/ids/uuidv7.js';

/**
 * A second tenant, with just enough rows for every scheduled sweep to have work
 * to do in it.
 *
 * **Why two tenants and not one.** A sweep that iterates `TenantDirectory`
 * looks identical to one that hard-codes the first tenant when there is only
 * one tenant to find. The Day 4 defect was exactly this shape — a sweep that
 * appeared to work because every test ran inside the tenant it happened to
 * scope to — so the convention is that a job test proves work happened in
 * **both**.
 *
 * Everything here is inserted as the superuser. `tenant` is FORCE RLS with a
 * policy keyed on `app.tenant_id`, so there is no application path that creates
 * one (FRD 2.4: provisioning is a superuser operation, and v1 serves Medro
 * only).
 */
export interface SeededTenant {
  readonly tenantId: Uuid;
  readonly userId: Uuid;
  readonly roleId: Uuid;
  /** A lead with an SLA timer already due. */
  readonly leadWithDueTimer: Uuid;
  /** A lead nurtured to a date in the past. */
  readonly nurturedLead: Uuid;
  /** An account with a subscription renewing inside the 90-day window. */
  readonly accountId: Uuid;
  readonly subscriptionId: Uuid;
  /** An opportunity with no activity for a month. */
  readonly idleOpportunityId: Uuid;
  /** A task with a reminder already due. */
  readonly taskId: Uuid;
  readonly reminderId: Uuid;
  /** A notification whose digest window has passed. */
  readonly notificationId: Uuid;
}

const SEEDED_TENANT = '01900000-0000-7000-8000-000000000001';
const SALES_MANAGER_ROLE = '01900000-0002-7000-8000-000000000002';
const SERVICES_PIPELINE = '01900000-0008-7000-8000-000000000001';
const SERVICES_DISCOVERY = '01900000-0009-7000-8000-000000000001';
const INBOUND_WEBSITE = '01900000-0011-7000-8000-000000000004';

/**
 * Creates the tenant and its work. Idempotent per call: every id is fresh, so
 * two suites calling this do not collide.
 */
export async function seedSecondTenant(): Promise<SeededTenant> {
  const admin = new Client({ connectionString: inject('superuserUrl') });
  await admin.connect();

  const tenantId = newId();
  const userId = newId();
  const leadWithDueTimer = newId();
  const nurturedLead = newId();
  const accountId = newId();
  const subscriptionId = newId();
  const idleOpportunityId = newId();
  const taskId = newId();
  const reminderId = newId();
  const notificationId = newId();
  const sourceId = newId();
  const suffix = tenantId.slice(-8);

  try {
    await admin.query(
      `INSERT INTO tenant (id, name, region, created_at)
       VALUES ($1, $2, 'ap-south-1', now())`,
      [tenantId, `Sweep Tenant ${suffix}`],
    );

    // Roles are seeded per tenant in migration 0005; this tenant gets one role
    // copied from the primary so a user can exist and own things.
    await admin.query(
      `INSERT INTO role (id, tenant_id, key, name, is_system, created_at, updated_at)
       SELECT $1, $2, key, name, is_system, now(), now()
         FROM role WHERE id = $3`,
      [newId(), tenantId, SALES_MANAGER_ROLE],
    );
    const role = await admin.query<{ id: string }>(
      `SELECT id FROM role WHERE tenant_id = $1 LIMIT 1`,
      [tenantId],
    );
    const roleId = role.rows[0]!.id as Uuid;

    await admin.query(
      `INSERT INTO app_user
         (id, tenant_id, email, full_name, role_id, timezone, status,
          sessions_valid_from, created_at, updated_at)
       VALUES ($1, $2, $3, 'Sweep User', $4, 'Asia/Kolkata', 'active',
               now(), now(), now())`,
      [userId, tenantId, `sweep.${suffix}@medro.test`, roleId],
    );

    // A lead source of its own: `lead.source_id` is a foreign key, and the
    // primary tenant's rows are invisible to this one under RLS anyway.
    await admin.query(
      `INSERT INTO lead_source
         (id, tenant_id, key, name, active, is_system, created_at, updated_at)
       VALUES ($1, $2, 'inbound', 'Inbound', true, true, now(), now())`,
      [sourceId, tenantId],
    );

    // --- FR-02.8: a lead whose SLA timer is already due --------------------
    await admin.query(
      `INSERT INTO lead
         (id, tenant_id, owner_id, company, source_id, business_line, status,
          created_at, updated_at)
       VALUES ($1, $2, $3, 'Sweep SLA Co', $4, 'services', 'new', now(), now())`,
      [leadWithDueTimer, tenantId, userId, sourceId],
    );
    await admin.query(
      `INSERT INTO sla_timer (id, tenant_id, lead_id, kind, fire_at, created_at)
       VALUES ($1, $2, $3, 'breach', now() - interval '1 hour', now())`,
      [newId(), tenantId, leadWithDueTimer],
    );

    // --- FR-02.6: a lead nurtured to a date in the past --------------------
    await admin.query(
      `INSERT INTO lead
         (id, tenant_id, owner_id, company, source_id, business_line, status,
          nurture_until, created_at, updated_at)
       VALUES ($1, $2, $3, 'Sweep Nurture Co', $4, 'services', 'nurture',
               current_date - 1, now(), now())`,
      [nurturedLead, tenantId, userId, sourceId],
    );

    // --- FR-03.5: a subscription renewing inside 90 days -------------------
    await admin.query(
      `INSERT INTO account
         (id, tenant_id, owner_id, name, type, created_at, updated_at)
       VALUES ($1, $2, $3, 'Sweep Renewal Co', 'customer', now(), now())`,
      [accountId, tenantId, userId],
    );
    await admin.query(
      `INSERT INTO subscription
         (id, tenant_id, account_id, owner_id, plan, employee_count, mrr,
          currency, founding_partner, start_date, renewal_date, status,
          created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'growth', 100, 19900, 'INR', false,
               current_date - interval '300 days', current_date + 30,
               'active', now(), now())`,
      [subscriptionId, tenantId, accountId, userId],
    );

    // --- FR-08: a deal nobody has touched ----------------------------------
    //
    // Its OWN pipeline and stage. Borrowing the primary tenant's rows passes
    // the foreign key but fails the query: `pipeline` and `stage` are FORCE
    // RLS, so the idle sweep's join finds nothing under this tenant's scope and
    // the deal is invisible to it. That is the product behaving correctly and
    // the fixture being wrong.
    const pipelineId = newId();
    const stageId = newId();

    await admin.query(
      `INSERT INTO pipeline
         (id, tenant_id, name, key, business_line, position, active,
          created_at, updated_at)
       VALUES ($1, $2, 'Sweep Services', 'services', 'services', 1, true,
               now(), now())`,
      [pipelineId, tenantId],
    );
    await admin.query(
      `INSERT INTO stage
         (id, tenant_id, pipeline_id, name, key, position, probability, kind,
          required_fields, checklist, stagnation_days, created_at, updated_at)
       VALUES ($1, $2, $3, 'Discovery', 'discovery', 1, 10, 'open', '{}',
               '[]'::jsonb, 14, now(), now())`,
      [stageId, tenantId, pipelineId],
    );

    await admin.query(
      `INSERT INTO opportunity
         (id, tenant_id, owner_id, account_id, pipeline_id, stage_id, name,
          amount, currency, amount_base, probability, forecast_category,
          business_line, status, qualification, custom_fields,
          stage_entered_at, last_activity_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Sweep Idle Deal', 500000, 'INR',
               500000, 10, 'pipeline', 'services', 'open', '{}', '{}',
               now() - interval '40 days', now() - interval '40 days',
               now(), now())`,
      [idleOpportunityId, tenantId, userId, accountId, pipelineId, stageId],
    );
    // An idle rule of its own: `automation_rule` is tenant-scoped, and the
    // sweep reads each tenant's own thresholds.
    await admin.query(
      `INSERT INTO automation_rule
         (id, tenant_id, name, position, enabled, trigger, trigger_days,
          filters, action, action_params, is_system, created_at, updated_at)
       VALUES ($1, $2, 'Sweep idle rule', 1, true, 'deal.idle', 14, '{}',
               'create_task',
               '{"title": "Sweep idle follow-up", "dueInDays": 1}',
               false, now(), now())`,
      [newId(), tenantId],
    );

    // --- FR-05.4: a task reminder already due ------------------------------
    await admin.query(
      `INSERT INTO task
         (id, tenant_id, title, type, priority, status, assignee_id, due_at,
          created_at, updated_at)
       VALUES ($1, $2, 'Sweep reminder task', 'follow_up', 'normal', 'open',
               $3, now() + interval '10 minutes', now(), now())`,
      [taskId, tenantId, userId],
    );
    await admin.query(
      `INSERT INTO task_reminder
         (id, tenant_id, task_id, remind_at, channel, created_at)
       VALUES ($1, $2, $3, now() - interval '1 minute', 'in_app', now())`,
      [reminderId, tenantId, taskId],
    );

    // --- FR-13.1: a notification past its digest window --------------------
    await admin.query(
      `INSERT INTO notification
         (id, tenant_id, user_id, event_type, title, urgent, email_due_at,
          created_at)
       VALUES ($1, $2, $3, 'lead.assigned', 'Sweep digest item', false,
               now() - interval '1 minute', now())`,
      [notificationId, tenantId, userId],
    );

    void INBOUND_WEBSITE;
    void SEEDED_TENANT;
    void SERVICES_PIPELINE;
    void SERVICES_DISCOVERY;

    return {
      tenantId,
      userId,
      roleId,
      leadWithDueTimer,
      nurturedLead,
      accountId,
      subscriptionId,
      idleOpportunityId,
      taskId,
      reminderId,
      notificationId,
    };
  } finally {
    await admin.end();
  }
}

/** Removes a seeded tenant and everything hanging off it. */
export async function removeTenant(tenantId: string): Promise<void> {
  const admin = new Client({ connectionString: inject('superuserUrl') });
  await admin.connect();

  try {
    // Order matters: children before parents, and `tenant` last.
    for (const statement of [
      `DELETE FROM report_lead_funnel_daily WHERE tenant_id = $1`,
      `DELETE FROM report_pipeline_daily WHERE tenant_id = $1`,
      `DELETE FROM report_activity_daily WHERE tenant_id = $1`,
      `DELETE FROM report_mrr_monthly WHERE tenant_id = $1`,
      `DELETE FROM report_sla_daily WHERE tenant_id = $1`,
      `DELETE FROM report_refresh WHERE tenant_id = $1`,
      `DELETE FROM automation_execution WHERE tenant_id = $1`,
      `DELETE FROM automation_rule WHERE tenant_id = $1`,
      `DELETE FROM notification WHERE tenant_id = $1`,
      `DELETE FROM task_reminder WHERE tenant_id = $1`,
      `DELETE FROM task WHERE tenant_id = $1`,
      `DELETE FROM activity_link WHERE tenant_id = $1`,
      `DELETE FROM activity WHERE tenant_id = $1`,
      `DELETE FROM sla_timer WHERE tenant_id = $1`,
      `DELETE FROM lead_score_history WHERE tenant_id = $1`,
      `DELETE FROM lead WHERE tenant_id = $1`,
      `DELETE FROM lead_source WHERE tenant_id = $1`,
      `DELETE FROM opportunity_stage_history WHERE tenant_id = $1`,
      `DELETE FROM opportunity WHERE tenant_id = $1`,
      `DELETE FROM stage WHERE tenant_id = $1`,
      `DELETE FROM pipeline WHERE tenant_id = $1`,
      `DELETE FROM subscription WHERE tenant_id = $1`,
      `DELETE FROM account WHERE tenant_id = $1`,
      `DELETE FROM audit_event WHERE tenant_id = $1`,
      `DELETE FROM outbox WHERE tenant_id = $1`,
      `DELETE FROM app_user WHERE tenant_id = $1`,
      `DELETE FROM role WHERE tenant_id = $1`,
      `DELETE FROM tenant WHERE id = $1`,
    ]) {
      await admin.query(statement, [tenantId]);
    }
  } finally {
    await admin.end();
  }
}
