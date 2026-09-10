/**
 * Public surface of the `integration` module (TAD 2.2).
 *
 * Other modules may import ONLY from this file. Everything under `internal/`
 * is private and eslint-plugin-boundaries fails the build on a deep import.
 *
 * Export here: the Nest module class, published service interfaces, DTO types
 * and domain-event contracts. Never export an entity, a repository or a schema.
 *
 * Cross-module reads go through a published service; cross-module writes go
 * through domain events on the outbox (ADR-03).
 */
export {};
