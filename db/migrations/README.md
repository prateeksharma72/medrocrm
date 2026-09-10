# Migrations

One folder per module, mirroring `server/src/modules/`. File names are
`V<yyyyMMddHHmm>__<module>_<desc>.sql` (TAD 2.12).

`pnpm db:generate` runs drizzle-kit and emits a draft from the Drizzle schema
files. The draft is a starting point, never the final artifact — hand-add
before committing:

- monthly range partitions (`activity`, `email_message`, `email_tracking_event`,
  `audit_event`, `workflow_execution_step`, `integration_inbound_event`)
- RLS policies (`tenant_id = current_setting('app.tenant_id')::uuid`)
- partial indexes (`WHERE deleted_at IS NULL`), GIN/trigram indexes
- grants, and the `REVOKE UPDATE, DELETE ON audit_event FROM crm_app`

Migrations are expand/contract, because blue-green runs two versions at once:
add column → deploy → backfill → drop, each as its own migration. A migration
that has shipped is immutable; correct it with a new one.

Migrations run as `crm_migrate` in a pre-deploy step. The app connects as
`crm_app`, which holds no DDL rights.
