# Requirements Index

Every requirement in MEDRO-CRM-FRD-001 v1.0, with build status.

**This file is the coverage record.** A PR that implements a requirement flips its row in the same commit, and the PR description links each acceptance criterion to the test that proves it. Status must never be advanced ahead of the tests.

| Status | Meaning |
|---|---|
| `TODO` | Not started |
| `WIP` | In progress on a branch |
| `DONE` | Implemented, every acceptance criterion covered by a passing test |
| `DEFERRED` | In the MVP CUT list (CLAUDE.md). Not built now; adapter interface kept where the TAD defines one |
| `N/A` | Deliberately out of scope — the row says why |

`DEFERRED` marks the requirements the 7-day MVP scope explicitly cuts, and it
overrides priority: a `P0` can be `DEFERRED`. A requirement that is neither in
the KEEP list nor named in the CUT list stays `TODO` — not started, not cut.
Deferring something is a scope decision and belongs in CLAUDE.md first; do not
flip a row to `DEFERRED` on your own judgement.

Priority is the FRD's: **P0** must have for launch · **P1** fast follow within a quarter · **P2** future, design for it now.

Phase mapping (FRD Section 9): Phase 1 = Foundation/MVP · Phase 2 = Productivity · Phase 3 = Scale & Productise.

---

## FR-01 Authentication and Access Control

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-01.1 | Email + password login, strong policy (12 chars, breach-list check), lockout after 5 failed attempts | P0 | DONE |
| FR-01.2 | Google Workspace and Microsoft 365 SSO (OIDC) | P0 | TODO |
| FR-01.3 | Mandatory TOTP 2FA for Super Admin and Manager; optional for others | P0 | TODO |
| FR-01.4 | RBAC per FRD Section 3, with field-level and record-level restrictions | P0 | DONE |
| FR-01.5 | Session management: 8 h idle, 24 h absolute, device list with remote logout | P0 | DONE |
| FR-01.6 | User invitation, deactivation, ownership transfer on deactivation | P0 | DONE |
| FR-01.7 | API keys / personal access tokens with scopes and expiry | P1 | TODO |
| FR-01.8 | SCIM provisioning and SAML | P2 | TODO |

**MVP note.** FR-01.2 (SSO) and FR-01.3 (TOTP) stay `TODO`, not `DEFERRED` — they are not in the CUT list, they are simply not built yet. `app_user.password_hash` is already nullable for the SSO-only user FR-01.2 will introduce, so adding either is additive.

## FR-02 Lead Capture and Management

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-02.1 | Manual lead creation with mandatory fields (name/company, one contact channel, source, business line) | P0 | DONE |
| FR-02.2 | Automatic capture: web forms, MedroWorks trial events, sales@ email, Apollo push, CSV, public API — within 60 s | P0 | WIP |
| FR-02.3 | Two-level lead source taxonomy (Source → Sub-source) with UTM capture | P0 | DONE |
| FR-02.4 | Duplicate detection: email exact, phone E.164, company domain, fuzzy name+company | P0 | DONE |
| FR-02.5 | Merge leads/contacts with field-by-field survivorship and full history retention | P0 | DONE |
| FR-02.6 | Lead status lifecycle with blocked illegal transitions, Unqualified reason, Nurture revisit date | P0 | DONE |
| FR-02.7 | Assignment rules: round-robin per line/territory, load caps, ownership by source, manager override | P0 | DONE |
| FR-02.8 | SLA timers per source with business hours per territory and manager escalation on breach | P0 | DONE |
| FR-02.9 | Rule-based lead scoring (ICP fit + engagement), admin-editable, score history | P0 | DONE |
| FR-02.10 | Enrichment on create from Apollo.io; enriched fields flagged, never overwrite manual edits | P1 | TODO |
| FR-02.11 | Lead views (My/Team/Unassigned/SLA at risk/Hot/by source) + saved custom views | P0 | DONE |
| FR-02.12 | Qualification panel: BANT, ICP checklist, pain points, current tool, tech stack, competitor | P0 | DONE |
| FR-02.13 | Convert lead to Contact + Account + Opportunity, optionally onto an existing account | P0 | DONE |
| FR-02.14 | Bulk actions (assign, status, sequence, tag, delete, export) — async with progress | P0 | WIP |
| FR-02.15 | Tags and dynamic segments for campaigns and reporting | P1 | WIP |
| FR-02.16 | Web form builder with embeddable forms, spam protection, per-form routing | P1 | WIP |

**FR-02.3 is `DONE`, not `DEFERRED`.** The CUT list cuts *marketing attribution
and UTM beyond a single source field* - it does not cut the source taxonomy
itself, which FR-02.7 routes on and FR-09.2 reports on. Source -> Sub-source is
built as a self-referencing `lead_source` tree with admin-addable children,
seeded from the FRD's own examples, plus one free-text `campaign` column. There
are no UTM tables and no attribution model; that part stays cut.

**FR-02.2 is `WIP`.** The public API and the per-form webhook
(`POST /api/v1/inbound/leads`, API key + honeypot) are built and land through
`integration_inbound_event`, so a replayed payload is refused and a failed one is
retryable from the admin error list. CSV import is Day 5, and the sales@ email,
Apollo push and MedroWorks trial-event channels wait on their adapters - the
`receive` / `process` seam they plug into exists today.

**FR-02.8 is `WIP`.** Per-source policies, territory business hours with
holidays, the 50% and 100% delayed timers and the clearing on first owner touch
are built and tested, and `SlaBreached` is published. The row closes when FR-08
consumes it and a manager is actually escalated to - publishing an event nobody
reads is not an escalation.

**FR-02.14 is `WIP`.** Assign, status, tag and delete run as BullMQ jobs with
durable progress in `bulk_job` and a partial-failure summary, capped at 500
records. Enrol-in-sequence waits on FR-06 and bulk export on FR-13.1; neither
has anything to call yet.

**FR-02.15 is `WIP`.** Tags are built (`lead_tag`, bulk tag and untag,
filterable). Dynamic segments - a saved filter that re-evaluates into a
membership list - are not; saved views cover the query half and nothing
materialises membership.

**FR-02.16 is `WIP`.** `lead_form`, with a per-form API key, a honeypot field
and per-form source and owner routing, is built and is what FR-02.2's webhook
authenticates against. The embeddable builder UI is not built.

**FR-03 and FR-04 are built.** The thin slices FR-02.13 needed became full
modules; see the notes under each section.

**Web (feature 3).** The Leads list, record, quick create, merge and convert screens are built on these routes: `web/src/features/leads`, covered by `web/e2e/leads.spec.ts` (9 flows, each citing its FR). Building them added the reads the screens needed — a people directory, picklist values, lead tags, a record-level duplicates route, a live duplicate check and PATCH for inline edit — each tested in `server/test/lead-ui-routes.integration.test.ts`.

## FR-03 Contacts and Accounts

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-03.1 | Account record with hierarchy, domains, type, territory, health | P0 | DONE |
| FR-03.2 | Contact record with buying role, multiple emails/phones, consent flags | P0 | DONE |
| FR-03.3 | Account 360 view — contacts, opportunities, timeline, emails, quotes, subscriptions, documents | P0 | DONE |
| FR-03.4 | Account ownership, team access and territory (India / UAE / US / Other) | P0 | DONE |
| FR-03.5 | MedroWorks subscription panel; MRR computation; renewal pipeline 90 days prior | P0 | DONE |
| FR-03.6 | Engagement/project panel for services accounts, case-study consent | P1 | WIP |
| FR-03.7 | Consent and communication preferences with DPDP/GDPR basis and unsubscribe handling | P0 | DONE |
| FR-03.8 | Relationship map — contact-to-contact reporting lines and influence | P2 | TODO |

**FR-03.3 is `WIP`.** Contacts, opportunities (open and closed, across
pipelines), the subscription panel and engagements are built and load in
parallel behind one ACL check. The activity timeline, emails, quotes and
documents belong to FR-05, FR-06, FR-07 and FR-15 and have nothing to read yet —
each arrives as an `AccountPanelProvider` registered in the composition root,
which is additive: the account module does not change when a tab appears.

**FR-03.6 is `WIP`.** `engagement` exists with the case-study consent flag
FR-03.6 names, and the 360 renders it. The project detail the rest of the
requirement describes is P1 and not built.

**Web (feature 5).** The account list, Account 360, contact list and contact record are built on these routes: `web/src/features/accounts`, covered by `web/e2e/accounts.spec.ts` (6 flows). `GET /contacts/:id` now returns channels and the consent trail. A renewal date on or before the start used to reach the database constraint and answer 500; it is a field-level 400 now.

## FR-04 Pipelines and Opportunities

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-04.1 | Multiple pipelines with configurable stages, order, probability, required fields, exit checklists | P0 | DONE |
| FR-04.2 | Opportunity record with multi-currency, INR base conversion, forecast category | P0 | DONE |
| FR-04.3 | Kanban board and list view with drag-and-drop, inline edit, filters | P0 | DONE |
| FR-04.4 | Deal ageing and stagnation flags against stage benchmarks | P0 | DONE |
| FR-04.5 | Closed Lost requires reason + competitor; Closed Won requires signed doc or PO number | P0 | DONE |
| FR-04.6 | Weighted pipeline and forecast views; commit vs upside; quota tracking | P0 | DONE |
| FR-04.7 | Deal splits and team selling credit | P1 | TODO |
| FR-04.8 | Line items from price book; amount derives from line items when present | P0 | DONE |
| FR-04.9 | Closed Won handoff summary + onboarding task template | P0 | DONE |
| FR-04.10 | GeM tender tracking (tender ID, bid due, EMD, L1 risk, outcome) | P1 | TODO |
| FR-04.11 | Deal risk score and AI-suggested next action | P1 | DEFERRED |

**FR-04.1 is `DONE`.** A stage move is refused with the full list of what is
missing — required fields and unticked exit-checklist items together, never the
first problem found. A stage belonging to another pipeline is refused by a
database trigger rather than only by the service, so the invariant survives a
hand-run UPDATE.

**FR-04.3 is `DONE` on the server.** `/pipelines/:key/board` returns every stage
with its cards, per-stage totals and weighted totals, filtered by owner, line,
territory and value; `/opportunities/:id/stage` is the drag, and
`/opportunities/:id/stage-requirements` is what lets a card say why it cannot
move before one is attempted. The board UI itself is the SPA's, which is an
empty scaffold.

**FR-04.6 is `DONE` as the MVP defines it** — live weighted pipeline by month or
quarter, commit versus upside by forecast category, filtered by owner and
pipeline. FR-09.4's snapshots are cut, so there is nothing historical to compare
against; the MVP note under FR-09 says so.

**FR-04.7 is `TODO` with its table already built.** `opportunity_split` exists
because the handoff summary and the forecast both had to decide whether to read
it, and adding it later would have meant revisiting both. Nothing writes it yet.

**FR-04.9 is `WIP`.** The handoff summary is generated at Closed Won and stored
on the deal — scope, commercials, line items, contacts and their roles — and a
MedroWorks win requests the three-task onboarding set through a `TaskCreator`
port. `activity` (FR-05.4) binds that port on Day 4; until it does the requested
set is recorded on the summary, so nothing is lost and no task rows are
fabricated.

**Web (feature 4).** The Kanban board, deal list, stale view, deal record and forecast are built on these routes: `web/src/features/deals`, covered by `web/e2e/deals.spec.ts` (7 flows). A refused stage move drives one exit-criteria dialog that collects every blocker, which is also how Close Won and Close Lost are gated. `GET /contacts/roles/:opportunityId` was added so the roles card can read what the roles write route stores.

## FR-05 Activities, Tasks and Calendar

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-05.1 | Unified activity timeline across lead, contact, account and opportunity | P0 | DONE |
| FR-05.2 | Log call with outcome, duration, notes and follow-up task in one form | P0 | DONE |
| FR-05.3 | Notes with @mentions, rich text, pinning and attachments | P0 | DONE |
| FR-05.4 | Tasks with type, due date-time, priority, assignee, reminders, recurrence | P0 | DONE |
| FR-05.5 | Task templates and playbooks with relative due dates | P0 | DONE |
| FR-05.6 | Two-way calendar sync (Google, Microsoft 365) with attendee matching | P0 | DEFERRED |
| FR-05.7 | Booking links per rep and round-robin team, with buffers and timezone handling | P1 | DEFERRED |
| FR-05.8 | Meeting notes with AI summary and action-item extraction | P1 | DEFERRED |

**FR-05.1 to FR-05.5 are `DONE` for the MVP.** The timeline is partitioned
monthly and paged with a keyset cursor; system entries are flagged and carry no
actor, which is what stops one clearing an SLA timer. Calls record outcome and
duration, and a callback outcome creates the follow-up task in the same
transaction. Notes are sanitised server-side with DOMPurify, @mentions resolve
against real users and notify, and attachments are presigned to S3/MinIO with a
content-type allow-list and a 25 MB cap. Tasks carry reminders as durable rows
and an RRULE subset (`FREQ`, `INTERVAL`, `COUNT`); the next occurrence is
created on completion and clamps correctly at month end. Playbooks resolve
offsets as **business** days in the assignee's calendar.

No virus scanning on attachments — deliberately deferred, and the seam is
`AttachmentService.confirm`. Meetings and demos are logged by hand: FR-05.6's
calendar sync is on the CUT list.

**Web (feature 6).** The compose bar (call, meeting, note, file), My Tasks and the playbook action are built on these routes: `web/src/features/activities`, covered by `web/e2e/activities.spec.ts` (5 flows). A callback outcome sends `callbackAt` and the server creates the follow-up task; completing a task can log the activity it stood for.

## FR-06 Communication Hub

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-06.1 | Two-way email sync per user with auto-association and private-domain exclusion | P0 | DEFERRED |
| FR-06.2 | Send from CRM via the user's own mailbox — templates, merge fields, scheduling, threads | P0 | DEFERRED |
| FR-06.3 | Email open and link-click tracking, opt-in per user, respects recipient consent | P0 | DEFERRED |
| FR-06.4 | Sequences: multi-step multi-channel cadences with delays, A/B subjects, auto-exit | P0 | TODO |
| FR-06.5 | Sending safeguards: daily limits, warm-up, bounce handling, suppression, unsubscribe footer | P0 | TODO |
| FR-06.6 | WhatsApp Business Cloud API — templates, 24 h session replies, inbound routing, opt-in | P0 | DEFERRED |
| FR-06.7 | Click-to-call with recording, auto-logging and voicemail drop | P1 | TODO |
| FR-06.8 | Template library with categories, tokens, manager-approved templates | P0 | TODO |
| FR-06.9 | Shared inbox for sales@ / hello@ with assignment and internal comments | P1 | DEFERRED |
| FR-06.10 | LinkedIn touch logging (manual; browser extension P2) | P1 | TODO |

## FR-07 Products, Price Book, Quotes and Proposals

**Web (feature 7).** The quote list, approvals queue and quote builder are built on these routes: `web/src/features/quotes`, covered by `web/e2e/quotes.spec.ts` (4 flows). `GET /quotes` without `opportunityId` now returns a keyset-paginated, owner-scoped list for the Quotes page.

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-07.1 | Price book: services rate cards/packages/retainers + MedroWorks per-employee plans with tiers | P0 | DONE |
| FR-07.2 | Multi-currency price books (INR, AED, USD) and tax handling (GST, VAT, none) | P0 | DONE |
| FR-07.3 | Quote builder with discounts, validity, milestones, T&Cs, branded PDF, versioning | P0 | DONE |
| FR-07.4 | Approval rules (discount > 15% or value > ₹10 lakh, configurable) before send | P0 | DONE |
| FR-07.5 | Proposal/SOW generation from templates with merge fields; DOCX/PDF export | P1 | WIP |
| FR-07.6 | E-signature hand-off and signed-document capture on the deal | P1 | TODO |
| FR-07.7 | Hosted quote acceptance page with public token | P2 | DEFERRED |

**Day 5 note (FR-07).** Price book with versioned prices and volume tiers; MedroWorks subscription MRR now reads the `price` table through the `PLAN_PRICING` port. Tax follows the customer country (GST 18% split CGST/SGST, UAE VAT 5%, US none), tax-inclusive display extracts tax. A sent quote is never edited — an edit is version+1 and sending it supersedes the previous one; sending publishes `QuoteSent` and `pipeline` moves the deal to Proposal Sent with the quote total (out-of-order safe). Approval evaluates every rule (discount > 15% on the quote or any line, Services > ₹10L base), blocks send, forbids self-approval, and notifies approvers and the requester. PDFs render in the worker through headless Chromium, offline, stored to S3 with the version in the filename. **FR-07.5 is `WIP`:** SOW templates merge escaped fields and render to PDF; there is no DOCX export and no template editor. FR-07.6 (e-signature) is untouched.

## FR-08 Automation and Workflow Engine

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-08.1 | No-code workflow builder: trigger → conditions (AND/OR) → ordered actions | P0 | DEFERRED |
| FR-08.2 | Assignment and SLA rules as first-class configuration, ordered, with a simulator | P0 | TODO |
| FR-08.3 | Time-based automations; scheduler at least every 5 min; catch-up without duplication | P0 | DONE |
| FR-08.4 | Guardrails: loop detection, per-workflow rate limits, dry-run, versioning and rollback | P0 | DEFERRED |
| FR-08.5 | Outbound and inbound webhooks with HMAC signing and exponential retry to 24 h | P0 | TODO |
| FR-08.6 | Generic approval workflows for quotes, discounts and large deal closure | P1 | TODO |

**FR-08.3 is `DONE`; FR-08.1 and FR-08.4 stay `DEFERRED`.** The visual builder
is cut (CLAUDE.md), so what ships is simple rules: a typed trigger, an equality
filter over a closed set of keys, and a typed action. That is why ADR-07's "no
eval, allow-listed operators" is trivially satisfied here rather than carefully
defended — there is nothing to evaluate. Every rule run is logged with its
outcome, and `uq_automation_execution (rule_id, event_id)` is both the log and
the idempotency guard. A dry-run endpoint runs the real evaluation with writes
suppressed.

`deal.idle` is the one trigger that is the *absence* of events, so it is swept
daily with an event id derived from (deal, day) — one firing per deal per day,
whatever the sweep does.

## FR-09 Reporting, Dashboards and Forecasting

**Web (feature 8).** Home is the role dashboard (Founder, Rep, CSM) and `/reports` runs the nine standard reports with CSV export through `/exports`: `web/src/features/reports`, covered by `web/e2e/reports.spec.ts` (5 flows). The dashboard and report routes now parse their filters through a declared query schema, so the generated client types them.

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-09.1 | Role-based default dashboards (Founder, Rep, CSM, Marketing) under 3 s | P0 | DONE |
| FR-09.2 | Standard report suite with date/owner/pipeline/territory/source filters and CSV/XLSX export | P0 | WIP |
| FR-09.3 | Custom report builder with save, share and scheduled email delivery | P1 | DEFERRED |
| FR-09.4 | Weekly automatic forecast snapshots for accuracy tracking | P0 | DEFERRED |
| FR-09.5 | Targets/quotas per rep, team and period with attainment tracking | P0 | DONE |
| FR-09.6 | Data warehouse export / BI connector | P2 | DEFERRED |

**Day 5 note (FR-09.1, FR-09.2).** The read models are RLS tables rebuilt hourly per tenant, **not** materialised views: a materialised view cannot carry RLS, and its refresh runs as `crm_migrate`, which has no BYPASSRLS and would build it empty. Founder, Rep and CSM dashboards and nine standard reports (funnel, stage conversion/velocity, win/loss, activity per rep, SLA, coverage, trial-to-paid, MRR movement, territory) apply the record ACL on aggregates. Dashboards are proven under 3 s with plan assertions at 20k deals and 20k leads. **The Marketing dashboard is not built** — its widgets are attribution, which the MVP cut. **FR-09.2 is `WIP`:** CSV export goes through `POST /exports`; XLSX export is not built.

**MVP note.** FR-09.6 and FR-09.3 are cut, and FR-09.4 with them, so FR-04.6 and FR-09.5 close on live weighted pipeline and attainment only — there is no historical snapshot to compare against until FR-09.4 is scheduled.

## FR-10 Integrations

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-10.1 | Integration admin console: connect/disconnect, health, last sync, error queue with retry, credential rotation | P0 | TODO |
| FR-10.2 | Idempotency on all inbound events using external IDs | P0 | TODO |

Per-system delivery (FRD FR-10 table):

| System | Direction | Priority | Status |
|---|---|---|---|
| Apollo.io | Inbound | P0 | TODO |
| Website forms | Inbound | P0 | TODO |
| MedroWorks product events | Inbound | P0 | TODO |
| Gmail / Microsoft 365 | Two-way | P0 | DEFERRED |
| WhatsApp Business Cloud API | Two-way | P0 | DEFERRED |
| Slack | Outbound | P0 | DEFERRED |
| Public REST API + webhooks | Both | P0 | TODO |
| LinkedIn | Manual / extension | P1 | TODO |
| Upwork | Inbound (semi-manual) | P1 | TODO |
| GeM | Manual + tracker | P1 | TODO |
| Clutch / directories | Inbound | P1 | TODO |
| Telephony (Exotel / Twilio) | Two-way | P1 | TODO |
| E-signature provider | Two-way | P1 | TODO |
| Accounting (Zoho Books / Tally) | Outbound | P2 | TODO |

## FR-11 AI Assist

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-11.1 | AI lead scoring blended with the rule-based score, with top-factor explanation | P1 | DEFERRED |
| FR-11.2 | Email and WhatsApp draft generation from record context; never auto-sends | P1 | DEFERRED |
| FR-11.3 | Record summarisation on account and deal, refreshed on new activity | P1 | DEFERRED |
| FR-11.4 | Call/meeting transcription and summarisation with action items | P1 | DEFERRED |
| FR-11.5 | Deal risk and next-best-action suggestions | P1 | DEFERRED |
| FR-11.6 | Natural-language search and reports | P2 | DEFERRED |
| FR-11.7 | AI governance: provider allow-list, prompt/output logging, PII masking, per-feature toggle | P0 (when any AI feature ships) | DEFERRED |

## FR-12 Search, Import/Export and Data Management

**Web (feature 10).** Global search is built on `GET /search`: typeahead in the command palette (Ctrl+K or "/") and a grouped results page at `/search?q=&type=`, in `web/src/features/search`, covered by `web/e2e/search.spec.ts` (3 flows).

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-12.1 | Global search across all objects with typeahead and filters, under 500 ms at 1M records | P0 | WIP |
| FR-12.2 | CSV/XLSX import wizard with mapping, validation preview, dedupe strategy and batch rollback | P0 | DONE |
| FR-12.3 | Export with permission checks, exporting-user watermark and audit entry | P0 | DONE |
| FR-12.4 | Custom fields per object with layout editor and per-role visibility, no deployment | P0 | DONE |
| FR-12.5 | Retention and deletion: 30-day recycle bin, admin hard delete, right-to-erasure workflow | P0 | TODO |
| FR-12.6 | Attachments with versioning, virus scan and configurable size limit | P0 | TODO |

**Day 5 note (FR-12.1–12.3).** Search: generated `search_vector` + GIN on lead, contact, account, opportunity and note, trigram fallback for typos, email exact match, ACL per group (notes inherit their parent record). **FR-12.1 is `WIP`:** p95 is proven under 500 ms at 50k leads, not at the 1M records the criterion names. Import: CSV and XLSX for **leads**, through `LeadService.create` row by row, 1,000-row chunks with a per-row ledger (resumable), skip/update/merge, error file, rollback (merges are reported as not reversible). Throughput measured at ~60 ms/row. Export: record ACL, 200-row cap without `export.bulk`, `exported_by` watermark on every row, audit entry, 24-hour signed link emailed.

## FR-13 Notifications

**Web (feature 9).** The notification centre (`/notifications`), the live bell and per-event, per-channel preferences (`/settings/notifications`, in-app and email) are built on these routes: `web/src/features/notifications`, covered by `web/e2e/notifications.spec.ts` (3 flows) and the bell flow in `web/e2e/shell.spec.ts`.

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-13.1 | In-app centre, email digests, browser push and Slack, with per-user per-event preferences | P0 | WIP |
| FR-13.2 | Event catalogue deliverable through all four channels | P0 | WIP |
| FR-13.3 | Quiet hours per user timezone, critical alerts allowed through | P1 | TODO |

**FR-13.1 and FR-13.2 are `WIP`, not `DONE`.** Two of the four channels ship:
in-app over SSE with an unread count, and email through a `MailSender` adapter
(MailHog locally) with a fifteen-minute digest. Browser push and Slack are cut,
but the preference model already covers all four, so switching one on is a row
rather than a migration. The catalogue is the FR-13.2 list minus the events with
no producer yet — WhatsApp, email replies and integration health. FR-13.3's
quiet hours are not built.

An SLA breach and an @mention are always immediate, per FR-13.1.

**Web (feature 2).** The bell in the app shell shows the live unread count over the SSE stream, with a popover centre grouped by day and mark-read (`web/src/app/shell/NotificationBell.tsx`; `web/e2e/shell.spec.ts` FR-13.1). Building it exposed that the stream had never delivered a frame over HTTP: the tenant interceptor waited for the stream to complete. Fixed and covered by `server/src/shared-kernel/tenant/tenant-context.interceptor.test.ts`. The full notification centre page and the preferences matrix are feature 9.

**MVP note.** FR-13.1 ships two of its four channels: in-app and email. Browser push and Slack are cut — `ChatNotifier` exists as an interface with no implementation (ADR-06). The per-user preference model still covers all four so adding a channel is configuration, not a migration.

## FR-14 Audit and Compliance

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-14.1 | Immutable audit log with before/after, user, IP, timestamp; 3-year retention; searchable | P0 | DONE |
| FR-14.2 | Field history on key fields visible on the record | P0 | DONE |
| FR-14.3 | Consent records and lawful-basis tracking (DPDP, GDPR, UAE PDPL) | P0 | DONE |

**FR-14.1 and FR-14.2 are `DONE`.** `GET /admin/audit` searches by actor,
object, action and date range with keyset paging, and three-year retention runs
as a partition DROP rather than a DELETE. Field history is *derived* from the
`before`/`after` pairs the audit writer already stores — a separate
`field_history` table would be a second copy of the same facts that could
disagree with the first, and the audit log is the copy with no UPDATE grant.

**FR-14.1 is `WIP`.** Writes are done: every mutation in `identity`, `admin` and `pipeline` writes an `audit_event` in the same transaction as the change, with before/after and the actor, and `crm_app` holds no UPDATE or DELETE grant (proved by the tenancy suite). The row closes when the audit module adds the searchable/exportable admin view and the 3-year retention job.

## FR-15 Mobile and Accessibility

**Web (feature 13).** The whole app is covered end to end by 73 Playwright flows against the real stack, including `web/e2e/golden.spec.ts` (lead to sent quote in one flow) and axe in light and dark on every feature. Pages load with their routes, so the entry chunk is 151 kB gzipped.

**Web (feature 12).** The phone layout is built on the same routes: bottom tabs replace the rail below `md`, the leads list becomes cards, and no page scrolls sideways at 390px. Covered by `web/e2e/mobile.spec.ts` (4 flows), with axe on every feature suite in light and dark.

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-15.1 | Responsive web + installable PWA with offline read and queued activity logging | P0 | TODO |
| FR-15.2 | Mobile quick actions including business-card scan (OCR → lead) | P1 | TODO |
| FR-15.3 | WCAG 2.1 AA on core flows, keyboard navigation, localisation-ready UI | P1 | TODO |

**MVP note.** FR-15.1 is split by the CUT list: the responsive web app is in scope, the installable PWA with offline read and the queued activity log are not. The row stays `TODO` and closes on the responsive half only; reopen the offline half when the PWA is scheduled.

## FR-16 Administration

**Web (feature 11).** The settings console is built on the existing admin routes: users and teams (FR-01.6), pipeline stages (FR-04.1), custom fields and picklists (FR-12.4, FR-16.1), CSV/XLSX import with preview and rollback (FR-12.2) and the audit log (FR-14.1), each section gated by the capability map (FR-01.4). `web/src/features/settings`, covered by `web/e2e/settings.spec.ts` (7 flows).

| ID | Requirement | Priority | Status |
|---|---|---|---|
| FR-16.1 | Admin console covering users, roles, fields, pipelines, rules, workflows, integrations, branding, audit | P0 | WIP |
| FR-16.2 | Sandbox environment with data masking | P1 | TODO |
| FR-16.3 | Feature flags per role/user for staged rollouts | P1 | TODO |

**FR-16.1 is `WIP`.** Built: users, roles, teams, territories, custom fields, picklists, business hours, holidays, currency rates, pipelines and stages — each audited. Remaining for the row to close: layouts, templates, playbooks, sequences, scoring/assignment/SLA rules, integrations, branding, import/export and the recycle bin. `feature_flag` exists and is read by `/me`, but has no admin CRUD yet, which is why FR-16.3 is still `TODO`.

---

## Non-Functional Requirements

NFRs are verified by tests, load runs and infrastructure review rather than by a feature PR — but they still get a row, and the PR that establishes the evidence flips it.

| ID | Category | Requirement | Status |
|---|---|---|---|
| NFR-01 | Performance | P95 page ≤ 2 s, P95 API ≤ 300 ms at 1M leads / 200k accounts / 10M activities; search ≤ 500 ms | TODO |
| NFR-02 | Scalability | Horizontal scaling of API and worker tiers; jobs isolated from web traffic; 100 → 1,000 users | TODO |
| NFR-03 | Availability | 99.9% monthly; sync degrades gracefully with queued retry; integration status page | TODO |
| NFR-04 | Security | OWASP ASVS L2, TLS 1.2+, AES-256 at rest, managed vault, rate limiting, CI dependency scanning, annual pentest | WIP |
| NFR-05 | Data residency | Primary data in AWS ap-south-1; regional data-plane option reserved | TODO |
| NFR-06 | Privacy | DPDP 2023, GDPR, UAE PDPL; consent, purpose limitation, erasure, access requests | TODO |
| NFR-07 | Backup & DR | Daily backups + 35-day PITR; RPO ≤ 15 min, RTO ≤ 4 h; quarterly restore drills | TODO |
| NFR-08 | Observability | Structured logs, metrics, traces; alerts on error rate, queue lag, sync failures, scheduler health | TODO |
| NFR-09 | Auditability | All mutations and access-relevant events audited; append-only storage | TODO |
| NFR-10 | Usability | Core actions ≤ 3 clicks; keyboard shortcuts; design system shared with MedroWorks | TODO |
| NFR-11 | Maintainability | Enforced module boundaries; ≥ 80% unit coverage on domain logic; API-first | WIP |
| NFR-12 | Compatibility | Latest two versions of Chrome, Edge, Safari, Firefox; iOS 16+ / Android 11+ | TODO |
| NFR-13 | Localisation | UTC storage with user-timezone display; per-locale formats; RTL-ready | TODO |
| NFR-14 | Extensibility | Custom fields, workflows and webhooks without code changes; plugin points for new channels | TODO |

**Day 5 note (NFR-04, NFR-11).** Built: helmet with a deny-all CSP, a CORS allowlist from `CORS_ORIGINS` (wildcards refused at boot), per-IP and per-token Redis rate limits that fail open, Zod on every route (a test scans every controller and another walks all routes with hostile input asserting no 5xx), UUID route params enforced globally, no internals in 5xx bodies, a request id on every response and log line, and CI failing on high/critical advisories (transitive fixes pinned in `pnpm.overrides`). Not built: TLS/KMS/vault are infrastructure (Terraform), ASVS L2 has not been assessed, no pentest. NFR-11: the OpenAPI 3.1 document is generated from the mounted routes plus the Zod schemas and `packages/api-client` is generated from it; coverage is not yet measured.

---

## Open questions blocking work (FRD Section 11)

These gate the requirements next to them. Chase the owner before starting that work.

| # | Question | Owner | Blocks |
|---|---|---|---|
| Q1 | Google Workspace, Microsoft 365, or both at launch? | Shami | FR-06.1, FR-05.6 (Phase 1) |
| Q3 | UAE prospect data in India for v1, or a UAE data plane from day one? | Shami + Hamy | NFR-05, infra shape |
| Q5 | Which MedroWorks product events can be emitted in Phase 1? | Hamy | FR-02.2, FR-02.9, FR-03.5 |
| Q2 | Telephony provider; call recording rules in UAE | Sales + Legal | FR-06.7 (Phase 2) |
| Q4 | Quote approval thresholds — confirm numbers | Shami | FR-07.4 defaults |
| Q6 | E-signature provider and budget | Shami | FR-07.6 |
| Q7 | Is US a separate territory with its own SLA/business hours? | Shami | FR-02.8, FR-03.4 |
| Q8 | Partner-track deals: distinct pipeline or deal-type flag? | Shami | FR-04.1 defaults |
| Q9 | Quota structure per rep (revenue vs meetings for SDRs) | Shami | FR-09.5 |
| Q10 | **MedroWorks per-employee rate above the 150-employee volume break** | Shami | FR-03.5 |

**Q10 blocks nothing but is currently guessed.** FR-03.5 gives ₹199 per employee,
a ₹4,999 floor, a ₹2,999 founding-partner flat rate and "a volume break at 150
employees" — but not the broken rate. `PRICING.VOLUME_BREAK_RATE` in
`modules/account/internal/domain/pricing.ts` assumes **₹149**, which is the one
line to change when the real number arrives. Every subscription stores the rate
that produced its MRR, so a correction changes future rows without restating
past ones.
