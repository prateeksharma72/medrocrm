import type { Config } from 'drizzle-kit';

/**
 * drizzle-kit generates SQL into db/migrations/<module>/ (TAD 2.12).
 *
 * Generated SQL is a starting point, not the artifact: partitioning, RLS
 * policies, partial indexes, GIN/trigram indexes and grants are hand-added to
 * the emitted file before it is committed (TAD 3.1, 3.5, 3.6, Appendix A).
 * Once a migration has shipped it is immutable — add a new one instead.
 */
export default {
  schema: './src/modules/*/internal/domain/*.schema.ts',
  out: '../db/migrations',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL! },
  // Expand/contract only: never let the tool drop or rewrite a shipped column.
  strict: true,
  verbose: true,
} satisfies Config;
