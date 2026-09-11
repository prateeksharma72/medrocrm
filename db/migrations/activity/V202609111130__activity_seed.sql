-- Migration 0015 — playbooks, automation rules and the call-outcome picklist.
--
-- Reference data, not fixtures: these rows are what the system does out of the
-- box, and a test that asserts on them is asserting on the shipped
-- configuration rather than one invented for the test.

SET LOCAL app.tenant_id = '01900000-0000-7000-8000-000000000001';

-- ---------------------------------------------------------------------------
-- Call outcome (FR-05.2) — admin-editable, so a picklist rather than an enum
-- (CLAUDE.md's rule for sets that change at runtime).
-- ---------------------------------------------------------------------------
INSERT INTO picklist (id, tenant_id, key, label, is_system) VALUES
    ('01900000-0005-7000-8000-000000000008', '01900000-0000-7000-8000-000000000001', 'call_outcome', 'Call outcome', true),
    ('01900000-0005-7000-8000-000000000009', '01900000-0000-7000-8000-000000000001', 'task_type',    'Task type',    true);

INSERT INTO picklist_value (id, tenant_id, picklist_id, value, label, position)
SELECT
    ('01900000-0016-7000-8000-' || lpad((row_number() OVER ())::text, 12, '0'))::uuid,
    '01900000-0000-7000-8000-000000000001',
    v.picklist_id, v.value, v.label, v.position
FROM (
    SELECT '01900000-0005-7000-8000-000000000008'::uuid AS picklist_id, 'connected'      AS value, 'Connected'            AS label, 1 AS position UNION ALL
    SELECT '01900000-0005-7000-8000-000000000008', 'no_answer',        'No answer',            2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000008', 'voicemail',        'Left voicemail',       3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000008', 'callback',         'Callback requested',   4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000008', 'wrong_number',     'Wrong number',         5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000008', 'not_interested',   'Not interested',       6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000008', 'meeting_booked',   'Meeting booked',       7 UNION ALL

    SELECT '01900000-0005-7000-8000-000000000009', 'follow_up',  'Follow-up',   1 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000009', 'call',       'Call',        2 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000009', 'email',      'Email',       3 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000009', 'meeting',    'Meeting',     4 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000009', 'demo',       'Demo',        5 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000009', 'proposal',   'Proposal',    6 UNION ALL
    SELECT '01900000-0005-7000-8000-000000000009', 'onboarding', 'Onboarding',  7
) AS v;

-- ---------------------------------------------------------------------------
-- Playbooks (FR-05.5).
--
-- Offsets are BUSINESS days from the moment the playbook is applied, resolved
-- against the assignee's territory calendar — so "day 2" on a Thursday is
-- Monday in India, not Saturday.
-- ---------------------------------------------------------------------------
INSERT INTO playbook (id, tenant_id, key, name, description, applies_to, business_line, is_system) VALUES
    ('01900000-0017-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     'inbound_follow_up', 'Inbound follow-up',
     'Five touches over seven business days for an inbound enquiry.',
     'lead', NULL, true),
    ('01900000-0017-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     'medroworks_trial', 'MedroWorks trial',
     'Day 0 / 2 / 5 / 10 cadence for a trial sign-up.',
     'lead', 'medroworks', true);

INSERT INTO playbook_step (id, tenant_id, playbook_id, position, title, description, task_type, priority, offset_days) VALUES
    -- Inbound follow-up: five steps across seven business days.
    ('01900000-0018-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000001', 1, 'Call the enquiry',                'First touch. The SLA clock is already running (FR-02.8).', 'call',      'high',   0),
    ('01900000-0018-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000001', 2, 'Send intro email with case study', 'Reference the service they enquired about.',               'email',     'normal', 1),
    ('01900000-0018-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000001', 3, 'Second call attempt',              'Different time of day from the first.',                    'call',      'normal', 3),
    ('01900000-0018-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000001', 4, 'LinkedIn touch',                   'Connect and reference the enquiry.',                       'follow_up', 'low',    5),
    ('01900000-0018-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000001', 5, 'Final attempt, then decide',       'Qualify, nurture or mark unqualified with a reason.',      'follow_up', 'normal', 7),

    -- MedroWorks trial: the FRD's day 0 / 2 / 5 / 10 cadence.
    ('01900000-0018-7000-8000-000000000011', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000002', 1, 'Welcome call and tenant check',     'Confirm the trial tenant is live and reachable.',          'call',       'high',   0),
    ('01900000-0018-7000-8000-000000000012', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000002', 2, 'Guided setup session',             'Employee import and the first payroll cycle.',             'demo',       'high',   2),
    ('01900000-0018-7000-8000-000000000013', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000002', 3, 'Usage check-in',                   'Which modules are actually being used.',                   'call',       'normal', 5),
    ('01900000-0018-7000-8000-000000000014', '01900000-0000-7000-8000-000000000001', '01900000-0017-7000-8000-000000000002', 4, 'Conversion conversation',          'Pricing, headcount and the decision timeline.',            'proposal',   'high',   10);

-- ---------------------------------------------------------------------------
-- Automation rules (FR-08, MVP subset).
--
-- Position order is evaluation order within a trigger. All four are the ones
-- the task named; nothing here was invented.
--
-- `assign` with `{"strategy": "role"}` picks round-robin among the users
-- holding that role rather than naming a person: a rule that names a user stops
-- working the day they leave, and that failure is silent.
-- ---------------------------------------------------------------------------
INSERT INTO automation_rule
    (id, tenant_id, name, position, trigger, trigger_days, filters, action, action_params, is_system)
VALUES
    ('01900000-0019-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     'MedroWorks trial → Customer Success', 1,
     'lead.created', NULL,
     '{"source_key": "product", "sub_source_key": "product_medroworks_trial"}',
     'assign', '{"strategy": "role", "roleKey": "customer_success"}', true),

    ('01900000-0019-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     'MedroWorks trial → trial playbook', 2,
     'lead.created', NULL,
     '{"sub_source_key": "product_medroworks_trial"}',
     'apply_playbook', '{"playbookKey": "medroworks_trial"}', true),

    ('01900000-0019-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001',
     'Any inbound source → inbound follow-up playbook', 3,
     'lead.created', NULL,
     '{"source_key": "inbound"}',
     'apply_playbook', '{"playbookKey": "inbound_follow_up"}', true),

    ('01900000-0019-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001',
     'Idle deal → task for the owner', 1,
     'deal.idle', 14,
     '{}',
     'create_task', '{"title": "Deal has gone quiet — re-engage or close it", "type": "follow_up", "priority": "high", "dueInDays": 1}', true),

    ('01900000-0019-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001',
     'Idle deal → tell the manager', 2,
     'deal.idle', 14,
     '{}',
     'notify', '{"target": "manager", "template": "deal_idle"}', true),

    ('01900000-0019-7000-8000-000000000006', '01900000-0000-7000-8000-000000000001',
     'SLA breached → tell the manager', 1,
     'lead.sla_breached', NULL,
     '{}',
     'notify', '{"target": "manager", "template": "sla_breached", "urgent": true}', true);
