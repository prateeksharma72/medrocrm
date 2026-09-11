-- Migration 0009 — lead reference data.
--
-- The two-level source taxonomy from FR-02.3, the scoring rules and SLA
-- policies from FRD Appendix B, a starting assignment rule, and the built-in
-- saved views from FR-02.11.
--
-- Same reasoning as migration 0005: a lead cannot be created without a source,
-- and a scoring engine with no rules silently scores everything zero. This is
-- reference data the schema is meaningless without.

SET LOCAL app.tenant_id = '01900000-0000-7000-8000-000000000001';

-- ---------------------------------------------------------------------------
-- Source → Sub-source (FR-02.3), the FRD's own examples.
-- ---------------------------------------------------------------------------
INSERT INTO lead_source (id, tenant_id, parent_id, key, name, is_system) VALUES
    ('01900000-0010-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', NULL, 'outbound',    'Outbound',    true),
    ('01900000-0010-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', NULL, 'inbound',     'Inbound',     true),
    ('01900000-0010-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', NULL, 'marketplace', 'Marketplace', true),
    ('01900000-0010-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', NULL, 'partner',     'Partner',     true),
    ('01900000-0010-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001', NULL, 'referral',    'Referral',    true),
    ('01900000-0010-7000-8000-000000000006', '01900000-0000-7000-8000-000000000001', NULL, 'event',       'Event',       true),
    ('01900000-0010-7000-8000-000000000007', '01900000-0000-7000-8000-000000000001', NULL, 'product',     'Product',     true);

INSERT INTO lead_source (id, tenant_id, parent_id, key, name, is_system) VALUES
    -- Outbound → Apollo UAE (the FRD's worked example)
    ('01900000-0011-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000001', 'outbound_apollo_uae',   'Apollo UAE',   false),
    ('01900000-0011-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000001', 'outbound_apollo_india', 'Apollo India', false),
    ('01900000-0011-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000001', 'outbound_linkedin',     'LinkedIn',     false),

    -- Inbound → Website. `is_system` because the webhook resolves it by key.
    ('01900000-0011-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000002', 'inbound_website', 'Website', true),
    ('01900000-0011-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000002', 'inbound_email',   'sales@ email', true),

    -- Marketplace → Upwork, Clutch, GeM
    ('01900000-0011-7000-8000-000000000006', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000003', 'marketplace_upwork', 'Upwork', false),
    ('01900000-0011-7000-8000-000000000007', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000003', 'marketplace_clutch', 'Clutch', false),
    ('01900000-0011-7000-8000-000000000008', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000003', 'marketplace_gem',    'GeM',    false),

    -- Partner → SAP BTP, Databricks, Snowflake
    ('01900000-0011-7000-8000-000000000009', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000004', 'partner_sap_btp',    'SAP BTP',    false),
    ('01900000-0011-7000-8000-00000000000a', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000004', 'partner_databricks', 'Databricks', false),
    ('01900000-0011-7000-8000-00000000000b', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000004', 'partner_snowflake',  'Snowflake',  false),

    -- Product → MedroWorks Trial. `is_system`: the product-event consumer
    -- resolves it by key when a trial sign-up becomes a lead.
    ('01900000-0011-7000-8000-00000000000c', '01900000-0000-7000-8000-000000000001', '01900000-0010-7000-8000-000000000007', 'product_medroworks_trial', 'MedroWorks Trial', true);

-- ---------------------------------------------------------------------------
-- Scoring rules — FRD Appendix B, verbatim.
--
-- ICP fit caps at 50 and engagement caps at 50, so a lead tops out at 100.
-- `condition` is data read by an allow-listed interpreter (ADR-07): there is no
-- expression language here that could execute anything.
-- ---------------------------------------------------------------------------
INSERT INTO scoring_rule (id, tenant_id, bucket, key, label, condition, points, cap, position) VALUES
    -- ICP fit (max 50)
    ('01900000-0012-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', 'icp', 'employee_count_band',
     'Employee count 50–500',
     '{"field":"cf.employee_count","op":"between","value":[50,500]}', 20, NULL, 1),
    ('01900000-0012-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', 'icp', 'target_industry',
     'Target industry',
     '{"field":"cf.industry","op":"in","value":["it_services","manufacturing","bfsi","retail","healthcare"]}', 10, NULL, 2),
    ('01900000-0012-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', 'icp', 'territory_in_ae',
     'Territory India or UAE',
     '{"field":"territory_code","op":"in","value":["IN","AE"]}', 10, NULL, 3),
    ('01900000-0012-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', 'icp', 'decision_maker_contact',
     'Has an HR/tech decision-maker contact',
     '{"field":"authority","op":"present"}', 10, NULL, 4),

    -- Engagement (max 50)
    ('01900000-0012-7000-8000-000000000011', '01900000-0000-7000-8000-000000000001', 'engagement', 'email_reply',
     'Email reply', '{"event":"email_reply"}', 15, NULL, 1),
    ('01900000-0012-7000-8000-000000000012', '01900000-0000-7000-8000-000000000001', 'engagement', 'meeting_booked',
     'Meeting booked', '{"event":"meeting_booked"}', 20, NULL, 2),
    ('01900000-0012-7000-8000-000000000013', '01900000-0000-7000-8000-000000000001', 'engagement', 'trial_activated',
     'Trial activated', '{"event":"trial_activated"}', 20, NULL, 3),
    -- The only capped rule in Appendix B: "+2 (cap 10)".
    ('01900000-0012-7000-8000-000000000014', '01900000-0000-7000-8000-000000000001', 'engagement', 'email_open',
     'Email open', '{"event":"email_open"}', 2, 10, 4),
    ('01900000-0012-7000-8000-000000000015', '01900000-0000-7000-8000-000000000001', 'engagement', 'pricing_page_visit',
     'Website pricing page visit', '{"event":"pricing_page_visit"}', 5, NULL, 5),
    -- Negative, and deliberately large: an unsubscribe should take a lead out
    -- of "Hot" in one step (Appendix B: −50).
    ('01900000-0012-7000-8000-000000000016', '01900000-0000-7000-8000-000000000001', 'engagement', 'unsubscribe',
     'Unsubscribed', '{"event":"unsubscribe"}', -50, NULL, 6);

-- ---------------------------------------------------------------------------
-- SLA policies — FRD Appendix B.
--
-- First match by position wins, so the specific trial policy is checked before
-- the general inbound one. Outbound has no policy: "sequence cadence governs".
-- ---------------------------------------------------------------------------
INSERT INTO sla_policy (id, tenant_id, name, source_id, business_line, first_touch_minutes, position) VALUES
    ('01900000-0013-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     'MedroWorks trial sign-up — 1 business hour',
     '01900000-0011-7000-8000-00000000000c', NULL, 60, 1),
    ('01900000-0013-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     'Inbound website — 2 business hours',
     '01900000-0011-7000-8000-000000000004', NULL, 120, 2),
    ('01900000-0013-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001',
     'Inbound email — 2 business hours',
     '01900000-0011-7000-8000-000000000005', NULL, 120, 3),
    -- Catch-all for the rest of Inbound, including sub-sources an admin adds
    -- later. Without it a new sub-source would silently have no SLA.
    ('01900000-0013-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001',
     'Inbound (any) — 2 business hours',
     '01900000-0010-7000-8000-000000000002', NULL, 120, 4);

-- ---------------------------------------------------------------------------
-- Assignment rules — FR-02.7.
--
-- Ordered, first match wins. The MedroWorks-trial rule is first because
-- FR-02.7 names it explicitly ("MedroWorks trials → CSM"); the round robins
-- are the general case.
--
-- Targets are seeded empty: they name real users, and there are none yet in a
-- fresh environment. An admin adds members from the console, and until then
-- the rules match but assign nobody, leaving leads in the Unassigned view —
-- which is visible and correct, rather than silently dropping them.
-- ---------------------------------------------------------------------------
INSERT INTO assignment_rule
    (id, tenant_id, name, position, business_line, territory_id, source_id, strategy, open_lead_cap)
VALUES
    ('01900000-0014-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     'MedroWorks trial sign-ups to Customer Success', 1,
     NULL, NULL, '01900000-0011-7000-8000-00000000000c', 'round_robin', NULL),

    ('01900000-0014-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     'MedroWorks — India round robin', 2,
     'medroworks', '01900000-0003-7000-8000-000000000001', NULL, 'round_robin', 50),

    ('01900000-0014-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001',
     'MedroWorks — UAE round robin', 3,
     'medroworks', '01900000-0003-7000-8000-000000000002', NULL, 'round_robin', 50),

    ('01900000-0014-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001',
     'Services — India round robin', 4,
     'services', '01900000-0003-7000-8000-000000000001', NULL, 'round_robin', 50),

    ('01900000-0014-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001',
     'Services — UAE round robin', 5,
     'services', '01900000-0003-7000-8000-000000000002', NULL, 'round_robin', 50),

    -- The backstop. Without a final catch-all a lead that matches nothing is
    -- unassigned and nobody is told; with it, the outcome is at least
    -- deterministic and appears in the audit trail with a rule id.
    ('01900000-0014-7000-8000-00000000000f', '01900000-0000-7000-8000-000000000001',
     'Everything else — round robin', 99,
     NULL, NULL, NULL, 'round_robin', 100);

-- ---------------------------------------------------------------------------
-- Built-in saved views — FR-02.11.
--
-- `user_id IS NULL` means built-in: every user sees them and nobody can delete
-- them. They are stored as the same filter DSL the list endpoint parses, so a
-- built-in view and a user's own view are the same mechanism (TAD 2.9).
-- ---------------------------------------------------------------------------
INSERT INTO saved_view (id, tenant_id, object_type, user_id, key, name, filter, sort, is_system, position) VALUES
    ('01900000-0015-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', 'lead', NULL,
     'my_leads', 'My Leads', 'owner_id:eq:$me', '-created_at', true, 1),
    ('01900000-0015-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', 'lead', NULL,
     'team_leads', 'Team Leads', 'owner_team_id:eq:$myTeam', '-created_at', true, 2),
    ('01900000-0015-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', 'lead', NULL,
     'unassigned', 'Unassigned', 'owner_id:null:', '-created_at', true, 3),
    -- "SLA at risk": a live deadline and no first touch yet. The threshold is
    -- expressed as a filter rather than a special endpoint so it composes with
    -- everything else a user might add.
    ('01900000-0015-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', 'lead', NULL,
     'sla_at_risk', 'SLA at risk', 'sla_first_touch_at:null:,sla_due_at:nnull:', 'sla_due_at', true, 4),
    -- Appendix B: hot is score >= 60.
    ('01900000-0015-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001', 'lead', NULL,
     'hot', 'Hot', 'score:gte:60', '-score', true, 5),
    ('01900000-0015-7000-8000-000000000006', '01900000-0000-7000-8000-000000000001', 'lead', NULL,
     'nurture', 'Nurture', 'status:eq:nurture', 'nurture_until', true, 6);

-- ---------------------------------------------------------------------------
-- Custom-field mapping for conversion (FR-02.13).
--
-- Seeded empty on purpose: mappings name custom fields, and which ones exist
-- is a per-installation decision. The table's presence is what makes
-- conversion copy them; its emptiness is not a gap.
-- ---------------------------------------------------------------------------
