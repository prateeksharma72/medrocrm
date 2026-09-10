import type { DomainEventEnvelope, DomainEventInput } from '@medro/shared';
import { newId } from '../ids/uuidv7.js';
import type { TenantTransaction } from '../db/tenant-db.js';
import { outbox } from './outbox.schema.js';

/**
 * Publishing a domain event (ADR-03).
 *
 * The signature takes the caller's transaction on purpose. An event must land
 * in the same commit as the state change that caused it: if the write rolls
 * back, the event must not exist, and if the write commits, the event must.
 * Passing `tx` makes that structural — there is no overload that opens its own
 * transaction, so "publish outside the transaction" is not expressible.
 *
 * Nothing is enqueued here. The relay does that, after the commit is durable
 * (see relay.worker.ts). A caller that enqueues a job directly has skipped the
 * atomicity this whole design exists for.
 */
export async function publish(
  tx: TenantTransaction,
  event: DomainEventInput,
): Promise<DomainEventEnvelope> {
  const [envelope] = await publishAll(tx, [event]);
  return envelope as DomainEventEnvelope;
}

/**
 * Several events from one unit of work — a lead conversion emits
 * LeadConverted, AccountCreated and ContactCreated together (FR-02.13).
 * One INSERT keeps it to a single round trip and one WAL record.
 */
export async function publishAll(
  tx: TenantTransaction,
  events: readonly DomainEventInput[],
): Promise<DomainEventEnvelope[]> {
  if (events.length === 0) return [];

  const now = new Date();
  const { tenantId, userId, correlationId } = tx.context;

  const envelopes: DomainEventEnvelope[] = events.map((event) => ({
    id: newId(),
    type: event.type,
    occurredAt: now.toISOString(),
    tenantId,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    actorId: userId,
    // Defaults to the ambient correlation so a chain of events triggered by one
    // request shares an id all the way through the workflow engine (FR-08.4).
    correlationId: event.correlationId ?? correlationId,
    causationId: event.causationId ?? null,
    payload: event.payload,
  }));

  await tx.db.insert(outbox).values(
    envelopes.map((envelope) => ({
      id: envelope.id,
      tenantId: envelope.tenantId,
      aggregateType: envelope.aggregateType,
      aggregateId: envelope.aggregateId,
      eventType: envelope.type,
      payload: envelope.payload,
      actorId: envelope.actorId,
      correlationId: envelope.correlationId,
      causationId: envelope.causationId,
      status: 'pending' as const,
      attempts: 0,
      occurredAt: now,
      createdAt: now,
      publishedAt: null,
    })),
  );

  return envelopes;
}
