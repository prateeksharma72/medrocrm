-- Migration 0017 — the price book, tax rules and approval thresholds.
--
-- Reference data. The MedroWorks plan prices are the FRD's: ₹199 per employee
-- per month, a ₹4,999 floor, a break at 150 employees, and a founding-partner
-- flat ₹2,999. Those numbers lived in `PRICING` constants from Day 3; they now
-- live here, and the subscription service reads them from the table.
--
-- The broken rate (₹149) is still the assumption recorded as open question Q10.
-- Moving it into a row is what makes answering that question an UPDATE rather
-- than a deploy.

SET LOCAL app.tenant_id = '01900000-0000-7000-8000-000000000001';

-- ---------------------------------------------------------------------------
-- Tax rules (FR-07.2)
-- ---------------------------------------------------------------------------
INSERT INTO tax_rule (id, tenant_id, name, country, rate_pct, split, components)
VALUES
    ('01900000-0020-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     'India GST', 'IN', 18.00, true,
     '[{"name": "CGST", "rate": 9}, {"name": "SGST", "rate": 9}]'),
    ('01900000-0020-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     'UAE VAT', 'AE', 5.00, false, '[{"name": "VAT", "rate": 5}]'),
    ('01900000-0020-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001',
     'US — no sales tax collected', 'US', 0.00, false, '[]');

-- ---------------------------------------------------------------------------
-- Services: role rate cards, fixed packages, retainer (FR-07.1)
-- ---------------------------------------------------------------------------
INSERT INTO product
    (id, tenant_id, name, code, unit, rate, currency, business_line, family,
     kind, description, position, active, created_at, updated_at)
VALUES
    ('01900000-0021-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     'Senior Java Engineer', 'SVC-JAVA-SR', 'day', 0, 'INR', 'services',
     'services', 'rate_card', 'Time-and-materials day rate.', 1, true, now(), now()),
    ('01900000-0021-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     'DevOps Engineer', 'SVC-DEVOPS', 'day', 0, 'INR', 'services',
     'services', 'rate_card', 'Time-and-materials day rate.', 2, true, now(), now()),
    ('01900000-0021-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001',
     'ML Engineer', 'SVC-ML', 'day', 0, 'INR', 'services',
     'services', 'rate_card', 'Time-and-materials day rate.', 3, true, now(), now()),

    ('01900000-0021-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001',
     'Landing Site', 'SVC-PKG-SITE', 'fixed', 0, 'INR', 'services',
     'services', 'fixed_package', 'Fixed-scope marketing site.', 4, true, now(), now()),
    ('01900000-0021-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001',
     'MVP Application', 'SVC-PKG-MVP', 'fixed', 0, 'INR', 'services',
     'services', 'fixed_package', 'Fixed-scope MVP build.', 5, true, now(), now()),

    ('01900000-0021-7000-8000-000000000006', '01900000-0000-7000-8000-000000000001',
     'Engineering Retainer', 'SVC-RETAINER', 'licence_month', 0, 'INR', 'services',
     'services', 'retainer', 'Monthly capacity retainer.', 6, true, now(), now()),

-- ---------------------------------------------------------------------------
-- MedroWorks: the plans and their add-ons (FR-03.5, FR-07.1)
-- ---------------------------------------------------------------------------
    ('01900000-0021-7000-8000-000000000011', '01900000-0000-7000-8000-000000000001',
     'MedroWorks Growth', 'MW-PLAN-GROWTH', 'licence_month', 0, 'INR', 'medroworks',
     'medroworks', 'plan', 'Per employee per month, billed monthly.',
     1, true, now(), now()),
    ('01900000-0021-7000-8000-000000000012', '01900000-0000-7000-8000-000000000001',
     'MedroWorks Founding Partner', 'MW-PLAN-FOUNDING', 'licence_month', 0, 'INR',
     'medroworks', 'medroworks', 'plan',
     'Flat monthly rate, whatever the headcount.', 2, true, now(), now()),

    ('01900000-0021-7000-8000-000000000013', '01900000-0000-7000-8000-000000000001',
     'Implementation', 'MW-ADD-IMPL', 'fixed', 0, 'INR', 'medroworks',
     'medroworks', 'addon', 'One-off tenant setup and configuration.',
     3, true, now(), now()),
    ('01900000-0021-7000-8000-000000000014', '01900000-0000-7000-8000-000000000001',
     'Data Migration', 'MW-ADD-MIGRATION', 'fixed', 0, 'INR', 'medroworks',
     'medroworks', 'addon', 'Employee and payroll history import.',
     4, true, now(), now()),
    ('01900000-0021-7000-8000-000000000015', '01900000-0000-7000-8000-000000000001',
     'Training', 'MW-ADD-TRAINING', 'day', 0, 'INR', 'medroworks',
     'medroworks', 'addon', 'Admin and HR training, per day.', 5, true, now(), now());

-- The plans' floors. On the product because they are properties of the offer.
UPDATE product SET min_quantity = 1
 WHERE id = '01900000-0021-7000-8000-000000000011';

-- ---------------------------------------------------------------------------
-- Prices, per currency. INR is the list; AED and USD are the published
-- equivalents rather than a conversion, because a quote in AED should show a
-- round number rather than whatever today's rate produced.
-- ---------------------------------------------------------------------------
INSERT INTO price
    (id, tenant_id, product_id, currency, amount, min_amount, effective_from,
     created_at, updated_at)
VALUES
    -- Services day rates
    ('01900000-0022-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000001', 'INR', 18000,  NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000001', 'AED',   850,  NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000003', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000001', 'USD',   230,  NULL, '2026-01-01', now(), now()),

    ('01900000-0022-7000-8000-000000000004', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000002', 'INR', 16000,  NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000005', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000002', 'AED',   750,  NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000006', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000002', 'USD',   205,  NULL, '2026-01-01', now(), now()),

    ('01900000-0022-7000-8000-000000000007', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000003', 'INR', 22000,  NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000008', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000003', 'AED',  1000,  NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000009', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000003', 'USD',   280,  NULL, '2026-01-01', now(), now()),

    -- Fixed packages
    ('01900000-0022-7000-8000-00000000000a', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000004', 'INR', 250000, NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-00000000000b', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000004', 'AED',  11000, NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-00000000000c', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000005', 'INR', 1800000, NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-00000000000d', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000005', 'AED',   82000, NULL, '2026-01-01', now(), now()),

    -- Retainer
    ('01900000-0022-7000-8000-00000000000e', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000006', 'INR', 400000, NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-00000000000f', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000006', 'AED',  18000, NULL, '2026-01-01', now(), now()),

    -- MedroWorks Growth: ₹199 per employee per month, floor ₹4,999.
    ('01900000-0022-7000-8000-000000000011', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000011', 'INR', 199, 4999, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000012', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000011', 'AED',   9,  225, '2026-01-01', now(), now()),

    -- Founding Partner: flat, so quantity is irrelevant and there is no floor.
    ('01900000-0022-7000-8000-000000000013', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000012', 'INR', 2999, NULL, '2026-01-01', now(), now()),

    -- Add-ons
    ('01900000-0022-7000-8000-000000000014', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000013', 'INR', 75000, NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000015', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000014', 'INR', 50000, NULL, '2026-01-01', now(), now()),
    ('01900000-0022-7000-8000-000000000016', '01900000-0000-7000-8000-000000000001', '01900000-0021-7000-8000-000000000015', 'INR', 25000, NULL, '2026-01-01', now(), now());

-- The volume break (FR-03.5). One row, and it is now the only place the
-- ₹149 assumption lives.
INSERT INTO price_tier (id, tenant_id, price_id, min_quantity, amount)
VALUES
    ('01900000-0023-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     '01900000-0022-7000-8000-000000000011', 150, 149),
    ('01900000-0023-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     '01900000-0022-7000-8000-000000000012', 150, 7);

-- ---------------------------------------------------------------------------
-- Approval thresholds (FR-07.4) — the FRD's two, as data.
-- ---------------------------------------------------------------------------
INSERT INTO approval_rule
    (id, tenant_id, name, business_line, max_discount_pct,
     amount_base_threshold, approver_role_key, position, created_at, updated_at)
VALUES
    ('01900000-0024-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     'Discount above 15%', NULL, 15.00, NULL, 'sales_manager', 1, now(), now()),
    ('01900000-0024-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     'Services quote above ₹10L', 'services', NULL, 1000000, 'sales_manager',
     2, now(), now());

-- ---------------------------------------------------------------------------
-- A proposal template (FR-07.5, minimal)
-- ---------------------------------------------------------------------------
INSERT INTO proposal_template (id, tenant_id, key, name, business_line, sections)
VALUES (
    '01900000-0025-7000-8000-000000000001',
    '01900000-0000-7000-8000-000000000001',
    'services_sow', 'Services SOW', 'services',
    '[
      {"heading": "Overview", "body": "Prepared for {{account.name}} on {{quote.date}}."},
      {"heading": "Scope", "body": "{{quote.notes}}"},
      {"heading": "Commercials", "body": "Total {{quote.currency}} {{quote.total}}, valid until {{quote.validUntil}}."},
      {"heading": "Milestones", "body": "{{quote.milestones}}"},
      {"heading": "Terms", "body": "{{quote.terms}}"}
    ]'::jsonb
);
