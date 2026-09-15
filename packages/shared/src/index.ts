/**
 * Contracts shared by the API and the SPA.
 *
 * - `events/`  — the domain-event envelope and the event-name catalogue
 *                (TAD Appendix B).
 * - `schemas/` — Zod schemas. The server validates requests with these and the
 *                web app validates forms with the same objects, so a payload
 *                has exactly one definition. They also feed the OpenAPI
 *                document via zod-to-openapi.
 *
 * Nothing here imports from `server` or `web`, and nothing here touches a
 * database, a queue or the network.
 */
export * from './events/envelope.js';
export * from './events/catalogue.js';
export * from './schemas/auth.js';
export * from './schemas/lead.js';
