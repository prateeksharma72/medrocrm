-- Migration 0019 — the deal remembers which quote it last took its amount from.
--
-- FR-07.3: sending a quote sets the opportunity's amount to that version. The
-- update arrives as a `QuoteSent` event, and delivery is at-least-once with no
-- ordering guarantee (CLAUDE.md) — so v1's event can land after v2's. Without a
-- record of what was already applied, a late redelivery would quietly put the
-- older, larger number back on the deal.
--
-- A timestamp rather than a version number: several quotes can exist on one
-- deal, each starting at v1, so version alone cannot say which is newest.

ALTER TABLE opportunity
    ADD COLUMN latest_quote_id      uuid,
    ADD COLUMN latest_quote_sent_at timestamptz;
