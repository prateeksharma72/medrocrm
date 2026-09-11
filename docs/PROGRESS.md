# Progress

Running record of what exists, what is proven, and what is next. Updated at the
end of every task, in the same commit as the work.

`docs/requirements-index.md` is the FR coverage record and stays authoritative
for requirement status. This file covers the things that have no FR: the
foundation, the decisions taken while building it, and what remains unproven.

Last updated: 2026-09-11 — end of "FR-05, FR-08, FR-13 and FR-14: activities, automation, notifications, audit".

---

## Status at a glance

| Area | State |
|---|---|
| Monorepo scaffold | Done |
| Shared kernel | Done — security principal, list query, custom fields, audit writer, business hours |
| Migrations 0001–0015 | Done, apply cleanly to an empty database |
| Nest bootstrap (web + worker) | Done, both roles boot; 132 routes mapped |
| Module boundary enforcement | Done, failure demonstrated |
| MVP scope | Recorded in CLAUDE.md as law; cut FRs marked `DEFERRED` |
| `identity` (FR-01.1/.4/.5/.6) | Done |
| `admin` (FR-12.4, FR-16.1 subset) | Done |
| `lead` (FR-02) | Done for the MVP subset — see the index for the four `WIP` rows |
| `account` (FR-03) | Done for the MVP subset — 360 view, hierarchy, sharing, consent, subscriptions |
| `pipeline` (FR-04, FR-09.5) | Done — board, gated stage moves, line items, forecast, quotas, handoff |
| `activity` (FR-05) | Done — timeline, calls, notes, attachments, tasks, playbooks |
| `automation` (FR-08 subset) | Done — typed rules, execution log, dry run |
| `notification` (FR-13.1/13.2) | In-app (SSE) and email digest; push and Slack cut |
| `audit` (FR-14.1/14.2) | Done — searchable log, field history, 3-year retention |
| Other feature modules | Not started |
| Web SPA | Empty scaffold |

**Tests: 181 unit + 381 integration, all passing.** The three performance tests
(50k leads, 20k open deals, 500k activities) are part of the integration run,
not separate benchmarks.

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

### `activity` — FR-05

- **`ActivityService`** — the unified timeline. `activity` is partitioned
  monthly by `occurred_at`, and a page is a **UNION of two index-driven
  halves**: rows that belong to the record directly, and rows reached through
  `activity_link` (a call with a contact is also a call about their account).
  Composing that as `OR EXISTS` would cost the index.
- **`TaskService`** — tasks, reminders as durable rows, and an RRULE subset.
  Completing a task can log its activity in the same transaction, and creates
  the next occurrence when the task recurs.
- **`PlaybookService`** — offsets resolved as **business days in the assignee's
  calendar**, so "day 2" of a Thursday cadence is not Saturday.
- **`NoteService`** — DOMPurify on the server, @mentions resolved against real
  users, pinning.
- **`AttachmentService`** — presigned PUT/GET against S3 (MinIO locally); bytes
  never pass through the API tier.

Routes: `/activities/timeline/:relatedType/:relatedId`, `/activities/calls`,
`/activities/meetings`, `/activities/notes`, `/activities/attachments`,
`/tasks`, `/tasks/:id/complete`, `/playbooks`, `/playbooks/apply`.

### `automation` — FR-08, MVP subset

A typed trigger, an equality filter over a closed set of keys, and a typed
action. No expression language and nothing a user authors that gets evaluated,
which is why ADR-07 is trivially satisfied rather than carefully defended.

`uq_automation_execution (rule_id, event_id)` is both the execution log FR-08.3
asks for and the idempotency guard — one place, so the two cannot disagree.
`processed_event` already stops an event being consumed twice by the group, but
it cannot help with an event that legitimately arrives more than once, and the
renewal sweep republishes daily by design.

Routes: `/admin/automation/rules`, `/admin/automation/rules/:id/enabled`,
`/admin/automation/dry-run`, `/admin/automation/executions`.

### `notification` — FR-13.1, FR-13.2

In-app over SSE (one Redis channel per user, so a worker's write reaches a
browser on another web instance) and email through a `MailSender` adapter. A
preference row is an **override**; its absence means the catalogue default
applies, so adding a notification type never needs a back-fill.

Urgency decides the digest, not the channel: an SLA breach and an @mention are
emailed at once, everything else waits fifteen minutes and arrives as one
message.

Routes: `/notifications`, `/notifications/stream`, `/notifications/unread-count`,
`/notifications/read`, `/notifications/preferences`.

### `audit` — FR-14.1, FR-14.2

Read-only. The writer stays in the shared kernel because an audit entry must
commit with the change it records. Field history is derived from the
`before`/`after` pairs already stored. Retention is a partition DROP, run by
`activity`'s maintenance job — one schedule for one operation.

Routes: `/admin/audit`, `/admin/audit/field-history/:objectType/:objectId`.

### Partitioning, and the boot guard

`activity` and `audit_event` are partitioned monthly. A job keeps three months
ahead; a **startup check refuses to boot** when the current month is missing.

The second guard is the important one. An INSERT with no matching partition is
an error, so a database that rolls into an unprovisioned month stops accepting
activity at midnight on the 1st — a cron problem presenting as a total outage,
with an error message ("no partition of relation activity found for row") that
does not read like a scheduling problem at 2 a.m. A deployment that fails with a
readable sentence is a far better outcome.

The maintenance job runs on the **migrate** pool: creating a partition is DDL
and `crm_app` holds no CREATE on the schema by design (TAD 3.9).

### The two ports, and why they exist

**Both ports declared on Day 3 now have real implementations, and neither
declaring module changed a line to get them.** `activity` fills the 360's
timeline tab and creates FR-04.9's onboarding tasks — which until today were
recorded on the handoff summary and never created. That is the test of whether
a seam was real.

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

Fifteen migrations. This task added `activity_core` (the partitioned `activity`
table, links, tasks, reminders, playbooks, notes, attachments),
`automation_rules`, `notification_core` and `activity_seed` (the call-outcome
and task-type picklists, two playbooks and six automation rules).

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

### Automation rules (FR-08) — first match wins, in `position` order

| Trigger | Pos | Rule | Filter | Action |
|---|---|---|---|---|
| `lead.created` | 1 | MedroWorks trial → Customer Success | source `product`, sub-source `product_medroworks_trial` | assign (role round robin) |
| `lead.created` | 2 | MedroWorks trial → trial playbook | sub-source `product_medroworks_trial` | apply_playbook `medroworks_trial` |
| `lead.created` | 3 | Any inbound source → inbound playbook | source `inbound` | apply_playbook `inbound_follow_up` |
| `deal.idle` (14 d) | 1 | Idle deal → task for the owner | — | create_task, due in 1 day |
| `deal.idle` (14 d) | 2 | Idle deal → tell the manager | — | notify manager |
| `lead.sla_breached` | 1 | SLA breached → tell the manager | — | notify manager, urgent |

`assign` names a **role**, not a person: a rule that names a user stops working
the day they leave, and that failure is silent.

### Playbooks (FR-05.5)

| Playbook | Steps | Business-day offsets |
|---|---|---|
| Inbound follow-up | Call · intro email · second call · LinkedIn · final attempt | 0, 1, 3, 5, 7 |
| MedroWorks trial | Welcome call · guided setup · usage check-in · conversion | 0, 2, 5, 10 |

The MedroWorks cadence is the FRD's day 0 / 2 / 5 / 10. Both resolve against the
assignee's territory calendar, so no step lands on a Sunday or at 02:00.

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

Added this task:

| FR | What the tests pin down |
|---|---|
| FR-05.1 | Newest first, 50 a page, a cursor that never repeats a row; type and user filters; one activity on two timelines through a link; a system entry flagged with a NULL actor; a redelivered event writing no second entry |
| FR-05.2 | Outcome and duration recorded; logging a meeting publishes `EngagementRecorded`; a **system** meeting does not |
| FR-05.3 | `<script>` and `onerror` stripped; a `javascript:` href stripped while a real link survives; a note that is only markup refused; @mentions resolved against real users and carried on the event; pinned notes sort first |
| FR-05.3 | The storage key is generated, never taken from the filename (`../../other-tenant/contract.pdf` cannot escape); SVG refused; 30 MB refused |
| FR-05.4 | Overdue computed not stored; reminders as rows; the sweep fires once however often it runs; completing writes task and activity together; recurrence clamps at month end **and recovers to the 31st**; COUNT stops the chain |
| FR-05.5 | The two seeded playbooks match the FRD's offsets; applying creates one task per step; applying twice is refused rather than duplicated |
| FR-08 | A rule fires only when every filter matches; a skip records *which* filter failed; an unresolvable fact is a mismatch, never a match; a redelivered event does not fire a rule twice; a dry run writes nothing |
| FR-13.1 | A redelivered event does not notify twice; an @mention is urgent and emailed at once; every channel off means no row at all; the digest collapses a burst into one email and never sends it twice |
| FR-14.1 | Searchable by object, actor and date range, with cursor paging |
| FR-14.2 | Field history shows what changed, by whom, and can be narrowed to one field |
| FR-04.9 | The `TaskCreator` port now creates real tasks where the Day 3 stand-in returned empty strings |
| FR-03.3 | The 360's timeline tab returns the account's activity |
| TAD 3.1 | Maintenance keeps three months ahead and is idempotent; a **detached** partition reads as missing, not present |

**The four the task named specifically.** The timeline plan has no sequential
scan at 500k activities across six partitions; the boot guard refuses a missing
current partition; recurrence crosses the month end correctly; and an automation
rule does not double-fire on a redelivered event.



From Day 3, still passing: the board plan has no sequential scan at 20k open
deals; a cross-pipeline stage move is refused by the trigger; and a repeated
`SubscriptionRenewalDue` does not create a second renewal deal.

### FR-05.1 / NFR-01 — the timeline at 500k activities, six partitions

```
Timeline p95 233.4ms (median 133.2ms) over 10 samples at 500000 activities
Page 1 121.3ms, page 10 200.6ms
```

Budget is 2 s. As with the board, the plan assertions are the real test: no
`Seq Scan on activity`, an index scan on the partition-local
`activity_<month>_tenant_id_related_type_related_id_occurred_idx`, and a
date-bounded query that does not touch last quarter's partitions at all.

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

**A system timeline entry has no actor, and that carries behaviour.** FR-05.1
wants system entries visually distinct, which a flag would satisfy. The reason
`user_id` is also NULL is FR-02.8: an `ActivityLogged` by the *owner* clears the
SLA timer, so a stage-change entry that carried an actor would stop the clock on
a lead nobody had called.

**The timeline page is a UNION, not an OR.** An activity belongs primarily to
one record and secondarily to others through `activity_link`. Expressing that as
`OR EXISTS (...)` reads better and costs the index; two queries that each use
one, merged over 50 rows, does not.

**Notes are sanitised on the server.** A client-side sanitiser protects only the
client that ran it, and this body is stored and rendered in everyone else's
browser. The allow-list is formatting and links; `javascript:` and `data:` hrefs
are stripped, and `<svg>` is not an accepted attachment type either — it is a
script container that browsers render.

**Attachments are presigned in both directions.** Relaying 25 MB through the API
tier would occupy a request worker for the length of the transfer and buy
nothing. The declared type and size are part of the signature, so the allow-list
and the cap are enforced by the bucket rather than trusted of the client — and
the storage key is generated, never derived from the filename, because a
filename in a key is a path-traversal bug in the bucket.

**The next occurrence of a recurring task is created on completion**, not by a
nightly scheduler walking every recurring task. The chain is real rows linked by
`recurrence_parent_id`, so COUNT is a `count(*)` rather than a decrementing
counter that can drift. Month-end is anchored on the *first* occurrence: the
31st clamps to 28 February and then comes back to 31 March, where computing from
the previous occurrence would leave it on the 28th forever.

**Automation is typed rules, and that is what satisfies ADR-07.** With no
expression language there is nothing to evaluate and no sandbox to get right. A
trigger the engine cannot fire, or a filter key nothing populates, is refused at
save time — because both are rules that silently never run, which is worse than
a rule that cannot be saved.

**An unresolvable fact counts as a filter mismatch.** Treating unknown as
matching would make a filter silently permissive, and the failure mode is a
hundred leads assigned to the wrong person overnight. The dry run reports which
key failed, so "why did this not fire" has an answer rather than a shrug.

**The automation execution log IS the idempotency guard.** One unique index on
`(rule_id, event_id)` does both jobs, so the audit trail and the guard cannot
disagree. `processed_event` is not enough on its own: the renewal sweep
republishes daily by design, so the same subscription legitimately produces many
events with different ids.

**A notification preference row is an override, not a setting.** Its absence
means the catalogue default applies. A row per (user × event × channel) would
need back-filling every time a notification type is added, and the day someone
forgets, a whole category stops being delivered silently.

**The digest marks rows sent before the email goes out.** A crash between the
two sends a duplicate at worst; marking afterwards would lose the notification
entirely on the same crash. A duplicate email is a nuisance, a missed SLA
escalation is the failure FR-02.8 exists to prevent.

**Field history is derived, not stored.** Every `update` entry already carries
`before` and `after`. A `field_history` table would be a second copy of the same
facts that could disagree with the first — and the audit log is the copy with no
UPDATE grant.

**Partition maintenance runs on the migrate pool.** Creating a partition is DDL,
and `crm_app` deliberately holds no CREATE on the schema (TAD 3.9). Discovered
the direct way: the job failed with "permission denied for schema public" the
first time a test ran it.

## Bugs found and fixed this task

**1. Every scheduled sweep in the system was inert.** This is the significant
one, and it predates today's work.

A background job has no request and therefore no tenant scope. Each sweep read
its work with `unsafeCrossTenant` — "find rows across tenants, then process each
in its own scope" — but that helper uses the ordinary `crm_app` pool, and every
business table is FORCE RLS with a policy keyed on `app.tenant_id`. Outside a
scope that policy evaluates to NULL, so the query returns **zero rows with no
error**.

So: SLA breaches never fired. Nurtured leads never reopened on their date.
Renewal opportunities were never created. Each of those had tests, and each test
called the inner method *inside* a tenant scope — `publishDueRenewals(tx)`,
`dueTimers()` — so the hole was invisible from the suite. It surfaced only
because the Day 4 reminder sweep was the first one tested through its outer
entry point.

Fixed by inverting the shape: `TenantDirectory` (kernel, fed from config)
enumerates tenants, each sweep opens a real scope with `runAsSystem`, and the
queries are ordinary RLS-protected reads. `unsafeCrossTenant` now survives in
one legitimate place — the webhook's API-key lookup — and in DDL, which is not
RLS'd at all.

**2. @mentions never notified anyone.** `NoteService` put the mention list in
`activity.metadata`, and `ActivityLogged` published a fixed payload that did not
include it — so the notification handler, which reads `payload.mentions`, saw
nothing. The whole chain was a no-op that nothing failed on. Mentions are now
lifted onto the payload, because they are a fact a consumer acts on rather than
detail it might display.

**3. `FOR VALUES` cannot take a bound parameter.** Partition creation passed the
bounds as `$1`/`$2`; PostgreSQL rejects that outright, because `FOR VALUES` is
DDL grammar rather than an expression. The maintenance job would have failed on
the first month it actually had to create one.

**4. The partition check confirmed existence, not attachment.** `ALTER TABLE …
DETACH PARTITION` leaves the table behind as an ordinary one, so a check against
`pg_class` reported a detached partition as present — while it silently received
no rows, which is precisely the state the boot guard exists to catch.

## Known gaps

- **No OpenAPI document.** 132 routes now, and `packages/api-client` still has
  nothing to generate from. This is the largest piece of infrastructure debt and
  it grows with every route.
- **Zod schemas are still not in `packages/shared`.**
- **No virus scanning on attachments.** Deliberately deferred; the seam is
  `AttachmentService`. These files are downloaded by staff, so it is worth being
  explicit that nothing inspects them today.
- **Notifications ship two of four channels.** Browser push and Slack are cut;
  `ChatNotifier` stays an interface with no implementation. FR-13.3's quiet
  hours are not built.
- **`TenantDirectory` is fed from config**, which is honest for v1 (FRD 2.4:
  Medro only) but is the thing to revisit for Phase 3 multi-tenancy. Every
  caller already iterates, so the change is the constructor argument.
- **SSE has no reconnect/backfill story.** A client that drops a connection
  misses whatever was published while it was away; the unread count and list
  cover it, but there is no "events since id" replay.
- **The automation `assign` round robin is time-based**, not counter-based. The
  lead module owns the real counter round robin (FR-02.7); borrowing it here
  would have two systems fighting over one sequence.
- **No CI run yet.** The integration suite is now ~4.5 minutes with three
  performance seeds (50k leads, 20k deals, 500k activities). Those three files
  are the obvious candidates for a nightly job rather than a per-PR one.

## Next task

**Day 5 — quotes and proposals (FR-07), and the CSV import that FR-02.2 left
open.**

Three things already built are waiting on FR-07:

1. `product` exists as a minimal table precisely so line items had something to
   point at; FR-07's price book extends it rather than replacing it.
2. `OpportunityCreated` already fans out to `cg-quote`, which has no handlers.
3. The FR-04.9 handoff summary records commercials and line items — a quote is
   where those numbers should come from.

CSV import (FR-02.2) plugs into the `receive`/`process` seam the webhook already
uses, and `ImportCompleted` is already in the notification catalogue.
