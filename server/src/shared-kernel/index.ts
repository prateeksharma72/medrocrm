/**
 * Shared kernel (TAD 2.1).
 *
 * Tenant context, security principal, money, custom-field engine, outbox
 * publisher and consumer runtime, error model, UUIDv7, queue helpers.
 *
 * Depends on no feature module and holds nothing with business meaning. Every
 * module may import this; it may import none of them.
 */
export * from './ids/uuidv7.js';
export * from './money/money.js';
export * from './errors/problem.js';
export * from './errors/problem-details.filter.js';
export * from './tenant/tenant-context.js';
export * from './tenant/tenant.middleware.js';
export * from './db/pools.js';
export * from './db/tenant-db.js';
export * from './outbox/subscription-registry.js';
export * from './outbox/publish.js';
export * from './outbox/idempotency.js';
export * from './outbox/relay.worker.js';
export * from './outbox/consumer.js';
export { outbox, processedEvent } from './outbox/outbox.schema.js';
export * from './security/principal.js';
export * from './query/list-query.js';
export * from './custom-fields/engine.js';
export * from './audit/audit.writer.js';
export * from './di/tokens.js';
