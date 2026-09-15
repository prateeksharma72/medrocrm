import { Injectable } from '@nestjs/common';
import { and, eq, isNull, type SQL } from 'drizzle-orm';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import type { TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  ForbiddenError,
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
import type { ConsentChannel } from '../../dto/account.dto.js';
import { contact, contactConsent } from '../domain/account.schema.js';
import { AccountService, type CreateContactInput } from './account.service.js';

/**
 * Contacts and consent (FR-03.2, FR-03.7, FR-14.3).
 *
 * The consent model is the part worth reading. FR-03.7 asks for a lawful basis
 * per channel and for outreach to be refused when it is missing, and the two
 * halves are stored differently on purpose:
 *
 *   `contact_consent` holds the current state per channel with its basis,
 *   source and timestamp. It is what the consent report (FR-14.3) reads.
 *
 *   `contact.consent_email` and friends are a denormalised copy maintained in
 *   the same transaction. Every list query and every send decision reads them,
 *   and a join per recipient on the send path is the wrong trade.
 *
 * The change history lives in `audit_event`, which is append-only, has no
 * UPDATE grant and already records before/after (FR-14.1). A second history
 * table here would be evidence we would then have to protect ourselves.
 *
 * `assertContactable` is the gate FR-03.7 requires. It throws with the reason
 * rather than returning false, because "why can I not email this person" is the
 * question the caller actually has, and a boolean cannot answer it.
 */
export interface ContactRow {
  [key: string]: unknown;
  id: string;
  accountId: string;
  firstName: string;
  lastName: string | null;
  title: string | null;
  buyingRole: string | null;
  ownerId: string | null;
  ownerTeamId: string | null;
  consentEmail: boolean;
  consentWhatsapp: boolean;
  consentCall: boolean;
  unsubscribedAt: Date | null;
  createdAt: Date;
  customFields: Record<string, unknown>;
}

export interface RecordConsentInput {
  readonly channel: ConsentChannel;
  readonly granted: boolean;
  readonly basis: string;
  readonly source: string;
  readonly note?: string | null | undefined;
  readonly occurredAt?: string | null | undefined;
}

/** The column on `contact` that mirrors each channel, or none. */
const CHANNEL_COLUMN: Readonly<Record<ConsentChannel, string | null>> = {
  email: 'consent_email',
  whatsapp: 'consent_whatsapp',
  call: 'consent_call',
  // FR-03.7 names three channels; SMS is recorded but has no fast-path column
  // until something sends one.
  sms: null,
};

@Injectable()
export class ContactService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly customFields: CustomFieldService,
    private readonly accounts: AccountService,
  ) {}

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  /**
   * Creates a contact (FR-03.2).
   *
   * An account is mandatory, but `account` may be supplied inline so a contact
   * never has to be abandoned half-typed because the company does not exist
   * yet. Both land in one transaction.
   */
  async create(
    principal: SecurityPrincipal,
    input: Omit<CreateContactInput, 'accountId'> & {
      accountId?: string | null | undefined;
      account?: {
        name: string;
        domain?: string | null | undefined;
        industry?: string | null | undefined;
        territoryId?: string | null | undefined;
      } | null | undefined;
      buyingRole?: string | null | undefined;
      timezone?: string | null | undefined;
      preferredChannel?: string | null | undefined;
    },
  ): Promise<{ contactId: Uuid; accountId: string }> {
    this.access.requirePermission(principal, 'contact.write');

    if (!input.accountId && !input.account) {
      throw new ValidationError([
        {
          field: 'accountId',
          code: 'account_required',
          detail: 'A contact needs an account. Supply accountId or account.',
        },
      ]);
    }

    await this.customFields.validate('contact', input.customFields ?? {});
    const emails = this.normaliseEmails(input.emails ?? []);
    const phones = this.normalisePhones(input.phones ?? []);
    await this.assertChannelsFree(emails, phones, null);

    return this.db.transaction('contact.create', async (tx) => {
      let accountId = input.accountId ?? null;

      if (!accountId && input.account) {
        const created = await this.accounts.createInTransaction(tx, {
          name: input.account.name,
          domain: input.account.domain ?? null,
          industry: input.account.industry ?? null,
          territoryId: input.account.territoryId ?? null,
          ownerId: principal.userId,
          ownerTeamId: principal.teamId ?? null,
        });
        accountId = created.accountId;
      }

      const contactId = await this.insert(tx, {
        ...input,
        accountId: accountId!,
        emails,
        phones,
        ownerId: input.ownerId ?? principal.userId,
        ownerTeamId: input.ownerTeamId ?? principal.teamId ?? null,
      });

      return { contactId, accountId: accountId! };
    });
  }

  /** Creates a contact inside the caller's transaction (FR-02.13 conversion). */
  async createContactInTransaction(
    tx: TenantTransaction,
    input: CreateContactInput,
  ): Promise<{ contactId: Uuid }> {
    const contactId = await this.insert(tx, {
      ...input,
      emails: this.normaliseEmails(input.emails ?? []),
      phones: this.normalisePhones(input.phones ?? []),
      ownerId: input.ownerId ?? null,
      ownerTeamId: input.ownerTeamId ?? null,
    });
    return { contactId };
  }

  async update(
    principal: SecurityPrincipal,
    contactId: string,
    patch: Record<string, unknown> & {
      emails?: readonly string[] | undefined;
      phones?: readonly string[] | undefined;
      customFields?: Record<string, unknown> | undefined;
    },
  ): Promise<void> {
    this.access.requirePermission(principal, 'contact.write');
    const before = await this.loadRow(contactId);
    if (!before) throw new NotFoundError('Contact', contactId);
    this.access.assertRecordVisible(principal, 'contact.write', {
      ownerId: before.ownerId,
      ownerTeamId: before.ownerTeamId,
    });

    if (patch.customFields) {
      await this.customFields.validate('contact', patch.customFields);
    }

    const emails = patch.emails ? this.normaliseEmails(patch.emails) : [];
    const phones = patch.phones ? this.normalisePhones(patch.phones) : [];
    await this.assertChannelsFree(emails, phones, contactId);

    await this.db.transaction('contact.update', async (tx) => {
      const columns: Record<string, string> = {
        firstName: 'first_name',
        lastName: 'last_name',
        title: 'title',
        buyingRole: 'buying_role',
        linkedinUrl: 'linkedin_url',
        timezone: 'timezone',
        preferredChannel: 'preferred_channel',
        ownerId: 'owner_id',
        ownerTeamId: 'owner_team_id',
      };

      const assignments: string[] = [];
      const values: unknown[] = [];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] !== undefined) {
          values.push(patch[key]);
          assignments.push(`${column} = $${values.length}`);
        }
      }
      if (patch.customFields !== undefined) {
        values.push(JSON.stringify(patch.customFields));
        assignments.push(`custom_fields = $${values.length}`);
      }

      if (assignments.length > 0) {
        values.push(principal.userId);
        assignments.push(`updated_by = $${values.length}`);
        values.push(contactId);
        await tx.client.query(
          `UPDATE contact SET ${assignments.join(', ')}, updated_at = now()
            WHERE id = $${values.length}`,
          values,
        );
      }

      for (const [index, email] of emails.entries()) {
        await tx.client.query(
          `INSERT INTO contact_email (contact_id, tenant_id, email, is_primary)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [contactId, tx.context.tenantId, email, index === 0],
        );
      }
      for (const [index, phone] of phones.entries()) {
        await tx.client.query(
          `INSERT INTO contact_phone (contact_id, tenant_id, e164, is_primary)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [contactId, tx.context.tenantId, phone, index === 0],
        );
      }

      const after = await tx.db
        .select(this.columns())
        .from(contact)
        .where(eq(contact.id, contactId))
        .limit(1);

      await this.audit.writeDiff(tx, {
        objectType: 'contact',
        objectId: contactId,
        before: before as unknown as Record<string, unknown>,
        after: (after[0] ?? {}) as Record<string, unknown>,
      });
    });
  }

  /**
   * Records consent or its withdrawal (FR-03.7, FR-14.3).
   *
   * Withdrawing the email channel also stamps `unsubscribed_at`, because
   * FR-03.7 treats an unsubscribe as a global marketing stop rather than one
   * channel going quiet — and every sequence enrolment checks that stamp.
   */
  async recordConsent(
    principal: SecurityPrincipal,
    contactId: string,
    input: RecordConsentInput,
  ): Promise<void> {
    this.access.requirePermission(principal, 'contact.write');
    const before = await this.loadRow(contactId);
    if (!before) throw new NotFoundError('Contact', contactId);
    this.access.assertRecordVisible(principal, 'contact.write', {
      ownerId: before.ownerId,
      ownerTeamId: before.ownerTeamId,
    });

    await this.db.transaction('contact.consent', async (tx) => {
      await tx.client.query(
        `INSERT INTO contact_consent
           (id, tenant_id, contact_id, channel, granted, basis, source, note,
            occurred_at, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9::timestamptz, now()), $10, $10)
         ON CONFLICT (contact_id, channel) DO UPDATE
            SET granted = excluded.granted,
                basis = excluded.basis,
                source = excluded.source,
                note = excluded.note,
                occurred_at = excluded.occurred_at,
                updated_at = now(),
                updated_by = excluded.updated_by`,
        [
          newId(),
          tx.context.tenantId,
          contactId,
          input.channel,
          input.granted,
          input.basis,
          input.source,
          input.note ?? null,
          input.occurredAt ?? null,
          principal.userId,
        ],
      );

      const column = CHANNEL_COLUMN[input.channel];
      if (column) {
        await tx.client.query(
          `UPDATE contact SET ${column} = $2, updated_at = now(), updated_by = $3
            WHERE id = $1`,
          [contactId, input.granted, principal.userId],
        );
      }

      if (input.channel === 'email' && !input.granted) {
        await tx.client.query(
          `UPDATE contact SET unsubscribed_at = coalesce(unsubscribed_at, now())
            WHERE id = $1`,
          [contactId],
        );
      }
      if (input.channel === 'email' && input.granted) {
        // Re-consenting clears the stop. The audit row keeps the history of
        // both, which is what an unsubscribe dispute actually needs.
        await tx.client.query(
          `UPDATE contact SET unsubscribed_at = NULL WHERE id = $1`,
          [contactId],
        );
      }

      await this.audit.write(tx, {
        // An `update` whose `after` names the channel and the basis. FR-14.1's
        // vocabulary is closed, and the consent detail belongs in the payload
        // where a report can read it, not in a verb nothing else understands.
        action: 'update',
        objectType: 'contact',
        objectId: contactId,
        before: {
          email: before.consentEmail,
          whatsapp: before.consentWhatsapp,
          call: before.consentCall,
        },
        after: { channel: input.channel, granted: input.granted, basis: input.basis },
      });

      await publish(tx, {
        type: DomainEventType.ConsentChanged,
        aggregateType: 'contact',
        aggregateId: contactId as Uuid,
        payload: {
          contactId,
          channel: input.channel,
          granted: input.granted,
          basis: input.basis,
          source: input.source,
        },
      });
    });
  }

  /**
   * The FR-03.7 outreach gate.
   *
   * "Any attempt to enrol an unsubscribed contact in outreach is rejected with
   * a reason." Called by the sequence enroller (FR-06) and by anything else
   * that sends; it throws rather than returning false so the reason travels
   * with the refusal.
   */
  async assertContactable(
    contactId: string,
    channel: ConsentChannel,
  ): Promise<void> {
    const row = await this.loadRow(contactId);
    if (!row) throw new NotFoundError('Contact', contactId);

    if (row.unsubscribedAt && channel !== 'call') {
      throw new ForbiddenError(
        'This contact unsubscribed and cannot be enrolled in outreach.',
      );
    }

    const consent = await this.db.read('contact.consentFor', async ({ client }) =>
      client.query<{ granted: boolean; basis: string }>(
        `SELECT granted, basis FROM contact_consent
          WHERE contact_id = $1 AND channel = $2`,
        [contactId, channel],
      ),
    );

    const record = consent.rows[0];
    if (!record) {
      throw new ForbiddenError(
        `No lawful basis is recorded for ${channel} on this contact.`,
      );
    }
    if (!record.granted) {
      throw new ForbiddenError(
        `This contact has withdrawn consent for ${channel}.`,
      );
    }
  }

  /** FR-04.9 / FR-03.2: who is on a deal, and in what role. */
  async setContactRoles(
    principal: SecurityPrincipal,
    opportunityId: string,
    roles: ReadonlyArray<{ contactId: string; role: string; isPrimary?: boolean }>,
  ): Promise<void> {
    this.access.requirePermission(principal, 'contact.write');

    await this.db.transaction('contact.setRoles', async (tx) => {
      for (const entry of roles) {
        await tx.client.query(
          `INSERT INTO opportunity_contact_role
             (id, tenant_id, opportunity_id, contact_id, role, is_primary, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (opportunity_id, contact_id) DO UPDATE
              SET role = excluded.role, is_primary = excluded.is_primary`,
          [
            newId(),
            tx.context.tenantId,
            opportunityId,
            entry.contactId,
            entry.role,
            entry.isPrimary ?? false,
            principal.userId,
          ],
        );
      }
    });
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  async get(principal: SecurityPrincipal, contactId: string): Promise<ContactRow> {
    const row = await this.loadRow(contactId);
    if (!row) throw new NotFoundError('Contact', contactId);
    this.access.assertRecordVisible(principal, 'contact.read', {
      ownerId: row.ownerId,
      ownerTeamId: row.ownerTeamId,
    });
    return row;
  }

  /**
   * One contact as the record page needs it: the row, every channel, and the
   * consent trail behind it (FR-03.7). The trail matters as much as the current
   * flag — "who said yes, on what basis, and when" is the question an audit asks.
   */
  async detail(
    principal: SecurityPrincipal,
    contactId: string,
  ): Promise<
    ContactRow & {
      emails: Array<{ email: string; isPrimary: boolean }>;
      phones: Array<{ e164: string; isPrimary: boolean }>;
      consent: Array<{
        channel: string;
        granted: boolean;
        basis: string;
        source: string;
        note: string | null;
        occurredAt: Date;
      }>;
    }
  > {
    const row = await this.get(principal, contactId);

    return this.db.read('contact.detail', async ({ client }) => {
      const emails = await client.query<{ email: string; is_primary: boolean }>(
        `SELECT email::text AS email, is_primary FROM contact_email
          WHERE contact_id = $1 ORDER BY is_primary DESC, email`,
        [contactId],
      );
      const phones = await client.query<{ e164: string; is_primary: boolean }>(
        `SELECT e164, is_primary FROM contact_phone
          WHERE contact_id = $1 ORDER BY is_primary DESC, e164`,
        [contactId],
      );
      const consent = await client.query<{
        channel: string;
        granted: boolean;
        basis: string;
        source: string;
        note: string | null;
        occurred_at: Date;
      }>(
        `SELECT channel, granted, basis, source, note, occurred_at
           FROM contact_consent WHERE contact_id = $1
          ORDER BY occurred_at DESC`,
        [contactId],
      );

      return {
        ...row,
        emails: emails.rows.map((entry) => ({ email: entry.email, isPrimary: entry.is_primary })),
        phones: phones.rows.map((entry) => ({ e164: entry.e164, isPrimary: entry.is_primary })),
        consent: consent.rows.map((entry) => ({
          channel: entry.channel,
          granted: entry.granted,
          basis: entry.basis,
          source: entry.source,
          note: entry.note,
          occurredAt: entry.occurred_at,
        })),
      };
    });
  }

  async list(
    principal: SecurityPrincipal,
    input: ListQueryInput,
  ): Promise<{ items: ContactRow[]; nextCursor: string | null }> {
    const acl = this.access.recordAclPredicate(principal, 'contact.read', {
      ownerId: contact.ownerId,
      ownerTeamId: contact.ownerTeamId,
    });

    const visible = and(isNull(contact.deletedAt), ...(acl ? [acl] : [])) as SQL;
    const plan = buildListQuery(input, await this.specFor(), visible);

    const rows = await this.db.read('contact.list', async ({ db }) =>
      db
        .select(this.columns())
        .from(contact)
        .where(plan.where)
        .orderBy(...plan.orderBy)
        .limit(plan.limit),
    );

    return paginate(
      rows as ContactRow[],
      plan,
      (row) => (plan.sort.field === 'first_name' ? row.firstName : row.createdAt),
      (row) => row.id,
    );
  }

  /** Contacts on an account, for the 360 view (FR-03.3). */
  async forAccount(accountId: string): Promise<
    Array<{
      id: string;
      name: string;
      title: string | null;
      buyingRole: string | null;
      emails: string[];
      phones: string[];
      consentEmail: boolean;
      unsubscribedAt: Date | null;
    }>
  > {
    const result = await this.db.read('contact.forAccount', async ({ client }) =>
      client.query<{
        id: string;
        first_name: string;
        last_name: string | null;
        title: string | null;
        buying_role: string | null;
        emails: string[] | null;
        phones: string[] | null;
        consent_email: boolean;
        unsubscribed_at: Date | null;
      }>(
        `SELECT c.id, c.first_name, c.last_name, c.title, c.buying_role,
                c.consent_email, c.unsubscribed_at,
                array_remove(array_agg(DISTINCT e.email::text), NULL) AS emails,
                array_remove(array_agg(DISTINCT p.e164), NULL) AS phones
           FROM contact c
           LEFT JOIN contact_email e ON e.contact_id = c.id
           LEFT JOIN contact_phone p ON p.contact_id = c.id
          WHERE c.account_id = $1 AND c.deleted_at IS NULL
          GROUP BY c.id
          ORDER BY c.first_name`,
        [accountId],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      name: [row.first_name, row.last_name].filter(Boolean).join(' '),
      title: row.title,
      buyingRole: row.buying_role,
      emails: row.emails ?? [],
      phones: row.phones ?? [],
      consentEmail: row.consent_email,
      unsubscribedAt: row.unsubscribed_at,
    }));
  }

  /** Contact roles on a deal — read by `pipeline`'s handoff summary (FR-04.9). */
  async contactRolesFor(opportunityId: string): Promise<
    Array<{ contactId: string; name: string; role: string; isPrimary: boolean; email: string | null }>
  > {
    const result = await this.db.read('contact.rolesFor', async ({ client }) =>
      client.query<{
        contact_id: string;
        first_name: string;
        last_name: string | null;
        role: string;
        is_primary: boolean;
        email: string | null;
      }>(
        `SELECT r.contact_id, c.first_name, c.last_name, r.role, r.is_primary,
                (SELECT e.email::text FROM contact_email e
                  WHERE e.contact_id = c.id
                  ORDER BY e.is_primary DESC LIMIT 1) AS email
           FROM opportunity_contact_role r
           JOIN contact c ON c.id = r.contact_id
          WHERE r.opportunity_id = $1
          ORDER BY r.is_primary DESC, c.first_name`,
        [opportunityId],
      ),
    );

    return result.rows.map((row) => ({
      contactId: row.contact_id,
      name: [row.first_name, row.last_name].filter(Boolean).join(' '),
      role: row.role,
      isPrimary: row.is_primary,
      email: row.email,
    }));
  }

  /**
   * The consent report (FR-14.3).
   *
   * Every contact's current basis per channel, which is the artefact a DPDP or
   * GDPR request actually asks for. Exported through the normal list route so
   * it inherits the ACL rather than becoming a second, unguarded path.
   */
  async consentReport(
    principal: SecurityPrincipal,
    channel?: ConsentChannel,
  ): Promise<
    Array<{
      contactId: string;
      name: string;
      channel: string;
      granted: boolean;
      basis: string;
      source: string;
      occurredAt: Date;
    }>
  > {
    this.access.requirePermission(principal, 'contact.read');

    const acl = this.access.recordAclPredicate(principal, 'contact.read', {
      ownerId: contact.ownerId,
      ownerTeamId: contact.ownerTeamId,
    });

    const rows = await this.db.read('contact.consentReport', async ({ db }) =>
      db
        .select({
          contactId: contactConsent.contactId,
          firstName: contact.firstName,
          lastName: contact.lastName,
          channel: contactConsent.channel,
          granted: contactConsent.granted,
          basis: contactConsent.basis,
          source: contactConsent.source,
          occurredAt: contactConsent.occurredAt,
        })
        .from(contactConsent)
        .innerJoin(contact, eq(contact.id, contactConsent.contactId))
        .where(
          and(
            isNull(contact.deletedAt),
            ...(channel ? [eq(contactConsent.channel, channel)] : []),
            ...(acl ? [acl] : []),
          ),
        )
        .orderBy(contactConsent.occurredAt),
    );

    return rows.map((row) => ({
      contactId: row.contactId,
      name: [row.firstName, row.lastName].filter(Boolean).join(' '),
      channel: row.channel,
      granted: row.granted,
      basis: row.basis,
      source: row.source,
      occurredAt: row.occurredAt,
    }));
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async insert(
    tx: TenantTransaction,
    input: CreateContactInput & {
      accountId: string;
      emails: readonly string[];
      phones: readonly string[];
      buyingRole?: string | null | undefined;
      timezone?: string | null | undefined;
      preferredChannel?: string | null | undefined;
    },
  ): Promise<Uuid> {
    const contactId = newId();

    await tx.client.query(
      `INSERT INTO contact
         (id, tenant_id, account_id, owner_id, owner_team_id, first_name,
          last_name, title, buying_role, linkedin_url, timezone,
          preferred_channel, custom_fields, created_at, created_by,
          updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
               now(), $14, now(), $14)`,
      [
        contactId,
        tx.context.tenantId,
        input.accountId,
        input.ownerId ?? null,
        input.ownerTeamId ?? null,
        input.firstName,
        input.lastName ?? null,
        input.title ?? null,
        input.buyingRole ?? null,
        input.linkedinUrl ?? null,
        input.timezone ?? null,
        input.preferredChannel ?? null,
        JSON.stringify(input.customFields ?? {}),
        tx.context.userId,
      ],
    );

    for (const [index, email] of input.emails.entries()) {
      // The unique index on (tenant, email) means a contact may already own
      // this address. Skipping is right: the address is already reachable, and
      // failing the whole write over it would be worse.
      await tx.client.query(
        `INSERT INTO contact_email (contact_id, tenant_id, email, is_primary)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [contactId, tx.context.tenantId, email, index === 0],
      );
    }

    for (const [index, phone] of input.phones.entries()) {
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

    return contactId;
  }

  private normaliseEmails(emails: readonly string[]): string[] {
    return [...new Set(emails.map((email) => email.trim().toLowerCase()))].filter(
      (email) => email.length > 0,
    );
  }

  /**
   * E.164, the same normalisation the lead module applies (FR-03.2).
   *
   * An unparseable number is an error rather than a stored string: the whole
   * point of the column is that two records holding the same number collide,
   * and "+91 98765 43210" and "09876543210" only collide once normalised.
   */
  private normalisePhones(phones: readonly string[]): string[] {
    const out: string[] = [];
    const errors = [];

    for (const raw of phones) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const parsed = parsePhoneNumberFromString(trimmed, 'IN');
      if (!parsed?.isValid()) {
        errors.push({
          field: 'phones',
          code: 'unparseable_phone',
          detail: `"${raw}" is not a phone number we can normalise.`,
        });
        continue;
      }
      out.push(parsed.number);
    }

    if (errors.length > 0) throw new ValidationError(errors);
    return [...new Set(out)];
  }

  /**
   * FR-03.2: emails and phones are unique per tenant.
   *
   * Checked before the insert so the caller gets "that address belongs to
   * Priya Nair" rather than a unique-violation stack trace.
   */
  private async assertChannelsFree(
    emails: readonly string[],
    phones: readonly string[],
    exceptContactId: string | null,
  ): Promise<void> {
    if (emails.length === 0 && phones.length === 0) return;

    const taken = await this.db.read('contact.channelsTaken', async ({ client }) =>
      client.query<{ value: string; contact_id: string; kind: string }>(
        `SELECT e.email::text AS value, e.contact_id, 'email' AS kind
           FROM contact_email e WHERE e.email = ANY($1::citext[])
         UNION ALL
         SELECT p.e164, p.contact_id, 'phone'
           FROM contact_phone p WHERE p.e164 = ANY($2::text[])`,
        [emails, phones],
      ),
    );

    const clashes = taken.rows.filter((row) => row.contact_id !== exceptContactId);
    if (clashes.length > 0) {
      const first = clashes[0]!;
      throw new ConflictError(
        `${first.value} already belongs to another contact.`,
      );
    }
  }

  private columns() {
    return {
      id: contact.id,
      accountId: contact.accountId,
      firstName: contact.firstName,
      lastName: contact.lastName,
      title: contact.title,
      buyingRole: contact.buyingRole,
      ownerId: contact.ownerId,
      ownerTeamId: contact.ownerTeamId,
      consentEmail: contact.consentEmail,
      consentWhatsapp: contact.consentWhatsapp,
      consentCall: contact.consentCall,
      unsubscribedAt: contact.unsubscribedAt,
      createdAt: contact.createdAt,
      customFields: contact.customFields,
    };
  }

  private async loadRow(contactId: string): Promise<ContactRow | null> {
    const rows = await this.db.read('contact.row', async ({ db }) =>
      db
        .select(this.columns())
        .from(contact)
        .where(and(eq(contact.id, contactId), isNull(contact.deletedAt)))
        .limit(1),
    );
    return (rows[0] as ContactRow | undefined) ?? null;
  }

  private async specFor(): Promise<ListQuerySpec> {
    return {
      columns: {
        account_id: contact.accountId,
        first_name: contact.firstName,
        last_name: contact.lastName,
        title: contact.title,
        buying_role: contact.buyingRole,
        owner_id: contact.ownerId,
        owner_team_id: contact.ownerTeamId,
        consent_email: contact.consentEmail,
        consent_whatsapp: contact.consentWhatsapp,
        unsubscribed_at: contact.unsubscribedAt,
        created_at: contact.createdAt,
        updated_at: contact.updatedAt,
      },
      customFields: contact.customFields,
      customFieldTypes: await this.customFields.filterTypesFor('contact'),
      tiebreaker: contact.id,
      defaultSort: { field: 'created_at', direction: 'desc' },
      maxLimit: 200,
    };
  }
}
