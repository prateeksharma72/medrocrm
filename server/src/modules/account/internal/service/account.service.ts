import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import type { TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';

/**
 * Account and contact creation (FR-03.1, FR-03.2) — the subset conversion
 * needs today.
 *
 * This exists now because FR-02.13 converts a lead into a contact, an account
 * and an opportunity, and `lead` may not write `account`'s tables: that is the
 * cross-module write ADR-03 forbids. So the account module owns the write and
 * exposes it.
 *
 * A synchronous call rather than an event, and the distinction matters.
 * Conversion is one atomic operation from the user's point of view — the
 * acceptance criterion is "conversion creates the three records, links them" —
 * so all three must commit together or none of them. An event would make the
 * account appear a moment later, and a failure would leave a lead marked
 * Converted with nothing to show for it. The caller's transaction is passed in
 * for exactly that reason.
 *
 * Events are still published, because other modules care that an account now
 * exists; they are just not how the account gets created.
 */
export interface CreateAccountInput {
  readonly name: string;
  readonly domain?: string | null;
  readonly industry?: string | null;
  readonly employeeCount?: number | null;
  readonly territoryId?: string | null;
  readonly ownerId?: string | null;
  readonly ownerTeamId?: string | null;
  readonly customFields?: Record<string, unknown>;
}

export interface CreateContactInput {
  readonly accountId: string;
  readonly firstName: string;
  readonly lastName?: string | null;
  readonly emails?: readonly string[];
  readonly phones?: readonly string[];
  readonly linkedinUrl?: string | null;
  readonly title?: string | null;
  readonly ownerId?: string | null;
  readonly ownerTeamId?: string | null;
  readonly customFields?: Record<string, unknown>;
}

@Injectable()
export class AccountService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
  ) {}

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

    const accountId = newId();

    await tx.client.query(
      `INSERT INTO account
         (id, tenant_id, owner_id, owner_team_id, territory_id, name, industry,
          employee_count, type, custom_fields, created_at, created_by,
          updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'prospect', $9, now(), $10, now(), $10)`,
      [
        accountId,
        tx.context.tenantId,
        input.ownerId ?? null,
        input.ownerTeamId ?? null,
        input.territoryId ?? null,
        input.name,
        input.industry ?? null,
        input.employeeCount ?? null,
        JSON.stringify(input.customFields ?? {}),
        tx.context.userId,
      ],
    );

    if (input.domain) {
      await tx.client.query(
        `INSERT INTO account_domain (account_id, tenant_id, domain)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [accountId, tx.context.tenantId, input.domain],
      );
    }

    await this.audit.write(tx, {
      action: 'create',
      objectType: 'account',
      objectId: accountId,
      after: { name: input.name, domain: input.domain ?? null },
    });

    await publish(tx, {
      type: DomainEventType.AccountCreated,
      aggregateType: 'account',
      aggregateId: accountId,
      payload: { accountId, name: input.name, domain: input.domain ?? null },
    });

    return { accountId, created: true };
  }

  /** Creates a contact inside the caller's transaction (FR-03.2). */
  async createContactInTransaction(
    tx: TenantTransaction,
    input: CreateContactInput,
  ): Promise<{ contactId: Uuid }> {
    const contactId = newId();

    await tx.client.query(
      `INSERT INTO contact
         (id, tenant_id, account_id, owner_id, owner_team_id, first_name,
          last_name, title, linkedin_url, custom_fields, created_at, created_by,
          updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11, now(), $11)`,
      [
        contactId,
        tx.context.tenantId,
        input.accountId,
        input.ownerId ?? null,
        input.ownerTeamId ?? null,
        input.firstName,
        input.lastName ?? null,
        input.title ?? null,
        input.linkedinUrl ?? null,
        JSON.stringify(input.customFields ?? {}),
        tx.context.userId,
      ],
    );

    for (const [index, email] of (input.emails ?? []).entries()) {
      // The unique index on (tenant, email) means a contact may already own
      // this address. Skipping is right: the address is already reachable, and
      // failing the whole conversion over it would be worse.
      await tx.client.query(
        `INSERT INTO contact_email (contact_id, tenant_id, email, is_primary)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [contactId, tx.context.tenantId, email, index === 0],
      );
    }

    for (const [index, phone] of (input.phones ?? []).entries()) {
      await tx.client.query(
        `INSERT INTO contact_phone (contact_id, tenant_id, e164, is_primary)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [contactId, tx.context.tenantId, phone, index === 0],
      );
    }

    await this.audit.write(tx, {
      action: 'create',
      objectType: 'contact',
      objectId: contactId,
      after: { accountId: input.accountId, firstName: input.firstName },
    });

    await publish(tx, {
      type: DomainEventType.ContactCreated,
      aggregateType: 'contact',
      aggregateId: contactId,
      payload: { contactId, accountId: input.accountId },
    });

    return { contactId };
  }

  /** Cross-module read: the account behind an id. */
  async byId(
    accountId: string,
  ): Promise<{ id: string; name: string; ownerId: string | null } | null> {
    const result = await this.db.read('account.byId', async ({ client }) =>
      client.query<{ id: string; name: string; owner_id: string | null }>(
        `SELECT id, name, owner_id FROM account
          WHERE id = $1 AND deleted_at IS NULL`,
        [accountId],
      ),
    );
    const row = result.rows[0];
    return row ? { id: row.id, name: row.name, ownerId: row.owner_id } : null;
  }
}
