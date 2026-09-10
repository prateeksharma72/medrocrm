# Progress

Running record of what exists, what is proven, and what is next. Updated at the
end of every task, in the same commit as the work.

`docs/requirements-index.md` is the FR coverage record and stays authoritative
for requirement status. This file covers the things that have no FR: the
foundation, the decisions taken while building it, and what remains unproven.

Last updated: 2026-09-10 — end of "boot, boundaries and the first green
integration run".

---

## Status at a glance

| Area | State |
|---|---|
| Monorepo scaffold | Done |
| Shared kernel | Done, proven by tests below |
| Migration 0001 (foundation) | Done, applies cleanly to an empty database |
| Nest bootstrap (web + worker) | Done, both roles boot |
| Module boundary enforcement | Done, failure demonstrated |
| Feature modules | **Not started.** Every FR in the index is `TODO` |
| Web SPA | Empty scaffold |

No business logic exists. The 14 module folders contain a public `index.ts` with
no behaviour behind it, which is deliberate: nothing gets built that no FR asks
for.

---

## What exists

### Shared kernel — `server/src/shared-kernel/`

- **Tenant context** (`tenant/`) — AsyncLocalStorage scope with two entry points,
  `runInTenantContext` (HTTP) and `runAsSystem` (jobs). `TenantContextMiddleware`
  opens the scope from the verified principal, never from a header.
- **Tenant-scoped database** (`db/tenant-db.ts`) — the only path to PostgreSQL.
  Refuses to run outside a tenant scope, and sets `app.tenant_id` with
  `SET LOCAL` inside a transaction so a pooled connection cannot carry one
  tenant's scope into the next request.
- **Pools** (`db/pools.ts`) — three roles: `crm_app`, `crm_migrate`, `crm_relay`.
- **Outbox** (`outbox/`) — `publish` (takes the caller's transaction, so an event
  cannot be written outside the state change's commit), `OutboxRelay` (500 ms
  poll, `FOR UPDATE SKIP LOCKED`, batch 200), `SubscriptionRegistry` (relay-time
  fan-out), `EventConsumer` (Redis claim + `processed_event` in the handler's own
  transaction).
- **Ids, money, problem details** — UUIDv7, `numeric(18,2)` money, RFC 9457.

### Composition root — `server/src/bootstrap/`

- `main.ts` — one entry point; `MEDRO_ROLE` selects `web` or `worker`. No
  combined mode, so development cannot diverge from production behaviour.
- `app.module.ts` — the only place that may import every module's public barrel.
  Provides config, both database pools, Redis, the subscription registry and the
  relay. Applies `TenantContextMiddleware` to everything except `/health`.
- `web.ts` — HTTP tier under `/api/v1`, RFC 9457 filter, shutdown hooks.
- `worker.ts` — relay plus one `EventConsumer` per group, each on its own Redis
  connection.
- `health.controller.ts` — `GET /api/v1/health`, unauthenticated and outside the
  tenant scope; 503 when the database is unreachable.
- `migrate.ts` — checksummed, advisory-locked, filename-ordered migration runner.

### Database — `db/migrations/_foundation/`

Migration 0001 creates extensions, five enums, the identity tables, `outbox`,
`processed_event`, `integration_inbound_event` and a monthly-partitioned
`audit_event`, with RLS on every table and grants per TAD 3.9.

---

## What is proven, and by which test

Everything below runs against real PostgreSQL 16 and Redis 7 via Testcontainers.
30 unit tests and 23 integration tests pass.

| Property | Test |
|---|---|
| A query with no tenant in scope is refused before it reaches the database | `tenancy` → *refuses any query with no tenant in scope* |
| The error names the operation that tried it | `tenancy` → *names the operation in the error* |
| RLS blocks a cross-tenant read even by primary key | `tenancy` → *RLS blocks a cross-tenant read even when the id is known* |
| FORCE RLS binds the table owner, not just the app role | `tenancy` → *ADR-05: FORCE RLS binds the table owner too* |
| RLS refuses a write that claims another tenant (`WITH CHECK`) | `tenancy` → *RLS refuses a write that claims another tenant* |
| `app.tenant_id` does not leak onto the next user of a pooled connection | `tenancy` → *does not leak app.tenant_id* |
| FR-14.1 `crm_app` cannot UPDATE or DELETE an audit row | `tenancy` → *FR-14.1: the app role cannot update or delete an audit row* |
| One event fans out to every subscribed group | `outbox-fanout` → *fans one event out to both subscribed groups* |
| An event with no subscribers settles rather than retrying forever | `outbox-fanout` → *marks an event with no subscribers published* |
| Exactly-once effect under redelivery | `outbox-fanout` → *processes each group exactly once, even when the job is redelivered* |
| Dedupe survives a Redis flush (durable backstop) | `outbox-fanout` → *still dedupes when Redis has lost the claim* |
| A failed handler rolls back its processed marker, so the retry is real | `outbox-fanout` → *rolls back the processed marker when the handler throws* |
| FR-10.2 replayed webhook is refused by the database | `inbound-idempotency` → *rejects a replay carrying the same external id* |
| FR-10.2 five replays leave exactly one row | `inbound-idempotency` → *five replays of one trial event leave exactly one row* |
| FR-10.2 replay refused even a month later (the partitioning regression) | `inbound-idempotency` → *a replay is refused even when it arrives a month later* |
| An edited shipped migration is refused at startup | `migration-immutability` → *refuses to run when an already-applied migration has been edited* |
| The refusal happens before anything else is applied | `migration-immutability` → *refuses before applying anything else* |

Also verified by hand this session, and not yet covered by an automated test:

- `docker compose up -d` → `pnpm db:migrate` → migration applies to a fresh
  database using the roles the init script creates.
- `MEDRO_ROLE=web` boots and `GET /api/v1/health` returns
  `200 {"status":"ok","role":"web","checks":{"database":"up"}}`.
- An unauthenticated `GET /api/v1/leads` returns 401, so the tenant middleware
  covers every route except `/health`.
- `MEDRO_ROLE=worker` boots the relay and 12 consumer groups.
- The boundary rule fails the build on a deep cross-module import: a planted
  `lead/internal` → `account/internal` import produced
  `boundaries/element-types` and exit 1; removing it returned lint to green.

---

## Decisions taken

**`integration_inbound_event` is not partitioned.** TAD 3.6 lists it among the
monthly-partitioned tables, but partitioning by `received_at` forces the
timestamp into the unique key, and a unique key containing a timestamp does not
enforce idempotency — the same `external_id` arriving a month later lands in a
different partition and is accepted as new, which breaks FR-10.2. The table is
now plain, with Appendix A's exact
`UNIQUE (tenant_id, provider, external_id)`. Nothing is lost: retention is 30
days after completion, so it stays a small rolling window.

**RLS policies use `nullif(current_setting('app.tenant_id', true), '')`.** A
custom GUC that has been `SET LOCAL` once reverts to the empty string, not NULL,
so a bare `::uuid` cast raises `invalid input syntax for type uuid: ""` on any
recycled pooled connection instead of evaluating to false. That turned "deny
this unscoped query" into a hard error. `nullif` restores the intended
behaviour: the row is simply invisible.

**A third database role, `crm_relay`.** Draining the outbox is inherently
cross-tenant — the relay cannot know a row's tenant until it has read it — so
under RLS the relay saw nothing at all and fanned out zero events. Rather than
give `crm_app` `BYPASSRLS` and make every request path cross-tenant capable, the
relay gets its own role with `BYPASSRLS` and grants on `outbox` alone. The
bypass is bounded by privilege: a leaked `crm_relay` credential exposes
undelivered envelopes and no business table. `crm_migrate` deliberately does
*not* get the bypass, which is what keeps the FORCE-RLS-binds-the-owner
assertion meaningful.

**Provisioning a tenant is a superuser operation.** `tenant` is FORCE RLS with a
policy keyed on `app.tenant_id`, so outside a tenant scope no application role —
including the owner — can insert the root row. This matches the FRD: v1 serves
Medro only and no FR asks for tenant creation.

**Queue names and job ids use `cg-`, not `cg:`.** BullMQ rejects a colon in both
(it builds its own Redis keys with `:` as the separator). The design note in
CLAUDE.md predated any code constructing one; it has been corrected to
`cg-<group>`. The separator is cosmetic and the namespace still holds.

**Explicit `@Inject` tokens on every injected constructor parameter.** `tsx`
compiles with esbuild, which does not implement `emitDecoratorMetadata`, so
type-only DI resolves to `undefined` in development and the app boots only when
built with `tsc`. Naming the token makes injection identical in both.

---

## Bugs found and fixed this session

All of these were latent in code that looked correct and had never been
executed. They are listed because each one is a class of mistake worth
recognising again.

1. **`pnpm db:migrate` silently did nothing on Windows.** The entry-point guard
   compared `import.meta.url` to a hand-built `` `file://${process.argv[1]}` ``,
   which never matches a `C:\...` path. The command exited 0 having applied no
   migrations. Now uses `pathToFileURL`.
2. **The relay could never enqueue anything.** `jobId: ` `` `${group}:${id}` ``
   was rejected by BullMQ with `Custom Id cannot contain :`, so every row was
   parked as failed while the batch still reported success. The fan-out test now
   asserts `metrics.failures === 0` and `jobsEnqueued === 2` so this cannot
   regress quietly.
3. **RLS policies raised instead of denying** on recycled connections (see
   above).
4. **`crm_migrate` could not create the trusted extensions** — it lacked
   `CREATE` on the database, so migration 0001 failed on its first line.
5. **BullMQ workers shared one Redis connection.** Blocking reads occupy a
   connection, so one idle group could stall the others; each consumer now gets
   a `duplicate()`.
6. **`forRoutes('*')`** is no longer a valid wildcard under path-to-regexp v8;
   it was being auto-converted with a warning and would eventually have stopped
   matching, silently dropping the tenant scope from every request.

---

## Known gaps

- **Local Postgres port clash.** A native PostgreSQL on the host wins
  `0.0.0.0:5432` and shadows the container, producing a confusing
  `password authentication failed`. `docker-compose.yml` now takes
  `MEDRO_PG_PORT` / `MEDRO_REDIS_PORT` (defaults unchanged); this machine used
  `55432` / `56379`.
- **No authentication yet.** `TenantContextMiddleware` requires a verified
  principal that nothing currently attaches, so every non-health route 401s.
  That is correct behaviour, not a bug, but it means no route can be exercised
  end to end until FR-01.1/01.2 land.
- **No OpenAPI document.** `@nestjs/swagger` and `zod-to-openapi` are not yet
  installed, so `packages/api-client` has nothing to generate from.
- **Consumer groups have no handlers.** The worker starts 12 empty consumers.
  Handlers arrive with their modules.
- **No CI run yet.** `infra/github-actions/ci.yml` exists but has not been
  executed; the integration suite is a hard failure there when Docker is absent.

---

## Next task

Begin FR-01 — authentication and access control, in this order:

1. **FR-01.1** email + password login: Argon2id, 12-character minimum with a
   breach-list check, lockout after 5 failed attempts with the counter in Redis.
2. **FR-01.4** the three composed authorization checks — role permission, record
   ACL as a SQL predicate, field mask at serialisation — with the field-absence
   test the criterion actually demands.
3. **FR-01.5** sessions: 8 h idle, 24 h absolute, server-side registry so remote
   logout is real.

This is the unblocking work: until a request can carry a verified principal,
`TenantContextMiddleware` rejects everything and no feature module can be
exercised through the API it will actually ship behind.
