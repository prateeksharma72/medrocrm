import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import type { TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import {
  buildListQuery,
  paginate,
  type ListQueryInput,
  type ListQuerySpec,
} from '../../../../shared-kernel/query/list-query.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import { CustomFieldService } from '../../../admin/index.js';
import { account } from '../domain/account.schema.js';

/**
 * Accounts (FR-03.1, FR-03.4).
 *
 * Two things here are load-bearing beyond CRUD:
 *
 * **Domain uniqueness is a suggestion, not a wall.** FR-03.1 asks for "domain
 * uniqueness enforced with merge suggestion". A hard 409 on every collision
 * would block the common legitimate case — a subsidiary, a rebrand, a second
 * legal entity — so a collision comes back as a candidate to merge with, and
 * the caller may proceed without the domain. What is never allowed is moving a
 * domain off the account that already holds it, because that silently
 * re-points every future conversion (FR-02.13).
 *
 * **A territory change is a dated event, not just a column write.** FR-03.4
 * says a change re-evaluates assignment and SLA policy for FUTURE leads. Leads
 * already assigned keep their owner — re-homing live work because an admin
 * fixed a country code would be worse than the inconsistency it cures — so the
 * change is stamped and `AccountUpdated` carries it.
 *
 * The create/`*InTransaction` methods below take the CALLER's transaction:
 * FR-02.13 conversion is atomic across three modules, and an event-driven
 * create could not give that guarantee.
 */
export interface CreateAccountInput {
  readonly name: string;
  readonly legalName?: string | null | undefined;
  readonly website?: string | null | undefined;
  readonly domain?: string | null | undefined;
  readonly domains?: readonly string[] | undefined;
  readonly industry?: string | null | undefined;
  readonly employeeCount?: number | null | undefined;
  readonly hqCountry?: string | null | undefined;
  readonly operatingCountries?: readonly string[] | undefined;
  readonly taxId?: string | null | undefined;
  readonly type?: string | undefined;
  readonly parentAccountId?: string | null | undefined;
  readonly territoryId?: string | null | undefined;
  readonly ownerId?: string | null | undefined;
  readonly ownerTeamId?: string | null | undefined;
  readonly healthScore?: number | null | undefined;
  readonly customFields?: Record<string, unknown> | undefined;
  readonly ignoreDomainConflict?: boolean | undefined;
}

export interface CreateContactInput {
  readonly accountId: string;
  readonly firstName: string;
  readonly lastName?: string | null | undefined;
  readonly emails?: readonly string[] | undefined;
  readonly phones?: readonly string[] | undefined;
  readonly linkedinUrl?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly ownerId?: string | null | undefined;
  readonly ownerTeamId?: string | null | undefined;
  readonly customFields?: Record<string, unknown> | undefined;
}

/** A domain already held by another account (FR-03.1). */
export interface DomainConflict {
  readonly domain: string;
  readonly accountId: string;
  readonly accountName: string;
}

export interface AccountRow {
  [key: string]: unknown;
  id: string;
  name: string;
  legalName: string | null;
  type: string;
  industry: string | null;
  employeeCount: number | null;
  hqCountry: string | null;
  territoryId: string | null;
  ownerId: string | null;
  ownerTeamId: string | null;
  parentAccountId: string | null;
  healthScore: number | null;
  createdAt: Date;
  customFields: Record<string, unknown>;
}

@Injectable()
export class AccountService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly customFields: CustomFieldService,
  ) {}

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  /**
   * Finds an account by domain (FR-02.13: "option to attach to an existing
   * account").
   *
   * Domain and not name, because names are typed differently every time
   * ("Acme", "Acme Ltd", "ACME Limited") while the domain is the one thing
   * that is reliably the same.
   */
  async findByDomain(domain: string): Promise<{ id: string; name: string } | null> {
    const result = await this.db.read('account.findByDomain', async ({ client }) =>
      client.query<{ id: string; name: string }>(
        `SELECT a.id, a.name
           FROM account_domain d
           JOIN account a ON a.id = d.account_id
          WHERE d.domain = $1 AND a.deleted_at IS NULL
          LIMIT 1`,
        [domain],
      ),
    );
    return result.rows[0] ?? null;
  }

  /** Cross-module read: the account behind an id. */
  async byId(accountId: string): Promise<{
    id: string;
    name: string;
    ownerId: string | null;
    ownerTeamId: string | null;
    territoryId: string | null;
    type: string;
    hqCountry: string | null;
  } | null> {
    const result = await this.db.read('account.byId', async ({ client }) =>
      client.query<{
        id: string;
        name: string;
        owner_id: string | null;
        owner_team_id: string | null;
        territory_id: string | null;
        type: string;
        hq_country: string | null;
      }>(
        `SELECT id, name, owner_id, owner_team_id, territory_id, type, hq_country
           FROM account WHERE id = $1 AND deleted_at IS NULL`,
        [accountId],
      ),
    );
    const row = result.rows[0];
    return row
      ? {
          id: row.id,
          name: row.name,
          ownerId: row.owner_id,
          ownerTeamId: row.owner_team_id,
          territoryId: row.territory_id,
          type: row.type,
          hqCountry: row.hq_country,
        }
      : null;
  }

  /**
   * One account, with the record ACL applied (TAD 2.5 check 2).
   *
   * A share widens visibility without widening the role, so the check is
   * "visible by scope OR shared with me" — and the share lookup only runs when
   * scope alone was not enough.
   */
  async get(principal: SecurityPrincipal, accountId: string): Promise<AccountRow> {
    const row = await this.loadRow(accountId);
    if (!row) throw new NotFoundError('Account', accountId);

    if (!(await this.isVisible(principal, row))) {
      this.access.assertRecordVisible(principal, 'account.read', {
        ownerId: row.ownerId,
        ownerTeamId: row.ownerTeamId,
      });
    }

    return row;
  }

  /** FR-03.1 list, through the shared query builder. */
  async list(
    principal: SecurityPrincipal,
    input: ListQueryInput,
  ): Promise<{ items: AccountRow[]; nextCursor: string | null }> {
    const acl = this.access.recordAclPredicate(principal, 'account.read', {
      ownerId: account.ownerId,
      ownerTeamId: account.ownerTeamId,
    });

    const visible = and(
      isNull(account.deletedAt),
      ...(acl ? [this.withShares(principal, acl)] : []),
    ) as SQL;

    const plan = buildListQuery(input, await this.specFor(), visible);

    const rows = await this.db.read('account.list', async ({ db }) =>
      db
        .select(this.listColumns())
        .from(account)
        .where(plan.where)
        .orderBy(...plan.orderBy)
        .limit(plan.limit),
    );

    return paginate(
      rows as AccountRow[],
      plan,
      (row) => (plan.sort.field === 'name' ? row.name : row.createdAt),
      (row) => row.id,
    );
  }

  /**
   * The child accounts of a parent, with the open pipeline value rolled up
   * (FR-03.1: "parent/child hierarchy with roll-up of deals").
   *
   * The roll-up comes from a provider supplied at composition time rather than
   * from a join: `opportunity` belongs to `pipeline`, and reading its table
   * here is the cross-module read ADR-03 forbids.
   */
  async children(
    principal: SecurityPrincipal,
    accountId: string,
    openValues?: Readonly<Record<string, number>>,
  ): Promise<{
    children: Array<{ id: string; name: string; type: string; openValue: number }>;
    rolledUpOpenValue: number;
  }> {
    await this.get(principal, accountId);

    const result = await this.db.read('account.children', async ({ client }) =>
      client.query<{ id: string; name: string; type: string }>(
        `SELECT id, name, type FROM account
          WHERE parent_account_id = $1 AND deleted_at IS NULL
          ORDER BY name`,
        [accountId],
      ),
    );

    const children = result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      openValue: openValues?.[row.id] ?? 0,
    }));

    // The parent's own open value counts too: a roll-up that excluded it would
    // read as "this group is worth less than this account", which is nonsense.
    const rolledUpOpenValue =
      (openValues?.[accountId] ?? 0) +
      children.reduce((total, child) => total + child.openValue, 0);

    return { children, rolledUpOpenValue };
  }

  /** Child account ids, for the hierarchy roll-up. No ACL — see the caller. */
  async childIdsOf(accountId: string): Promise<string[]> {
    const result = await this.db.read('account.childIds', async ({ client }) =>
      client.query<{ id: string }>(
        `SELECT id FROM account
          WHERE parent_account_id = $1 AND deleted_at IS NULL`,
        [accountId],
      ),
    );
    return result.rows.map((row) => row.id);
  }

  /** The domains attached to an account. */
  async domainsOf(accountId: string): Promise<string[]> {
    const result = await this.db.read('account.domains', async ({ client }) =>
      client.query<{ domain: string }>(
        `SELECT domain FROM account_domain WHERE account_id = $1 ORDER BY domain`,
        [accountId],
      ),
    );
    return result.rows.map((row) => row.domain);
  }

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  /**
   * Creates an account (FR-03.1).
   *
   * Returns `{ conflicts }` without writing when a domain belongs to another
   * account and the caller has not said to proceed — the merge suggestion,
   * rather than a 409 the form cannot act on.
   */
  async create(
    principal: SecurityPrincipal,
    input: CreateAccountInput,
  ): Promise<
    | { accountId: Uuid; conflicts?: undefined }
    | { accountId?: undefined; conflicts: DomainConflict[] }
  > {
    this.access.requirePermission(principal, 'account.write');

    const domains = this.normaliseDomains(input);
    const conflicts = await this.domainConflicts(domains);

    if (conflicts.length > 0 && !input.ignoreDomainConflict) {
      return { conflicts };
    }

    await this.customFields.validate('account', input.customFields ?? {});
    if (input.parentAccountId) await this.assertParentExists(input.parentAccountId);

    return this.db.transaction('account.create', async (tx) => {
      const accountId = await this.insert(tx, input, {
        // A conflicting domain is dropped rather than stolen. The account is
        // still created; it simply does not claim a domain another account
        // already answers for.
        domains: domains.filter(
          (domain) => !conflicts.some((conflict) => conflict.domain === domain),
        ),
        ownerId: input.ownerId ?? principal.userId,
        ownerTeamId: input.ownerTeamId ?? principal.teamId ?? null,
      });
      return { accountId };
    });
  }

  /**
   * Creates an account inside the caller's transaction.
   *
   * Returns the existing account when the domain is already taken rather than
   * failing on the unique index — conversion racing itself (a redelivered
   * event, a double-clicked button) should attach, not error.
   */
  async createInTransaction(
    tx: TenantTransaction,
    input: CreateAccountInput,
  ): Promise<{ accountId: Uuid; created: boolean }> {
    if (input.domain) {
      const existing = await tx.client.query<{ account_id: string }>(
        `SELECT account_id FROM account_domain WHERE domain = $1`,
        [input.domain],
      );
      const found = existing.rows[0];
      if (found) return { accountId: found.account_id as Uuid, created: false };
    }

    const accountId = await this.insert(tx, input, {
      domains: input.domain ? [input.domain] : [],
      ownerId: input.ownerId ?? null,
      ownerTeamId: input.ownerTeamId ?? null,
    });

    return { accountId, created: true };
  }

  /**
   * Updates an account (FR-03.1, FR-03.4).
   *
   * A territory change is stamped so FR-03.4's "future leads follow the new
   * territory" is answerable from the row, and published so assignment and SLA
   * can react without polling.
   */
  async update(
    principal: SecurityPrincipal,
    accountId: string,
    patch: Partial<CreateAccountInput>,
  ): Promise<{ territoryChanged: boolean; conflicts?: DomainConflict[] }> {
    this.access.requirePermission(principal, 'account.write');

    const before = await this.loadRow(accountId);
    if (!before) throw new NotFoundError('Account', accountId);
    this.access.assertRecordVisible(principal, 'account.write', {
      ownerId: before.ownerId,
      ownerTeamId: before.ownerTeamId,
    });

    if (patch.customFields) {
      await this.customFields.validate('account', patch.customFields);
    }
    if (patch.parentAccountId) {
      await this.assertParentExists(patch.parentAccountId);
      await this.assertNoCycle(accountId, patch.parentAccountId);
    }

    const domains = patch.domains ? this.normaliseDomains(patch) : [];
    const conflicts = domains.length
      ? (await this.domainConflicts(domains)).filter(
          (conflict) => conflict.accountId !== accountId,
        )
      : [];
    if (conflicts.length > 0 && !patch.ignoreDomainConflict) {
      return { territoryChanged: false, conflicts };
    }

    const territoryChanged =
      patch.territoryId !== undefined && patch.territoryId !== before.territoryId;

    await this.db.transaction('account.update', async (tx) => {
      const assignments: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown): void => {
        values.push(value);
        assignments.push(`${column} = $${values.length}`);
      };

      if (patch.name !== undefined) set('name', patch.name);
      if (patch.legalName !== undefined) set('legal_name', patch.legalName);
      if (patch.website !== undefined) set('website', patch.website);
      if (patch.industry !== undefined) set('industry', patch.industry);
      if (patch.employeeCount !== undefined)
        set('employee_count', patch.employeeCount);
      if (patch.hqCountry !== undefined) set('hq_country', patch.hqCountry);
      if (patch.operatingCountries !== undefined)
        set('operating_countries', patch.operatingCountries);
      if (patch.taxId !== undefined) set('tax_id', patch.taxId);
      if (patch.type !== undefined) set('type', patch.type);
      if (patch.parentAccountId !== undefined)
        set('parent_account_id', patch.parentAccountId);
      if (patch.ownerId !== undefined) set('owner_id', patch.ownerId);
      if (patch.ownerTeamId !== undefined) set('owner_team_id', patch.ownerTeamId);
      if (patch.healthScore !== undefined) set('health_score', patch.healthScore);
      if (patch.customFields !== undefined)
        set('custom_fields', JSON.stringify(patch.customFields));
      if (patch.territoryId !== undefined) set('territory_id', patch.territoryId);
      if (territoryChanged) assignments.push('territory_changed_at = now()');

      if (assignments.length > 0) {
        values.push(principal.userId);
        assignments.push(`updated_by = $${values.length}`);
        values.push(accountId);
        await tx.client.query(
          `UPDATE account SET ${assignments.join(', ')}, updated_at = now()
            WHERE id = $${values.length}`,
          values,
        );
      }

      for (const domain of domains) {
        await tx.client.query(
          `INSERT INTO account_domain (account_id, tenant_id, domain)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [accountId, tx.context.tenantId, domain],
        );
      }

      const after = await this.loadRowIn(tx, accountId);
      await this.audit.writeDiff(tx, {
        objectType: 'account',
        objectId: accountId,
        before: before as unknown as Record<string, unknown>,
        after: after as unknown as Record<string, unknown>,
      });

      if (territoryChanged) {
        // Future leads and future SLA calculations read the account's
        // territory at the time they are created, so the event is a
        // notification, not a backfill instruction (FR-03.4).
        await publish(tx, {
          type: DomainEventType.AccountCreated,
          aggregateType: 'account',
          aggregateId: accountId as Uuid,
          payload: {
            accountId,
            change: 'territory',
            territoryId: patch.territoryId ?? null,
            previousTerritoryId: before.territoryId,
          },
        });
      }
    });

    return { territoryChanged };
  }

  /** FR-03.4 team access. A share widens visibility, never authority. */
  async share(
    principal: SecurityPrincipal,
    accountId: string,
    grant: { userId?: string | null; teamId?: string | null; access: 'read' | 'edit' },
  ): Promise<{ id: Uuid }> {
    this.access.requirePermission(principal, 'account.write');
    const row = await this.loadRow(accountId);
    if (!row) throw new NotFoundError('Account', accountId);
    this.access.assertRecordVisible(principal, 'account.write', {
      ownerId: row.ownerId,
      ownerTeamId: row.ownerTeamId,
    });

    return this.db.transaction('account.share', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO account_share
           (id, tenant_id, account_id, user_id, team_id, access, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT DO NOTHING`,
        [
          id,
          tx.context.tenantId,
          accountId,
          grant.userId ?? null,
          grant.teamId ?? null,
          grant.access,
          principal.userId,
        ],
      );

      await this.audit.write(tx, {
        // `permission`, not a new verb: FR-14.1's action vocabulary is closed,
        // and a share is a grant of access to a record — the same kind of event
        // as a role change, at a different granularity.
        action: 'permission',
        objectType: 'account',
        objectId: accountId,
        after: { ...grant },
      });

      return { id };
    });
  }

  /** Soft delete (FR-03.1). Manager-only, enforced at the controller. */
  async softDelete(principal: SecurityPrincipal, accountId: string): Promise<void> {
    this.access.requirePermission(principal, 'account.write');
    const row = await this.loadRow(accountId);
    if (!row) throw new NotFoundError('Account', accountId);

    await this.db.transaction('account.delete', async (tx) => {
      const children = await tx.client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM account
          WHERE parent_account_id = $1 AND deleted_at IS NULL`,
        [accountId],
      );
      if (Number(children.rows[0]?.count ?? '0') > 0) {
        // Deleting a parent would orphan its children's roll-up and leave the
        // hierarchy pointing at a deleted row. Re-parent first.
        throw new ConflictError(
          'This account has child accounts. Re-parent them before deleting it.',
        );
      }

      await tx.client.query(
        `UPDATE account SET deleted_at = now(), updated_at = now(), updated_by = $2
          WHERE id = $1 AND deleted_at IS NULL`,
        [accountId, principal.userId],
      );

      await this.audit.write(tx, {
        action: 'delete',
        objectType: 'account',
        objectId: accountId,
        before: { name: row.name },
      });
    });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async insert(
    tx: TenantTransaction,
    input: CreateAccountInput,
    resolved: {
      domains: readonly string[];
      ownerId: string | null;
      ownerTeamId: string | null;
    },
  ): Promise<Uuid> {
    const accountId = newId();

    await tx.client.query(
      `INSERT INTO account
         (id, tenant_id, owner_id, owner_team_id, territory_id, name, legal_name,
          website, industry, employee_count, hq_country, operating_countries,
          tax_id, type, parent_account_id, health_score, custom_fields,
          created_at, created_by, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
               $14, $15, $16, $17, now(), $18, now(), $18)`,
      [
        accountId,
        tx.context.tenantId,
        resolved.ownerId,
        resolved.ownerTeamId,
        input.territoryId ?? null,
        input.name,
        input.legalName ?? null,
        input.website ?? null,
        input.industry ?? null,
        input.employeeCount ?? null,
        input.hqCountry ?? null,
        input.operatingCountries ?? [],
        input.taxId ?? null,
        input.type ?? 'prospect',
        input.parentAccountId ?? null,
        input.healthScore ?? null,
        JSON.stringify(input.customFields ?? {}),
        tx.context.userId,
      ],
    );

    for (const domain of resolved.domains) {
      await tx.client.query(
        `INSERT INTO account_domain (account_id, tenant_id, domain)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [accountId, tx.context.tenantId, domain],
      );
    }

    await this.audit.write(tx, {
      action: 'create',
      objectType: 'account',
      objectId: accountId,
      after: { name: input.name, domains: resolved.domains },
    });

    await publish(tx, {
      type: DomainEventType.AccountCreated,
      aggregateType: 'account',
      aggregateId: accountId,
      payload: {
        accountId,
        name: input.name,
        domain: resolved.domains[0] ?? null,
        territoryId: input.territoryId ?? null,
      },
    });

    return accountId;
  }

  private normaliseDomains(input: {
    domain?: string | null | undefined;
    domains?: readonly string[] | undefined;
  }): string[] {
    const all = [...(input.domains ?? []), ...(input.domain ? [input.domain] : [])];
    const cleaned = all
      .map((domain) => domain.trim().toLowerCase().replace(/^www\./, ''))
      .filter((domain) => domain.length > 0);
    return [...new Set(cleaned)];
  }

  private async domainConflicts(
    domains: readonly string[],
  ): Promise<DomainConflict[]> {
    if (domains.length === 0) return [];

    const result = await this.db.read('account.domainConflicts', async ({ client }) =>
      client.query<{ domain: string; account_id: string; name: string }>(
        `SELECT d.domain, d.account_id, a.name
           FROM account_domain d
           JOIN account a ON a.id = d.account_id AND a.deleted_at IS NULL
          WHERE d.domain = ANY($1::text[])`,
        [domains],
      ),
    );

    return result.rows.map((row) => ({
      domain: row.domain,
      accountId: row.account_id,
      accountName: row.name,
    }));
  }

  private async assertParentExists(parentId: string): Promise<void> {
    const parent = await this.byId(parentId);
    if (!parent) {
      throw new ValidationError([
        {
          field: 'parentAccountId',
          code: 'unknown_account',
          detail: 'That parent account does not exist.',
        },
      ]);
    }
  }

  /**
   * Refuses a parent chain that loops back.
   *
   * The CHECK constraint only catches self-parenting; A→B→A needs a walk. The
   * depth cap is a second guard for data that is already cyclic.
   */
  private async assertNoCycle(accountId: string, parentId: string): Promise<void> {
    let current: string | null = parentId;
    for (let depth = 0; current && depth < 20; depth += 1) {
      if (current === accountId) {
        throw new ValidationError([
          {
            field: 'parentAccountId',
            code: 'cyclic_hierarchy',
            detail: 'That would make the account its own ancestor.',
          },
        ]);
      }
      const result: { rows: Array<{ parent_account_id: string | null }> } =
        await this.db.read('account.parentOf', async ({ client }) =>
          client.query<{ parent_account_id: string | null }>(
            `SELECT parent_account_id FROM account WHERE id = $1`,
            [current],
          ),
        );
      current = result.rows[0]?.parent_account_id ?? null;
    }
  }

  /** `visible by scope OR shared with me` (FR-03.4). */
  private withShares(principal: SecurityPrincipal, acl: SQL): SQL {
    const shareTargets = principal.teamId
      ? sql`(s.user_id = ${principal.userId} OR s.team_id = ${principal.teamId})`
      : sql`s.user_id = ${principal.userId}`;

    return sql`(${acl} OR EXISTS (
      SELECT 1 FROM account_share s
       WHERE s.account_id = ${account.id} AND ${shareTargets}
    ))`;
  }

  private async isVisible(
    principal: SecurityPrincipal,
    row: AccountRow,
  ): Promise<boolean> {
    try {
      this.access.assertRecordVisible(principal, 'account.read', {
        ownerId: row.ownerId,
        ownerTeamId: row.ownerTeamId,
      });
      return true;
    } catch {
      const shared = await this.db.read('account.shareCheck', async ({ client }) =>
        client.query(
          `SELECT 1 FROM account_share
            WHERE account_id = $1 AND (user_id = $2 OR team_id = $3)
            LIMIT 1`,
          [row.id, principal.userId, principal.teamId ?? null],
        ),
      );
      return (shared.rowCount ?? 0) > 0;
    }
  }

  private listColumns() {
    return {
      id: account.id,
      name: account.name,
      legalName: account.legalName,
      type: account.type,
      industry: account.industry,
      employeeCount: account.employeeCount,
      hqCountry: account.hqCountry,
      territoryId: account.territoryId,
      ownerId: account.ownerId,
      ownerTeamId: account.ownerTeamId,
      parentAccountId: account.parentAccountId,
      healthScore: account.healthScore,
      createdAt: account.createdAt,
      customFields: account.customFields,
    };
  }

  private async loadRow(accountId: string): Promise<AccountRow | null> {
    const rows = await this.db.read('account.row', async ({ db }) =>
      db
        .select(this.listColumns())
        .from(account)
        .where(and(eq(account.id, accountId), isNull(account.deletedAt)))
        .limit(1),
    );
    return (rows[0] as AccountRow | undefined) ?? null;
  }

  private async loadRowIn(
    tx: TenantTransaction,
    accountId: string,
  ): Promise<AccountRow | null> {
    const rows = await tx.db
      .select(this.listColumns())
      .from(account)
      .where(eq(account.id, accountId))
      .limit(1);
    return (rows[0] as AccountRow | undefined) ?? null;
  }

  private async specFor(): Promise<ListQuerySpec> {
    return {
      columns: {
        name: account.name,
        type: account.type,
        industry: account.industry,
        employee_count: account.employeeCount,
        hq_country: account.hqCountry,
        territory_id: account.territoryId,
        owner_id: account.ownerId,
        owner_team_id: account.ownerTeamId,
        parent_account_id: account.parentAccountId,
        health_score: account.healthScore,
        created_at: account.createdAt,
        updated_at: account.updatedAt,
        last_activity_at: account.lastActivityAt,
      },
      customFields: account.customFields,
      customFieldTypes: await this.customFields.filterTypesFor('account'),
      tiebreaker: account.id,
      defaultSort: { field: 'created_at', direction: 'desc' },
      maxLimit: 200,
    };
  }
}
