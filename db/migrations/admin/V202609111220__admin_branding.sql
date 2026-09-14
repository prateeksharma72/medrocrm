-- Migration 0018 — branding (FR-16.1, FR-07.3).
--
-- The Day 5 brief refers to a "branding table from Day 1". There was none —
-- Day 1 built identity and admin configuration without it — so it is created
-- here, where the first thing that needs it (the quote PDF) arrives, rather than
-- pretending it already existed.
--
-- One row per tenant and business line: Medro IT Services and MedroWorks send
-- quotes under different letterheads.

CREATE TABLE branding (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    /** NULL is the tenant-wide default. */
    business_line business_line,

    legal_name     text NOT NULL,
    display_name   text NOT NULL,
    address        text,
    tax_id         text,
    email          text,
    phone          text,
    website        text,
    /** A data: URI, so the PDF renderer never fetches over the network. */
    logo_data_uri  text,
    primary_colour text NOT NULL DEFAULT '#1F3A5F',
    accent_colour  text NOT NULL DEFAULT '#E07A2F',
    footer_note    text,

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,

    -- A colour reaches HTML. Constrained so a stored value cannot become markup.
    CONSTRAINT chk_branding_primary CHECK (primary_colour ~ '^#[0-9A-Fa-f]{6}$'),
    CONSTRAINT chk_branding_accent  CHECK (accent_colour  ~ '^#[0-9A-Fa-f]{6}$')
);

-- Two partial indexes rather than one over coalesce(business_line::text, ...):
-- an enum-to-text cast is not IMMUTABLE, so Postgres refuses it in an index.
CREATE UNIQUE INDEX uq_branding_line
    ON branding (tenant_id, business_line) WHERE business_line IS NOT NULL;
CREATE UNIQUE INDEX uq_branding_default
    ON branding (tenant_id) WHERE business_line IS NULL;

ALTER TABLE branding ENABLE ROW LEVEL SECURITY;
ALTER TABLE branding FORCE ROW LEVEL SECURITY;
CREATE POLICY branding_tenant_isolation ON branding
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON branding TO crm_app;

SET LOCAL app.tenant_id = '01900000-0000-7000-8000-000000000001';

INSERT INTO branding
    (id, tenant_id, business_line, legal_name, display_name, address, tax_id,
     email, website, primary_colour, accent_colour, footer_note)
VALUES
    ('01900000-0026-7000-8000-000000000001', '01900000-0000-7000-8000-000000000001',
     'services', 'Medro IT Services Private Limited', 'Medro IT Services',
     'Bengaluru, Karnataka, India', 'GSTIN 29ABCDE1234F1Z5',
     'sales@themedro.com', 'https://themedro.com',
     '#1F3A5F', '#E07A2F', 'Thank you for considering Medro.'),
    ('01900000-0026-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001',
     'medroworks', 'Medro IT Services Private Limited', 'MedroWorks',
     'Bengaluru, Karnataka, India', 'GSTIN 29ABCDE1234F1Z5',
     'hello@medroworks.com', 'https://medroworks.com',
     '#0F6E56', '#F2B134', 'MedroWorks — HR and payroll, done properly.');
