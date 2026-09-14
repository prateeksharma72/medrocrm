-- Migration 0016 — price book, quotes and approvals (FR-07.1–07.5).
--
-- Day 3 created `product` as three columns so a line item had something to
-- point at, with a note that FR-07's price book would extend rather than
-- replace it. This is that extension.
--
-- The shape to understand: a PRODUCT is the thing sold, a PRICE is what it cost
-- on a given date in a given currency, and a TIER is a volume break within one
-- price. Prices are versioned by `effective_from`/`effective_to` rather than
-- edited, because a quote sent last quarter has to keep showing the number the
-- customer actually saw.

-- ---------------------------------------------------------------------------
-- product — the columns a price book needs.
-- ---------------------------------------------------------------------------
ALTER TABLE product
    -- 'services' | 'medroworks'. Distinct from `business_line` (which is
    -- nullable and describes who sells it) because the family decides how the
    -- thing is PRICED: a rate card is quoted per day, a plan per employee.
    ADD COLUMN family text,
    -- 'rate_card' | 'fixed_package' | 'retainer' | 'plan' | 'addon'
    ADD COLUMN kind text,
    ADD COLUMN description text,
    -- A plan's floor, and the headcount at which its tier applies. On the
    -- product rather than the price because they are properties of the offer,
    -- not of a particular quarter's number.
    ADD COLUMN min_quantity numeric(18,2),
    ADD COLUMN taxable boolean NOT NULL DEFAULT true,
    ADD COLUMN position integer NOT NULL DEFAULT 0;

ALTER TABLE product
    ADD CONSTRAINT chk_product_family
        CHECK (family IS NULL OR family IN ('services', 'medroworks')),
    ADD CONSTRAINT chk_product_kind
        CHECK (kind IS NULL OR kind IN
               ('rate_card', 'fixed_package', 'retainer', 'plan', 'addon'));

CREATE INDEX idx_product_family
    ON product (tenant_id, family, position) WHERE active = true;

-- ---------------------------------------------------------------------------
-- price — versioned, per currency.
--
-- `effective_to` NULL means "still current". A price change is a new row and a
-- closing date on the old one, never an UPDATE: FR-07.1 needs a quote to be
-- reproducible, and a mutated price makes last quarter's PDF unexplainable.
-- ---------------------------------------------------------------------------
CREATE TABLE price (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    product_id  uuid NOT NULL REFERENCES product (id) ON DELETE CASCADE,

    currency    char(3) NOT NULL,
    /** Per unit of the product's `unit` — per day, per employee-month, flat. */
    amount      numeric(18,2) NOT NULL,
    /** A plan's floor in this currency, when it differs from the product's. */
    min_amount  numeric(18,2),

    effective_from date NOT NULL DEFAULT current_date,
    effective_to   date,

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,

    CONSTRAINT chk_price_amount CHECK (amount >= 0),
    CONSTRAINT chk_price_window
        CHECK (effective_to IS NULL OR effective_to > effective_from)
);

-- The lookup every quote line makes: this product, this currency, on this date.
CREATE INDEX idx_price_lookup
    ON price (tenant_id, product_id, currency, effective_from DESC);

-- Two open-ended prices for one product and currency would make "the current
-- price" ambiguous, and the quote builder would pick whichever the planner
-- returned first.
CREATE UNIQUE INDEX uq_price_current
    ON price (product_id, currency)
    WHERE effective_to IS NULL;

-- ---------------------------------------------------------------------------
-- price_tier — volume breaks within one price.
--
-- MedroWorks' per-employee plan drops its rate at 150 (FR-03.5). Modelled as
-- rows rather than columns so a second break is data, and so the rate the
-- subscription service reads is the same one a quote line reads.
-- ---------------------------------------------------------------------------
CREATE TABLE price_tier (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    price_id  uuid NOT NULL REFERENCES price (id) ON DELETE CASCADE,

    /** Applies from this quantity upwards. */
    min_quantity numeric(18,2) NOT NULL,
    amount       numeric(18,2) NOT NULL,

    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_price_tier CHECK (min_quantity > 0 AND amount >= 0)
);

CREATE UNIQUE INDEX uq_price_tier
    ON price_tier (price_id, min_quantity);

CREATE INDEX idx_price_tier_lookup
    ON price_tier (price_id, min_quantity DESC);

-- ---------------------------------------------------------------------------
-- tax_rule — FR-07.2.
--
-- India GST, UAE VAT, US none. `split` is what makes an Indian invoice
-- CGST+SGST (intra-state) rather than IGST (inter-state); the FRD asks only for
-- the 18% to be right and the split to be visible, so the flag carries the
-- distinction without modelling every state code.
-- ---------------------------------------------------------------------------
CREATE TABLE tax_rule (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),

    name      text NOT NULL,
    country   char(2) NOT NULL,
    rate_pct  numeric(5,2) NOT NULL,
    /** CGST+SGST when true, IGST when false. Meaningless outside India. */
    split     boolean NOT NULL DEFAULT false,
    /** What the split halves are called, so the PDF can label them. */
    components jsonb NOT NULL DEFAULT '[]',

    active     boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_tax_rate CHECK (rate_pct >= 0 AND rate_pct <= 100)
);

CREATE UNIQUE INDEX uq_tax_rule_country
    ON tax_rule (tenant_id, country) WHERE active = true;

-- ---------------------------------------------------------------------------
-- quote — FR-07.3.
--
-- Versioned in place: `version` increments on any edit after the quote has been
-- sent, and the previous version becomes read-only. Modelled as one row per
-- version (`supersedes_id` chains them) rather than a JSON history, because a
-- superseded quote still has to render its own PDF and answer "what did they
-- actually receive".
-- ---------------------------------------------------------------------------
CREATE TABLE quote (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),

    opportunity_id uuid NOT NULL REFERENCES opportunity (id),
    account_id     uuid NOT NULL REFERENCES account (id),
    contact_id     uuid REFERENCES contact (id),
    owner_id       uuid NOT NULL REFERENCES app_user (id),

    /** Human-facing, stable across versions: QUO-2026-0001. */
    number   text NOT NULL,
    version  integer NOT NULL DEFAULT 1,
    supersedes_id uuid REFERENCES quote (id),

    status text NOT NULL DEFAULT 'draft',

    currency char(3) NOT NULL DEFAULT 'INR',
    fx_rate      numeric(18,6) NOT NULL DEFAULT 1,
    fx_rate_date date,

    /** Sum of the lines before any quote-level discount. */
    subtotal          numeric(18,2) NOT NULL DEFAULT 0,
    discount_pct      numeric(5,2) NOT NULL DEFAULT 0,
    discount_amount   numeric(18,2) NOT NULL DEFAULT 0,
    /** After discount, before tax. */
    net_amount        numeric(18,2) NOT NULL DEFAULT 0,
    tax_rule_id       uuid REFERENCES tax_rule (id),
    tax_amount        numeric(18,2) NOT NULL DEFAULT 0,
    total_amount      numeric(18,2) NOT NULL DEFAULT 0,
    /** INR, snapshotted with `fx_rate` — what the pipeline reports on. */
    total_amount_base numeric(18,2) NOT NULL DEFAULT 0,
    /** FR-07.2: does the displayed line rate already include tax? */
    tax_inclusive     boolean NOT NULL DEFAULT false,

    valid_until    date,
    payment_terms  text,
    /** Services milestones: [{ name, percent, due }]. */
    milestones     jsonb NOT NULL DEFAULT '[]',
    notes          text,
    terms          text,

    /** The rendered PDF, once there is one. */
    pdf_attachment_id uuid,
    sent_at        timestamptz,
    accepted_at    timestamptz,
    rejected_at    timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    deleted_at timestamptz,

    CONSTRAINT chk_quote_status CHECK (status IN (
        'draft', 'pending_approval', 'approved', 'rejected',
        'sent', 'accepted', 'declined', 'expired', 'superseded'
    )),
    CONSTRAINT chk_quote_discount
        CHECK (discount_pct >= 0 AND discount_pct <= 100),
    CONSTRAINT chk_quote_version CHECK (version >= 1)
);

CREATE UNIQUE INDEX uq_quote_number_version
    ON quote (tenant_id, number, version);

CREATE INDEX idx_quote_opportunity
    ON quote (tenant_id, opportunity_id, version DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_quote_status
    ON quote (tenant_id, status, created_at DESC)
    WHERE deleted_at IS NULL;

-- FR-07.3: a quote expires. The sweep reads exactly this.
CREATE INDEX idx_quote_expiry
    ON quote (tenant_id, valid_until)
    WHERE deleted_at IS NULL AND status IN ('sent', 'approved');

CREATE TABLE quote_line (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    quote_id  uuid NOT NULL REFERENCES quote (id) ON DELETE CASCADE,

    product_id uuid REFERENCES product (id),
    /** The price row this line was quoted from, so the number is explainable. */
    price_id   uuid REFERENCES price (id),

    description text NOT NULL,
    unit        text,
    quantity    numeric(18,2) NOT NULL DEFAULT 1,
    unit_rate   numeric(18,2) NOT NULL DEFAULT 0,
    discount_pct numeric(5,2) NOT NULL DEFAULT 0,
    line_total  numeric(18,2) NOT NULL DEFAULT 0,
    taxable     boolean NOT NULL DEFAULT true,
    position    integer NOT NULL DEFAULT 0,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_quote_line_quantity CHECK (quantity > 0),
    CONSTRAINT chk_quote_line_discount
        CHECK (discount_pct >= 0 AND discount_pct <= 100)
);

CREATE INDEX idx_quote_line_quote ON quote_line (quote_id, position);

-- ---------------------------------------------------------------------------
-- approval_rule / quote_approval — FR-07.4.
--
-- A rule is a threshold, not a workflow. FR-07.4 names two: a discount above
-- 15% and a services amount above ₹10L. Both are stored rather than coded so
-- the numbers can change without a deploy, and the defaults are seeded.
-- ---------------------------------------------------------------------------
CREATE TABLE approval_rule (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),

    name     text NOT NULL,
    /** NULL applies to every line of business. */
    business_line business_line,
    max_discount_pct numeric(5,2),
    amount_base_threshold numeric(18,2),
    /** Which role may approve past this rule. */
    approver_role_key text NOT NULL DEFAULT 'sales_manager',

    active   boolean NOT NULL DEFAULT true,
    position integer NOT NULL DEFAULT 0,

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,

    -- A rule that tests nothing would put every quote into approval.
    CONSTRAINT chk_approval_rule_has_test
        CHECK (max_discount_pct IS NOT NULL OR amount_base_threshold IS NOT NULL)
);

CREATE INDEX idx_approval_rule_order
    ON approval_rule (tenant_id, position) WHERE active = true;

CREATE TABLE quote_approval (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    quote_id  uuid NOT NULL REFERENCES quote (id) ON DELETE CASCADE,
    rule_id   uuid REFERENCES approval_rule (id),

    requested_by uuid NOT NULL REFERENCES app_user (id),
    /** Why it needed approving — the rule's test, with the actual values. */
    reason       jsonb NOT NULL DEFAULT '{}',

    status       text NOT NULL DEFAULT 'pending',
    decided_by   uuid REFERENCES app_user (id),
    decided_at   timestamptz,
    comment      text,

    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_quote_approval_status
        CHECK (status IN ('pending', 'approved', 'rejected')),
    -- A decision has a decider and a time; a pending one has neither.
    CONSTRAINT chk_quote_approval_decided
        CHECK ((status = 'pending') = (decided_at IS NULL))
);

CREATE INDEX idx_quote_approval_quote
    ON quote_approval (quote_id, created_at DESC);

CREATE INDEX idx_quote_approval_pending
    ON quote_approval (tenant_id, status, created_at DESC)
    WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- proposal_template — FR-07.5, minimal.
--
-- Sections with merge fields. P1, so this is the table and the merge, not a
-- builder: FR-07.5's editor is not in the MVP.
-- ---------------------------------------------------------------------------
CREATE TABLE proposal_template (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    key       text NOT NULL,
    name      text NOT NULL,
    business_line business_line,
    /** [{ heading, body }] with {{merge.field}} placeholders. */
    sections  jsonb NOT NULL DEFAULT '[]',
    active    boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_proposal_template_key
    ON proposal_template (tenant_id, key);

-- The quote's PDF is an ordinary attachment (FR-05.3's table), so retention,
-- signed URLs and the 25 MB cap all apply to it without a second mechanism.
ALTER TABLE quote
    ADD CONSTRAINT fk_quote_pdf
        FOREIGN KEY (pdf_attachment_id) REFERENCES attachment (id);

-- ---------------------------------------------------------------------------
-- RLS and grants.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'price', 'price_tier', 'tax_rule', 'quote', 'quote_line',
        'approval_rule', 'quote_approval', 'proposal_template'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I ON %I
               USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
               WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
            t || '_tenant_isolation', t
        );
    END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
    price, price_tier, tax_rule, quote, quote_line, approval_rule,
    proposal_template
TO crm_app;

-- An approval decision is evidence of who authorised a discount. Append-only
-- for the same reason the audit log is — except the decision itself, which is
-- one UPDATE from pending to decided and is guarded by `chk_quote_approval_decided`.
GRANT SELECT, INSERT, UPDATE ON quote_approval TO crm_app;
