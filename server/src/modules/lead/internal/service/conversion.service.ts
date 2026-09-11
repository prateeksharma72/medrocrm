import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import { AccountService, ContactService } from '../../../account/index.js';
import { OpportunityService } from '../../../pipeline/index.js';
import { fullNameOf } from '../domain/normalise.js';

/**
 * Lead conversion (FR-02.13).
 *
 * "Convert lead to Contact + Account + Opportunity (in a chosen pipeline) with
 * option to attach to an existing account. Conversion creates the three
 * records, links them, copies custom fields per a mapping table, marks the lead
 * Converted, and preserves the full activity timeline on the new records."
 *
 * **One transaction for all three.** The criterion is a single sentence about a
 * single action, so a partial conversion — an account with no opportunity, a
 * lead marked Converted with nothing behind it — is not a degraded outcome, it
 * is a corrupt one. The account and pipeline modules expose
 * transaction-accepting create methods precisely so this can hold.
 *
 * **Through public barrels, not tables.** `lead` never writes `account` or
 * `opportunity` rows; it calls the services those modules export. That is the
 * boundary rule (ADR-01) applied where it is most tempting to break.
 *
 * **The timeline is preserved by pointing at the lead, not by copying.**
 * Activities keep their `related_type = 'lead'` rows and the new records carry
 * `converted_from_lead_id`, so the account 360 view walks back to them. Copying
 * would duplicate every activity and break their ids.
 */
export interface ConvertLeadInput {
  readonly leadId: string;
  readonly pipelineKey: string;
  /** Attach to this account instead of creating one (FR-02.13). */
  readonly accountId?: string | null;
  readonly opportunityName?: string | null;
  readonly amount?: number;
  readonly currency?: string;
  readonly expectedClose?: string | null;
}

export interface ConvertLeadResult {
  readonly leadId: string;
  readonly accountId: string;
  readonly contactId: string;
  readonly opportunityId: string;
  readonly accountWasCreated: boolean;
}

@Injectable()
export class ConversionService {
  constructor(
    private readonly db: TenantDb,
    private readonly accounts: AccountService,
    private readonly contacts: ContactService,
    private readonly opportunities: OpportunityService,
    private readonly audit: AuditWriter,
  ) {}

  async convert(input: ConvertLeadInput): Promise<ConvertLeadResult> {
    return this.db.transaction('lead.convert', async (tx) => {
      const lead = await this.loadConvertibleLead(tx, input.leadId);

      const emails = await tx.client.query<{ email: string }>(
        `SELECT email FROM lead_email WHERE lead_id = $1 ORDER BY is_primary DESC`,
        [input.leadId],
      );
      const phones = await tx.client.query<{ e164: string }>(
        `SELECT e164 FROM lead_phone WHERE lead_id = $1 ORDER BY is_primary DESC`,
        [input.leadId],
      );

      // FR-02.12: "qualification snapshot is stored on the converted
      // opportunity". A copy, not a reference — the lead's BANT may be edited
      // afterwards and the deal must keep what was true at conversion.
      const qualification = {
        budget: lead.budget,
        authority: lead.authority,
        need: lead.need,
        timeline: lead.timeline,
        icpChecklist: lead.icp_checklist,
        painPoints: lead.pain_points,
        currentTool: lead.current_tool,
        techStack: lead.tech_stack,
        decisionDate: lead.decision_date,
        competitor: lead.competitor,
        score: lead.score,
        scoreBreakdown: lead.score_breakdown,
        convertedAt: new Date().toISOString(),
      };

      const { accountId, created } = await this.resolveAccount(tx, input, lead);

      const contactName = fullNameOf(lead.first_name, lead.last_name);
      const { contactId } = await this.contacts.createContactInTransaction(tx, {
        accountId,
        // A lead may legitimately have only a company. The contact still needs
        // a name, and the company is the most useful thing to show until
        // someone edits it.
        firstName: lead.first_name ?? (contactName || lead.company || 'Unknown'),
        lastName: lead.last_name,
        emails: emails.rows.map((row) => row.email),
        phones: phones.rows.map((row) => row.e164),
        linkedinUrl: lead.linkedin_url,
        ownerId: lead.owner_id,
        ownerTeamId: lead.owner_team_id,
        customFields: await this.mapCustomFields(tx, lead.custom_fields, 'contact'),
      });

      const { opportunityId } = await this.opportunities.createInTransaction(tx, {
        name:
          input.opportunityName?.trim() ||
          `${lead.company ?? (contactName || 'New')} — ${input.pipelineKey}`,
        accountId,
        primaryContactId: contactId,
        pipelineKey: input.pipelineKey,
        ownerId: lead.owner_id!,
        ownerTeamId: lead.owner_team_id,
        businessLine: lead.business_line as 'services' | 'medroworks' | 'both',
        ...(input.amount !== undefined ? { amount: input.amount } : {}),
        ...(input.currency ? { currency: input.currency } : {}),
        expectedClose: input.expectedClose ?? null,
        sourceId: lead.source_id,
        convertedFromLeadId: input.leadId,
        qualification,
        customFields: await this.mapCustomFields(
          tx,
          lead.custom_fields,
          'opportunity',
        ),
      });

      await tx.client.query(
        `UPDATE lead
            SET status = 'converted',
                converted_at = now(),
                converted_contact_id = $2,
                converted_account_id = $3,
                converted_opportunity_id = $4,
                updated_at = now(), updated_by = $5
          WHERE id = $1`,
        [input.leadId, contactId, accountId, opportunityId, tx.context.userId],
      );

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'lead',
        objectId: input.leadId,
        before: { status: lead.status },
        after: {
          status: 'converted',
          contactId,
          accountId,
          opportunityId,
        },
      });

      await publish(tx, {
        type: DomainEventType.LeadConverted,
        aggregateType: 'lead',
        aggregateId: input.leadId,
        payload: {
          leadId: input.leadId,
          contactId,
          accountId,
          opportunityId,
        },
      });

      // The status change is published separately as well, because subscribers
      // that watch the lifecycle (reporting's funnel) should not have to know
      // that conversion is a special case of it.
      await publish(tx, {
        type: DomainEventType.LeadStatusChanged,
        aggregateType: 'lead',
        aggregateId: input.leadId,
        payload: { leadId: input.leadId, from: lead.status, to: 'converted' },
      });

      return {
        leadId: input.leadId,
        accountId,
        contactId,
        opportunityId,
        accountWasCreated: created,
      };
    });
  }

  /**
   * Loads the lead and refuses the conversions that cannot be undone.
   *
   * `FOR UPDATE` because two conversions of one lead arriving together would
   * otherwise both pass the status check and create two opportunities.
   */
  private async loadConvertibleLead(
    tx: TenantTransaction,
    leadId: string,
  ): Promise<LeadRow> {
    const result = await tx.client.query<LeadRow>(
      `SELECT id, status, first_name, last_name, company, company_domain,
              linkedin_url, owner_id, owner_team_id, territory_id, source_id,
              business_line, budget, authority, need, timeline, icp_checklist,
              pain_points, current_tool, tech_stack, decision_date, competitor,
              score, score_breakdown, custom_fields, merged_into_id
         FROM lead
        WHERE id = $1 AND deleted_at IS NULL
        FOR UPDATE`,
      [leadId],
    );

    const lead = result.rows[0];
    if (!lead) throw new NotFoundError('Lead', leadId);

    if (lead.status === 'converted') {
      throw new ConflictError('This lead has already been converted.');
    }
    if (lead.merged_into_id) {
      throw new ConflictError(
        'This lead was merged into another; convert the survivor instead.',
      );
    }
    if (!lead.owner_id) {
      // The opportunity's owner is NOT NULL, and an unowned deal is a deal
      // nobody works. Assign first.
      throw new ValidationError([
        {
          field: 'ownerId',
          code: 'owner_required',
          detail: 'Assign an owner before converting this lead.',
        },
      ]);
    }

    return lead;
  }

  /**
   * Attaches to an existing account or creates one (FR-02.13).
   *
   * Three routes, in order of how explicit the user was: an account they
   * named, an account matching the lead's domain, or a new one. The middle
   * case is what stops a second lead from one company creating a second
   * account — the thing FR-03.1's domain uniqueness is for.
   */
  private async resolveAccount(
    tx: TenantTransaction,
    input: ConvertLeadInput,
    lead: LeadRow,
  ): Promise<{ accountId: string; created: boolean }> {
    if (input.accountId) {
      const existing = await this.accounts.byId(input.accountId);
      if (!existing) throw new NotFoundError('Account', input.accountId);
      return { accountId: existing.id, created: false };
    }

    if (lead.company_domain) {
      const matched = await this.accounts.findByDomain(lead.company_domain);
      if (matched) return { accountId: matched.id, created: false };
    }

    const name = lead.company?.trim() || fullNameOf(lead.first_name, lead.last_name);
    if (!name) {
      throw new ValidationError([
        {
          field: 'company',
          code: 'account_name_required',
          detail:
            'This lead has no company name; supply an account to attach to.',
        },
      ]);
    }

    const result = await this.accounts.createInTransaction(tx, {
      name,
      domain: lead.company_domain,
      territoryId: lead.territory_id,
      ownerId: lead.owner_id,
      ownerTeamId: lead.owner_team_id,
      customFields: await this.mapCustomFields(tx, lead.custom_fields, 'account'),
    });

    return { accountId: result.accountId, created: result.created };
  }

  /**
   * Copies custom fields "per a mapping table" (FR-02.13).
   *
   * Explicit mappings rather than copying by name: a lead's
   * `cf.employee_count` and an account's are different definitions that happen
   * to share a key, and copying blindly would write a value that fails the
   * target's validation on the next edit.
   *
   * No mappings configured means no fields copied, which is the correct
   * default — silently guessing is how the wrong data ends up on an account.
   */
  private async mapCustomFields(
    tx: TenantTransaction,
    source: Record<string, unknown> | null,
    toObject: string,
  ): Promise<Record<string, unknown>> {
    if (!source || Object.keys(source).length === 0) return {};

    const mappings = await tx.client.query<{ from_key: string; to_key: string }>(
      `SELECT from_key, to_key FROM custom_field_mapping
        WHERE from_object = 'lead' AND to_object = $1`,
      [toObject],
    );

    const mapped: Record<string, unknown> = {};
    for (const mapping of mappings.rows) {
      if (mapping.from_key in source) {
        mapped[mapping.to_key] = source[mapping.from_key];
      }
    }
    return mapped;
  }
}

interface LeadRow {
  id: string;
  status: string;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  company_domain: string | null;
  linkedin_url: string | null;
  owner_id: string | null;
  owner_team_id: string | null;
  territory_id: string | null;
  source_id: string;
  business_line: string;
  budget: string | null;
  authority: string | null;
  need: string | null;
  timeline: string | null;
  icp_checklist: Record<string, unknown>;
  pain_points: string | null;
  current_tool: string | null;
  tech_stack: string[];
  decision_date: string | null;
  competitor: string | null;
  score: number;
  score_breakdown: unknown;
  custom_fields: Record<string, unknown>;
  merged_into_id: string | null;
}

export type { Uuid };
