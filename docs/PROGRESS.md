# Progress

Running record of what exists, what is proven, and what is next. Updated at the
end of every task, in the same commit as the work.

`docs/requirements-index.md` is the FR coverage record and stays authoritative
for requirement status. This file covers the things that have no FR: the
foundation, the decisions taken while building it, and what remains unproven.

Last updated: 2026-09-11 — end of "MVP scope, identity and admin".

---

## Status at a glance

| Area | State |
|---|---|
| Monorepo scaffold | Done |
| Shared kernel | Done — plus security principal, list query, custom fields, audit writer |
| Migrations 0001–0005 | Done, apply cleanly to an empty database |
| Nest bootstrap (web + worker) | Done, both roles boot |
| Module boundary enforcement | Done, failure demonstrated |
| MVP scope | Recorded in CLAUDE.md as law; cut FRs marked `DEFERRED` |
| `identity` (FR-01.1/.4/.5/.6) | Done |
| `admin` (FR-12.4, FR-16.1 subset) | Done |
| `pipeline` (FR-04.1 configuration) | Done; opportunities not started |
| Other feature modules | Not started |
| Web SPA | Empty scaffold |

**Tests: 72 unit + 113 integration, all passing.** SSO (FR-01.2) and TOTP
(FR-01.3) are deliberately not built for the MVP and remain `TODO`.

---

## What exists

### Shared kernel — `server/src/shared-kernel/`

Existing: tenant context, tenant-scoped database, pools, outbox
(publish/relay/consumer/registry), UUIDv7, money, RFC 9457 problem details.

Added this task:

- **`security/principal.ts`** — the `SecurityPrincipal` and scope algebra.
  `own < team < all`, with duplicate grants collapsing to the widest so the
  result never depends on row order.
- **`query/list-query.ts`** — the one list contract every module uses: keyset
  pagination, the TAD 2.9 filter DSL, `cf.<key>` custom fields, and an
  allow-list so an unknown field is a 400 rather than a silently wider result.
- **`custom-fields/engine.ts`** — compiles `custom_field_definition` rows into a
  Zod schema at runtime. `.strict()`, so an unknown key is rejected rather than
  written into JSONB where nothing would ever read it.
- **`audit/audit.writer.ts`** — append-only audit writes that take the caller's
  transaction, plus a diff writer that records only what changed.
- **`tenant/tenant-context.interceptor.ts`** — opens the tenant scope after the
  auth guard has run.
- **`di/tokens.ts`** — `REDIS` and `RELAY_DB`, in the kernel because a feature
  module may not import the composition root.

### `identity` — FR-01

Argon2id passwords with a mockable breach checker; Redis-backed lockout;
JWT access tokens plus rotating refresh tokens with reuse detection; the
server-side session registry (8 h idle / 24 h absolute, device list, remote
logout); `AccessService` composing the three TAD 2.5 checks; user invitation and
deactivation with mandatory ownership transfer.

Routes: `/auth/{login,refresh,accept-invite,logout,sessions}`,
`/auth/sessions/:id` (DELETE), `/users`, `/users/:id`, `/users/:id/deactivate`,
`/roles`, `/teams`, `/territories`, `/me`.

### `admin` — FR-12.4, FR-16.1 subset

Custom field definitions across all nine types with runtime Zod validation;
picklists seeded from FRD Appendix A; business hours and holidays per territory;
currency rates with INR as base. Every write audited.

### `pipeline` — FR-04.1 (configuration only)

Pipeline and stage definitions with `required_fields`, `checklist`,
`probability` and `stagnation_days`, seeded with the three FRD pipelines.
`opportunity` is deliberately absent until FR-04.2.

### Database

Five migrations: foundation, identity auth, admin configuration, pipeline
configuration, and the reference-data seed (tenant, capability matrix,
territories, business hours, picklists, FX rates, pipelines and stages).

---

## The role → capability seed (FRD 3.3)

Scope is how wide the capability is held, never a separate permission and never
a bypass. A Manager's "sees everything" is `all` on the same `lead.read` a Rep
holds at `team`.

| Role | Scope | Capabilities |
|---|---|---|
| `super_admin` | all | every capability (25) |
| `sales_manager` | all | lead.read/write/delete · deal.read/write/reassign · account.read/write · contact.read/write · activity.read/write · task.read/write · quote.read/write/approve · report.read · export.bulk · import.run · pipeline.configure · audit.read |
| `sales_rep` | team | lead.read · deal.read · account.read · contact.read · activity.read · task.read · quote.read |
| `sales_rep` | own | lead.write · deal.write · account.write · contact.write · activity.write · task.write · quote.write · report.read |
| `customer_success` | all | account.read/write · contact.read/write · deal.read · activity.read · task.read · report.read |
| `customer_success` | own | deal.write · activity.write · task.write |
| `read_only` | all | every `*.read` plus audit.read |

Two deliberate absences, both straight from FRD 3.3: `user.manage` and
`integration.manage` belong to Super Admin alone — a Sales Manager has neither.
Pre-sales and Marketing are not seeded at all, because a role that exists but
has never had its matrix reviewed is worse than an absent one: it can be
assigned.

The Rep's read/write split is the shape worth remembering. `team` on read lets a
rep cover for a colleague; `own` on write stops them editing that colleague's
deal. Both run through one predicate at different widths.

---

## What is proven, and by which test

72 unit tests and 113 integration tests, the latter against real PostgreSQL 16
and Redis 7 via Testcontainers.

### Carried forward (23 tests)

Tenancy and RLS, outbox fan-out and exactly-once effects, inbound idempotency
(FR-10.2), migration immutability. Unchanged from the previous task.

### FR-01.1 — login, password policy, lockout

| Criterion | Test |
|---|---|
| Weak password rejected with an inline reason | *rejects a password under 12 characters with an inline reason* |
| Breach-list check | *rejects a password on the breach list*, *decorating a breached password does not make it acceptable* |
| The check is mockable | *the breach check is behind a mockable interface* |
| 6th failed attempt locks for 15 min | *the 6th failed attempt locks the account for 15 minutes* |
| A locked account stays locked | *a locked account refuses even the CORRECT password* |
| Lockout appears in the audit log | *the lockout is written to the audit log* |
| Success clears the counter | *a successful login clears the failure count* |
| No account enumeration | *an unknown email fails exactly like a wrong password* |

### FR-01.4 — RBAC, record ACL, field masks

| Criterion | Test |
|---|---|
| **Rep calling for another team's record gets 403** | *IDOR — Rep A cannot READ Rep B's lead by id*, *…cannot UPDATE…* |
| Team read is allowed, team write is not | *IDOR — Rep A CAN read a teammate's lead…*, *…cannot WRITE…* |
| Manager reads any record | *IDOR — a Manager may read any record by id* |
| **Hidden field absent from the payload, not nulled** | *a hidden field is ABSENT from the payload, not nulled* |
| Hidden custom fields too | *the mask also strips hidden custom fields* |
| Write to a hidden field rejected as unknown, not 403 | *writing a hidden field is refused as an unknown field* |
| List ACL is a predicate | *a Rep list query returns their team and not other teams* |
| Manager scope is width, not bypass | *the ACL is a predicate, so the other team never reaches the page* |
| Seeded matrix matches FRD 3.3 | *the seeded Rep role holds lead.read at team…*, *a Rep does not hold user.manage, and a Manager does not either* |

The IDOR tests run against a stub `lead` table with the ownership columns a real
lead will have. The thing under test is `AccessService`, which never sees the
rest of a lead; when FR-02 lands, the predicate it produces is the one the real
repository uses.

### FR-01.5 — sessions

| Criterion | Test |
|---|---|
| 8 h idle, 24 h absolute | *a session carries an 8 h idle and a 24 h absolute deadline* |
| Idle slides, absolute does not | *refresh rotates the token and slides idle but not absolute* |
| Refresh rotation and reuse detection | *a rotated-away refresh token stops working* |
| Device list | *the device list shows active sessions and marks the current one* |
| **Remote logout within 60 s** | *remote logout invalidates that session immediately* |
| Revoked session cannot refresh | *a revoked session cannot be refreshed either* |
| One user cannot revoke another's session | *one user cannot revoke another user session* |

### FR-01.6 — invitation, deactivation, ownership transfer

| Criterion | Test |
|---|---|
| Invited account has no password | *inviting a user creates an account with no password* |
| Cannot log in until accepted | *an invited user cannot log in until the invitation is accepted* |
| Acceptance activates | *accepting the invitation sets the password and activates the account* |
| Single use | *an invitation is single-use* |
| **Deactivation prompts for a target** | *deactivation requires a transfer target*, *the transfer target must be an active user* |
| **All open records move** | *deactivation publishes UserDeactivated carrying the transfer target* |
| **Cannot log in** | *a deactivated user cannot log in* |
| Sessions die immediately | *deactivation revokes every live session immediately* |
| **History remains attributed** | *history remains attributed — the user row survives* |
| Audited with before/after | *FR-14.1: deactivation is audited with before and after* |
| Credentials never audited | *FR-14.1: the audit log never records a password hash* |

### FR-12.4 — custom fields

16 unit tests on the engine plus 12 integration tests. The ones that matter
most: *a new field is available to validation immediately, with no deployment*,
*an undefined custom field is rejected rather than stored*, *a picklist field
resolves its values from the picklist at read time*, and *adding a picklist
value takes effect without a deployment*.

### FR-16.1 / FR-04.1 — configuration and pipelines

Every admin write is audited (three tests assert the audit row directly). The
three default pipelines are verified stage-for-stage against the FRD, including
probabilities (`10, 25, 45, 65, 85, 100, 0` for Services) and the Appendix B
stagnation thresholds (14 days services, 7 days trial).

### Verified by hand, not yet automated

An end-to-end HTTP run against the real server: health 200 → `/me` 401 without a
token → login → `/me` returns `role=super_admin` with 25 capabilities →
`/pipelines` returns 3 pipelines with 7 services stages → `/auth/sessions`
shows the current device → `POST /admin/fields` creates a field → refresh
rotates the token → logout 204.

---

## Decisions taken

**Audit writes live in the shared kernel, not the `audit` module.** TAD 3.3
assigns `audit_event` to the `audit` module, and reading, searching and
retention will live there. The *writer* cannot: FR-14.1 needs the entry to be as
durable as the change it records, so it must commit in the same transaction.
Routing it through an event and a consumer would make the trail eventually
consistent, and an audit entry that can be lost while the change survives is a
log, not an audit trail. It follows the outbox publisher's pattern exactly —
takes the caller's transaction, no overload that opens its own.

**Pipeline and stage tables live in `pipeline`, not `admin`.** The task asked
for pipeline CRUD under `admin`; TAD 3.3 assigns those tables to the `pipeline`
module. The tables and service are in `pipeline` and the admin console edits
them through its public service. Functionally identical, and it keeps the
boundary rule honest.

**The tenant scope is opened by an interceptor, not middleware.** Nest runs
middleware *before* guards, so the original `TenantContextMiddleware` would have
needed the authenticated principal before authentication had run — it rejected
every request. Interceptors run after guards, which is exactly when the
principal exists.

**Guards are global and closed by default.** Authentication that must be
remembered on each new controller is authentication that will eventually be
forgotten, and the route that forgets it is the one nobody tests. `@Public()` is
the visible opt-out.

**A `KernelModule` marked `@Global()`.** Every feature module needs `TenantDb`,
Redis and the audit writer; the alternative is fourteen import lists that must
not disagree, plus a real risk of two modules ending up with two pools.
`@Global()` is right for infrastructure that is singular by definition and wrong
for anything with business meaning — nothing in it has any.

**Tenant provisioning is a superuser operation.** `tenant` is FORCE RLS with a
policy keyed on `app.tenant_id`, so outside a tenant scope no application role —
including the owner — can insert the root row. This matches the FRD: v1 serves
Medro only and no FR asks for tenant creation.

**Every injected constructor parameter names its token with `@Inject`.** `tsx`
compiles with esbuild, which does not implement `emitDecoratorMetadata`, so a
type-only dependency resolves to `undefined` in development and the app boots
only when built with `tsc`. This bit twice — once on `AppModule`, once on the
guards and controllers.

---

## Bugs found and fixed this task

1. **`app_user` had no `created_by` / `updated_by`.** TAD 3.1 requires them on
   every business table; migration 0001 gave only `created_at` / `updated_at`.
   An invitation could not record who sent it — exactly the question FR-01.6's
   audit trail exists to answer. Added in migration 0002 rather than by editing
   0001, because a shipped migration is immutable.
2. **`DEFAULT_TENANT_ID` was not a valid UUID.** `.env.example` carried
   `00000000-0000-0000-0000-000000000001`, whose variant nibble fails `isUuid`,
   so the first login would have thrown on the cast. Config now validates it at
   boot.
3. **The guards received an undefined `Reflector`** — the esbuild metadata issue
   again, caught by the HTTP smoke test rather than by any unit test.

---

## Known gaps

- **No OpenAPI document.** `@nestjs/swagger` and `zod-to-openapi` are not
  installed, so `packages/api-client` still has nothing to generate from. This
  blocks the SPA and is the next infrastructure item.
- **Zod schemas are not yet in `packages/shared`.** The DTOs live in
  `identity/dto`, so the "one definition, two consumers" rule is satisfied on
  the server but not yet shared with the web app.
- **No mail adapter.** `UserInvited` is published but nothing consumes it, so
  the invitation token is returned in the response body. That has to stop being
  true before this is exposed to real users.
- **Consumer groups still have no handlers.** The worker starts 12 empty
  consumers; `UserDeactivated` is published but no module moves records yet,
  because no module owns records yet.
- **`FieldMaskInterceptor` is applied to `UsersController` only.** Every
  controller that returns a maskable object must declare `@MaskFieldsOf`. This
  is a per-controller opt-in, which is the same shape of risk as the guards
  were — it should become global when the second masked object appears.
- **No CI run yet.** `infra/github-actions/ci.yml` exists but has never
  executed.

---

## Next task

**FR-02 — lead capture and management**, the spine of the MVP:

1. **FR-02.1** the lead record and manual creation, using the shared
   `ListQueryBuilder` and `CustomFieldService` from day one.
2. **FR-02.6** the status lifecycle with illegal transitions blocked.
3. **FR-02.7 / FR-02.8** assignment (round-robin with load caps) and SLA timers
   on business hours — the first real consumers of the outbox, and the first
   handlers in `cg-lead`.
4. **FR-02.9** rule-based scoring.

FR-02.7 and FR-02.8 are where the event pipeline stops being infrastructure with
tests and starts carrying the product. They are also the first place a
`UserDeactivated` consumer has records to move.
