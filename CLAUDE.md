# Medro CRM — Engineering Guide

Lead-to-revenue platform for Medro IT Services and MedroWorks HRMS.

Two documents govern this repo:

- **FRD** — MEDRO-CRM-FRD-001 v1.0. What the system must do (FR-xx.y, NFR-xx).
- **TAD** — MEDRO-CRM-TAD-001 v1.0. How it is built (modules, schema, design system, ADRs).
- `docs/requirements-index.md` — every FR with priority and build status. Update it in the same PR as the feature.

The FRD is authoritative in full. The TAD is authoritative **except for its Java/Spring backend choices**, which this repo replaces per the mapping below. Everything else in the TAD — Section 3 database, Appendix A DDL, Appendix B event catalogue, Section 4 design system, the ADR intent — applies as written.

**Status: skeleton only.** No business logic exists yet. Do not invent domain behaviour that no FR asks for.

## MVP scope — this is law

A 7-day build. The scope below overrides priority in the FRD: a P0 in the CUT
list is still cut, and `docs/requirements-index.md` carries `DEFERRED` on its
row. Nothing outside KEEP gets built, and nothing in KEEP gets skipped.

**KEEP** — leads · users/RBAC · teams · assignment · qualification · scoring ·
activities (calls/meetings/notes) · follow-ups · tasks · pipelines ·
opportunities · customers (accounts) · contacts · MedroWorks/HRMS pipeline +
subscription · proposals/quotes with basic approval · dashboard · reports ·
notifications (in-app + email) · audit log · import/export · search/filter ·
production security.

**CUT** — Gmail/M365 sync · WhatsApp · calendar sync · AI · marketing
attribution and UTM beyond a single source field · visual workflow builder ·
customer portal · forecast snapshots and advanced forecasting · multi-tenant
billing · custom report builder and BI export · PWA offline.

Cut does **not** mean unreachable. Where the TAD defines a provider seam —
`MailProvider`, `CalendarProvider`, `MessagingProvider`, `EnrichmentProvider`,
`TelephonyProvider`, `ESignProvider`, `ChatNotifier` (ADR-06) — the interface
stays and gets a sandbox or no-op implementation. Leaving the seam is what keeps
the cut a scheduling decision rather than a rewrite. Do not build a provider
adapter for a CUT integration; do not delete its interface either.

Two KEEP items are deliberately narrower than their FR:

- **Notifications** are in-app and email only. Slack is a `ChatNotifier`
  interface with no implementation.
- **Reports** are the fixed standard set (FR-09.2). The custom report builder
  (FR-09.3) is cut.

## Stack change: Node, not Java

TAD Section 2 describes a Spring Boot modular monolith. We build the same architecture in Node. The mapping is fixed — do not reintroduce the left column:

| TAD says | We build | Notes |
|---|---|---|
| Spring Boot modular monolith | **NestJS monolith** | One Nest module per TAD module, plus `shared-kernel` |
| Spring Modulith `verify()` | **eslint-plugin-boundaries** | Modules may import each other only through the public `index.ts` |
| JPA / Hibernate | **Drizzle ORM**, raw SQL where it reads better | |
| Flyway | **drizzle-kit** generating SQL we hand-edit | Partitions, RLS, partial/GIN indexes and grants are added by hand |
| RabbitMQ | **BullMQ on Redis** | Queues, retries with backoff, DLQ via the failed set |
| Quartz clustered scheduler | **BullMQ repeatable/delayed jobs + a `timer` table** | The table is the durable record; the job is the trigger |
| Bean Validation | **Zod** schemas in `packages/shared` | One schema validates on the server and types the client |
| Spring Security | **Passport strategies + custom guards** | |
| OpenAPI from code | **@nestjs/swagger + zod-to-openapi** | |
| Hibernate tenant filter | **Drizzle tenant-scoped repository base** | Same guarantee: no query without a tenant |

Everything the TAD says about *why* still holds. Only the tools changed.

## Stack

| Layer | Choice |
|---|---|
| Backend | Node 22, TypeScript 5 strict, NestJS, Drizzle ORM, Zod, Passport |
| Database | PostgreSQL 16 — JSONB, pg_trgm, citext, partitioning |
| Cache / coordination / queues | Redis 7 — sessions, rate limits, locks, round-robin counters, **and BullMQ** |
| Object storage | S3, SSE-KMS |
| Search | PostgreSQL FTS + trigram (Phase 1); OpenSearch at >10M activities (Phase 2) |
| Scheduling | BullMQ repeatable + delayed jobs, backed by the `timer` table |
| Frontend | React 18, TypeScript 5, Vite, Tailwind, Radix, TanStack Router/Query/Table, Zustand, RHF + Zod |
| Infra | AWS ap-south-1, ECS Fargate, Terraform, GitHub Actions, blue-green |
| Observability | OpenTelemetry to Grafana Tempo/Prometheus/Loki; Sentry on the frontend |

One deployable. `server` runs the HTTP tier under `MEDRO_ROLE=web` and the workers under `MEDRO_ROLE=worker` — same image, same code.

## Architecture decisions (TAD 6, adapted) — these are settled

| ADR | Decision | What it means when you write code |
|---|---|---|
| ADR-01 | Modular monolith, now on NestJS | One deploy, hard module boundaries. Do not add a service. |
| ADR-02 | PostgreSQL system of record, JSONB custom fields | No EAV tables, no second datastore for custom fields. |
| ADR-03 | Transactional outbox + **BullMQ** for all side effects | Never call another module's write path directly. |
| ADR-04 | UUIDv7 primary keys, generated in the app | Never `bigserial`, never a v4 default in DDL. |
| ADR-05 | Shared-schema tenancy, `tenant_id` + RLS | Every table, every query, every index. |
| ADR-06 | Provider adapter interfaces for every integration | No provider SDK types leak past the adapter. |
| ADR-07 | Workflows as versioned JSON with sandboxed expressions | No `eval`, no `new Function`, no user-authored code. Allow-listed operators over a read-only snapshot. |
| ADR-08 | Design system package shared with MedroWorks | Components change in `packages/design-system`, not in a feature folder. |
| ADR-09 | Postgres FTS first, OpenSearch later | Do not add a search cluster to solve a missing index. |
| ADR-10 | Server-side PDF via headless Chromium | Quote/proposal PDFs render from HTML templates in the worker. |

## Backend rules

**Module boundaries.** Each module lives at `server/src/modules/<module>/`:

```
lead/
├── index.ts        # the ONLY thing other modules may import
├── dto/            # request/response types (Zod-derived)
├── events/         # domain-event contracts this module publishes
└── internal/       # domain, repository, service, http, jobs — private
    ├── domain/     # entities + *.schema.ts (Drizzle table definitions)
    ├── repository/
    ├── service/
    ├── http/       # controllers
    └── jobs/       # BullMQ processors
```

- Cross-module **reads** go through a service exported from the other module's `index.ts`.
- Cross-module **writes** go through domain events. Never inject another module's internal service, never import another module's Drizzle schema, never write another module's tables.
- `eslint-plugin-boundaries` enforces this (`server/eslint.config.js`). If it fires, the dependency is wrong — fix the design, never add an exception.
- `shared-kernel` holds tenant context, security principal, money, custom-field engine, outbox publisher, error model, UUIDv7, queue helpers. It depends on no feature module and holds nothing with business meaning.
- `src/bootstrap` is the composition root and the only place that imports every module.

**Outbox for all side effects.** Scoring, assignment, SLA timers, notifications, webhooks, sequences — every one is driven by a domain event written to the `outbox` table *in the same transaction* as the state change. Never enqueue a job directly from a request handler, and never publish an event outside the aggregate's transaction.

### The event pipeline

```
service ──publish(tx, event)──► outbox row      (same commit as the state change)
                                    │
                    relay: 500 ms, FOR UPDATE SKIP LOCKED, batch 200
                                    │
                    SubscriptionRegistry.subscribersOf(type)
                          ┌─────────┼─────────┐
                      cg-lead   cg-automation  cg-audit      (one queue per group)
                          │          │           │
                     EventConsumer — idempotent, tenant-scoped
```

**Fan-out happens at relay time, not publish time.** RabbitMQ would have given us a fan-out exchange; BullMQ sends a job to exactly one queue, so the copying has to live somewhere. It lives in `SubscriptionRegistry` (`shared-kernel/outbox`), assembled in `bootstrap/subscriptions.ts`. The producer writes **one** row and never learns who listens — adding a subscriber is a line in the registry, not a change to the publisher. One queue per consumer group (`cg-<group>`), not per event type.

**Delivery is at-least-once. Effects are exactly-once.** This distinction is the thing to hold on to:

- BullMQ redelivers. A worker that crashed after doing its work but before acknowledging *will* run again, and a retried job runs again by definition.
- So **every handler must be safe to run twice.** This is not a nicety; assume redelivery and write accordingly.
- `EventConsumer` provides the guarantee in two layers. Redis holds a `SET NX` claim with a 7-day TTL as the fast path. `processed_event` is the durable backstop, inserted **in the same transaction as the handler's own writes** — so "did the work" and "recorded the work" commit together and cannot come apart. A Redis flush or failover cannot cause reprocessing; the unique constraint still refuses.
- A failed handler releases its Redis claim and rolls back its `processed_event` row, so the retry is a real attempt rather than a silent no-op.
- Keyed by `(consumer_group, event_id)`: the same event legitimately runs once per group, exactly once within one.

**Ordering is not guaranteed.** Rows are claimed in `created_at` order (and UUIDv7 makes that insertion order), but a group running concurrent workers may still finish out of order. A handler that needs a predecessor to have run checks state — it never trusts arrival order.

Exhausted jobs stay in BullMQ's failed set, which is our DLQ and the source for the admin error queue (FR-10.1).

**Layering per request** (TAD 2.3): controller validates the DTO against its Zod schema and maps to a command; the application service opens the transaction, loads the aggregate, runs the authorization policy, applies domain logic, saves, appends events; the response is mapped to a DTO with the field mask applied. No repository access from a controller. No HTTP types below the controller.

**Authorization is three checks, always composed** (TAD 2.5): role permission, record ACL as a SQL predicate on list queries, field mask at serialisation. A hidden field is *absent* from the payload, not merely hidden in the UI (FR-01.4). A manager's "all records" access is a broader scope through the same predicate, never a bypass.

**Tenancy.** `tenant_id UUID NOT NULL` on every business table. Requests resolve the tenant into a request-scoped context (AsyncLocalStorage) and the tenant-scoped repository base applies it — there must be no query path that omits it. RLS is defence in depth, not the primary control. Never write a cross-tenant join.

**A background sweep opens a tenant scope; it never reads across tenants.** A job has no request and therefore no scope, and outside one every RLS policy evaluates to NULL — so an unscoped read returns **zero rows with no error**, and the sweep reports success having done nothing. Enumerate tenants first (`TenantDirectory`), then `runAsSystem` per tenant and query normally. `unsafeCrossTenant` is for things RLS does not cover at all: DDL, and the webhook's API-key lookup.

**Adapters.** `MailProvider`, `CalendarProvider`, `MessagingProvider`, `EnrichmentProvider`, `TelephonyProvider`, `ESignProvider`, `ChatNotifier`. Swapping Twilio for Exotel must be a new adapter and nothing else.

## Database conventions (TAD 3.1)

| Convention | Rule |
|---|---|
| Primary keys | UUID v7, time-ordered, generated in the application (safe for offline PWA creation) |
| Tenancy | `tenant_id` NOT NULL on every business table; composite indexes lead with `tenant_id`; RLS policy per table |
| Audit columns | `created_at`, `updated_at` (timestamptz, UTC), `created_by`, `updated_by`, `deleted_at` |
| Custom fields | `custom_fields JSONB` per object with `GIN (jsonb_path_ops)`; definitions live in `custom_field_definition` and drive validation in the app |
| Naming | `snake_case`, **singular** table names, `<table>_id` foreign keys, `chk_` / `uq_` / `idx_` prefixes |
| Time | Always `timestamptz` in UTC; business-hour maths uses the territory timezone in the app, never in SQL |
| Money | `numeric(18,2)` + `currency char(3)`; `amount_base` in INR computed at write time with the FX rate snapshotted |
| Enums | PostgreSQL enum only for closed sets that never change at runtime (`activity_type`); admin-editable sets are text plus a `picklist` table (`loss_reason`, `industry`) |
| Deletes | Soft delete everywhere except `audit_event` (never deleted) and inbox/outbox (purged by retention); partial indexes carry `WHERE deleted_at IS NULL` |
| Partitioning | Monthly range partitions on `activity`, `email_message`, `email_tracking_event`, `audit_event`, `workflow_execution_step`, `integration_inbound_event` |
| Migrations | `db/migrations/<module>/`, named `V<yyyyMMddHHmm>__<module>_<desc>.sql` |

drizzle-kit emits a first draft; partitioning, RLS policies, partial and GIN indexes, and grants go in by hand before commit. Migrations are **expand/contract** — add column, deploy, backfill, drop — because deploys are blue-green and two versions run at once. Never rewrite a shipped migration; add a new one.

`audit_event` has no UPDATE or DELETE grant for `crm_app`. Do not grant one.

`crm_relay` carries `BYPASSRLS` and may only ever hold grants on `outbox`. Widening it to any other table turns a bounded exception into a tenancy bypass — give the work to `crm_app` instead.

`crm_search` carries `BYPASSRLS` so full-text search can use its GIN indexes (`@@` is not LEAKPROOF). It may only own `search_*_ids` functions and hold SELECT on the searchable tables (`lead`, `contact`, `account`, `opportunity`, `note`). Each function reads the tenant from `app.tenant_id` and raises without it — never add a tenant parameter — and returns ids only; the caller joins them back under RLS and the record ACL.

## Frontend rules

- `packages/design-system` is the only place colours and spacing are defined. A raw hex or px value in feature code is a lint error.
- `src/app` (shell, routes) · `src/features/<lead|deal|…>` (api, hooks, components, pages) · `src/shared` (utils, hooks).
- Server state is TanStack Query over the **generated** client in `packages/api-client` — never hand-write a fetch call, never hand-edit `src/generated`.
- Form validation uses the same Zod schema from `packages/shared` that the server validates with. One definition, two consumers.
- URL is the source of truth for filters and views; Zustand holds UI state only (density, nav, drafts).
- The capability map from `/me` drives conditional rendering. The server remains the enforcer — hiding a button is not access control.
- All strings externalised via react-intl; RTL through logical CSS properties.

## API conventions (TAD 2.9)

Base path `/api/v1` — breaking changes only via `/v2`. Cursor (keyset) pagination. Filter DSL `?filter=status:eq:new,score:gte:60&sort=-created_at`. Custom fields appear as `cf.<key>` in payloads, filters and sorts. Errors are RFC 9457 `problem+json` with a field-level `errors` array. `Idempotency-Key` honoured on POST for 24 h. OpenAPI 3.1 generated from the Zod schemas; the SPA consumes the generated client, so the public API is never a second-class citizen.

## Every change cites its requirement

This is not optional, and it is how `docs/requirements-index.md` stays honest.

- **PR title:** `FR-02.7: round-robin assignment with load caps`
- **PR description** opens with the FR/NFR IDs implemented and links each acceptance criterion to the test that proves it. A PR touching no requirement (chore, refactor, dependency bump) says `No FR — <reason>`.
- **Test names carry the ID**, so coverage is greppable:

  ```ts
  describe('AssignmentService', () => {
    it('FR-02.7: skips a rep already at their open-lead cap', () => { … });
  });
  ```

- Flip the row in `docs/requirements-index.md` from TODO in the same PR. `grep -r "FR-02.7" server/src` must find the tests.

Acceptance criteria in the FRD are written to be independently testable — one test per criterion is the target (FRD 1.3).

## Local development

```bash
docker compose up -d      # Postgres 16, Redis 7 (cache + BullMQ), MailHog (:8025)
pnpm install
pnpm db:migrate
pnpm dev                  # API on :8080, SPA on :5173
```

If `pnpm db:migrate` reports `password authentication failed for user "crm_migrate"`, a natively installed PostgreSQL has taken port 5432 and the connection is reaching it rather than the container. Set `MEDRO_PG_PORT` / `MEDRO_REDIS_PORT` and update the URLs in `.env` — see `infra/README.md`. The credentials are not the problem.

### Tests

```bash
pnpm --filter @medro/server test:unit          # pure, milliseconds, no I/O
pnpm --filter @medro/server test:integration   # real Postgres + Redis (Testcontainers)
pnpm --filter @medro/server lint               # includes module-boundary check
```

**Every scheduled job is tested through its OUTER entry point, against two tenants.** The function BullMQ calls — not an inner helper — invoked with no ambient tenant scope, asserting work happened in *both* seeded tenants (`test/scheduled-jobs.integration.test.ts`). Two, because with one tenant a job that iterates `TenantDirectory` is indistinguishable from one that silently only ever looks at the first. This convention exists because every sweep in the system was once inert and every one had passing tests: each test called an inner helper from inside a scope it had opened itself, so the missing scope in the caller was invisible. Partition maintenance is the one documented exception — it is DDL on shared tables and genuinely has no tenant — and is still driven through its entry point, because that is where the wrong database role shows up.

The integration suite needs a Docker daemon. Without one it **skips with a message** locally, so the unit run still gives signal — but it is a **hard failure in CI** (`CI=true`), because a green build that quietly ran none of the tenancy or idempotency tests looks like proof and is not.

Migrations are hand-finished SQL, applied by `src/bootstrap/migrate.ts` in filename order and checksummed. A shipped migration is immutable: editing one is refused at startup, because blue-green means two app versions share a database. Fix forward with a new file.

No real email or WhatsApp ever leaves a local or staging environment — adapters run in sandbox mode and mail goes to MailHog.

## Repo layout

```
server/           NestJS app — HTTP tier and workers, selected by MEDRO_ROLE
  src/modules/*   one folder per bounded context; index.ts is the public surface
  src/shared-kernel/
  src/bootstrap/  composition root
web/              React SPA (empty scaffold)
packages/
  shared/         Zod schemas + domain-event types, used by server and web
  design-system/  tokens + components (shared with MedroWorks)
  api-client/     generated from OpenAPI
db/migrations/    one folder per module
infra/            Terraform, ECS task defs, GitHub Actions
docs/             requirements index
```

## Do not

- Reintroduce Java, Spring, JPA, Flyway, RabbitMQ or Quartz.
- Add a microservice, a second database, or another broker.
- Import from another module's `internal/`.
- Perform a side effect without an outbox event.
- Write a query, index or table without `tenant_id`.
- Hard-delete anything outside the retention jobs.
- Use `eval` or `new Function` anywhere, and especially not in the workflow engine.
- Put a colour or spacing literal in feature code.
- Send customer data to an AI provider without PII masking and a feature flag (FR-11.7).
- Implement anything no FR asks for.
