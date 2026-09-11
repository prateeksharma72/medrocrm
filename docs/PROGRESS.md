# Progress

Running record of what exists, what is proven, and what is next. Updated at the
end of every task, in the same commit as the work.

`docs/requirements-index.md` is the FR coverage record and stays authoritative
for requirement status. This file covers the things that have no FR: the
foundation, the decisions taken while building it, and what remains unproven.

Last updated: 2026-09-11 — end of "FR-03 and FR-04, accounts and pipeline".

---

## Status at a glance

| Area | State |
|---|---|
| Monorepo scaffold | Done |
| Shared kernel | Done — security principal, list query, custom fields, audit writer, business hours |
| Migrations 0001–0011 | Done, apply cleanly to an empty database |
| Nest bootstrap (web + worker) | Done, both roles boot; 103 routes mapped |
| Module boundary enforcement | Done, failure demonstrated |
| MVP scope | Recorded in CLAUDE.md as law; cut FRs marked `DEFERRED` |
| `identity` (FR-01.1/.4/.5/.6) | Done |
| `admin` (FR-12.4, FR-16.1 subset) | Done |
| `lead` (FR-02) | Done for the MVP subset — see the index for the four `WIP` rows |
| `account` (FR-03) | Done for the MVP subset — 360 view, hierarchy, sharing, consent, subscriptions |
| `pipeline` (FR-04, FR-09.5) | Done — board, gated stage moves, line items, forecast, quotas, handoff |
| Other feature modules | Not started |
| Web SPA | Empty scaffold |

**Tests: 155 unit + 307 integration, all passing.** The two performance tests
(50k leads, 20k open deals) are part of the integration run, not separate
benchmarks.

---

## What exists

### Shared kernel — `server/src/shared-kernel/`

Tenant context and tenant-scoped database, pools, outbox
(publish/relay/consumer/registry), UUIDv7, money, RFC 9457 problem details,
security principal and scope algebra, the list-query contract (keyset paging +
the TAD 2.9 filter DSL + `cf.<key>`), the custom-field engine, the audit writer,
`di/tokens.ts`, and — added this task — **`time/business-hours.ts`**:
`addBusinessMinutes`, `businessMinutesBetween` and `isWithinBusinessHours` over
a territory calendar, using `TZDate` so the arithmetic happens in the
territory's zone and the stored value is still UTC (TAD 3.1 forbids doing this
in SQL).

### `lead` — FR-02

Ten services behind one public `index.ts`:

- **`LeadService`** — creation with the FR-02.1 mandatory rules returned as
  field-level errors, the status machine, qualification, manager reassignment,
  soft delete, tags.
- **`DedupeService`** — one UNION query running four strategies: exact email,
  E.164 phone (libphonenumber-js), company domain (free-email domains excluded),
  and `pg_trgm` similarity on name+company at ≥ 0.6. Email and phone block;
  domain and fuzzy only warn. "Create anyway" is manager-only.
- **`MergeService`** — field-by-field survivorship over an allow-list; emails,
  phones, tags and engagement rows re-parented by UPDATE rather than copied; the
  losing id kept as a redirect (`merged_into_id`); both ids audited. Activities
  and tasks re-parent the same way once FR-05 creates those tables.
- **`AssignmentService`** — ordered rules, Redis `INCR` round-robin, open-lead
  caps applied *before* the counter walks the pool, source→owner, manager
  override; every decision audited with the `rule_id` that made it. A
  simulator endpoint answers "who would get this?" without writing.
- **`SlaService`** — per-source policy, territory business hours with holidays,
  delayed jobs at 50 % and 100 % of the budget, cleared by the owner's first
  logged activity, `SlaBreached` published on expiry.
- **`ScoringService`** — the Appendix B rule table, an allow-listed JSON
  condition interpreter (ADR-07: no `eval`), ICP and engagement buckets capped
  at 50 each, a breakdown and a history row per recomputation.
- **`ConversionService`** — one transaction creating contact + account +
  opportunity through `account` and `pipeline`'s **public** services, with the
  BANT snapshot copied onto the deal and the FX rate snapshotted.
- **`LeadListService`** — the six built-in views plus saved views, `$me` and
  `$myTeam` placeholders, the record ACL composed into the same predicate.
- **`BulkService`** — assign/status/tag/delete as BullMQ jobs with `bulk_job`
  as the durable progress record and a partial-failure summary.
- **`InboundService`** — the public webhook, per-form API key and honeypot, the
  raw payload landed in `integration_inbound_event` and **committed before**
  processing, so a failure is visible and retryable rather than rolled back.

Routes (27 of the 61 the app maps): `/leads`, `/leads/:id`,
`/leads/:id/{status,qualification,reassign,merge,convert,score-history}`,
`/leads/:id/tags/:tagId`, `/leads/tags`, `/leads/bulk`, `/leads/bulk/:jobId`,
`/leads/views`, `/leads/views/:key`, `/inbound/leads`, `/inbound/failures`,
`/inbound/failures/:id/retry`, `/inbound/forms`, and under `/admin/lead`:
`sources`, `scoring-rules`, `scoring-rules/preview`, `assignment-rules`,
`assignment-rules/simulate`. SLA policies have no admin route yet — they are
seeded and read, not edited.

### `account` — FR-03

Four services behind one public `index.ts`:

- **`AccountService`** — the record, domains, the parent/child hierarchy with an
  open-deal roll-up, territory, sharing and soft delete. A domain collision
  comes back as a **merge suggestion** rather than a 409: FR-03.1 asks for one,
  and the common legitimate case is a subsidiary or a rebrand. What is never
  allowed is moving a domain off the account that already answers for it,
  because that silently re-points every future conversion.
- **`ContactService`** — contacts with an account (inline-creatable), buying
  role, E.164 phones and tenant-unique channels, plus consent per channel with
  its lawful basis and `assertContactable`, the FR-03.7 gate anything that sends
  has to pass. It throws with the reason rather than returning a bare false.
- **`SubscriptionService`** — MedroWorks subscriptions, the MRR formula, and the
  daily renewal sweep that publishes `SubscriptionRenewalDue` 90 days out.
- **`AccountViewService`** — the 360, assembled from panels that other modules
  register.

Routes: `/accounts`, `/accounts/:id` (`?view=full` for the 360),
`/accounts/:id/{panels/:key,children,shares,engagements}`, `/contacts`,
`/contacts/consent-report`, `/contacts/:id/{consent,contactable}`,
`/contacts/roles`, `/subscriptions`, `/subscriptions/quote`.

### `pipeline` — FR-04, FR-09.5

- **`OpportunityService`** — the record, `amount_base` snapshotted with its FX
  rate, the list, and the Stale Deals view measured against each stage's own
  `stagnation_days` (14 services, 7 MedroWorks trial).
- **`StageService`** — gated moves. A refusal carries the **whole** list of what
  is missing: required fields and unticked exit-checklist items together. Every
  move writes `opportunity_stage_history` with the hours spent in the stage it
  left, and closing generates the FR-04.9 handoff summary.
- **`LineItemService`** — FR-04.8. Adding a line item derives `amount` and sets
  `amount_locked`, which is what `update` reads to refuse a manual amount;
  removing the last one unlocks it.
- **`BoardService`** — the Kanban board, every stage with its cards and totals.
- **`ForecastService`** — weighted pipeline by month or quarter, commit versus
  upside, and quota attainment with the manager roll-up.
- **`CatalogService`** — the minimal `product` and `competitor` tables FR-04.8
  and FR-04.5 need.

Routes: `/opportunities` (+ `/stale`), `/opportunities/:id/{stage,
stage-requirements,history,handoff,line-items}`, `/pipelines/:key/board`,
`/forecast`, `/quotas` (+ `/attainment`), `/admin/pipeline/{products,
competitors}`.

### The two ports, and why they exist

`account` needs opportunities for its 360 and its roll-up; `pipeline` needs
contacts for its handoff. Left as direct imports that is a module cycle, and
ADR-01's boundaries would have been enforced in one direction only.

So the dependency runs **one way** — `pipeline` imports `account`, the way an
opportunity carries an `account_id` — and the other direction is inverted
through two ports bound in `bootstrap/ports.module.ts`:

- **`ACCOUNT_PANELS`** (declared by `account`, implemented by `pipeline`) — the
  360's opportunities tab and the open-deal roll-up. Day 4's `activity` module
  registers a `timeline` provider into the same array and the 360 gains a tab
  with no change to `account` at all.
- **`TASK_CREATOR`** (declared by `pipeline`) — FR-04.9's onboarding tasks.
  Tasks belong to `activity` (FR-05.4), so today the binding records the
  requested set on the handoff summary and returns no ids. Deliberately not a
  fake success: an invented task id would be a dangling reference the moment
  real tasks exist.

### Database

Eleven migrations. This task added `account_full` (sharing, consent,
subscriptions, engagements, opportunity contact roles) and
`pipeline_opportunity_full` (line items, splits, stage history, quotas,
competitors, products, the close-evidence constraints and the stage/pipeline
trigger).

---

## The seeded rules

### Assignment (FR-02.7) — first match wins, in `position` order

| Pos | Rule | Line | Territory | Source | Strategy | Cap |
|---|---|---|---|---|---|---|
| 1 | MedroWorks trial sign-ups to Customer Success | any | any | MedroWorks Trial | round_robin | — |
| 2 | MedroWorks — India round robin | medroworks | India | any | round_robin | 50 |
| 3 | MedroWorks — UAE round robin | medroworks | UAE | any | round_robin | 50 |
| 4 | Services — India round robin | services | India | any | round_robin | 50 |
| 5 | Services — UAE round robin | services | UAE | any | round_robin | 50 |
| 99 | Everything else — round robin | any | any | any | round_robin | 100 |

Rule 1 is the FRD's "ownership by source" case and sits above the territory
rules because a trial sign-up is a different motion from an outbound lead.
Position 99 exists so an unroutable lead still gets an owner: a lead nobody owns
is a lead nobody touches, and the SLA clock runs either way.

### Scoring (FR-02.9) — FRD Appendix B, each bucket capped at 50

| Bucket | Key | Points | Condition |
|---|---|---|---|
| icp | employee_count_band | 20 | `cf.employee_count` between 50 and 500 |
| icp | target_industry | 10 | `cf.industry` in IT services, manufacturing, BFSI, retail, healthcare |
| icp | territory_in_ae | 10 | `territory_code` in IN, AE |
| icp | decision_maker_contact | 10 | `authority` present |
| engagement | email_reply | 15 | event `email_reply` |
| engagement | meeting_booked | 20 | event `meeting_booked` |
| engagement | trial_activated | 20 | event `trial_activated` |
| engagement | email_open | 2 (cap 10) | event `email_open` |
| engagement | pricing_page_visit | 5 | event `pricing_page_visit` |
| engagement | unsubscribe | −50 | event `unsubscribe` |

`unsubscribe` at −50 is the Appendix B value, and with the bucket floored at 0
it zeroes engagement without touching the ICP half — a lead that opted out is
cold, not disqualified as a company.

### SLA (FR-02.8) and the source taxonomy (FR-02.3)

| Pos | Policy | Source | First touch |
|---|---|---|---|
| 1 | MedroWorks trial sign-up | MedroWorks Trial | 60 business minutes |
| 2 | Inbound website | Website | 120 |
| 3 | Inbound email | sales@ email | 120 |
| 4 | Inbound (any) | Inbound | 120 |

Outbound, Partner, Marketplace, Referral and Event have no policy on purpose —
FR-02.8 sets SLAs on *inbound* response, and an outbound lead is governed by the
sequence cadence. There is a test that says so.

| Source | Sub-sources |
|---|---|
| Inbound | Website, sales@ email |
| Outbound | Apollo India, Apollo UAE, LinkedIn |
| Partner | Databricks, SAP BTP, Snowflake |
| Marketplace | Clutch, GeM, Upwork |
| Product | MedroWorks Trial |
| Referral, Event | — (admin-addable) |

---

## What is proven, and by which test

119 unit tests and 216 integration tests, the latter against real PostgreSQL 16
and Redis 7 via Testcontainers.

Carried forward: tenancy and RLS, outbox fan-out and exactly-once effects,
inbound idempotency (FR-10.2), migration immutability, and the whole of FR-01
and FR-12.4 from the previous two tasks.

Added this task, one test per acceptance criterion, each named by its FR ID —
`grep -rn "FR-02.7" server/test` finds them. Highlights rather than the full
list:

| FR | What the tests pin down |
|---|---|
| FR-02.1 | Each mandatory rule refused separately, with the failing field named so a form can attach the error; an unparseable email is a *different* error from a missing one |
| FR-02.3 | Two levels only, sub-sources point at a parent, `campaign` is one free-text field and not a UTM table |
| FR-02.4 | All four strategies; a free-email domain never becomes a key; a different person at the same company is not a fuzzy match; Create-anyway is manager-only |
| FR-02.5 | Survivorship takes only the chosen fields, children re-parent, the losing id redirects, both ids audited, a merged lead cannot merge again |
| FR-02.6 | `New → Converted` blocked; Unqualified needs a reason *and the database agrees*; Nurture stores its revisit date |
| FR-02.7 | 30 leads across 3 reps assign 10 each; a capped rep is skipped; first match wins; every assignment names its `rule_id` |
| FR-02.8 | The deadline uses business hours, not wall clock; an owner touch clears the timers; a touched lead cannot then breach; outbound has no SLA |
| FR-02.9 | Buckets cap independently; the email-open cap holds; an unknown operator scores zero rather than throwing |
| FR-02.11 | All six built-in views; `$me` resolves to the caller; an invalid saved filter is refused at save time; a personal view is not visible to another user |
| FR-02.12 | Qualified is blocked until all four BANT fields are set; the snapshot on the opportunity does not move when the lead is edited afterwards |
| FR-02.13 | A second lead from the same domain attaches to the existing account; converting twice is refused; the amount converts to INR with the rate snapshotted |
| FR-02.14 | Claiming a job twice returns null, so a retry is safe; partial failures are recorded per record |
| FR-02.16 | A honeypot submission is accepted but never becomes a lead; per-form routing skips the assignment rules |
| FR-01.4 | The IDOR tests now run against the **real** `lead` table — `stub_lead` is dropped |

Added this task:

| FR | What the tests pin down |
|---|---|
| FR-03.1 | A domain collision returns a merge suggestion; proceeding past it does not steal the domain from the account that already answers for it; `www.` and case fold to the same company; a cyclic hierarchy is refused |
| FR-03.2 | A contact needs an account, or creates one inline; a phone is stored E.164 however it was typed; an address already on another contact is refused *naming it* |
| FR-03.4 | A rep cannot read another team's account; a share makes it visible **without** making it writable, and it appears in the list query rather than only by id; a territory change is stamped |
| FR-03.5 | Each pricing rule at its boundary — the floor, the break exactly at 150, the founding flat rate beating the floor; a second live subscription is refused; the renewal deal lands at Upcoming in the renewal pipeline |
| FR-03.7 | Outreach is refused with **no basis recorded**, refused after unsubscribe, and allowed on the phone when only email was withdrawn |
| FR-14.3 | The consent report carries channel, basis, source and timestamp per contact |
| FR-04.1 | A move is refused with the *list* of missing items; a cross-pipeline stage is refused by the **database trigger**, not only the service |
| FR-04.2 | `amount_base` is snapshotted with its rate; an unknown currency is refused rather than treated as INR; a probability override survives the next stage move |
| FR-04.3 | Every stage appears, empty ones included; a rep sees neither another owner's card nor its value in the column total |
| FR-04.4 | Stale at 14 days services / 7 days MedroWorks trial; an `ActivityLogged` event clears the flag |
| FR-04.5 | Closed Won without evidence is refused by the service *and* by `chk_opp_won_evidence`; Closed Lost needs reason **and** competitor |
| FR-04.8 | Line items derive the amount and lock manual editing; removing the last one unlocks it |
| FR-04.9 | The handoff summary carries commercials, line items and contact roles; a MedroWorks win requests the three onboarding tasks, a services win requests none |
| FR-09.5 | Attainment is closed-won against target; re-stating a quota corrects it rather than doubling it; a team quota rolls up its members |

**The three the task named specifically.** The board plan has no sequential scan
at 20k open deals; a cross-pipeline stage move is refused by the trigger; and a
repeated `SubscriptionRenewalDue` does not create a second renewal deal — which
matters because the sweep *deliberately* republishes every day inside the
90-day window, so a worker outage is recoverable and the consumer's open-deal
check is the only thing standing between that and duplicate deals.

### FR-04.3 / NFR-01 — the Kanban board at 20k open deals

```
Board p95 179.8ms (median 97.3ms) over 10 samples at 20000 open deals
Forecast 106.5ms at 20000 open deals
```

Budget is 2 s, and the timing is the less interesting half. The plan assertions
are what caught a real defect — see below — and what will catch the next one.

### NFR-01 — the My Leads list at 50k leads

`lead-performance.integration.test.ts` seeds 50 000 leads and measures:

```
My Leads p95 34.7ms (median 30.2ms) over 20 samples at 50000 leads
Hot p95 36.9ms at 50000 leads
Page 1 27.0ms, page 20 36.0ms
```

Budget is 2 s. The margin is large enough that a number alone would not prove
much — a seq scan on 50k rows is also fast — so the test additionally asserts on
`EXPLAIN` output that the plan is `Index Scan using idx_lead_owner on lead` and
that no `Seq Scan` appears. That assertion is what actually fails if someone
reorders the index later.

---

## Decisions taken this task

**The dependency between `account` and `pipeline` runs one way, and the other
way is a port.** The natural direction is the one the data takes: an opportunity
carries an `account_id`, an account carries nothing pointing back. So `pipeline`
imports `account`, and the two things `account` needs from `pipeline` — the 360's
opportunities tab and the hierarchy roll-up — arrive through
`AccountPanelProvider`, which `account` declares and the composition root binds.
The alternative was a module cycle that `eslint-plugin-boundaries` would have
allowed (both sides import public barrels) and that nobody would have noticed
until it had to be untangled.

**`opportunity_contact_role` belongs to `account`, per TAD 3.3.** It looks like
a pipeline table and it is not: it answers "who at this company is on this deal",
which is a contact question asked of a deal. `pipeline`'s handoff summary reads
it through `ContactService.contactRolesFor` rather than joining to it.

**A stage must belong to its pipeline, and a trigger says so.** `stage_id` and
`pipeline_id` are separate columns, so nothing in the schema stopped a Services
deal sitting at a MedroWorks stage — a board query would simply have lost it. A
composite foreign key would have needed a redundant unique index and would still
not survive a stage being re-parented. The trigger states the rule once and
enforces it on every write path, including a hand-run `UPDATE` in psql, which is
exactly what the test asserts.

**Close evidence is checked twice, on purpose.** The service returns a
field-level list of what is missing (FR-04.5 needs that for the close dialog);
`chk_opp_won_evidence` and `chk_opp_lost_competitor` refuse the row regardless.
The service check is for the user; the constraint is for every path that is not
the service.

**MRR is stored with the inputs that produced it.** FR-03.5 makes MRR a reported
figure and FR-09.2 aggregates it, so a price change must not silently restate
last quarter. The row keeps `mrr` and the `rate_per_employee` behind it —
exactly as an opportunity keeps its `fx_rate`. The volume-break rate itself is
an assumption and is recorded as open question Q10.

**The renewal sweep publishes; it does not create.** The renewal opportunity is
`pipeline`'s row, so `account` may not write it (ADR-03). The sweep also
republishes every day inside the 90-day window rather than only on the exact
day: a worker that was down for two days would otherwise skip those renewals
entirely, and a missed renewal is the failure FR-03.5 exists to prevent. The
consumer's "skip if a renewal deal is already open" check is what makes the
repetition harmless — and it cannot rely on `processed_event` alone, because
each republished event legitimately has its own id.

**Consent is current state plus the audit trail, not a second history table.**
`contact_consent` holds one row per (contact, channel) with its lawful basis,
source and timestamp; the change history is `audit_event`, which is append-only,
has no UPDATE grant and already records before/after (FR-14.1). A second history
table here would be evidence we then had to protect ourselves. The booleans on
`contact` stay as a denormalised copy maintained in the same transaction,
because every send decision and every list query reads them.

**New audit verbs were mapped onto the existing vocabulary rather than added.**
A share is a `permission` event; a consent change and a stage move are `update`s
whose `after` carries the detail. FR-14.1's action list is closed, and a verb
only one module understands is not a trail anyone can query.

## Bugs found and fixed this task

1. **The board fetched every open deal in the pipeline.** The first version was
   one pass with window functions, ranking cards per stage in the application.
   At 20k open deals the planner correctly chose a sequential scan — the query
   asked for every row — and 20k rows crossed the wire to render 50 cards a
   column. Split into an aggregate for the totals and a `LATERAL` top-N per
   stage for the cards, both now index-driven. **The timing test passed the
   whole time**; only the plan assertion caught it, which is the argument for
   writing plan assertions at all.
2. **`in` / `nin` were broken on every non-text column, system-wide.** The
   shared list DSL bound the value list straight into the template, which
   Drizzle expands into a record — so `CAST(record AS uuid[])` (42846), and
   without a cast `uuid = ANY(text[])` (42809). `owner_id:in:…`,
   `stage_id:in:…`, any uuid or numeric or date filter on any list in the
   system, was an error rather than a result. Now built as
   `ARRAY[$1, $2]::<type>[]` with the type taken from the schema. Three unit
   tests pin it.
3. **The Stale Deals index could not serve its own query.** `idx_opp_stale` was
   on `last_activity_at`, but the query orders by
   `coalesce(last_activity_at, stage_entered_at)` — a deal nobody has touched
   since it arrived has no last activity at all, and those are precisely the
   ones the list exists to surface. Moved to an expression index on the
   `coalesce`.
4. **`uniqueDomain()` in the test fixture was not unique.** It used
   `newId().slice(0, 12)`, and the first 12 characters of a UUIDv7 are its
   millisecond timestamp — two calls in the same millisecond produced the same
   "unique" value. It surfaced as an account created with no domain row, because
   the insert hit `ON CONFLICT DO NOTHING`. Now takes the random tail. The lead
   fixture had the same latent defect and was fixed with it.

Three test-isolation defects were also fixed, all the same shape as the FR-02.7
one: assertions that quietly assumed this suite was alone in the database. The
fan-out test assumed an empty outbox (it now drains until its own row settles
and compares deltas); the board tests asserted an exact stage count that the
admin suite can legitimately change; and an RBAC manager-scope assertion listed
every lead any other file had created. Each was a statement about the scheduler
rather than about the thing under test.

## Known gaps

- **No OpenAPI document.** 103 routes now, and `packages/api-client` still has
  nothing to generate from. This is the largest piece of infrastructure debt and
  it grows with every route.
- **Zod schemas are still not in `packages/shared`.** Account, contact and
  opportunity DTOs live in their modules' `dto/`, so "one definition, two
  consumers" holds on the server only.
- **`TASK_CREATOR` has no real implementation.** A MedroWorks win records the
  onboarding tasks it wants on the handoff summary and creates none. Day 4.
- **The 360 has three empty tabs by design** — timeline, quotes, documents —
  waiting on FR-05, FR-07 and FR-15. Each is one provider registration away.
- **`SlaBreached` still has no consumer**, and `EngagementRecorded` still has no
  producer. Both wait on FR-08 and FR-05 respectively.
- **Deal splits are a table with no behaviour** (FR-04.7, P1).
- **No mail adapter**, so nothing notifies an owner about a renewal deal that
  has just appeared in their pipeline.
- **No CI run yet.** The integration suite is now ~4 minutes with two
  performance seeds (50k leads, 20k deals), which is worth knowing before it
  runs on every push — the two perf files are the obvious candidates for a
  nightly job rather than a per-PR one.

## Next task

**FR-05 — activities, tasks and follow-ups.** Five things already built are
waiting on it, which is more than were waiting before:

1. `ActivityLogged` clears an SLA timer (FR-02.8), stamps
   `account.last_activity_at` (FR-03.3) and clears the deal stagnation flag
   (FR-04.4). All three handlers exist and are tested by driving the event by
   hand; none has ever been driven by a real activity.
2. `TASK_CREATOR` binds to the real task service, and FR-04.9's onboarding set
   stops being a record of intent.
3. The 360's timeline tab registers as an `AccountPanelProvider`.
4. Merge re-parents activities and tasks by UPDATE and still has nowhere to move
   them to.
5. `EngagementRecorded` gets a producer, so the engagement half of the lead
   score (FR-02.9) starts moving on its own.

After that, FR-06 sequences — which is the first real caller of
`ContactService.assertContactable`, and therefore the first time FR-03.7's gate
is enforced on a live send path rather than in a test.
