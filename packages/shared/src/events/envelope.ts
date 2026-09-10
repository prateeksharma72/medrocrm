import { z } from 'zod';

/**
 * The envelope every domain event travels in (TAD Appendix B).
 *
 * It is written to the `outbox` table inside the producing transaction, relayed
 * to BullMQ, and delivered to each subscribed consumer group. The same object
 * shape is what a consumer receives, so a handler never parses a raw row.
 *
 * Field notes:
 *  - `id` is the idempotency key. Consumers dedupe on (consumerGroup, id), so
 *    it must be stable across redeliveries — generate it once, at publish time.
 *  - `causationId` / `correlationId` carry the causation chain the workflow loop
 *    guard walks (FR-08.4): correlation stays fixed for a whole business
 *    interaction, causation points at the event that directly caused this one.
 *  - `tenantId` is on the envelope, not just the payload, because the relay and
 *    the consumers must re-establish tenant scope without opening the payload.
 */
export const domainEventEnvelopeSchema = z.object({
  id: z.string().uuid(),
  type: z.string().min(1),
  occurredAt: z.string().datetime({ offset: true }),
  tenantId: z.string().uuid(),
  aggregateType: z.string().min(1),
  aggregateId: z.string().uuid(),
  /** Actor who caused this, or null for system/scheduler-originated events. */
  actorId: z.string().uuid().nullable(),
  correlationId: z.string().uuid(),
  causationId: z.string().uuid().nullable(),
  payload: z.record(z.unknown()),
});

export type DomainEventEnvelope = z.infer<typeof domainEventEnvelopeSchema>;

/**
 * What a producer supplies. The envelope's id, timestamp, tenant and
 * correlation are filled in by the publisher from the ambient context, so a
 * caller cannot forget them or get them wrong.
 */
export type DomainEventInput = Pick<
  DomainEventEnvelope,
  'type' | 'aggregateType' | 'aggregateId' | 'payload'
> & {
  causationId?: string | null;
  correlationId?: string;
};
