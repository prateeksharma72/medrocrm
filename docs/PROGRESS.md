# Progress

Running record of what exists, what is proven, and what is next. Updated at the
end of every task, in the same commit as the work.

`docs/requirements-index.md` is the FR coverage record and stays authoritative
for requirement status. This file covers the things that have no FR: the
foundation, the decisions taken while building it, and what remains unproven.

Last updated: 2026-09-14 — end of "Day 5: quotes and approval, reporting, search, import/export, security pass, API client".

---

## Status at a glance

| Area | State |
|---|---|
| Monorepo scaffold | Done |
| Shared kernel | Done — security principal, list query, custom fields, audit writer, business hours, **HTTP security (request id, rate limit, UUID params, query schemas)** |
| Migrations | 27 files (12 added on Day 5), forward-only, apply cleanly to an empty database |
| Nest bootstrap (web + worker) | Done, both roles boot; **155 operations on 126 paths** |
| Module boundary enforcement | Done, lint clean |
| MVP scope | Recorded in CLAUDE.md as law; cut FRs marked `DEFERRED` |
| `identity` (FR-01.1/.4/.5/.6) | Done |
| `admin` (FR-12.4, FR-16.1 subset) | Done — plus quote branding |
| `lead` (FR-02) | Done for the MVP subset; FR-02.2's CSV channel now exists through `data` |
| `account` (FR-03) | Done — subscription MRR now priced from the price book |
| `pipeline` (FR-04, FR-09.5) | Done — `QuoteSent` sets the deal amount and stage |
| `activity` (FR-05) | Done |
| `automation` (FR-08 subset) | Done |
| `notification` (FR-13.1/13.2) | In-app and email; quote approval events added |
| `audit` (FR-14.1/14.2) | Done |
| **`quote` (FR-07.1–07.4, 07.5 partial)** | **Done** — price book, tax, builder, versions, approval, Chromium PDF |
| **`reporting` (FR-09.1, FR-09.2)** | **Done** for Founder/Rep/CSM and nine reports; XLSX export not built |
| **`search` (FR-12.1)** | **Done** — five object types, ACL per group; proven at 50k, not 1M |
| **`data` (FR-12.2, FR-12.3)** | **Done** for lead import and four-object export |
| **Security pass (NFR-04)** | Application controls done; infrastructure controls are Terraform's |
| **OpenAPI + `packages/api-client`** | **Done** — generated, committed, smoke-tested |
| Web SPA | **Done** - 13 features, 73 Playwright flows against the real stack |

**Tests: 204 unit + 474 integration + 5 api-client. Final Day 5 run: 472 passed,
2 failed.** Both failures are performance budgets measured while the whole
suite competes for the same CPU: FR-12.1 search p95 (1,065 ms against 500 ms)
and FR-09.1 dashboards (4.5 s against 3 s). Both pass run on their own; neither
is proven under contention. The performance tests (50k leads, 20k open deals,
500k activities, 20k deals + 20k leads for dashboards, 50k leads for search) are
part of the integration run.

---

## Frontend build (web + design system)

Built feature by feature; each row closes with typecheck + lint + its Playwright
pass green and a commit.

**The frontend build is complete: features 1-13 are done, tagged `v0.1.0-web`.**

| # | Feature | State |
|---|---|---|
| 1 | Design system: tokens, primitives, composites, Storybook | **Done** |
| 2 | App shell, auth, API plumbing, FieldRenderer | **Done** |
| 3 | Leads | **Done** |
| 4 | Deals (Kanban, record, forecast) | **Done** |
| 5 | Accounts & Contacts | **Done** |
| 6 | Activities & Tasks | **Done** |
| 7 | Quotes | **Done** |
| 8 | Dashboards & Reports | **Done** |
| 9 | Notifications | **Done** |
| 10 | Search | **Done** |
| 11 | Settings (admin console) | **Done** |
| 12 | Mobile pass | **Done** |
| 13 | E2E golden flows + polish | **Done** |

### Feature 13 - Golden flows, bundle and deliverables

- **The golden flow (`web/e2e/golden.spec.ts`):** one lead captured, qualified,
  converted, quoted and sent, then checked on the board and on the account 360.
  Every feature has its own suite; this one exists to prove they join up.
- **Two real bugs the feature suites had missed:**
  - `GET /quotes` answered 500 on every call - the list SQL built `q.owner_id = 1`
    and `LIMIT 1` instead of `$1`, so the parameters bound to nothing. The quotes
    page had only ever been tested through the approvals queue and the builder;
    the spec now asserts the list shows the quote it just created.
  - The preset REPLACES Tailwind spacing with the token scale, so `h-72` and
    `h-80` were not small - they did not exist, and the dashboard and forecast
    charts rendered 0px tall while every test passed. 106 such utilities were in
    use across the app and the design system. The scale is now derived from the
    token step (`space.1` = 4px), and
    `packages/design-system/src/test/tailwind-scale.test.ts` fails if source ever
    uses a step the preset does not define.
- **Bundle (NFR-02):** every page now loads with its route (`lazyRouteComponent`),
  and vendors are chunked by package so the split survives workspace deps. The
  entry chunk went from 1,617 kB (454 kB gzip) to 529 kB (151 kB gzip); charts
  (382 kB), the editor (301 kB) and dnd-kit (43 kB) load with the pages that use
  them. Record tab constants moved into the feature api modules so naming a
  route no longer imports its page.
- **Screenshots:** `docs/screenshots/` - leads list, lead record, Kanban, deal
  record, account 360, quote builder, founder dashboard, Settings > Pipelines and
  the phone leads view, all produced by `web/e2e/screenshots.spec.ts` against the
  real stack.

### Feature 12 - Mobile pass

- **Bottom tabs (FR-15.1):** below `md` the rail is gone, so the first four
  navigation items become bottom tabs, with More opening the command palette —
  everything else, including settings and sign-out, is already in there.
- **Leads as cards:** an eight-column grid does not fit a 390px screen, so the
  leads list renders one card per lead (name, company, status, score, SLA,
  owner) with a Load more button. The switch is a media query on the design
  system's `md` token, not a second hidden copy of the list — rendering both
  would duplicate every accessible name on the page.
- **No sideways scroll:** the shell main and the deal board ancestors carry
  `min-w-0`, and the Kanban scroller is now its own containing block — the
  `sr-only` labels inside it were positioned against the page and stretched the
  document to 1415px at phone width.
- Covered by `web/e2e/mobile.spec.ts` (4 flows at 390x844, including axe and a
  no-horizontal-scroll check on home, deals, tasks and quotes).

### Feature 11 — Settings (`web/src/features/settings`)

- **One console:** every `/settings/*` page sits in a frame whose section list
  is filtered by the capability map; a page opened without its capability says
  so rather than rendering (FR-01.4). Sessions and notification preferences
  moved into the same frame.
- **Users & teams (FR-01.6):** users with role, team, status and last sign-in;
  invite (the one-time invitation link is shown, since no mail adapter sends
  it); deactivate requires choosing who inherits the records; create teams.
- **Pipelines (FR-04.1):** stages per pipeline with probability, stale-after
  days, exit checklist and required fields; add, edit, and reorder (swapped
  through a parking position so two stages never share one).
- **Fields & picklists (FR-12.4, FR-16.1):** custom fields per record type
  (text, number, currency, date, checkbox, URL), retire with confirmation;
  picklist values added and retired.
- **Import (FR-12.2):** upload CSV/XLSX, map columns (server-suggested), set the
  source, line of business and duplicate strategy, preview against the whole
  file, run as a job with live progress and counts, download the error file,
  roll back. The multipart upload is the second non-generated call and lives in
  `shared/api/upload.ts` beside the attachment PUT.
- **Audit log (FR-14.1):** filter by action, object type and actor (all in the
  URL), infinite scroll, and an entry's before and after.
- Covered by `web/e2e/settings.spec.ts` (7 flows, including a rep's gated view
  and axe on every page).

### Feature 10 — Search (`web/src/features/search`)

- **Typeahead (FR-12.1):** Ctrl+K or "/" opens the command palette; from two
  characters it asks the server for up to five leads, contacts, accounts, deals
  and notes, grouped by type beside the navigation commands. A hit opens its
  record (a note opens the record it hangs off); "See all results" opens the
  results page.
- **Results page:** `/search?q=&type=` groups up to twenty matches per type with
  a type filter; the query and filter are both in the URL. Results are only what
  the server's ACL allows, so nothing is hidden client-side.
- A shared `useDebounced` hook lives in `web/src/shared/hooks`.
- Covered by `web/e2e/search.spec.ts` (3 flows, including axe in light and dark).

### Feature 9 — Notifications (`web/src/features/notifications`)

- **Notification centre (FR-13.1):** `/notifications` lists everything, grouped
  by day, with an All / Unread filter in the URL and Mark all read. Each row is
  one button: it marks the notification read and opens the lead, deal, account,
  contact, quote or task list it is about. Urgent ones carry a badge.
- **Bell:** unchanged live SSE count; its rows now open the record too, and a
  View all link goes to the centre. The bell and the page share one data layer,
  so marking read in either updates both optimistically.
- **Preferences (FR-13.1):** `/settings/notifications` (also in the user menu)
  shows every event in the catalogue with In-app and Email switches, saved per
  event and channel. Urgent events are marked as sent immediately, and the page
  explains the 15-minute digest. Push and Slack are not offered — the PWA is cut
  and Slack is an interface with no implementation.
- Covered by `web/e2e/notifications.spec.ts` (3 flows, including axe in light
  and dark); `web/e2e/shell.spec.ts` still covers the live bell.

### Feature 8 — Dashboards & Reports (`web/src/features/reports`)

- **Role dashboards (FR-09.1):** Home is the dashboard. A rep lands on My work
  (overdue / today / next 7 days, tasks due now, pipeline by stage, activity
  against the meetings target); customer success on renewals due in 90 days,
  active MRR, trial-to-paid and the MedroWorks funnel; everyone else on the
  company view (forecast vs quota, closed won, win rate, first-response SLA,
  pipeline by line of business, top open deals, recent breaches). Managers can
  switch between the three; the view and date range live in the URL.
- **Standard reports (FR-09.2):** the nine fixed reports in a catalogue, each a
  grid with money and percentages formatted, filtered by date range from the
  URL. Export CSV goes through `POST /exports` (FR-12.3's cap, watermark and
  audit) and is polled until the download link is ready; a failed job says why.
- The dashboard and report routes now declare their filters as a query schema,
  so the generated client types `from`, `to`, `ownerId`, `pipelineId`,
  `territoryId`, `sourceId` and `businessLine`.
- Exports email the link, so MailHog must be up (`docker compose up -d mailhog`).
- Covered by `web/e2e/reports.spec.ts` (5 flows, including axe in light and dark).

### Feature 7 — Quotes (`web/src/features/quotes`)

- **Quote list (FR-07):** every quote the user may see, filtered by status in
  the URL. `GET /quotes` without `opportunityId` now lists with keyset
  pagination, scoped to the owner unless the role reads all.
- **Builder (FR-07.1, FR-07.2):** started from a deal's Quotes tab; lines pick
  from the price book or are typed free, the totals preview while typing and the
  server's figures (with tax) come back on save. Currency, discount, validity,
  payment terms, notes and terms. Editable only in draft — a sent or approved
  version is read-only, and the version history sits beside it.
- **PDF (FR-07.3):** a signed download link once the worker has rendered it.
- **Approval (FR-07.4):** sending a quote that trips a rule (discount above 15%,
  services above ₹10L) lands in Pending approval with the reason shown. Approvers
  see a "Waiting for you" queue on the Quotes page and Approve/Reject on the
  builder; a rejection cannot be sent without a comment.
- Covered by `web/e2e/quotes.spec.ts` (4 flows, including axe in light and dark).

### Feature 6 — Activities & Tasks (`web/src/features/activities`)

- **Compose bar (FR-05.1):** above every record's timeline — Call, Meeting, Note
  or File — so logging what happened never means leaving the record. It appears
  on leads, deals, accounts and contacts through the shared timeline tab.
- **Call logging (FR-05.2):** outcome from the `call_outcome` picklist,
  direction, duration and notes. Choosing the callback outcome reveals the
  call-back date in the same form and sends it as `callbackAt`; the server
  creates the follow-up task, so the promise and the task are one action.
- **Notes (FR-05.3):** rich text with @mentions resolved from the people
  directory, and a pin switch. Files go straight to the bucket through a
  presigned PUT — the only `fetch` in the SPA that is not an API call, and the
  one place the bearer token must not travel.
- **My Tasks (FR-05.4):** Overdue, Today, Upcoming and No due date, with an
  overdue count beside the title, assignee and status filters in the URL, and a
  drawer for creating or editing a task (priority, due date, assignee, type and
  an RRULE recurrence). Ticking a task off offers to log the call, meeting or
  note it stood for, in the same request.
- **Playbooks (FR-05.5):** an Apply playbook action on lead and deal records,
  offering only the playbooks that apply to that object, reporting how many
  tasks it created.
- **Verification:** web `tsc` and `eslint` clean. Playwright
  `web/e2e/activities.spec.ts` **5/5** against the real stack: a logged call
  landing on the timeline with its follow-up task created, a pinned note, My
  Tasks creating and completing a task with an activity, a playbook applied to a
  lead, and axe WCAG AA on My Tasks in light and dark.

### Feature 5 — Accounts & Contacts (`web/src/features/accounts`)

- **Account list (FR-03.1):** the same filter DSL, sort and keyset pagination as
  every other list, with type, industry, employees, health and owner columns.
- **Account 360 (FR-03.3):** one read (`?view=full`) gives the account, its
  domains, contacts, subscription, hierarchy and every registered panel, so the
  tabs — Overview, Contacts, Deals, Timeline, Tasks, Subscription, Files — come
  from one request rather than seven. Name, industry, website and type edit in
  place; child accounts and the rolled-up open pipeline sit in the rail.
- **Subscription (FR-03.5):** plan, headcount, status and renewal. The headcount
  is priced live from the price book as it is typed (`/subscriptions/quote`), so
  the volume break is visible before saving, and the renewal shows as a
  countdown — amber inside 30 days, red once past. Founding Partner is a badge,
  set once at creation.
- **Contacts (FR-03.2, FR-03.7):** the list says which channels each contact
  allows; the record shows every email and phone, and consent is *recorded*
  rather than toggled — flipping a channel asks for the lawful basis and the
  source, and the history stays on the record. An unsubscribe shows as a badge.
- **Backend:** `GET /contacts/:id` now returns the contact's emails, phones and
  consent history (the trail is what FR-03.7 asks to keep).
- **Bug fix this feature exposed:** creating or updating a subscription with a
  renewal date on or before the start reached the database constraint and came
  back as a 500. It is now a field-level 400 naming `renewalDate`, and the form
  shows it inline instead of a toast that fades
  (`account-subscription.integration.test.ts`, 20/20).
- **Verification:** web `tsc` and `eslint` clean, server `tsc` and `eslint`
  clean. Playwright `web/e2e/accounts.spec.ts` **6/6** against the real stack:
  filtering into a record, the 360 view with contacts, deals and the child
  roll-up, a subscription priced live and saved with its countdown, consent
  recorded with a basis and kept as history, the contact list's reachable-by
  column, and axe WCAG AA on the list, the 360 view and a contact record.

### Feature 4 — Deals (`web/src/features/deals`)

- **Board (FR-04.3):** one pipeline at a time, a column per stage with count,
  total and weighted total, cards carrying amount, forecast dot, probability,
  close date, owner and a stale badge. Pipeline, view, owner filter and sort all
  live in the URL. Dragging is the fast path, never the only one — each card has
  a drag handle *and* a "Move to" menu, so the board works from the keyboard.
- **Gated moves (FR-04.1, FR-04.5):** a refused move comes back as `moved:
  false` with every blocker, which opens one dialog that collects all of them —
  amount, close date, PO number, loss reason, competitor and the stage's exit
  checklist. Close Won and Close Lost are that same dialog rather than two
  special cases, so the UI cannot drift from the stage rules. The move is
  optimistic on the board and rolls back when it is refused.
- **List and stale (FR-04.4):** the same deals as a dense table with server-side
  sort, and a Stale view of deals that passed their stage's stagnation window
  with no activity, oldest silence first.
- **Record:** inline name and amount, stage stepper, forecast category, close
  date, owner; tabs for Overview, Line items, Timeline, Quotes, Tasks and
  History; right rail with the account, contact roles, next step, handoff
  summary once won, and stage history with hours per stage.
- **Line items (FR-04.8):** add from the price book or free text, remove, with
  the deal total following from them. The manual amount locks once line items
  drive it — the line items themselves stay editable.
- **Forecast (FR-04.6, FR-09.5):** commit / best case / pipeline stacked by
  period with the weighted figure beside them, monthly or quarterly, optionally
  grouped by owner, plus quota attainment bars. Recharts on the tokenised
  palette, no gridlines heavier than the grid token.
- **Backend addition:** `GET /contacts/roles/:opportunityId` — the roles card
  needs to read what `POST /contacts/roles` writes.
- **Accessibility fix this feature exposed:** dnd-kit's draggable attributes put
  `role="button"` on the whole card, wrapping the deal link and the actions menu
  — axe's nested-interactive failure. The listeners now live on a dedicated drag
  handle, so the card is an article again.
- **Verification:** web `tsc` and `eslint` clean, server `tsc` clean. Playwright
  `web/e2e/deals.spec.ts` **7/7** against the real stack: the board with counts
  and totals, a blocked move listing every missing item and then closing won, a
  close-lost gated on reason and competitor, inline amount and forecast category
  with line items adding to the deal total, the stale view, the forecast with
  granularity and by-owner, and axe WCAG AA on the board and a record in light
  and dark.

### Feature 3 — Leads (`web/src/features/leads`)

- **List (FR-02.11):** saved views as tabs (My Leads, Team Leads, Unassigned, SLA
  at risk, Hot), the filter DSL as editable chips, keyset pagination on scroll,
  server-side sort. The URL is the source of truth — view, filter, sort and the
  open quick view all live in it, so any list state is a link. Opening a
  built-in view resolves its `$me` / `$myTeam` placeholders into real chips, so
  editing one is possible without re-typing it; "Save view" stores the result
  as the user's own.
- **Table:** score bar, live SLA countdown pill (amber inside the last half
  hour), source, owner avatar, relative created date; inline edit of Company in
  the cell; row click opens the quick-view drawer without leaving the list.
- **Bulk (FR-02.14):** assign, status (with reason or revisit date when the
  target demands one), tag and delete, queued on the server and polled to a
  result toast that reports partial failures.
- **Record:** inline-editable name and company, status control offering only
  legal moves (FR-02.6) with Unqualified asking for a reason and Nurture for a
  date, owner picker for whoever holds `deal.reassign` (FR-02.7), score
  breakdown popover (FR-02.9), first-touch SLA card, and tabs for Overview,
  Timeline, Tasks, Notes, Files and History (field history only for
  `audit.read`). Every change is optimistic with rollback.
- **Qualification (FR-02.12):** BANT fields with a visible 4-part gate, and an
  ICP checklist built from the tenant's own ICP scoring rules rather than an
  invented list.
- **Duplicates (FR-02.4, FR-02.5):** the record lists candidates the caller may
  see, strongest first; Merge compares the two leads field by field, defaulting
  to this lead except where it is empty. The merged-away lead's URL resolves to
  the survivor with a banner.
- **Quick create (FR-02.1):** a side sheet validated by the shared
  `createLeadRequestSchema`, with a live duplicate check as the user types —
  visible matches are named, blocking matches on records they cannot see are
  only counted, and "Create anyway" appears only for a manager.
- **Convert (FR-02.13):** account from the lead or an existing one, pipeline
  filtered by business line, deal name, amount and close date. A refusal (an
  unassigned lead cannot convert) is shown in the dialog, not a fading toast.
- **Backend additions:** `GET /users/directory` (names for pickers, no contact
  or login data), `GET /picklists/:key/values` (Unqualified reasons and other
  values every user needs), `GET /leads/tags`, `PATCH /leads/:id` for inline
  edit, `GET /leads/:id/duplicates`, `POST /leads/duplicate-check`, and emails,
  phones and tags on the lead record. Lead request schemas moved to
  `packages/shared`. `server/test/lead-ui-routes.integration.test.ts` (14).
- **Design-system fixes this feature exposed:** dropdowns, menus, tooltips and
  popovers sat below modal overlays, so no select inside a dialog could be used
  — they now render on a `z.popover` layer above modals; and a non-modal drawer
  ignored Escape, because Radix marks the key handled for a non-modal layer
  without closing it.
- **Verification:** web `tsc` and `eslint` clean, server `tsc` and `eslint`
  clean, design-system axe unit tests 15/15. Playwright `web/e2e/leads.spec.ts`
  **9/9** against the real stack: views and URL state, quick view with Escape,
  inline edit persisted, status change, BANT gate refusing Qualified, owner
  assignment, convert, Unqualified reason dialog, live duplicate warning then
  create, merge with survivorship, bulk tag through the worker, a rep saving a
  view, a rep seeing no owner picker and no field history, and axe WCAG AA on
  the list and a record in light and dark. `shell.spec.ts` re-run as regression.

### Feature 2 — app shell, auth and plumbing (`web/`)

- **Demo tenant** (`server/scripts/seed-demo.ts`, idempotent): Shami (Super Admin),
  Priya (Sales Rep), Anita (Customer Success) — password `Medro-Demo-2026!` —
  40 accounts, 54 contacts, 300 leads, 60 deals across Services / MedroWorks /
  Renewal, 10 subscriptions, 80 tasks, 40 notes, 5 quotes. Everything is written
  through the services, so scores, SLA timers, outbox events and audit rows are real.
- **Plumbing:** Vite proxies `/api` to the web tier (same origin, no CORS). The
  generated client runs over `authFetch`: a fresh `x-request-id` per call,
  proactive refresh when the access token is stale, single-flight refresh + one
  retry on 401, then session end → `/login?next=…&reason=expired`. Tokens sit in
  localStorage with cross-tab sync — a documented trade-off; httpOnly cookies need
  a server change. SSE is fetch-based so the bearer header goes with it, with
  rotation on 401, backoff reconnect and a refetch on reconnect.
- **Providers:** TanStack Query (only 5xx/network errors retry; mutation errors
  toast with the request ref), react-intl with a typed `t()` (an unknown key fails
  to compile), Radix tooltip, toasts, Sentry and OTel web — each enabled only when
  its env var is set.
- **Router:** public `/login`, `/accept-invite`; an authenticated layout whose
  `beforeLoad` checks the token and prefetches `/me`; route error boundary with
  retry and request ref; not-found with a way home.
- **AppShell:** 56px rail that expands to a labelled nav (remembered), items
  filtered by the `/me` capability map; 48px topbar with route title and search;
  Ctrl+K and `/` open the command palette (navigate, theme, density, sign out);
  skip link. **NotificationBell:** live unread count over SSE, popover centre
  grouped by day, optimistic mark-read with rollback. **UserMenu:** theme
  light/dark/system, density, sessions, sign out.
- **Pages:** Login (shared `loginRequestSchema`, generic wrong-credentials message,
  lockout message), Accept invite (shared `setPasswordFormSchema`, server field
  errors mapped), Sessions & devices (optimistic remote sign-out with rollback),
  Home (placeholder until the dashboards in feature 8).
- **FieldRenderer / FormRenderer:** custom fields rendered from definitions with a
  runtime Zod schema per field type; read-only fields are disabled and never sent.
  No layouts table exists, so order is the definition `position` in a two-column grid.
- **Backend additions (the UI needed them; nothing is mocked):**
  - `GET /api/v1/fields?objectType=` — definitions any signed-in user may render,
    with the FR-01.4 mask applied (hidden absent, read-only flagged).
    `/admin/fields` stays `field.configure`-only.
    `server/test/fields-read.integration.test.ts` (6).
  - **Bug fix — the SSE notification stream never delivered a frame.**
    `TenantContextInterceptor` collapsed every handler with `lastValueFrom`, which
    waits for a completion an event stream never sends. It now subscribes inside
    the tenant scope and forwards each value.
    `tenant-context.interceptor.test.ts` (5) covers scope after await, streaming,
    teardown, errors and pass-through. Server tests had called the controller
    directly, so the HTTP path was never exercised.
  - Auth request schemas moved to `packages/shared` (one definition, two consumers).
- **Verification:** web `tsc` + `eslint` clean; server `tsc` clean. Playwright
  `web/e2e/shell.spec.ts` **16/16** against the real web tier, worker and Vite:
  login, wrong password, deep-link return, expired-token refresh with rotation,
  invalid session → login, sign-out kills the refresh token, invite without token,
  password policy, remote session sign-out (its token then 401s), theme/density
  persistence, Ctrl+K and `/`, rail persistence, not-found, live SSE assignment
  notification + mark all read, axe WCAG AA on login, shell and sessions in light
  and dark. Server integration re-run after the interceptor change: security,
  identity-auth, automation-notification, tenancy — 67/67.

### Feature 1 — `packages/design-system`

- **Tokens** (TAD 4.2) in W3C JSON, built by Style Dictionary into
  `src/styles/tokens.css` (light on `:root` with references kept, dark on
  `[data-theme="dark"]`) and `src/generated/tokens.ts` for charts. The Tailwind
  preset replaces Tailwind's colour, spacing, type, radius, shadow and z-index
  scales with token variables, so a utility outside the tokens does not exist.
  Surfaces `#FAFAFA` / `#FFFFFF` / `#E5E7EB`, navy only for actions, soft status
  pills aliased by reference so the dark theme follows automatically, a 12-step
  colour-blind-safe chart palette, density (44/36 row, 36/32 control).
- **Primitives:** Button, IconButton, Link, Input, Textarea, Select, Combobox
  (async search, create-new), MultiSelect, Checkbox, Radio, Switch, Badge,
  StatusPill (label always rendered — never colour alone), Avatar, AvatarStack,
  Tooltip, Popover, Icon (Lucide, 1.75 stroke), Spinner, Skeleton, Kbd, Divider.
- **Composites:** FormField (wires id, describedby, invalid), Card, Tabs,
  Dialog, Drawer, Toast (with action), EmptyState, ErrorState (retry + request
  ref), Stepper, Breadcrumb, cursor Pagination, Menu, DatePicker and
  DateRangePicker (IANA zone aware), CurrencyInput, PhoneInput (E.164),
  TagInput, FileDropzone, **DataTable** (TanStack Table + virtualiser, resize by
  pointer and arrow keys, drag reorder, pin, inline edit with optimistic
  override, row selection, bulk bar, J/K/Enter/X/Esc, ARIA grid),
  **FilterBar** (chips that round-trip the API filter DSL exactly; incomplete
  chips stay local drafts because the server rejects valueless clauses),
  **CommandPalette** (cmdk, Ctrl+K), **RichTextEditor** (TipTap, @mentions).
- **Lint:** jsx-a11y, react-hooks, and a rule that fails on a raw hex colour or px
  value in component code.

**Proven by:** `vitest` renders every story and runs axe (15/15); Playwright
loads every built story in Chromium in **both themes** and runs axe with colour
contrast enabled (29/29). That pass caught a real failure — muted text on the
subtle background was 4.35:1 — fixed at the token (`text.muted` `#5F6773`).

**Deviation from the TAD, on the brief's instruction:** body text is 13px in
tables and 14px in forms, and the dark theme ships now rather than in Phase 2.

---

## What was built on Day 5

### `quote` — FR-07.1 to FR-07.5

- **`PriceBookService`** — products in two families (Services, MedroWorks),
  prices per currency versioned by `effective_from`/`effective_to`, volume tiers,
  plan minimums, tax rules. **A missing price in a currency is an error, never a
  conversion.** Implements `account`'s `PlanPricing` port, bound in
  `PortsModule` through `ModuleRef` because `quote` imports `account`.
- **`QuoteService`** — quote numbers per tenant per year under an advisory lock;
  lines from the price book (a plan below its floor becomes one minimum-charge
  line); quote and line discounts apportioned **before** tax; GST split into
  CGST/SGST with the rounding paisa on the last component; tax-inclusive display
  extracts tax. **A sent quote is never edited** — the edit is version+1, and
  sending it supersedes the previous version. Editing an approved quote returns
  it to draft. Sending publishes `QuoteSent`; `pipeline` applies the amount and
  moves the deal forward to Proposal Sent / Proposal, ignoring an older
  version's late event.
- **Approval (FR-07.4)** — every active rule is evaluated and every trigger
  reported (effective discount = the larger of the quote discount and any line
  discount; Services > ₹10L base). Pending blocks send; nobody approves their own
  request; approvers and the requester are notified through `cg-notification`.
- **PDF (ADR-10)** — rendered in the worker on `QuoteSent`, through headless
  Chromium behind `PDF_RENDERER`, with every network request aborted so a
  template cannot fetch anything. Stored through the storage port as
  `QUO-2026-0001-v1.pdf`; idempotent on redelivery.
- **`ProposalService` (FR-07.5, partial)** — a SOW template's sections merged
  from the quote with values escaped, rendered to PDF, missing fields reported.
  No DOCX, no template editor.

Routes: `/price-book`, `/quotes`, `/quotes/:id`, `/quotes/:id/{send,approval,pdf,preview.png,proposal}`, `/approvals/pending`.

### `reporting` — FR-09.1, FR-09.2

- **Read models as RLS tables, rebuilt hourly per tenant** — see the decision
  below for why these are not materialised views. `report_lead_funnel_daily`,
  `report_pipeline_daily`, `report_activity_daily`, `report_mrr_monthly`,
  `report_sla_daily`, and `report_refresh` for the "data as of" stamp.
- **`DashboardService`** — Founder (pipeline by line, weighted forecast vs
  quota, win rate, top 10 deals, SLA breaches), Rep (tasks due/overdue, my
  pipeline, activity vs meetings target), CSM (trial funnel, renewals due in
  90 days, subscription health). Filters: date, owner, pipeline, territory.
- **`ReportService`** — lead funnel, stage conversion and velocity, win/loss by
  reason and competitor, activity per rep, SLA compliance, pipeline coverage,
  MedroWorks trial-to-paid, MRR movement, territory performance. Every
  aggregate ANDs the reader's record ACL on the owner columns it summarises.
- CSV export runs through `POST /exports` so it gets FR-12.3's cap, watermark
  and audit.

Routes: `/dashboards/:role`, `/reports`, `/reports/:key`.

### `search` — FR-12.1

Generated `search_vector` columns with GIN indexes on lead, contact, account,
opportunity and note (notes from tag-stripped HTML), trigram indexes on names.
**Two-phase per group:** the token/email match first, the trigram typo fallback
only when that under-fills. Notes are visible exactly when their parent record
is. User input is reduced to letters and digits before it becomes a tsquery.

Route: `/search?q=&types=&limit=`.

### `data` — FR-12.2, FR-12.3

- **Import** — CSV (papaparse) and XLSX (exceljs); upload returns headers,
  sample rows and a suggested mapping; preview maps the first 50 rows with
  duplicate detection and counts errors across the whole file; saved mappings;
  run in 1,000-row chunks with an `import_row` ledger so a retried job resumes
  and never creates twice; skip / update / merge; an error file naming
  spreadsheet row numbers; rollback that soft-deletes created leads, restores
  updated ones and reports merges as not reversible. Every row goes through
  `LeadService.create`.
- **Export** — leads, contacts, accounts, opportunities or any report; the
  requester's record ACL; 200 rows without `export.bulk`; an `exported_by`
  watermark on every row; an audit entry; the file in object storage behind a
  24-hour signed link, emailed.

Routes: `/imports`, `/imports/:id`, `/imports/:id/{preview,run,rollback}`, `/import-mappings`, `/exports`, `/exports/:id`.

### Security pass — NFR-04

The web tier's middleware order is the security model, written out in
`bootstrap/web.ts`: request id → access log → helmet (deny-all CSP, HSTS, no
`x-powered-by`) → CORS allowlist from `CORS_ORIGINS` (wildcards refused at boot)
→ per-IP and per-token Redis rate limits (fail open, token hashed) → guards →
the global UUID param pipe → the problem-details filter. A `RequestAwareLogger`
stamps the request id on every line (JSON in production). Every query and body
is Zod-parsed — enforced by a test. CI fails on high/critical advisories.

### OpenAPI and `packages/api-client`

`pnpm api:generate` boots the web app without listening, takes every mounted
route from `@nestjs/swagger`, and fills request bodies and query parameters from
the Zod schema each handler actually parses (found in the controller source,
imported from where it is defined). It fails on any schema it cannot resolve.
`openapi.json` is committed; `openapi-typescript` generates
`src/generated/schema.d.ts`; `createApiClient` is a thin fetch wrapper typed on
paths, path/query parameters and bodies, returning `ApiError` with the problem
document. Response bodies are `unknown` until the server declares response
schemas.

---

## The seeded price book (FR-07.1)

| Family | Code | Product | Kind | Unit | Prices |
|---|---|---|---|---|---|
| Services | SVC-JAVA-SR | Senior Java Engineer | rate card | day | INR 18,000 · AED 850 · USD 230 |
| Services | SVC-DEVOPS | DevOps Engineer | rate card | day | INR 16,000 · AED 750 · USD 205 |
| Services | SVC-ML | ML Engineer | rate card | day | INR 22,000 · AED 1,000 · USD 280 |
| Services | SVC-PKG-SITE | Landing Site | fixed package | fixed | INR 2,50,000 · AED 11,000 |
| Services | SVC-PKG-MVP | MVP Application | fixed package | fixed | INR 18,00,000 · AED 82,000 |
| Services | SVC-RETAINER | Engineering Retainer | retainer | month | INR 4,00,000 · AED 18,000 |
| MedroWorks | MW-PLAN-GROWTH | Growth | plan | employee-month | INR 199, min 4,999, **149 from 150 employees** · AED 9, min 225, 7 from 150 |
| MedroWorks | MW-PLAN-FOUNDING | Founding Partner | plan | month | INR 2,999 flat |
| MedroWorks | MW-ADD-IMPL | Implementation | add-on | fixed | INR 75,000 |
| MedroWorks | MW-ADD-MIGRATION | Data Migration | add-on | fixed | INR 50,000 |
| MedroWorks | MW-ADD-TRAINING | Training | add-on | day | INR 25,000 |

Tax: India GST 18% (CGST 9 + SGST 9), UAE VAT 5%, US none. Approval rules:
discount above 15% (any line of business), Services quote above ₹10,00,000 base;
both approved by Sales Manager or Super Admin. All effective 2026-01-01. The
149 volume rate is still the assumption flagged in `pricing.ts` (Open question Q4).

---

## What is proven, and by which test

Carried forward, all still passing: tenancy and RLS, outbox fan-out and
exactly-once effects, inbound idempotency, migration immutability, FR-01,
FR-02, FR-03, FR-04, FR-05, FR-08, FR-13, FR-14 and the scheduled-job suite.

Added on Day 5 — `grep -rn "FR-07.4" server/test` finds them:

| FR | What the tests pin down |
|---|---|
| FR-07.1 | Both families seeded; the Growth tier applies at exactly 150; subscription MRR comes from the price row (its id is returned); a date before `effective_from` finds no price; a missing AED price is refused, not converted |
| FR-07.2 | India: GST 18% split into equal CGST/SGST; UAE: AED + VAT 5% with the INR base snapshotted at the quote's rate; US: USD, no tax; tax-inclusive extracts tax and reports a pre-tax net |
| FR-07.3 | Lines, discounts, validity, terms and milestones stored; milestones must total 100%; an edit after send is version 2 and version 1 stays unchanged, then superseded; the deal gets the amount and moves to Proposal Sent; an older version's late event does not overwrite a newer amount; the PDF is stored once on redelivery with the version in the filename; a real Chromium render produces a PDF and a PNG |
| FR-07.4 | A 20% quote discount, a 16% line discount and a ₹18L Services quote each go to approval; send is blocked while pending; self-approval refused; a rep has no approve permission; approve → sendable; reject needs a comment and returns the quote for editing; editing an approved quote re-triggers approval; approvers and requester notified |
| FR-07.5 | SOW fields merged and HTML-escaped (`<script>` never survives); missing merge fields reported |
| FR-09.1 | Founder, Rep and CSM payloads against a hand-worked fixture; a rep's dashboard never includes another team's deals, even when asking by owner id; every dashboard under 3 s at 20k deals + 20k leads with plan assertions |
| FR-09.1 | The hourly rebuild, through its outer entry point, writes rows for **both** seeded tenants and replaces rather than appends |
| FR-09.2 | Each of the nine reports against the fixture; a date filter narrows to nothing; a rep's report contains only what they can see; unknown report is a 404; CSV neutralises spreadsheet formulas |
| FR-12.1 | Grouped results across five objects; prefix typeahead; a misspelt account still matches; email exact match; a rep sees neither another team's lead nor a note on it; a shared account is searchable; tsquery syntax cannot break the query; plan uses `idx_lead_search`; p95 under 500 ms at 50k leads |
| FR-12.2 | Upload, suggested mapping, XLSX; preview's whole-file error counts and duplicate detection; unknown mapping column refused; run creates through the lead service and skips duplicates with an error file naming row 5; 2,300 rows in chunks, and a redelivered job after a simulated crash creates nothing twice; update, merge and rollback; reps cannot import |
| FR-12.3 | Watermark, audit entry, 24-hour link emailed; a rep capped at 200 and told so; no row the requester cannot see; a non-allow-listed column refused; another user cannot fetch the file; a report exports through the same path |
| NFR-04 | CSP/HSTS/nosniff and no banner; CORS allows only the allowlist and refuses a wildcard at boot; request id minted, honoured, replaced when hostile, echoed as `traceId`; non-UUID id → 400; malformed JSON → 400; a 500 body carries no message or stack; log lines carry the request id; per-IP and per-token limits return 429 with Retry-After; the token is never a Redis key; the limiter fails open; **every controller parses its body/query with Zod** (static scan); **every mounted route, called with hostile input, returns no 5xx and nothing is polluted by `__proto__`** |
| NFR-11 | The committed OpenAPI 3.1 document covers the Day 5 surface; the generated client builds URLs, sends typed bodies, maps problem+json to `ApiError` |

### FR-09.1 / NFR-01 — dashboards at 20k open deals and 20k leads

Founder, Rep and CSM each under 3 s; `idx_opp_top_open` drives the top-deals
list and `idx_lead_sla_breached` the recent breaches, both asserted in the plan.

### FR-12.1 / NFR-01 — search at 50k leads

`EXPLAIN ANALYZE` on the seeded 50k: the token match alone runs in ~6 ms; the
trigram fallback OR-ed into the same query cost 84–96 ms per group. Hence the
two-phase query.

---

## Decisions taken this task

**The reporting "materialised views" are RLS tables.** A materialised view
cannot carry row-level security, so `crm_app` reading one would read every
tenant. Its refresh runs as the owner with no tenant scope, and `crm_migrate`
has no BYPASSRLS — the view would build **empty** and report success, exactly
the Day 4 inert-sweep failure. The only escape is a BYPASSRLS role owning the
views, which CLAUDE.md forbids. So: tables with RLS, rebuilt inside each
tenant's scope, one transaction per tenant (readers see old or new, never half —
the property `CONCURRENTLY` exists for).

**Reporting reads other modules' tables.** It is what a read model is. It does
so read-only, under RLS, and nothing outside `reporting` writes its tables.

**A sent quote is immutable; an approved one is not.** What the customer
received has to stay reproducible, so an edit after send is a new version. An
approval was for particular numbers, so editing an approved quote sends it back
through approval.

**`QuoteSent` moves the deal; `quote` does not write `opportunity`.** ADR-03,
plus `latest_quote_sent_at` so the older version's late event loses.

**MRR comes from the price book through a port, resolved per call.** `quote`
imports `account`, and `account` consumes the price; importing `QuoteModule`
into the ports module would make `account`'s construction depend on itself.

**Every imported row goes through `LeadService.create`.** Normalisation, dedupe,
assignment, the SLA timer and `LeadCreated` all happen as for a lead typed into
the form. It is slower — about 60 ms a row — and the alternative is a second,
weaker way to create a lead.

**A merge is not rolled back.** FR-02.5's merge re-parents history; undoing it
is a second merge, not a rollback. Rollback reports the count instead of
pretending.

**`exceljs`, not `xlsx`.** npm's `xlsx` is frozen at a release with open
high-severity advisories, which the CI audit this task added would fail.

**The rate limiter fails open.** A limiter that takes the API down because Redis
blinked is a self-inflicted outage; the account lockout still stands.

**Unknown keys in a body are ignored, not rejected.** The route walk accepts a
2xx for a body of nothing but hostile extras; making every schema `.strict()`
would break older clients on additive changes. Pollution and 5xx are the
invariants.

**The OpenAPI document is built from the schemas that run.** Swagger lists the
mounted routes; the request shapes come from the Zod schemas the handlers parse.
Decorators maintained alongside would drift. Path parameters come from the path
template, because Swagger infers them from `design:paramtypes`, which the
esbuild toolchain does not emit.

## Bugs found and fixed this task

**1. Audit retention never dropped a partition (FR-14.1).** `pg_get_expr`
renders a timestamptz bound as `'2019-02-01 00:00:00+00'`; the parser expected
a date, got Invalid Date, and treated every partition as "keep". Found by the
retro's outer-entry, two-tenant scheduled-job test.

**2. Tax-inclusive quotes reported tax inside "net".** `quote.net_amount` is
documented as before tax; in inclusive mode it held the gross. Revenue reports
built on it would have included GST.

**3. The top-deals index could not serve its query.** `amount_base DESC` sorts
NULLs first; the query orders `NULLS LAST`. At 20k deals the plan was a Seq
Scan plus Sort. Found by the dashboard plan assertion; fixed forward in
V202609111330.

**4. Five list routes returned 500 on hostile query input.** `limit=-1` and
`from=not-a-date` reached Postgres unvalidated on `/forecast`, `/notifications`,
`/tasks`, `/admin/automation/executions` and audit field history. Found by the
route walk; every query on every route is now Zod-parsed.

**5. `PATCH /tasks/:id` answered 200 for a task that does not exist** when the
patch was empty. It now checks and 404s.

**6. A non-UUID route id was a database error.** Any `/x/not-a-uuid` became a
500 from the driver. A global pipe now makes it a 400 naming the field.

**7. Search paid the trigram cost on every keystroke.** Measured, then split
into two phases.

**8. Nine high/critical dependency advisories** (handlebars, multer, drizzle-orm,
and path-to-regexp, lodash, js-yaml via @nestjs/swagger, vitest). Upgraded or
pinned in `pnpm.overrides`; `pnpm audit --audit-level high` is clean.

**9. The quote approval notifications had subscribers but no handlers.** The
consumer group received the events and did nothing. Handlers added, with a test.

## Known gaps

- **FR-12.1 is proven at 50k leads, not the 1M records its criterion names.**
- **Search under RLS: fixed with `crm_search` definer functions (2026-09-17).**
  `@@` is `ts_match_vq`, not `LEAKPROOF`, and `lead` has `FORCE ROW LEVEL
  SECURITY`, so as `crm_app` the GIN index could never serve a token match —
  every typeahead was a seq scan (~49 ms at 50k, 49,000 rows filtered, linear
  in table size). `V202609171500__search_definer_functions.sql` adds
  `search_{lead,contact,account,opportunity,note}_ids(query, lim)`, owned by
  `crm_search` (NOLOGIN, BYPASSRLS, SELECT on the five searchable tables only).
  Each reads the tenant from `app.tenant_id`, raises without it, and returns
  ids + rank; `SearchService` joins them back as `crm_app` under RLS and the
  record ACL. A reader with `all` scope asks for `limit` candidates; a narrower
  reader asks for 1,000, because the function ranks the whole tenant before
  the ACL is applied — a rep whose own matches all rank below the top 1,000 in
  the tenant would miss them (the known trade-off).
  Plan of the function body as `crm_search`, 50k: Bitmap Index Scan on
  `idx_lead_search`, 11 ms. Timings, 30 typeahead queries, idle machine:
  | Leads | p50 | p95 | max | lead body plan |
  |---|---|---|---|---|
  | 50k, before (seq scan) | 81 ms | 106 ms | 110 ms | Seq Scan, 49 ms |
  | 50k, after | 30 ms | 34 ms | 35 ms | Bitmap Index Scan, 11 ms |
  | 300k, after (run once, `SEARCH_PERF_ROWS=300000`) | 58 ms | 82 ms | 97 ms | Bitmap Index Scan, 37 ms |
  Tests: the pinned plan test now asserts the index scan inside the function;
  a cross-tenant test proves a term existing only in tenant B returns nothing
  with tenant A in scope (directly and through the service) while tenant B
  finds it; a function called with no tenant raises. The trigram fallback
  (`%`) is unchanged and still scans — it only runs when the exact pass comes
  back short.
- **Import throughput is ~60 ms/row** (~17 rows/s). A 50,000-row file takes
  about 50 minutes. Correct and resumable, but a batched create path in `lead`
  is the fix if large imports are routine.
- **Imports are leads only.** Accounts and contacts can be exported, not
  imported.
- **FR-09.2 has no XLSX export; FR-07.5 has no DOCX and no template editor;
  there is no Marketing dashboard** (its widgets are attribution, which is cut).
- **Ending MRR for past months uses each subscription's current rate.** The
  subscription row keeps no history; movement is taken from audit diffs.
- **Response schemas are not declared**, so the generated client types response
  bodies as `unknown`.
- **Zod schemas are still not in `packages/shared`.**
- **NFR-04's infrastructure half** — TLS policy, KMS, the secrets vault — is
  Terraform's and not built; no ASVS assessment, no pentest.
- **The CI workflow is still a file in `infra/github-actions`**, not running.
- Carried: no attachment virus scanning; two of four notification channels; SSE
  has no replay; `TenantDirectory` is fed from config.

## Next task

**Day 6 — the web SPA against the generated client.** The API surface is now
complete enough for the MVP's screens, typed end to end: leads, the Kanban
board, the Account 360, the quote builder and approval inbox, the three
dashboards, search, and the import wizard. Response schemas on the server are
the first piece of that work, so the client stops returning `unknown`.
