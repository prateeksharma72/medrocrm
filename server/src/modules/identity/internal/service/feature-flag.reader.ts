import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';

/**
 * Feature flags for `/me` (FR-16.3).
 *
 * `feature_flag` is the `admin` module's table, and this is a read, not a
 * write — so it goes through raw SQL against the columns rather than importing
 * admin's Drizzle schema, which the boundary rule forbids.
 *
 * It is here rather than in admin because `/me` returns the capability map and
 * its flags together as one contract, and splitting the response across two
 * modules would mean two round trips for the SPA's first render.
 */
@Injectable()
export class FeatureFlagReader {
  constructor(private readonly db: TenantDb) {}

  /**
   * The flags this principal sees.
   *
   * A flag is on when it is enabled AND either targets nobody in particular or
   * targets this role or this user. Evaluating the targeting here rather than
   * returning the raw rows means the SPA never learns who else a staged
   * rollout covers.
   */
  async forPrincipal(
    principal: SecurityPrincipal,
  ): Promise<Record<string, boolean>> {
    const result = await this.db.read('flags.forPrincipal', async ({ client }) =>
      client.query<{ key: string; on: boolean }>(
        `SELECT key,
                enabled
                  AND (
                    cardinality(role_keys) = 0 AND cardinality(user_ids) = 0
                    OR $1 = ANY(role_keys)
                    OR $2::uuid = ANY(user_ids)
                  ) AS on
           FROM feature_flag`,
        [principal.roleKey, principal.userId],
      ),
    );

    return Object.fromEntries(result.rows.map((row) => [row.key, row.on]));
  }
}

/** Kept for the admin console's own listing, which needs the raw targeting. */
export const FEATURE_FLAG_COLUMNS = sql`key, description, enabled, role_keys, user_ids`;
