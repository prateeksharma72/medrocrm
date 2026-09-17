import { Injectable } from '@nestjs/common';
import { and, eq, isNull, type SQL } from 'drizzle-orm';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import {
  buildListQuery,
  paginate,
  type ListQueryInput,
  type ListQuerySpec,
} from '../../../../shared-kernel/query/list-query.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import { CustomFieldService } from '../../../admin/index.js';
import { lead } from '../domain/lead.schema.js';

/**
 * Lead lists and saved views (FR-02.11).
 *
 * "My Leads, Team Leads, Unassigned, SLA at risk, Hot (score > threshold), by
 * source; saved custom views per user. Each view loads in under 2 s at 100k
 * leads."
 *
 * Everything goes through the shared `ListQueryBuilder`, so a saved view is not
 * a second query language — it is the same filter DSL string the API already
 * parses (TAD 2.9), stored. That is what makes "saved view persists across
 * sessions and devices" cheap and what stops the built-in views drifting from
 * what a user can express themselves.
 *
 * The ACL predicate is composed in, never applied afterwards. Filtering after
 * the fact would page over rows the user may not see, and the page counts alone
 * would leak their existence (TAD 2.5).
 */

/** Placeholders a saved view may use, resolved per request. */
const PLACEHOLDER_ME = '$me';
const PLACEHOLDER_MY_TEAM = '$myTeam';

export interface LeadListRow {
  /** Indexable so the shared paginate helper can accept it. */
  [key: string]: unknown;
  id: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  status: string;
  score: number;
  ownerId: string | null;
  ownerTeamId: string | null;
  sourceId: string;
  slaDueAt: Date | null;
  slaFirstTouchAt: Date | null;
  slaBreachedAt: Date | null;
  createdAt: Date;
  customFields: Record<string, unknown>;
}

export interface SavedViewRow {
  id: string;
  key: string;
  name: string;
  filter: string | null;
  sort: string | null;
  isSystem: boolean;
  position: number;
}

@Injectable()
export class LeadListService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
    private readonly customFields: CustomFieldService,
  ) {}

  /**
   * A page of leads.
   *
   * `viewKey` resolves a saved view's stored filter and sort, which the
   * caller's own `filter`/`sort` then override — so a user can narrow a
   * built-in view without redefining it.
   */
  async list(
    principal: SecurityPrincipal,
    input: ListQueryInput & { viewKey?: string | undefined },
  ): Promise<{ items: LeadListRow[]; nextCursor: string | null }> {
    const view = input.viewKey
      ? await this.viewByKey(principal, input.viewKey)
      : null;

    const filter = input.filter ?? this.resolvePlaceholders(view?.filter, principal);
    const sort = input.sort ?? view?.sort ?? undefined;

    const spec = await this.specFor();
    const acl = this.access.recordAclPredicate(principal, 'lead.read', {
      ownerId: lead.ownerId,
      ownerTeamId: lead.ownerTeamId,
    });

    // Soft-deleted and merged-away rows are never listed. ANDed here rather
    // than left to the caller, because a list that forgot it would show
    // records the user has already merged or deleted.
    const visible = and(
      isNull(lead.deletedAt),
      isNull(lead.mergedIntoId),
      ...(acl ? [acl] : []),
    ) as SQL;

    const plan = buildListQuery({ ...input, filter, sort }, spec, visible);

    const rows = await this.db.read('lead.list', async ({ db }) =>
      db
        .select({
          id: lead.id,
          firstName: lead.firstName,
          lastName: lead.lastName,
          company: lead.company,
          status: lead.status,
          score: lead.score,
          ownerId: lead.ownerId,
          ownerTeamId: lead.ownerTeamId,
          sourceId: lead.sourceId,
          slaDueAt: lead.slaDueAt,
          slaFirstTouchAt: lead.slaFirstTouchAt,
          slaBreachedAt: lead.slaBreachedAt,
          createdAt: lead.createdAt,
          customFields: lead.customFields,
        })
        .from(lead)
        .where(plan.where)
        .orderBy(...plan.orderBy)
        .limit(plan.limit),
    );

    return paginate(
      rows as LeadListRow[],
      plan,
      (row) => this.sortValueOf(row, plan.sort.field),
      (row) => row.id,
    );
  }

  /**
   * The columns a lead list may filter and sort by.
   *
   * An allow-list, so an unknown field is a 400 rather than a silently wider
   * result. Custom field types come from the admin module at request time,
   * which is what makes `cf.<key>` work on a field added minutes ago (FR-12.4).
   */
  private async specFor(): Promise<ListQuerySpec> {
    return {
      columns: {
        status: lead.status,
        score: lead.score,
        owner_id: lead.ownerId,
        owner_team_id: lead.ownerTeamId,
        territory_id: lead.territoryId,
        source_id: lead.sourceId,
        sub_source_id: lead.subSourceId,
        business_line: lead.businessLine,
        company: lead.company,
        company_domain: lead.companyDomain,
        created_at: lead.createdAt,
        updated_at: lead.updatedAt,
        sla_due_at: lead.slaDueAt,
        sla_first_touch_at: lead.slaFirstTouchAt,
        sla_breached_at: lead.slaBreachedAt,
        nurture_until: lead.nurtureUntil,
        converted_at: lead.convertedAt,
      },
      customFields: lead.customFields,
      customFieldTypes: await this.customFields.filterTypesFor('lead'),
      tiebreaker: lead.id,
      defaultSort: { field: 'created_at', direction: 'desc' },
      maxLimit: 200,
    };
  }

  private sortValueOf(row: LeadListRow, field: string): unknown {
    switch (field) {
      case 'score':
        return row.score;
      case 'sla_due_at':
        return row.slaDueAt;
      case 'company':
        return row.company;
      case 'status':
        return row.status;
      default:
        return row.createdAt;
    }
  }

  /**
   * `$me` and `$myTeam` in a stored filter.
   *
   * A built-in view has to be one row shared by everyone — storing a copy per
   * user would mean back-filling every new user and every changed team. The
   * placeholders are substituted at read time instead.
   *
   * A user with no team gets an unsatisfiable filter for Team Leads rather
   * than everyone's leads: showing too little is the safe direction.
   */
  private resolvePlaceholders(
    filter: string | null | undefined,
    principal: SecurityPrincipal,
  ): string | undefined {
    if (!filter) return undefined;
    return filter
      .replaceAll(PLACEHOLDER_ME, principal.userId)
      .replaceAll(
        PLACEHOLDER_MY_TEAM,
        principal.teamId ?? '00000000-0000-0000-0000-000000000000',
      );
  }

  /** The views this user can see: the built-ins plus their own. */
  async listViews(principal: SecurityPrincipal): Promise<SavedViewRow[]> {
    const result = await this.db.read('lead.views', async ({ client }) =>
      client.query<{
        id: string;
        key: string;
        name: string;
        filter: string | null;
        sort: string | null;
        is_system: boolean;
        position: number;
      }>(
        `SELECT id, key, name, filter, sort, is_system, position
           FROM saved_view
          WHERE object_type = 'lead'
            AND (user_id IS NULL OR user_id = $1)
          ORDER BY is_system DESC, position ASC, name ASC`,
        [principal.userId],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      filter: row.filter,
      sort: row.sort,
      isSystem: row.is_system,
      position: row.position,
    }));
  }

  private async viewByKey(
    principal: SecurityPrincipal,
    key: string,
  ): Promise<SavedViewRow> {
    const views = await this.listViews(principal);
    // A user's own view wins over a built-in of the same key, so someone can
    // redefine "Hot" for themselves without affecting anyone else.
    const own = views.find((view) => view.key === key && !view.isSystem);
    const found = own ?? views.find((view) => view.key === key);
    if (!found) throw new NotFoundError('View', key);
    return found;
  }

  /** Saves a view for this user (FR-02.11). */
  async saveView(
    principal: SecurityPrincipal,
    input: { key: string; name: string; filter?: string | null; sort?: string | null },
  ): Promise<Uuid> {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(input.key)) {
      throw new ValidationError([
        {
          field: 'key',
          code: 'invalid_key',
          detail:
            'A view key uses lowercase letters, digits and underscores and starts with a letter.',
        },
      ]);
    }

    // Parsed before it is stored, so a filter that cannot run is refused at
    // save time rather than every time the view is opened.
    if (input.filter) {
      const spec = await this.specFor();
      buildListQuery({ filter: input.filter, sort: input.sort ?? undefined }, spec, undefined);
    }

    return this.db.transaction('lead.saveView', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO saved_view
           (id, tenant_id, object_type, user_id, key, name, filter, sort, is_system, position)
         VALUES ($1, $2, 'lead', $3, $4, $5, $6, $7, false, 100)
         ON CONFLICT (tenant_id, object_type, user_id, key)
         DO UPDATE SET name = EXCLUDED.name, filter = EXCLUDED.filter,
                       sort = EXCLUDED.sort, updated_at = now()`,
        [
          id,
          tx.context.tenantId,
          principal.userId,
          input.key,
          input.name,
          input.filter ?? null,
          input.sort ?? null,
        ],
      );
      return id;
    });
  }

  async deleteView(principal: SecurityPrincipal, key: string): Promise<void> {
    await this.db.transaction('lead.deleteView', async (tx) => {
      // Scoped to this user's own views: the built-ins have `user_id IS NULL`
      // and this can never match them.
      const result = await tx.client.query(
        `DELETE FROM saved_view
          WHERE object_type = 'lead' AND user_id = $1 AND key = $2
          RETURNING id`,
        [principal.userId, key],
      );
      if (result.rowCount === 0) throw new NotFoundError('View', key);
    });
  }

  /**
   * Emails, phones and tags of one lead, primary first. No policy check of its
   * own: callers load the lead through `byId` first, which is the check.
   */
  async contactPointsOf(leadId: string): Promise<{
    emails: string[];
    phones: string[];
    tags: Array<{ id: string; name: string; colour: string | null }>;
  }> {
    return this.db.read('lead.contactPoints', async ({ client }) => {
      const emails = await client.query<{ email: string }>(
        `SELECT email FROM lead_email WHERE lead_id = $1 ORDER BY is_primary DESC, created_at`,
        [leadId],
      );
      const phones = await client.query<{ e164: string }>(
        `SELECT e164 FROM lead_phone WHERE lead_id = $1 ORDER BY is_primary DESC, created_at`,
        [leadId],
      );
      const tags = await client.query<{ id: string; name: string; colour: string | null }>(
        `SELECT t.id, t.name, t.colour FROM lead_tag lt JOIN tag t ON t.id = lt.tag_id
          WHERE lt.lead_id = $1 ORDER BY t.name`,
        [leadId],
      );
      return {
        emails: emails.rows.map((row) => row.email),
        phones: phones.rows.map((row) => row.e164),
        tags: tags.rows,
      };
    });
  }

  /** A single lead, with the IDOR policy check applied (TAD 2.5). */
  async byId(
    principal: SecurityPrincipal,
    leadId: string,
  ): Promise<Record<string, unknown>> {
    const result = await this.db.read('lead.byId', async ({ db }) =>
      db.select().from(lead).where(eq(lead.id, leadId)).limit(1),
    );

    const row = result[0];
    if (!row || row.deletedAt) throw new NotFoundError('Lead', leadId);

    // The check a list query gets from its predicate. A fetch by id has no
    // predicate to forget, which is exactly why this is here.
    this.access.assertRecordVisible(principal, 'lead.read', {
      ownerId: row.ownerId,
      ownerTeamId: row.ownerTeamId,
      createdBy: row.createdBy,
    });

    return row as unknown as Record<string, unknown>;
  }
}
