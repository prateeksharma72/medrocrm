import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { OPEN_LEAD_STATUSES } from '../domain/lead-status.js';

/**
 * Assignment rules (FR-02.7).
 *
 * "Round-robin per business line/territory, load-balanced (cap open leads per
 * rep), ownership by source, manual override by manager. Given round-robin
 * among 3 reps, 30 new leads assign 10 each; rep at cap is skipped; every
 * assignment writes an audit entry with the rule that fired."
 *
 * Ordered rules, first match wins. The interesting parts:
 *
 * **Round-robin state is a Redis counter per rule**, incremented with INCR.
 * Deriving the next rep from "who was assigned least recently" would need a
 * scan and would not be stable under concurrency — two leads arriving together
 * would both pick the same rep. INCR is atomic, so N leads across any number of
 * workers produce N distinct positions.
 *
 * **The cap is checked against the pool, not the winner.** Picking a rep and
 * then rejecting them would skew the rotation: the rep after a capped one would
 * get double. Instead the capped reps are removed first and the counter walks
 * the remaining pool, which keeps the distribution even — the "30 leads assign
 * 10 each" criterion.
 */
export interface AssignmentCandidate {
  readonly businessLine: string;
  readonly territoryId: string | null;
  readonly sourceId: string;
  readonly subSourceId: string | null;
  /** Who is creating the lead, when a person is. Only a sales rep keeps their own lead. */
  readonly createdBy?: string | null;
}

export interface AssignmentOutcome {
  readonly ownerId: Uuid | null;
  readonly ownerTeamId: Uuid | null;
  readonly ruleId: string | null;
  readonly ruleName: string | null;
  /** Why nobody was assigned, when `ownerId` is null. */
  readonly reason:
    | 'assigned'
    | 'no_matching_rule'
    | 'no_eligible_target'
    | 'all_targets_at_cap';
  /** The reps skipped for being at their cap, for the simulator to show. */
  readonly skippedAtCap: readonly string[];
}

interface RuleRow {
  id: string;
  name: string;
  position: number;
  business_line: string | null;
  territory_id: string | null;
  source_id: string | null;
  strategy: string;
  target_user_id: string | null;
  target_team_id: string | null;
  open_lead_cap: number | null;
}

@Injectable()
export class AssignmentService {
  constructor(
    private readonly db: TenantDb,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Decides an owner without writing anything.
   *
   * Split from the write so the simulator (FR-08.2: "simulator shows which rule
   * a sample lead would hit") and the real assignment run *the same code*. A
   * simulator that re-implemented the matcher would drift, and the day it
   * drifted is the day someone trusted it.
   *
   * `consumeRoundRobin` is the one difference: the simulator peeks at the
   * counter instead of advancing it, so running the simulator does not skew
   * the real rotation.
   */
  async decide(
    candidate: AssignmentCandidate,
    options: { consumeRoundRobin: boolean },
  ): Promise<AssignmentOutcome> {
    const rules = await this.activeRules();
    const rule = rules.find((entry) => this.matches(entry, candidate));

    if (!rule) {
      return {
        ownerId: null,
        ownerTeamId: null,
        ruleId: null,
        ruleName: null,
        reason: 'no_matching_rule',
        skippedAtCap: [],
      };
    }

    if (rule.strategy === 'fixed_user' && rule.target_user_id) {
      return {
        ownerId: rule.target_user_id as Uuid,
        ownerTeamId: await this.teamOf(rule.target_user_id),
        ruleId: rule.id,
        ruleName: rule.name,
        reason: 'assigned',
        skippedAtCap: [],
      };
    }

    const { pool, catchAll } = await this.poolFor(rule);
    if (pool.length === 0) {
      return {
        ownerId: null,
        ownerTeamId: null,
        ruleId: rule.id,
        ruleName: rule.name,
        reason: 'no_eligible_target',
        skippedAtCap: [],
      };
    }

    // Remove capped reps BEFORE the counter walks the pool, so the rotation
    // stays even across the reps who remain.
    const { eligible, skipped } =
      rule.open_lead_cap === null
        ? { eligible: pool, skipped: [] as string[] }
        : await this.applyCap(pool, rule.open_lead_cap);

    if (eligible.length === 0) {
      return {
        ownerId: null,
        ownerTeamId: null,
        ruleId: rule.id,
        ruleName: rule.name,
        reason: 'all_targets_at_cap',
        skippedAtCap: skipped,
      };
    }

    // A rep entering their own lead keeps it when the catch-all would otherwise
    // hand it to a colleague — provided they are under the cap. The counter is
    // not advanced: the rotation is for leads nobody has claimed.
    if (catchAll && candidate.createdBy && eligible.includes(candidate.createdBy)) {
      return {
        ownerId: candidate.createdBy as Uuid,
        ownerTeamId: await this.teamOf(candidate.createdBy),
        ruleId: rule.id,
        ruleName: rule.name,
        reason: 'assigned',
        skippedAtCap: skipped,
      };
    }

    const position = options.consumeRoundRobin
      ? await this.nextPosition(rule.id)
      : await this.peekPosition(rule.id);

    const ownerId = eligible[position % eligible.length]!;

    return {
      ownerId: ownerId as Uuid,
      ownerTeamId: await this.teamOf(ownerId),
      ruleId: rule.id,
      ruleName: rule.name,
      reason: 'assigned',
      skippedAtCap: skipped,
    };
  }

  /**
   * A manager's manual override (FR-02.7).
   *
   * Takes the caller's transaction so the reassignment and its audit entry
   * commit together. The permission check is the caller's job — this service
   * does not know about principals.
   */
  async reassign(
    tx: TenantTransaction,
    leadId: string,
    ownerId: Uuid,
  ): Promise<{ ownerTeamId: Uuid | null }> {
    const ownerTeamId = await this.teamOf(ownerId);

    await tx.client.query(
      `UPDATE lead
          SET owner_id = $2, owner_team_id = $3, updated_at = now(), updated_by = $4
        WHERE id = $1`,
      [leadId, ownerId, ownerTeamId, tx.context.userId],
    );

    return { ownerTeamId };
  }

  /** The ordered rules, as the matcher sees them. */
  async activeRules(): Promise<RuleRow[]> {
    const result = await this.db.read('assignment.rules', async ({ client }) =>
      client.query<RuleRow>(
        `SELECT id, name, position, business_line, territory_id, source_id,
                strategy, target_user_id, target_team_id, open_lead_cap
           FROM assignment_rule
          WHERE active = true
          ORDER BY position ASC`,
      ),
    );
    return result.rows;
  }

  /**
   * Rule matching. A NULL criterion means "any" (FR-02.7).
   *
   * A sub-source matches a rule targeting its parent, so a rule on "Inbound"
   * covers a sub-source an admin adds tomorrow — without it, every new
   * sub-source would silently fall through to the catch-all.
   */
  private matches(rule: RuleRow, candidate: AssignmentCandidate): boolean {
    if (rule.business_line && rule.business_line !== candidate.businessLine) {
      // `both` is a wildcard on the lead's side: a lead for both lines matches
      // a rule for either.
      if (candidate.businessLine !== 'both') return false;
    }

    if (rule.territory_id && rule.territory_id !== candidate.territoryId) {
      return false;
    }

    if (
      rule.source_id &&
      rule.source_id !== candidate.sourceId &&
      rule.source_id !== candidate.subSourceId
    ) {
      return false;
    }

    return true;
  }

  /** The round-robin pool: explicit targets, or the target team's members. */
  private async poolFor(rule: RuleRow): Promise<{ pool: string[]; catchAll: boolean }> {
    const explicit = await this.db.read('assignment.targets', async ({ client }) =>
      client.query<{ user_id: string }>(
        `SELECT t.user_id
           FROM assignment_rule_target t
           JOIN app_user u ON u.id = t.user_id
          WHERE t.rule_id = $1
            AND u.status = 'active'
            AND u.deleted_at IS NULL
          ORDER BY t.position ASC, t.user_id ASC`,
        [rule.id],
      ),
    );

    if (explicit.rows.length > 0) {
      return { pool: explicit.rows.map((row) => row.user_id), catchAll: false };
    }

    if (rule.target_team_id) {
      const team = await this.db.read('assignment.team', async ({ client }) =>
        client.query<{ id: string }>(
          `SELECT id FROM app_user
            WHERE team_id = $1 AND status = 'active' AND deleted_at IS NULL
            ORDER BY id ASC`,
          [rule.target_team_id],
        ),
      );

      return { pool: team.rows.map((row) => row.id), catchAll: false };
    }

    // A rule with neither targets nor a team — the seeded "everything else,
    // round robin" rule — rotates across every active sales rep (FR-02.7).
    // Managers and admins hold lead.write too, but they are not a queue.
    // Leaving these leads unowned would contradict that rule's intent; the SLA
    // clock runs either way (FR-02.8), so somebody has to be on the hook.
    const reps = await this.db.read('assignment.salesReps', async ({ client }) =>
      client.query<{ id: string }>(
        `SELECT u.id
           FROM app_user u
           JOIN role r ON r.id = u.role_id
          WHERE r.key = 'sales_rep' AND u.status = 'active' AND u.deleted_at IS NULL
          ORDER BY u.id ASC`,
      ),
    );

    return { pool: reps.rows.map((row) => row.id), catchAll: true };
  }

  /**
   * Who hears about a lead nobody could take: the sales managers covering its
   * territory, or every active sales manager when it has none (or nobody covers
   * it). An empty list only in a tenant with no sales managers at all.
   */
  async managersFor(territoryId: string | null): Promise<string[]> {
    const rows = await this.db.read('assignment.managers', async ({ client }) =>
      client.query<{ id: string; covers: boolean }>(
        `SELECT u.id,
                EXISTS (SELECT 1 FROM user_territory ut WHERE ut.user_id = u.id AND ut.territory_id = $1::uuid) AS covers
           FROM app_user u
           JOIN role r ON r.id = u.role_id
          WHERE r.key = 'sales_manager' AND u.status = 'active' AND u.deleted_at IS NULL
          ORDER BY u.id ASC`,
        [territoryId],
      ),
    );
    const covering = rows.rows.filter((row) => row.covers).map((row) => row.id);
    return covering.length > 0 ? covering : rows.rows.map((row) => row.id);
  }

  /**
   * Removes reps at or over the cap (FR-02.7).
   *
   * One query for the whole pool rather than one per rep: the pool is small
   * but this runs on every inbound lead, and FR-02.2 gives the whole path 60
   * seconds.
   */
  private async applyCap(
    pool: readonly string[],
    cap: number,
  ): Promise<{ eligible: string[]; skipped: string[] }> {
    const counts = await this.db.read('assignment.openCounts', async ({ client }) =>
      client.query<{ owner_id: string; open_count: string }>(
        `SELECT owner_id, count(*)::text AS open_count
           FROM lead
          WHERE owner_id = ANY($1::uuid[])
            AND status = ANY($2::lead_status[])
            AND deleted_at IS NULL
          GROUP BY owner_id`,
        [pool, OPEN_LEAD_STATUSES],
      ),
    );

    const openByOwner = new Map(
      counts.rows.map((row) => [row.owner_id, Number(row.open_count)]),
    );

    const eligible: string[] = [];
    const skipped: string[] = [];

    for (const userId of pool) {
      if ((openByOwner.get(userId) ?? 0) >= cap) skipped.push(userId);
      else eligible.push(userId);
    }

    return { eligible, skipped };
  }

  /**
   * The next position in the rotation, advancing the counter.
   *
   * INCR is atomic, so concurrent creates get distinct positions. The counter
   * is per rule and never reset — the modulo against a changing pool size is
   * what makes it a rotation rather than an index.
   */
  private async nextPosition(ruleId: string): Promise<number> {
    const value = await this.redis.incr(this.counterKey(ruleId));
    // INCR returns 1 on the first call; positions are zero-based.
    return value - 1;
  }

  /** Reads the counter without advancing it, for the simulator. */
  private async peekPosition(ruleId: string): Promise<number> {
    const raw = await this.redis.get(this.counterKey(ruleId));
    return raw ? Number(raw) : 0;
  }

  private counterKey(ruleId: string): string {
    return `assign:rr:${ruleId}`;
  }

  private async teamOf(userId: string): Promise<Uuid | null> {
    const result = await this.db.read('assignment.userTeam', async ({ client }) =>
      client.query<{ team_id: string | null }>(
        `SELECT team_id FROM app_user WHERE id = $1`,
        [userId],
      ),
    );
    return (result.rows[0]?.team_id as Uuid | null) ?? null;
  }
}
