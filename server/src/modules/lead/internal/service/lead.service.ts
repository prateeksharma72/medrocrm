import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type FieldError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import {
  assertTransition,
  type LeadStatus,
} from '../domain/lead-status.js';
import {
  companyDomainFromEmail,
  defaultCountryForTerritory,
  normaliseEmail,
  toCompanyDomain,
  toE164,
} from '../domain/normalise.js';
import { AssignmentService } from './assignment.service.js';
import { DedupeService, type DuplicateCandidate } from './dedupe.service.js';
import { ScoringService } from './scoring.service.js';
import { SlaService, type SlaPlan } from './sla.service.js';

/**
 * Lead creation and lifecycle (FR-02.1, FR-02.4, FR-02.6, FR-02.12).
 *
 * The create path is the spine of the module, and its shape is dictated by
 * FR-02.2's 60-second budget and by ADR-03: everything that happens *because* a
 * lead was created — scoring, assignment audit, SLA jobs, notifications — is
 * driven by the `LeadCreated` event, not done inline. What is inline is only
 * what must be atomic with the row: the lead itself, its emails and phones, the
 * assignment decision, and the SLA timer rows.
 *
 * Assignment is inline rather than evented on purpose. FR-02.8 starts the SLA
 * clock at creation and escalates to the owner's manager, so a lead that is
 * briefly unowned would have a deadline with nobody attached to it.
 */
export interface CreateLeadInput {
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly company?: string | null;
  readonly emails?: readonly string[];
  readonly phones?: readonly string[];
  readonly linkedinUrl?: string | null;
  readonly website?: string | null;
  readonly sourceId: string;
  readonly subSourceId?: string | null;
  readonly campaign?: string | null;
  readonly businessLine: 'services' | 'medroworks' | 'both';
  readonly serviceInterest?: readonly string[];
  readonly territoryId?: string | null;
  readonly customFields?: Record<string, unknown>;
  readonly tagIds?: readonly string[];
  /** Set by the inbound webhook so the original body is recoverable. */
  readonly rawPayload?: Record<string, unknown> | null;
  /** Skips assignment; used by per-form routing (FR-02.16). */
  readonly ownerId?: string | null;
}

export interface CreateLeadResult {
  readonly leadId: Uuid;
  readonly ownerId: string | null;
  readonly assignmentRuleId: string | null;
  readonly slaDueAt: Date | null;
  readonly duplicates: readonly DuplicateCandidate[];
}

export interface DuplicateWarning {
  readonly blocked: true;
  readonly duplicates: readonly DuplicateCandidate[];
}

@Injectable()
export class LeadService {
  constructor(
    private readonly db: TenantDb,
    private readonly dedupe: DedupeService,
    private readonly assignment: AssignmentService,
    private readonly sla: SlaService,
    private readonly scoring: ScoringService,
    private readonly audit: AuditWriter,
  ) {}

  /**
   * Creates a lead (FR-02.1).
   *
   * Returns a duplicate warning instead of creating when an exact email or
   * phone already exists and the caller has not said "create anyway" — which
   * FR-02.4 restricts to managers.
   */
  async create(
    input: CreateLeadInput,
    options: { createAnyway?: boolean; canOverrideDuplicates?: boolean } = {},
  ): Promise<CreateLeadResult | DuplicateWarning> {
    const normalised = this.normalise(input);
    this.assertMandatoryFields(input, normalised);

    const duplicates = await this.dedupe.findCandidates({
      emails: normalised.emails,
      phones: normalised.phones,
      companyDomain: normalised.companyDomain,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      company: input.company ?? null,
    });

    const blocking = duplicates.filter(DedupeService.isBlocking);

    if (blocking.length > 0 && !options.createAnyway) {
      // Not an error — the client renders Merge / Create anyway (FR-02.4).
      return { blocked: true, duplicates };
    }

    if (blocking.length > 0 && options.createAnyway && !options.canOverrideDuplicates) {
      // "Create anyway (manager only)".
      throw new ForbiddenError(
        'Only a manager may create a lead that duplicates an existing one.',
      );
    }

    return this.db.transaction('lead.create', async (tx) => {
      const leadId = newId();
      const now = new Date();

      const assignment = input.ownerId
        ? {
            ownerId: input.ownerId as Uuid,
            ownerTeamId: await this.teamOf(tx, input.ownerId),
            ruleId: null,
            ruleName: 'per-form routing',
            reason: 'assigned' as const,
            skippedAtCap: [] as string[],
          }
        : await this.assignment.decide(
            {
              businessLine: input.businessLine,
              territoryId: input.territoryId ?? null,
              sourceId: input.sourceId,
              subSourceId: input.subSourceId ?? null,
              createdBy: tx.context.userId ?? null,
            },
            { consumeRoundRobin: true },
          );

      const slaPlan = await this.sla.plan(
        {
          sourceId: input.sourceId,
          subSourceId: input.subSourceId ?? null,
          businessLine: input.businessLine,
          territoryId: input.territoryId ?? null,
        },
        now,
      );

      await tx.client.query(
        `INSERT INTO lead (
           id, tenant_id, owner_id, owner_team_id, territory_id,
           first_name, last_name, company, company_domain, website, linkedin_url,
           source_id, sub_source_id, campaign,
           business_line, service_interest, status,
           sla_policy_id, sla_due_at,
           custom_fields, raw_payload,
           score_breakdown, icp_checklist, tech_stack, enrichment,
           created_at, created_by, updated_at, updated_by
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11,
           $12, $13, $14,
           $15::business_line, $16, 'new',
           $17, $18,
           $19, $20,
           '{}', '{}', '{}', '{}',
           $21, $22, $21, $22
         )`,
        [
          leadId,
          tx.context.tenantId,
          assignment.ownerId,
          assignment.ownerTeamId,
          input.territoryId ?? null,
          input.firstName ?? null,
          input.lastName ?? null,
          input.company ?? null,
          normalised.companyDomain,
          input.website ?? null,
          input.linkedinUrl ?? null,
          input.sourceId,
          input.subSourceId ?? null,
          input.campaign ?? null,
          input.businessLine,
          input.serviceInterest ?? [],
          slaPlan?.policyId ?? null,
          slaPlan?.dueAt ?? null,
          JSON.stringify(input.customFields ?? {}),
          input.rawPayload ? JSON.stringify(input.rawPayload) : null,
          now,
          tx.context.userId,
        ],
      );

      await this.writeContactPoints(tx, leadId, normalised);

      for (const tagId of input.tagIds ?? []) {
        await tx.client.query(
          `INSERT INTO lead_tag (lead_id, tag_id, tenant_id, added_at, added_by)
           VALUES ($1, $2, $3, now(), $4) ON CONFLICT DO NOTHING`,
          [leadId, tagId, tx.context.tenantId, tx.context.userId],
        );
      }

      if (slaPlan) await this.sla.recordTimers(tx, leadId, slaPlan);

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'lead',
        objectId: leadId,
        after: {
          company: input.company,
          sourceId: input.sourceId,
          businessLine: input.businessLine,
          ownerId: assignment.ownerId,
        },
      });

      // FR-02.7: "every assignment writes an audit entry with the rule that
      // fired". A separate entry from the create, because reassignment writes
      // the same shape later and both must be findable by one query.
      if (assignment.ownerId) {
        await this.audit.write(tx, {
          action: 'update',
          objectType: 'lead',
          objectId: leadId,
          after: {
            assignment: {
              ownerId: assignment.ownerId,
              ruleId: assignment.ruleId,
              ruleName: assignment.ruleName,
              skippedAtCap: assignment.skippedAtCap,
            },
          },
        });
      }

      // The source KEYS travel on the event, not just the ids.
      //
      // A consumer that filters on "any inbound source" (FR-08 automation
      // rules do) would otherwise have to read `lead_source` — this module's
      // table — to turn an id into a key, which is the cross-module read
      // ADR-03 exists to prevent. An event should carry the facts its
      // consumers reason about.
      const sourceKeys = await tx.client.query<{
        source_key: string;
        sub_source_key: string | null;
      }>(
        `SELECT s.key AS source_key, sub.key AS sub_source_key
           FROM lead_source s
           LEFT JOIN lead_source sub ON sub.id = $2
          WHERE s.id = $1`,
        [input.sourceId, input.subSourceId ?? null],
      );

      await publish(tx, {
        type: DomainEventType.LeadCreated,
        aggregateType: 'lead',
        aggregateId: leadId,
        payload: {
          leadId,
          sourceId: input.sourceId,
          sourceKey: sourceKeys.rows[0]?.source_key ?? null,
          subSourceId: input.subSourceId ?? null,
          subSourceKey: sourceKeys.rows[0]?.sub_source_key ?? null,
          company: input.company ?? null,
          businessLine: input.businessLine,
          ownerId: assignment.ownerId,
          territoryId: input.territoryId ?? null,
          slaDueAt: slaPlan?.dueAt?.toISOString() ?? null,
        },
      });

      // FR-02.7: nobody could take it. The lead stays unowned (its SLA still
      // runs) and the managers covering its territory are told, so the queue
      // does not fill up silently.
      if (!assignment.ownerId && assignment.reason === 'all_targets_at_cap') {
        await publish(tx, {
          type: DomainEventType.LeadUnassignedAtCap,
          aggregateType: 'lead',
          aggregateId: leadId,
          payload: {
            leadId,
            company: input.company ?? null,
            ruleId: assignment.ruleId,
            territoryId: input.territoryId ?? null,
            managerIds: await this.assignment.managersFor(input.territoryId ?? null),
            skippedAtCap: assignment.skippedAtCap,
          },
        });
      }

      if (assignment.ownerId) {
        await publish(tx, {
          type: DomainEventType.LeadAssigned,
          aggregateType: 'lead',
          aggregateId: leadId,
          payload: {
            leadId,
            ownerId: assignment.ownerId,
            ruleId: assignment.ruleId,
          },
        });
      }

      return {
        leadId,
        ownerId: assignment.ownerId,
        assignmentRuleId: assignment.ruleId,
        slaDueAt: slaPlan?.dueAt ?? null,
        duplicates,
      };
    });
  }

  /**
   * FR-12.2's import preview: the duplicates `create` would stop on, without
   * creating anything. Same normalisation, same rule, so the preview cannot
   * disagree with the import it previews.
   */
  async findBlockingDuplicates(input: CreateLeadInput): Promise<DuplicateCandidate[]> {
    const normalised = this.normalise(input);
    const duplicates = await this.dedupe.findCandidates({
      emails: normalised.emails,
      phones: normalised.phones,
      companyDomain: normalised.companyDomain,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      company: input.company ?? null,
    });
    return duplicates.filter(DedupeService.isBlocking);
  }

  /**
   * FR-02.4 as the user types: every candidate `create` would consider, strongest
   * first, through the same normalisation — so the warning shown while typing
   * cannot disagree with what saving then does.
   */
  async previewDuplicates(input: {
    firstName?: string | null | undefined;
    lastName?: string | null | undefined;
    company?: string | null | undefined;
    emails?: string[] | undefined;
    phones?: string[] | undefined;
    website?: string | null | undefined;
  }): Promise<DuplicateCandidate[]> {
    const normalised = this.normalise(input as unknown as CreateLeadInput);
    return this.dedupe.findCandidates({
      emails: normalised.emails,
      phones: normalised.phones,
      companyDomain: normalised.companyDomain,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      company: input.company ?? null,
    });
  }

  /** Fields `updateFields` may write, and the column each maps to. */
  static readonly UPDATABLE_FIELDS = {
    firstName: 'first_name',
    lastName: 'last_name',
    company: 'company',
    website: 'website',
    linkedinUrl: 'linkedin_url',
    campaign: 'campaign',
  } as const;

  /**
   * Overwrites named fields of an existing lead — FR-12.2's "update" dedupe
   * strategy, and its rollback.
   *
   * A closed list of plain fields: an import may correct a name or a website,
   * never an owner, a status or a score, which have rules of their own. Returns
   * the previous values so the batch can put them back.
   */
  async updateFields(
    leadId: string,
    fields: Partial<Record<keyof typeof LeadService.UPDATABLE_FIELDS, string | null>>,
  ): Promise<{ before: Record<string, string | null> }> {
    const columns = LeadService.UPDATABLE_FIELDS;
    const entries = Object.entries(fields).filter(([key]) => Object.hasOwn(columns, key)) as Array<
      [keyof typeof columns, string | null]
    >;

    return this.db.transaction('lead.updateFields', async (tx) => {
      const current = await tx.client.query<Record<string, string | null>>(
        `SELECT first_name AS "firstName", last_name AS "lastName", company, website,
                linkedin_url AS "linkedinUrl", campaign
           FROM lead WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [leadId],
      );
      const row = current.rows[0];
      if (!row) throw new NotFoundError('Lead', leadId);
      if (entries.length === 0) return { before: {} };

      // Column names come from the closed map, never from the caller.
      const sets = entries.map(([key], index) => `${columns[key]} = $${index + 2}`);
      await tx.client.query(
        `UPDATE lead SET ${sets.join(', ')}, updated_at = now(), updated_by = $${entries.length + 2}
          WHERE id = $1`,
        [leadId, ...entries.map(([, value]) => value), tx.context.userId],
      );

      const before = Object.fromEntries(entries.map(([key]) => [key, row[key] ?? null]));
      await this.audit.writeDiff(tx, {
        objectType: 'lead',
        objectId: leadId,
        before,
        after: Object.fromEntries(entries),
      });
      return { before };
    });
  }

  /**
   * FR-02.1's mandatory fields, as field-level errors.
   *
   * All of them at once rather than the first failure, so the form shows every
   * problem in one pass — the same reasoning as the password policy.
   */
  private assertMandatoryFields(
    input: CreateLeadInput,
    normalised: NormalisedContact,
  ): void {
    const errors: FieldError[] = [];

    // "name or company"
    const hasName = Boolean(input.firstName?.trim() || input.lastName?.trim());
    if (!hasName && !input.company?.trim()) {
      errors.push({
        field: 'company',
        code: 'identity_required',
        detail: 'Provide a contact name or a company name.',
      });
    }

    // "at least one of email/phone/LinkedIn URL"
    if (
      normalised.emails.length === 0 &&
      normalised.phones.length === 0 &&
      !input.linkedinUrl?.trim()
    ) {
      errors.push({
        field: 'emails',
        code: 'contact_channel_required',
        detail: 'Provide at least one of email, phone or LinkedIn URL.',
      });
    }

    // A supplied-but-unparseable email is a different failure from none at
    // all, and saying so is the difference between a user fixing a typo and
    // wondering why the form is broken.
    if ((input.emails?.length ?? 0) > 0 && normalised.emails.length === 0) {
      errors.push({
        field: 'emails',
        code: 'invalid_email',
        detail: 'That email address is not valid.',
      });
    }

    if ((input.phones?.length ?? 0) > 0 && normalised.phones.length === 0) {
      errors.push({
        field: 'phones',
        code: 'invalid_phone',
        detail:
          'That phone number could not be read. Include the country code, e.g. +91 98765 43210.',
      });
    }

    if (!input.sourceId) {
      errors.push({
        field: 'sourceId',
        code: 'source_required',
        detail: 'A lead source is required.',
      });
    }

    if (!input.businessLine) {
      errors.push({
        field: 'businessLine',
        code: 'business_line_required',
        detail: 'Select Services, MedroWorks or Both.',
      });
    }

    if (errors.length > 0) throw new ValidationError(errors);
  }

  private normalise(input: CreateLeadInput): NormalisedContact {
    const country = defaultCountryForTerritory(input.territoryId ? null : null);

    const emails = (input.emails ?? [])
      .map((value) => normaliseEmail(value))
      .filter((value): value is string => value !== null);

    const phones = (input.phones ?? [])
      .map((value) => toE164(value, country))
      .filter((value): value is string => value !== null);

    // Prefer an explicit website; fall back to the work email's domain, which
    // is what makes domain dedupe work for a form that only asked for email.
    const companyDomain =
      toCompanyDomain(input.website) ?? companyDomainFromEmail(emails[0] ?? null);

    return { emails, phones, companyDomain };
  }

  private async writeContactPoints(
    tx: TenantTransaction,
    leadId: string,
    normalised: NormalisedContact,
  ): Promise<void> {
    for (const [index, email] of normalised.emails.entries()) {
      await tx.client.query(
        `INSERT INTO lead_email (lead_id, tenant_id, email, is_primary)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [leadId, tx.context.tenantId, email, index === 0],
      );
    }

    for (const [index, phone] of normalised.phones.entries()) {
      await tx.client.query(
        `INSERT INTO lead_phone (lead_id, tenant_id, e164, is_primary)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [leadId, tx.context.tenantId, phone, index === 0],
      );
    }
  }

  /**
   * Changes status (FR-02.6).
   *
   * The state machine is consulted with the lead's *current* qualification, so
   * the BANT check on the move to Qualified reads what is actually stored
   * rather than what the request happened to include.
   */
  async changeStatus(
    leadId: string,
    to: LeadStatus,
    input: {
      unqualifiedReasonId?: string | null;
      nurtureUntil?: string | null;
    } = {},
  ): Promise<{ from: LeadStatus; to: LeadStatus }> {
    return this.db.transaction('lead.changeStatus', async (tx) => {
      const current = await tx.client.query<{
        status: LeadStatus;
        budget: string | null;
        authority: string | null;
        need: string | null;
        timeline: string | null;
      }>(
        `SELECT status, budget, authority, need, timeline
           FROM lead WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [leadId],
      );

      const row = current.rows[0];
      if (!row) throw new NotFoundError('Lead', leadId);

      assertTransition({
        from: row.status,
        to,
        unqualifiedReasonId: input.unqualifiedReasonId ?? null,
        nurtureUntil: input.nurtureUntil ?? null,
        qualification: {
          budget: row.budget,
          authority: row.authority,
          need: row.need,
          timeline: row.timeline,
        },
      });

      if (row.status === to) return { from: row.status, to };

      await tx.client.query(
        `UPDATE lead
            SET status = $2::lead_status,
                unqualified_reason_id = CASE WHEN $2 = 'unqualified' THEN $3::uuid ELSE NULL END,
                nurture_until = CASE WHEN $2 = 'nurture' THEN $4::date ELSE NULL END,
                updated_at = now(), updated_by = $5
          WHERE id = $1`,
        [
          leadId,
          to,
          input.unqualifiedReasonId ?? null,
          input.nurtureUntil ?? null,
          tx.context.userId,
        ],
      );

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'lead',
        objectId: leadId,
        before: { status: row.status },
        after: {
          status: to,
          unqualifiedReasonId: input.unqualifiedReasonId ?? null,
          nurtureUntil: input.nurtureUntil ?? null,
        },
      });

      await publish(tx, {
        type: DomainEventType.LeadStatusChanged,
        aggregateType: 'lead',
        aggregateId: leadId,
        payload: {
          leadId,
          from: row.status,
          to,
          nurtureUntil: input.nurtureUntil ?? null,
        },
      });

      return { from: row.status, to };
    });
  }

  /** Updates the qualification panel (FR-02.12). */
  async updateQualification(
    leadId: string,
    input: {
      budget?: string | null;
      authority?: string | null;
      need?: string | null;
      timeline?: string | null;
      icpChecklist?: Record<string, unknown>;
      painPoints?: string | null;
      currentTool?: string | null;
      techStack?: readonly string[];
      decisionDate?: string | null;
      competitor?: string | null;
    },
  ): Promise<void> {
    await this.db.transaction('lead.qualification', async (tx) => {
      const before = await tx.client.query(
        `SELECT budget, authority, need, timeline, current_tool, competitor
           FROM lead WHERE id = $1 AND deleted_at IS NULL`,
        [leadId],
      );
      if (!before.rows[0]) throw new NotFoundError('Lead', leadId);

      await tx.client.query(
        `UPDATE lead SET
           budget        = coalesce($2, budget),
           authority     = coalesce($3, authority),
           need          = coalesce($4, need),
           timeline      = coalesce($5, timeline),
           icp_checklist = coalesce($6::jsonb, icp_checklist),
           pain_points   = coalesce($7, pain_points),
           current_tool  = coalesce($8, current_tool),
           tech_stack    = coalesce($9::text[], tech_stack),
           decision_date = coalesce($10::date, decision_date),
           competitor    = coalesce($11, competitor),
           updated_at = now(), updated_by = $12
         WHERE id = $1`,
        [
          leadId,
          input.budget ?? null,
          input.authority ?? null,
          input.need ?? null,
          input.timeline ?? null,
          input.icpChecklist ? JSON.stringify(input.icpChecklist) : null,
          input.painPoints ?? null,
          input.currentTool ?? null,
          input.techStack ?? null,
          input.decisionDate ?? null,
          input.competitor ?? null,
          tx.context.userId,
        ],
      );

      const after = await tx.client.query(
        `SELECT budget, authority, need, timeline, current_tool, competitor
           FROM lead WHERE id = $1`,
        [leadId],
      );

      await this.audit.writeDiff(tx, {
        objectType: 'lead',
        objectId: leadId,
        before: before.rows[0] as Record<string, unknown>,
        after: after.rows[0] as Record<string, unknown>,
      });

      // Qualification feeds the ICP bucket (authority is a scoring rule), so
      // the score is stale the moment BANT changes.
      await this.scoring.recompute(tx, leadId, 'manual');
    });
  }

  /** Manager reassignment (FR-02.7), audited with the reason. */
  async reassign(leadId: string, ownerId: Uuid): Promise<void> {
    await this.db.transaction('lead.reassign', async (tx) => {
      const before = await tx.client.query<{ owner_id: string | null }>(
        `SELECT owner_id FROM lead WHERE id = $1 AND deleted_at IS NULL`,
        [leadId],
      );
      if (!before.rows[0]) throw new NotFoundError('Lead', leadId);

      await this.assignment.reassign(tx, leadId, ownerId);

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'lead',
        objectId: leadId,
        before: { ownerId: before.rows[0].owner_id },
        after: {
          assignment: { ownerId, ruleId: null, ruleName: 'manual override' },
        },
      });

      await publish(tx, {
        type: DomainEventType.LeadAssigned,
        aggregateType: 'lead',
        aggregateId: leadId,
        payload: { leadId, ownerId, ruleId: null, manual: true },
      });
    });
  }

  /** Soft delete (manager only; the caller checks the permission). */
  async softDelete(leadId: string): Promise<void> {
    await this.db.transaction('lead.delete', async (tx) => {
      const result = await tx.client.query(
        `UPDATE lead SET deleted_at = now(), updated_by = $2
          WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
        [leadId, tx.context.userId],
      );
      if (result.rowCount === 0) throw new NotFoundError('Lead', leadId);

      await this.audit.write(tx, {
        action: 'delete',
        objectType: 'lead',
        objectId: leadId,
        before: { deletedAt: null },
        after: { deletedAt: new Date().toISOString() },
      });
    });
  }

  async addTag(leadId: string, tagId: string): Promise<void> {
    await this.db.transaction('lead.addTag', async (tx) => {
      await tx.client.query(
        `INSERT INTO lead_tag (lead_id, tag_id, tenant_id, added_at, added_by)
         VALUES ($1, $2, $3, now(), $4) ON CONFLICT DO NOTHING`,
        [leadId, tagId, tx.context.tenantId, tx.context.userId],
      );
    });
  }

  /** Tags for pickers and filters (FR-02.15 subset). */
  async listTags(): Promise<Array<{ id: string; name: string; colour: string | null }>> {
    const result = await this.db.read('lead.tags', async ({ client }) =>
      client.query<{ id: string; name: string; colour: string | null }>(
        `SELECT id, name, colour FROM tag ORDER BY name`,
      ),
    );
    return result.rows;
  }

  async createTag(name: string, colour: string | null): Promise<Uuid> {
    return this.db.transaction('lead.createTag', async (tx) => {
      const existing = await tx.client.query<{ id: string }>(
        `SELECT id FROM tag WHERE name = $1`,
        [name.trim()],
      );
      if (existing.rows[0]) {
        throw new ConflictError(`A tag named "${name}" already exists.`);
      }

      const id = newId();
      await tx.client.query(
        `INSERT INTO tag (id, tenant_id, name, colour, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, tx.context.tenantId, name.trim(), colour, tx.context.userId],
      );
      return id;
    });
  }

  private async teamOf(
    tx: TenantTransaction,
    userId: string,
  ): Promise<Uuid | null> {
    const result = await tx.client.query<{ team_id: string | null }>(
      `SELECT team_id FROM app_user WHERE id = $1`,
      [userId],
    );
    return (result.rows[0]?.team_id as Uuid | null) ?? null;
  }
}

interface NormalisedContact {
  readonly emails: string[];
  readonly phones: string[];
  readonly companyDomain: string | null;
}

export type { SlaPlan };
