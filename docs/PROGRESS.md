# Progress

Running record of what exists, what is proven, and what is next. Updated at the
end of every task, in the same commit as the work.

`docs/requirements-index.md` is the FR coverage record and stays authoritative
for requirement status. This file covers the things that have no FR: the
foundation, the decisions taken while building it, and what remains unproven.

Last updated: 2026-09-11 — end of "FR-02, lead capture and management".

---

## Status at a glance

| Area | State |
|---|---|
| Monorepo scaffold | Done |
| Shared kernel | Done — security principal, list query, custom fields, audit writer, business hours |
| Migrations 0001–0009 | Done, apply cleanly to an empty database |
| Nest bootstrap (web + worker) | Done, both roles boot; 61 routes mapped |
| Module boundary enforcement | Done, failure demonstrated |
| MVP scope | Recorded in CLAUDE.md as law; cut FRs marked `DEFERRED` |
| `identity` (FR-01.1/.4/.5/.6) | Done |
| `admin` (FR-12.4, FR-16.1 subset) | Done |
| `lead` (FR-02) | Done for the MVP subset — see the index for the four `WIP` rows |
| `account` / `contact` (FR-03.1/.2) | Thin — only what conversion writes |
| `pipeline` (FR-04.1, FR-04.2 subset) | Configuration done; `opportunity` is the conversion subset |
| Other feature modules | Not started |
| Web SPA | Empty scaffold |

**Tests: 119 unit + 216 integration, all passing.** The 50k-lead performance
test is part of the integration run, not a separate benchmark.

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

### `account`, `contact`, `opportunity` — deliberately thin

FR-02.13 has to write somewhere. These tables exist with the columns conversion
needs and nothing more; FR-03 and FR-04 extend them rather than rewrite them.

### Database

Nine migrations. This task added `lead_core` (the FR-02 tables, and the drop of
`stub_lead`), `account_core`, `pipeline_opportunity` and `lead_seed`.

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

**The inbound payload commits before it is processed.** The obvious shape —
land the event and process it in one transaction — loses the payload whenever
processing fails, which is exactly when you need it. `receive` commits the raw
body to `integration_inbound_event` and returns; `process` runs afterwards and
records its own failure against that row. A failed webhook is therefore visible
in the admin error list with the body that caused it, and retry is a real
replay, not a guess.

**Dedupe is one query, not four.** Four round trips would have been simpler to
read, but the duplicate check sits on the create path of every capture channel.
A single UNION over four strategies keeps it to one round trip and lets the
strategies be ranked in SQL.

**Blocking and warning duplicates are different things.** An exact email or
phone match blocks — it is the same person. A shared company domain does not:
three people at one company are three leads, and blocking there would make the
system unusable for exactly the accounts worth having. Domain and fuzzy matches
come back as candidates with Merge / Create-anyway.

**`dto/lead-status.contract.ts` exists because of a boundary rule.** The DTOs
needed the status list, and importing it from `internal/domain` would have put a
public file downstream of a private one. The contract lives in `dto/` and the
domain imports it — the dependency points the way the boundary allows.

**Conversion calls `account` and `pipeline` through their public services, in
one transaction.** ADR-03 says cross-module *writes* go through events, and an
eventually-consistent conversion is indefensible: FR-02.13 promises the user a
contact, an account and a deal when the button returns. The rule that survives
is the one that matters — no module touches another's tables. `createInTransaction` methods take the caller's transaction, exactly as the audit writer
does.

**Scoring conditions are data, interpreted by an allow-list.** ADR-07. An
unknown operator scores zero and is ignored rather than throwing, because a
rule an admin typed wrongly must not take down lead creation.

---

## Bugs found and fixed this task

All three were found by the new tests, not by review.

1. **`idx_lead_owner` could not supply the ordering.** It was
   `(tenant_id, owner_id, status, created_at DESC)`, so a My Leads query that
   does not filter on status had `status` between the equality columns and the
   sort column and fell back to a seq scan. Split into `idx_lead_owner`
   (no `status`) and `idx_lead_owner_status`. This is the defect the `EXPLAIN`
   assertion now guards.
2. **Unindexed referencing FK columns.** `lead.merged_into_id` and
   `opportunity.converted_from_lead_id` were not indexed, and Postgres does not
   index a referencing column automatically — so deleting a lead scanned every
   row of both tables to check the constraint. Invisible at test scale,
   fatal at 50k: the cleanup step timed out.
3. **Keyset pagination crashed on the second page.** `buildListQuery` passed
   the cursor string through Drizzle's `gt`/`lt`, which run it through the
   column's mapper and called `.toISOString()` on a string. Rewritten as raw
   SQL with an explicit `CAST(… AS <column type>)`. This was a shared-kernel
   defect that every module would have inherited.

Also worth recording: **score history needed an `id DESC` tiebreaker.**
`now()` is transaction-start time, so two history rows written in one
transaction share `created_at` and "the latest score" was ambiguous. UUIDv7
being time-ordered makes `id` the correct tiebreaker.

---

## Known gaps

- **No OpenAPI document.** Unchanged, and now blocking more: 61 routes exist
  and `packages/api-client` still has nothing to generate from. This is the
  next infrastructure item.
- **Zod schemas are still not in `packages/shared`.** The lead DTOs live in
  `lead/dto`, so the "one definition, two consumers" rule holds on the server
  only.
- **`SlaBreached` has no consumer.** It is published and tested; nothing
  escalates to a manager until FR-08 exists. This is why FR-02.8 is `WIP`.
- **`EngagementRecorded` is a consumer-side stub.** Scoring reacts to it
  correctly, but no module publishes one yet — activities (FR-05) will.
- **No mail adapter.** Still true, and now it also means an inbound lead's
  owner is never notified.
- **CSV import is not built.** Day 5. The `receive` / `process` seam it plugs
  into is.
- **No CI run yet.** `infra/github-actions/ci.yml` exists but has never
  executed. The integration suite is now ~4 minutes with the 50k seed, which
  is worth knowing before it runs on every push.

---

## Next task

**FR-05 — activities, tasks and follow-ups**, because three things already
built are waiting on it:

1. `ActivityLogged` is what clears an SLA timer (FR-02.8). The clearing path is
   tested through a direct call; it has never been driven by a real event.
2. `EngagementRecorded` feeds the engagement half of the score (FR-02.9).
3. Merge re-parents child rows by UPDATE and has nowhere to move activities and
   tasks to yet.

After that, FR-04.2 proper — the opportunity board — which turns the conversion
subset into the real deal record.
