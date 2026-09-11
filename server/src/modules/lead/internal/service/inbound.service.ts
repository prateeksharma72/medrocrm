import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  UnauthenticatedError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { LeadService } from './lead.service.js';

/**
 * Inbound lead capture (FR-02.2 subset, FR-10.1, FR-10.2).
 *
 * "Test submission on each channel creates exactly one lead within 60 s with
 * source and raw payload stored; failures retried 3× and surfaced in an admin
 * error queue."
 *
 * The order of operations is the whole design:
 *
 *   1. **Authenticate the form** by API key. A public endpoint that anyone can
 *      post to is a spam firehose, and per-form keys mean a leaked one is
 *      revoked without taking the other forms down.
 *   2. **Honeypot.** A field a human never sees and a bot fills in. Accepted
 *      with a 202 rather than rejected, so the bot learns nothing.
 *   3. **Land the raw payload in `integration_inbound_event` and COMMIT.** This
 *      is what makes the endpoint idempotent and recoverable: the unique key
 *      `(tenant, provider, external_id)` refuses a replay at the database
 *      (FR-10.2), and a payload that later fails to become a lead is still on
 *      disk for the admin error queue to retry (FR-10.1).
 *   4. **Then** try to create the lead, in a second transaction.
 *
 * Steps 3 and 4 are deliberately separate. If they shared a transaction, a
 * validation failure would roll back the inbox row too — and the payload the
 * admin needs to look at would be gone. Landing first means a bad submission is
 * visible and retryable instead of lost.
 */
export interface InboundSubmission {
  /** The provider's own id for this submission; the idempotency key. */
  readonly externalId?: string | null;
  readonly payload: Record<string, unknown>;
}

export interface InboundResult {
  readonly status: 'created' | 'duplicate' | 'rejected_spam' | 'failed';
  readonly inboundEventId: string;
  readonly leadId?: string;
  readonly reason?: string;
}

interface WebFormRow {
  id: string;
  key: string;
  source_id: string;
  sub_source_id: string | null;
  business_line: 'services' | 'medroworks' | 'both';
  owner_id: string | null;
  honeypot_field: string;
}

@Injectable()
export class InboundService {
  constructor(
    private readonly db: TenantDb,
    private readonly leads: LeadService,
  ) {}

  /**
   * The tenant an API key belongs to.
   *
   * Cross-tenant by necessity: the key IS the tenant claim on a public
   * webhook, and there is no scope to run the lookup inside yet. Deliberately
   * the narrowest possible query — one column, by a hashed credential, from
   * one table — so the exception buys exactly what it has to and nothing more.
   */
  async tenantForApiKey(apiKey: string): Promise<Uuid | null> {
    const result = await this.db.unsafeCrossTenant(
      'A public webhook authenticates with a per-form API key, which is what ' +
        'identifies the tenant. The lookup must therefore precede any tenant ' +
        'scope; it reads one column by a hashed credential.',
      async (client) =>
        client.query<{ tenant_id: string }>(
          `SELECT tenant_id FROM web_form
            WHERE api_key_hash = $1 AND active = true`,
          [sha256(apiKey)],
        ),
    );

    return (result.rows[0]?.tenant_id as Uuid | undefined) ?? null;
  }

  /**
   * Resolves the form an API key belongs to.
   *
   * The key is hashed before lookup, so the stored value is useless to anyone
   * who reads the table — the same reasoning as a password.
   */
  async formForApiKey(apiKey: string): Promise<WebFormRow> {
    const result = await this.db.read('inbound.formForKey', async ({ client }) =>
      client.query<WebFormRow>(
        `SELECT id, key, source_id, sub_source_id, business_line, owner_id, honeypot_field
           FROM web_form
          WHERE api_key_hash = $1 AND active = true`,
        [sha256(apiKey)],
      ),
    );

    const form = result.rows[0];
    if (!form) {
      // One message for an unknown key and a disabled form: distinguishing
      // them tells a probe which keys once existed.
      throw new UnauthenticatedError('That API key is not valid.');
    }
    return form;
  }

  /**
   * Handles one submission.
   *
   * Never throws for a payload problem — a webhook caller cannot fix its
   * payload by retrying, and a 500 would make the provider retry anyway. The
   * failure is recorded on the inbox row and surfaced in the admin error queue.
   */
  async receive(
    form: WebFormRow,
    submission: InboundSubmission,
  ): Promise<InboundResult> {
    const honeypot = submission.payload[form.honeypot_field];
    if (typeof honeypot === 'string' && honeypot.trim() !== '') {
      // Recorded, so the volume of spam is measurable, but never turned into a
      // lead. Reported to the caller as success: a bot that learns it was
      // caught will adapt.
      const inboundEventId = await this.land(form, submission, 'done');
      return { status: 'rejected_spam', inboundEventId };
    }

    let inboundEventId: string;
    try {
      inboundEventId = await this.land(form, submission, 'pending');
    } catch (error) {
      // The unique index refused it: this exact submission has been seen
      // before. FR-10.2's "replaying the same event 5 times creates one lead".
      if (isUniqueViolation(error)) {
        const existing = await this.findExisting(form, submission);
        return {
          status: 'duplicate',
          inboundEventId: existing?.id ?? 'unknown',
          ...(existing?.lead_id ? { leadId: existing.lead_id } : {}),
        };
      }
      throw error;
    }

    return this.process(inboundEventId);
  }

  /**
   * Turns a landed payload into a lead.
   *
   * Separate and idempotent so the admin error queue can call it again on a
   * row that failed (FR-10.1: "retrying a failed event from the error queue
   * re-processes it once").
   */
  async process(inboundEventId: string): Promise<InboundResult> {
    const event = await this.db.read('inbound.load', async ({ client }) =>
      client.query<{
        id: string;
        payload: { form: WebFormRow; body: Record<string, unknown> };
        status: string;
      }>(
        `SELECT id, payload, status FROM integration_inbound_event WHERE id = $1`,
        [inboundEventId],
      ),
    );

    const row = event.rows[0];
    if (!row) {
      throw new ValidationError([
        { field: 'id', code: 'not_found', detail: 'No such inbound event.' },
      ]);
    }

    if (row.status === 'done') {
      // Already processed. Returning the existing outcome rather than
      // reprocessing is what makes the retry button safe to press twice.
      return { status: 'duplicate', inboundEventId };
    }

    const { form, body } = row.payload;

    try {
      const result = await this.leads.create(
        {
          firstName: str(body.firstName ?? body.first_name ?? body.name),
          lastName: str(body.lastName ?? body.last_name),
          company: str(body.company ?? body.organisation ?? body.organization),
          emails: list(body.email ?? body.emails),
          phones: list(body.phone ?? body.phones ?? body.mobile),
          linkedinUrl: str(body.linkedin ?? body.linkedinUrl),
          website: str(body.website ?? body.url),
          sourceId: form.source_id,
          subSourceId: form.sub_source_id,
          campaign: str(body.campaign),
          businessLine: form.business_line,
          // Per-form routing (FR-02.16): when the form names an owner, the
          // assignment rules are skipped.
          ownerId: form.owner_id,
          rawPayload: body,
        },
        // A webhook has no human to show a duplicate warning to, and dropping
        // a real submission because it looks like a duplicate would breach
        // FR-02.2's "zero lead leakage" goal. Duplicates are created and left
        // for a human to merge.
        { createAnyway: true, canOverrideDuplicates: true },
      );

      if ('blocked' in result) {
        // Unreachable with createAnyway, but the type says it is possible and
        // a silent `as` cast here would be the kind of lie that bites later.
        await this.markFailed(inboundEventId, 'duplicate_blocked');
        return {
          status: 'failed',
          inboundEventId,
          reason: 'duplicate_blocked',
        };
      }

      await this.markDone(inboundEventId, result.leadId);
      return { status: 'created', inboundEventId, leadId: result.leadId };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.markFailed(inboundEventId, reason);
      return { status: 'failed', inboundEventId, reason };
    }
  }

  /** The admin error queue (FR-10.1). */
  async failures(limit = 50): Promise<
    Array<{
      id: string;
      provider: string;
      externalId: string;
      attempts: number;
      lastError: string | null;
      receivedAt: Date;
      payload: unknown;
    }>
  > {
    const result = await this.db.read('inbound.failures', async ({ client }) =>
      client.query<{
        id: string;
        provider: string;
        external_id: string;
        attempts: number;
        last_error: string | null;
        received_at: Date;
        payload: unknown;
      }>(
        `SELECT id, provider, external_id, attempts, last_error, received_at, payload
           FROM integration_inbound_event
          WHERE status = 'failed'
          ORDER BY received_at DESC
          LIMIT $1`,
        [limit],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      externalId: row.external_id,
      attempts: row.attempts,
      lastError: row.last_error,
      receivedAt: row.received_at,
      payload: row.payload,
    }));
  }

  /** Creates a form and returns its API key once (FR-02.16). */
  async createForm(input: {
    name: string;
    key: string;
    sourceId: string;
    subSourceId?: string | null;
    businessLine: 'services' | 'medroworks' | 'both';
    ownerId?: string | null;
    honeypotField?: string;
  }): Promise<{ formId: Uuid; apiKey: string }> {
    const apiKey = `mwf_${randomBytes(24).toString('base64url')}`;

    const formId = await this.db.transaction('inbound.createForm', async (tx) => {
      const existing = await tx.client.query(
        `SELECT 1 FROM web_form WHERE key = $1`,
        [input.key],
      );
      if ((existing.rowCount ?? 0) > 0) {
        throw new ConflictError(`A form with key "${input.key}" already exists.`);
      }

      const id = newId();
      await tx.client.query(
        `INSERT INTO web_form
           (id, tenant_id, name, key, api_key_hash, source_id, sub_source_id,
            business_line, owner_id, honeypot_field)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::business_line, $9, $10)`,
        [
          id,
          tx.context.tenantId,
          input.name,
          input.key,
          sha256(apiKey),
          input.sourceId,
          input.subSourceId ?? null,
          input.businessLine,
          input.ownerId ?? null,
          input.honeypotField ?? 'company_website_2',
        ],
      );
      return id;
    });

    // Returned once and never recoverable, because only the hash is stored.
    return { formId, apiKey };
  }

  /**
   * Writes the inbox row and commits it.
   *
   * `external_id` falls back to a hash of the body when the provider sends
   * none: without it every submission from a form that does not mint ids would
   * collide on the unique key and only the first would ever be accepted.
   */
  private async land(
    form: WebFormRow,
    submission: InboundSubmission,
    status: 'pending' | 'done',
  ): Promise<string> {
    const externalId =
      submission.externalId?.trim() || sha256(JSON.stringify(submission.payload));

    return this.db.transaction('inbound.land', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO integration_inbound_event
           (id, tenant_id, provider, external_id, signature_ok, payload, status)
         VALUES ($1, $2, $3, $4, true, $5, $6)`,
        [
          id,
          tx.context.tenantId,
          `web_form:${form.key}`,
          externalId,
          JSON.stringify({ form, body: submission.payload }),
          status,
        ],
      );
      return id;
    });
  }

  private async findExisting(
    form: WebFormRow,
    submission: InboundSubmission,
  ): Promise<{ id: string; lead_id: string | null } | null> {
    const externalId =
      submission.externalId?.trim() || sha256(JSON.stringify(submission.payload));

    const result = await this.db.read('inbound.findExisting', async ({ client }) =>
      client.query<{ id: string; lead_id: string | null }>(
        `SELECT id, payload->>'leadId' AS lead_id
           FROM integration_inbound_event
          WHERE provider = $1 AND external_id = $2`,
        [`web_form:${form.key}`, externalId],
      ),
    );
    return result.rows[0] ?? null;
  }

  private async markDone(inboundEventId: string, leadId: string): Promise<void> {
    await this.db.transaction('inbound.markDone', async (tx) => {
      await tx.client.query(
        `UPDATE integration_inbound_event
            SET status = 'done', processed_at = now(), last_error = NULL,
                payload = jsonb_set(payload, '{leadId}', to_jsonb($2::text))
          WHERE id = $1`,
        [inboundEventId, leadId],
      );
    });
  }

  private async markFailed(
    inboundEventId: string,
    reason: string,
  ): Promise<void> {
    await this.db.transaction('inbound.markFailed', async (tx) => {
      await tx.client.query(
        `UPDATE integration_inbound_event
            SET status = 'failed', attempts = attempts + 1, last_error = $2
          WHERE id = $1`,
        [inboundEventId, reason.slice(0, 2_000)],
      );
    });
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === '23505'
  );
}

/** A trimmed string from an untyped payload, or null. */
function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** One value or many, from a payload that may send either. */
function list(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === 'string');
  }
  return [];
}
