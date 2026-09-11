-- Migration 0005 — reference data seed.
--
-- The tenant, the capability matrix from FRD 3.3, the territories and business
-- hours from FRD Appendix B, the picklists from FRD Appendix A, and the three
-- default pipelines from FR-04 with their exact stage names and probabilities.
--
-- Why a migration and not an application seeder: this is reference data the
-- schema is meaningless without. A role table with no roles cannot authorise a
-- request, and a fresh database that boots into a state where nobody can log in
-- is not a working environment. Making it a migration also means the
-- integration suite exercises the real seed rather than a test fixture that
-- could drift from it.
--
-- Every id below is a fixed literal rather than a generated value. Seeds are
-- referenced by tests and by later migrations, so they must be stable across
-- environments — this is the one place ADR-04's "generate ids in the app" does
-- not apply, because there is no application involved. The literals are still
-- valid UUIDv7 (version nibble 7, RFC 4122 variant) so nothing downstream has
-- to special-case them.

-- RLS is FORCE on every table here and crm_migrate is not exempt, so the seed
-- must run inside a tenant scope exactly as the application would. SET LOCAL
-- keeps it scoped to this migration's transaction.
SET LOCAL app.tenant_id = '01900000-0000-7000-8000-000000000001';

INSERT INTO tenant (id, name, region) VALUES
    ('01900000-0000-7000-8000-000000000001', 'Medro Hi-Tech Symbol Private Limited', 'ap-south-1');

-- ---------------------------------------------------------------------------
-- Permissions — the capability column of FRD 3.3.
--
-- A permission is a capability, not a scope. "A manager sees every record" is
-- the SAME `lead.read` permission held at a wider scope, never a separate
-- permission and never a bypass (TAD 2.5). Scope lives on role_permission.
-- ---------------------------------------------------------------------------
INSERT INTO permission (id, key, description) VALUES
    ('01900000-0001-7000-8000-000000000001', 'lead.read',          'View leads'),
    ('01900000-0001-7000-8000-000000000002', 'lead.write',         'Create and edit leads'),
    ('01900000-0001-7000-8000-000000000003', 'lead.delete',        'Delete leads'),
    ('01900000-0001-7000-8000-000000000004', 'deal.read',          'View opportunities'),
    ('01900000-0001-7000-8000-000000000005', 'deal.write',         'Create and edit opportunities'),
    ('01900000-0001-7000-8000-000000000006', 'deal.reassign',      'Reassign record ownership'),
    ('01900000-0001-7000-8000-000000000007', 'account.read',       'View accounts'),
    ('01900000-0001-7000-8000-000000000008', 'account.write',      'Create and edit accounts'),
    ('01900000-0001-7000-8000-000000000009', 'contact.read',       'View contacts'),
    ('01900000-0001-7000-8000-00000000000a', 'contact.write',      'Create and edit contacts'),
    ('01900000-0001-7000-8000-00000000000b', 'activity.read',      'View activities'),
    ('01900000-0001-7000-8000-00000000000c', 'activity.write',     'Log activities'),
    ('01900000-0001-7000-8000-00000000000d', 'task.read',          'View tasks'),
    ('01900000-0001-7000-8000-00000000000e', 'task.write',         'Create and edit tasks'),
    ('01900000-0001-7000-8000-00000000000f', 'quote.read',         'View quotes'),
    ('01900000-0001-7000-8000-000000000010', 'quote.write',        'Create and edit quotes'),
    ('01900000-0001-7000-8000-000000000011', 'quote.approve',      'Approve quotes'),
    ('01900000-0001-7000-8000-000000000012', 'report.read',        'View reports and dashboards'),
    ('01900000-0001-7000-8000-000000000013', 'export.bulk',        'Export records in bulk'),
    ('01900000-0001-7000-8000-000000000014', 'import.run',         'Import records'),
    ('01900000-0001-7000-8000-000000000015', 'user.manage',        'Manage users, roles and teams'),
    ('01900000-0001-7000-8000-000000000016', 'pipeline.configure', 'Configure pipelines and stages'),
    ('01900000-0001-7000-8000-000000000017', 'field.configure',    'Configure custom fields and picklists'),
    ('01900000-0001-7000-8000-000000000018', 'integration.manage', 'Manage integrations and credentials'),
    ('01900000-0001-7000-8000-000000000019', 'audit.read',         'View the audit log');

-- ---------------------------------------------------------------------------
-- Roles — FRD 3.2, minus Pre-sales and Marketing.
--
-- Those two are cut from the MVP (CLAUDE.md scope). They are not seeded rather
-- than seeded-and-unused, because a role that exists but has never had its
-- permission matrix reviewed is worse than an absent one: it can be assigned.
-- ---------------------------------------------------------------------------
INSERT INTO role (id, tenant_id, key, name, is_system) VALUES
    ('01900000-0002-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', 'super_admin',      'Super Admin',      true),
    ('01900000-0002-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', 'sales_manager',    'Sales Manager',    true),
    ('01900000-0002-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', 'sales_rep',        'Sales Rep',        true),
    ('01900000-0002-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', 'customer_success', 'Customer Success', true),
    ('01900000-0002-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001', 'read_only',        'Read-only',        true);

-- Super Admin: every capability, unrestricted.
INSERT INTO role_permission (role_id, permission_id, tenant_id, scope)
SELECT '01900000-0002-7000-8000-000000000001', p.id, '01900000-0000-7000-8000-000000000001', 'all'
FROM permission p;

-- Sales Manager: all records across the team, approvals, exports, pipeline
-- configuration and the audit log — but not user or integration management
-- (FRD 3.3 gives both to Super Admin alone).
INSERT INTO role_permission (role_id, permission_id, tenant_id, scope)
SELECT '01900000-0002-7000-8000-000000000002', p.id, '01900000-0000-7000-8000-000000000001', 'all'
FROM permission p
WHERE p.key IN (
    'lead.read', 'lead.write', 'lead.delete', 'deal.read', 'deal.write',
    'deal.reassign', 'account.read', 'account.write', 'contact.read',
    'contact.write', 'activity.read', 'activity.write', 'task.read',
    'task.write', 'quote.read', 'quote.write', 'quote.approve',
    'report.read', 'export.bulk', 'import.run', 'pipeline.configure',
    'audit.read'
);

-- Sales Rep: reads across their team, writes only what they own.
--
-- The split is the point. "Team" on read is what lets a rep cover for a
-- colleague; "own" on write is what stops them editing that colleague's deal.
-- Both run through the same predicate at different widths (TAD 2.5).
INSERT INTO role_permission (role_id, permission_id, tenant_id, scope)
SELECT '01900000-0002-7000-8000-000000000003', p.id, '01900000-0000-7000-8000-000000000001', 'team'
FROM permission p
WHERE p.key IN (
    'lead.read', 'deal.read', 'account.read', 'contact.read',
    'activity.read', 'task.read', 'quote.read'
);

INSERT INTO role_permission (role_id, permission_id, tenant_id, scope)
SELECT '01900000-0002-7000-8000-000000000003', p.id, '01900000-0000-7000-8000-000000000001', 'own'
FROM permission p
WHERE p.key IN (
    'lead.write', 'deal.write', 'account.write', 'contact.write',
    'activity.write', 'task.write', 'quote.write', 'report.read'
);

-- Customer Success: accounts and the renewal pipeline. Reads accounts and
-- contacts across the book of business, writes only their own deals.
INSERT INTO role_permission (role_id, permission_id, tenant_id, scope)
SELECT '01900000-0002-7000-8000-000000000004', p.id, '01900000-0000-7000-8000-000000000001', 'all'
FROM permission p
WHERE p.key IN (
    'account.read', 'account.write', 'contact.read', 'contact.write',
    'deal.read', 'activity.read', 'task.read', 'report.read'
);

INSERT INTO role_permission (role_id, permission_id, tenant_id, scope)
SELECT '01900000-0002-7000-8000-000000000004', p.id, '01900000-0000-7000-8000-000000000001', 'own'
FROM permission p
WHERE p.key IN ('deal.write', 'activity.write', 'task.write');

-- Read-only / Auditor: sees everything, changes nothing.
INSERT INTO role_permission (role_id, permission_id, tenant_id, scope)
SELECT '01900000-0002-7000-8000-000000000005', p.id, '01900000-0000-7000-8000-000000000001', 'all'
FROM permission p
WHERE p.key IN (
    'lead.read', 'deal.read', 'account.read', 'contact.read',
    'activity.read', 'task.read', 'quote.read', 'report.read', 'audit.read'
);

-- ---------------------------------------------------------------------------
-- Territories — FRD Appendix A, narrowed to the four the MVP routes on.
-- ---------------------------------------------------------------------------
INSERT INTO territory (id, tenant_id, name, code, timezone) VALUES
    ('01900000-0003-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', 'India', 'IN',    'Asia/Kolkata'),
    ('01900000-0003-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', 'UAE',   'AE',    'Asia/Dubai'),
    ('01900000-0003-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', 'US',    'US',    'America/New_York'),
    ('01900000-0003-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', 'Other', 'OTHER', 'Asia/Kolkata');

-- Business hours — FRD Appendix B.
-- India: Mon–Sat 09:30–18:30 IST. UAE: Mon–Fri 09:00–18:00 GST.
-- US and Other default to a Mon–Fri 09:00–18:00 week in their own zone; the
-- FRD does not specify them and Q7 is still open, so this is the conservative
-- reading rather than an invention — an admin edits it without a deployment.
INSERT INTO business_hours (id, tenant_id, territory_id, day_of_week, opens_at, closes_at)
SELECT
    ('01900000-0004-7000-8000-0000000000' || lpad(row_number() OVER ()::text, 2, '0'))::uuid,
    '01900000-0000-7000-8000-000000000001',
    t.territory_id,
    t.day_of_week,
    t.opens_at,
    t.closes_at
FROM (
    SELECT '01900000-0003-7000-8000-000000000001'::uuid AS territory_id, d AS day_of_week,
           '09:30'::time AS opens_at, '18:30'::time AS closes_at
      FROM generate_series(1, 6) d
    UNION ALL
    SELECT '01900000-0003-7000-8000-000000000002'::uuid, d, '09:00'::time, '18:00'::time
      FROM generate_series(1, 5) d
    UNION ALL
    SELECT '01900000-0003-7000-8000-000000000003'::uuid, d, '09:00'::time, '18:00'::time
      FROM generate_series(1, 5) d
    UNION ALL
    SELECT '01900000-0003-7000-8000-000000000004'::uuid, d, '09:00'::time, '18:00'::time
      FROM generate_series(1, 5) d
) t;

-- ---------------------------------------------------------------------------
-- Picklists — FRD Appendix A.
--
-- These are `is_system` because code names them (loss_reason drives the
-- Win/Loss report, unqualified_reason is required when a lead is Unqualified).
-- The key is fixed; the values stay fully editable, which is the whole reason
-- they are rows and not a PostgreSQL enum (TAD 3.1).
-- ---------------------------------------------------------------------------
INSERT INTO picklist (id, tenant_id, key, label, is_system) VALUES
    ('01900000-0005-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', 'unqualified_reason', 'Unqualified reason', true),
    ('01900000-0005-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', 'loss_reason',        'Loss reason',        true),
    ('01900000-0005-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', 'service_interest',   'Service interest',   true),
    ('01900000-0005-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', 'current_hr_tool',    'Current HR tool',    true),
    ('01900000-0005-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001', 'buying_role',        'Buying role',        true),
    ('01900000-0005-7000-8000-000000000006', '01900000-0000-7000-8000-000000000001', 'lead_source',        'Lead source',        true),
    ('01900000-0005-7000-8000-000000000007', '01900000-0000-7000-8000-000000000001', 'industry',           'Industry',           true);

INSERT INTO picklist_value (id, tenant_id, picklist_id, value, label, position)
SELECT
    ('01900000-0006-7000-8000-' || lpad((row_number() OVER ())::text, 12, '0'))::uuid,
    '01900000-0000-7000-8000-000000000001',
    v.picklist_id,
    v.value,
    v.label,
    v.position
FROM (
    -- Unqualified reason (Appendix A)
    SELECT '01900000-0005-7000-8000-000000000001'::uuid AS picklist_id, 'not_icp' AS value, 'Not ICP' AS label, 1 AS position UNION ALL
    SELECT '01900000-0005-7000-8000-000000000001', 'no_budget',           'No budget', 2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000001', 'no_authority',        'No authority', 3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000001', 'no_need',             'No need', 4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000001', 'bad_data',            'Bad data / invalid contact', 5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000001', 'competitor_employee', 'Competitor employee', 6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000001', 'spam',                'Spam', 7 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000001', 'duplicate',           'Duplicate', 8 UNION ALL

    -- Loss reason (Appendix A)
    SELECT '01900000-0005-7000-8000-000000000002', 'price',            'Price', 1 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000002', 'timing',           'Timing', 2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000002', 'no_decision',      'No decision', 3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000002', 'went_competitor',  'Went with competitor', 4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000002', 'internal_build',   'Internal build', 5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000002', 'unresponsive',     'Unresponsive', 6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000002', 'not_a_fit',        'Not a fit', 7 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000002', 'lost_tender',      'Lost tender (L1)', 8 UNION ALL

    -- Service interest (Appendix A)
    SELECT '01900000-0005-7000-8000-000000000003', 'ai_ml',            'AI/ML', 1 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000003', 'web_dev',          'Web development', 2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000003', 'mobile_app',       'Mobile app development', 3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000003', 'cloud_devops',     'Cloud & DevOps', 4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000003', 'custom_software',  'Custom software', 5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000003', 'data_engineering', 'Data engineering', 6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000003', 'staff_aug',        'Staff augmentation', 7 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000003', 'other',            'Other', 8 UNION ALL

    -- Current HR tool (Appendix A) — the MedroWorks displacement question
    SELECT '01900000-0005-7000-8000-000000000004', 'none_excel',       'None / Excel', 1 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000004', 'keka',             'Keka', 2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000004', 'greythr',          'greytHR', 3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000004', 'zoho_people',      'Zoho People', 4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000004', 'darwinbox',        'Darwinbox', 5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000004', 'sap_successfactors','SAP SuccessFactors', 6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000004', 'other',            'Other', 7 UNION ALL

    -- Buying role (Appendix A)
    SELECT '01900000-0005-7000-8000-000000000005', 'champion',        'Champion', 1 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000005', 'decision_maker',  'Decision maker', 2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000005', 'economic_buyer',  'Economic buyer', 3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000005', 'influencer',      'Influencer', 4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000005', 'end_user',        'End user', 5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000005', 'blocker',         'Blocker', 6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000005', 'procurement',     'Procurement', 7 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000005', 'legal',           'Legal', 8 UNION ALL

    -- Lead source. Flat, not the two-level taxonomy: FR-02.3 is DEFERRED by the
    -- MVP scope, which keeps a single source field. The picklist is the field.
    SELECT '01900000-0005-7000-8000-000000000006', 'outbound_apollo', 'Outbound — Apollo', 1 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000006', 'inbound_website', 'Inbound — Website', 2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000006', 'marketplace',     'Marketplace (Upwork / Clutch / GeM)', 3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000006', 'partner',         'Partner', 4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000006', 'referral',        'Referral', 5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000006', 'event',           'Event', 6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000006', 'product_trial',   'Product — MedroWorks Trial', 7 UNION ALL

    -- Industry: admin-editable per TAD 3.1, seeded with the ICP starting set.
    SELECT '01900000-0005-7000-8000-000000000007', 'it_services',     'IT services', 1 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000007', 'manufacturing',   'Manufacturing', 2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000007', 'retail',          'Retail', 3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000007', 'healthcare',      'Healthcare', 4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000007', 'bfsi',            'BFSI', 5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000007', 'education',       'Education', 6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000007', 'logistics',       'Logistics', 7 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000007', 'other',           'Other', 8
) v;

-- ---------------------------------------------------------------------------
-- Currency rates (FR-07.2, FR-04.2). INR is the base and is always 1.
-- Indicative opening rates; an admin maintains them from the console.
-- ---------------------------------------------------------------------------
INSERT INTO currency_rate (id, tenant_id, currency, rate_to_inr, effective_from) VALUES
    ('01900000-0007-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', 'INR', 1.000000,  DATE '2026-01-01'),
    ('01900000-0007-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', 'AED', 24.000000, DATE '2026-01-01'),
    ('01900000-0007-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', 'USD', 88.000000, DATE '2026-01-01');

-- ---------------------------------------------------------------------------
-- Pipelines and stages — FR-04, verbatim.
--
-- Stage names, order and probabilities are the FRD's launch configuration.
-- `required_fields` and `checklist` encode the entry/exit criteria the same
-- table gives in prose, because FR-04.1 requires a stage move to be blocked
-- until they are satisfied — prose in a document cannot block anything.
-- ---------------------------------------------------------------------------
INSERT INTO pipeline (id, tenant_id, name, key, business_line, position) VALUES
    ('01900000-0008-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', 'Services',            'services',   'services',   1),
    ('01900000-0008-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', 'MedroWorks',          'medroworks', 'medroworks', 2),
    ('01900000-0008-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', 'Renewal & Expansion', 'renewal',    'medroworks', 3);

INSERT INTO stage (id, tenant_id, pipeline_id, name, key, position, probability, kind, required_fields, checklist, stagnation_days)
VALUES
    -- Services pipeline (FR-04). Stagnation 14 days (Appendix B).
    ('01900000-0009-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000001', 'Discovery',     'discovery',     1,  10, 'open', '{}',                                    '["Discovery call booked","Pain and scope notes captured"]', 14),
    ('01900000-0009-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000001', 'Scoping',       'scoping',       2,  25, 'open', '{}',                                    '["Requirements documented","Pre-sales estimate task created"]', 14),
    ('01900000-0009-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000001', 'Proposal Sent', 'proposal_sent', 3,  45, 'open', '{amount,expected_close}',               '["Quote/SOW generated and sent","Follow-up task exists"]', 14),
    ('01900000-0009-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000001', 'Negotiation',   'negotiation',   4,  65, 'open', '{amount,expected_close}',               '["Client feedback on commercials logged"]', 14),
    ('01900000-0009-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000001', 'Verbal Yes',    'verbal_yes',    5,  85, 'open', '{amount,expected_close}',               '["Client confirmed intent in writing","Contract sent"]', 14),
    ('01900000-0009-7000-8000-000000000006', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000001', 'Closed Won',    'closed_won',    6, 100, 'won',  '{amount}',                              '["Signed SOW/PO attached","Kickoff handoff summary generated"]', NULL),
    ('01900000-0009-7000-8000-000000000007', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000001', 'Closed Lost',   'closed_lost',   7,   0, 'lost', '{loss_reason_id}',                      '["Loss reason and competitor captured"]', NULL),

    -- MedroWorks pipeline (FR-04). Trial stages rot at 7 days (Appendix B).
    ('01900000-0009-7000-8000-000000000011', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000002', 'Trial / Demo Booked',        'trial_demo_booked', 1,  10, 'open', '{}',                        '["Trial tenant created or demo scheduled"]', 7),
    ('01900000-0009-7000-8000-000000000012', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000002', 'Demo Done',                  'demo_done',         2,  25, 'open', '{}',                        '["Demo completed","Employee count captured","Current tool captured"]', 7),
    ('01900000-0009-7000-8000-000000000013', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000002', 'Evaluation',                 'evaluation',        3,  40, 'open', '{}',                        '["Trial active","Usage signals visible","Champion identified"]', 7),
    ('01900000-0009-7000-8000-000000000014', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000002', 'Proposal',                   'proposal',          4,  60, 'open', '{amount,expected_close}',   '["Pricing quote sent"]', 14),
    ('01900000-0009-7000-8000-000000000015', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000002', 'Procurement',                'procurement',       5,  80, 'open', '{amount,expected_close}',   '["Commercial agreed","Contract/DPA in review"]', 14),
    ('01900000-0009-7000-8000-000000000016', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000002', 'Closed Won',                 'closed_won',        6, 100, 'won',  '{amount}',                  '["Subscription activated","Onboarding task set created for CSM"]', NULL),
    ('01900000-0009-7000-8000-000000000017', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000002', 'Closed Lost / Churned Trial','closed_lost',       7,   0, 'lost', '{loss_reason_id}',          '["Loss reason and competitor captured"]', NULL),

    -- Renewal & Expansion pipeline (FR-04, FR-03.5).
    ('01900000-0009-7000-8000-000000000021', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000003', 'Upcoming (90 days)',  'upcoming',      1,  70, 'open', '{}',                      '["Auto-created 90 days before renewal date"]', 30),
    ('01900000-0009-7000-8000-000000000022', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000003', 'Health Check',        'health_check',  2,  75, 'open', '{}',                      '["CSM logged usage review and risks"]', 14),
    ('01900000-0009-7000-8000-000000000023', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000003', 'Proposal',            'proposal',      3,  85, 'open', '{amount,expected_close}', '["Renewal/expansion quote sent"]', 14),
    ('01900000-0009-7000-8000-000000000024', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000003', 'Renewed / Expanded',  'renewed',       4, 100, 'won',  '{amount}',                '["New term recorded","MRR updated"]', NULL),
    ('01900000-0009-7000-8000-000000000025', '01900000-0000-7000-8000-000000000001', '01900000-0008-7000-8000-000000000003', 'Churned',             'churned',       5,   0, 'lost', '{loss_reason_id}',        '["Churn reason captured"]', NULL);
