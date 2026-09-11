import { Injectable } from '@nestjs/common';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { newId } from '../../../../shared-kernel/ids/uuidv7.js';

/**
 * Rule-based lead scoring (FR-02.9).
 *
 * "Rule-based score (ICP fit + engagement) with configurable weights. Score
 * recalculates within 5 min of any engagement event; scoring rules editable by
 * admin without deployment; score history visible on the lead."
 *
 * **Conditions are data, not code** (ADR-07). A rule's `condition` is a small
 * JSON object read by the allow-listed interpreter below — a fixed set of
 * operators over a read-only snapshot of the lead. There is no expression
 * language here, no `eval`, and no way for a row in the database to execute
 * anything. That is the whole reason the operator list is closed and an
 * unrecognised one scores zero rather than throwing: an admin typo must not
 * take scoring down for every lead.
 *
 * **Buckets cap independently.** Appendix B gives ICP fit max 50 and
 * engagement max 50. Capping the total instead would let a very engaged lead
 * mask a poor ICP fit, which is exactly the signal the split exists to keep.
 */
export type ScoreReason = 'created' | 'engagement' | 'rules_changed' | 'manual';

export interface ScoreBreakdownEntry {
  readonly key: string;
  readonly label: string;
  readonly bucket: 'icp' | 'engagement';
  readonly points: number;
  /** How many times an engagement rule matched, before its cap. */
  readonly occurrences?: number;
  readonly capped?: boolean;
}

export interface ScoreResult {
  readonly score: number;
  readonly scoreIcp: number;
  readonly scoreEngagement: number;
  readonly breakdown: readonly ScoreBreakdownEntry[];
}

/** The read-only snapshot a condition is evaluated against. */
export interface ScoringSnapshot {
  readonly leadId: string;
  readonly fields: Readonly<Record<string, unknown>>;
  /** Engagement kind → how many times it happened. */
  readonly engagementCounts: Readonly<Record<string, number>>;
}

interface RuleRow {
  id: string;
  bucket: 'icp' | 'engagement';
  key: string;
  label: string;
  condition: unknown;
  points: number;
  cap: number | null;
}

/** FRD Appendix B: each bucket is worth at most 50. */
const BUCKET_CAP = 50;
/** Appendix B: a lead is Hot at 60 or above. */
export const HOT_LEAD_THRESHOLD = 60;

@Injectable()
export class ScoringService {
  constructor(private readonly db: TenantDb) {}

  /**
   * Recomputes and persists a lead's score.
   *
   * Runs in the caller's transaction so the score, the history row and
   * whatever triggered the recompute commit together. A score that advanced
   * without its history row would be unexplainable, which FR-02.9's "score
   * history visible on the lead" exists to prevent.
   *
   * Returns null when the lead no longer exists — a redelivered engagement
   * event for a deleted lead is normal, not an error.
   */
  async recompute(
    tx: TenantTransaction,
    leadId: string,
    reason: ScoreReason,
  ): Promise<ScoreResult | null> {
    const snapshot = await this.snapshotOf(tx, leadId);
    if (!snapshot) return null;

    const rules = await this.activeRules(tx);
    const result = evaluate(rules, snapshot);

    await tx.client.query(
      `UPDATE lead
          SET score = $2, score_icp = $3, score_engagement = $4,
              score_breakdown = $5, updated_at = now()
        WHERE id = $1`,
      [
        leadId,
        result.score,
        result.scoreIcp,
        result.scoreEngagement,
        JSON.stringify(result.breakdown),
      ],
    );

    await tx.client.query(
      `INSERT INTO lead_score_history
         (id, tenant_id, lead_id, score, score_icp, score_engagement, breakdown, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        newId(),
        tx.context.tenantId,
        leadId,
        result.score,
        result.scoreIcp,
        result.scoreEngagement,
        JSON.stringify(result.breakdown),
        reason,
      ],
    );

    return result;
  }

  /** Records an engagement event, for the engagement bucket to count. */
  async recordEngagement(
    tx: TenantTransaction,
    leadId: string,
    kind: string,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await tx.client.query(
      `INSERT INTO lead_engagement (id, tenant_id, lead_id, kind, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [newId(), tx.context.tenantId, leadId, kind, JSON.stringify(payload)],
    );
  }

  /** The score history for a lead, newest first (FR-02.9). */
  async historyOf(leadId: string, limit = 50): Promise<
    Array<{
      score: number;
      scoreIcp: number;
      scoreEngagement: number;
      breakdown: unknown;
      reason: string;
      createdAt: Date;
    }>
  > {
    const result = await this.db.read('scoring.history', async ({ client }) =>
      client.query<{
        score: number;
        score_icp: number;
        score_engagement: number;
        breakdown: unknown;
        reason: string;
        created_at: Date;
      }>(
        // `id DESC` is the tiebreaker, and it is load-bearing rather than
        // decorative: `now()` in PostgreSQL is TRANSACTION start time, so two
        // history rows written in one transaction — which happens whenever a
        // create scores and then an engagement rescores — carry an identical
        // `created_at`. Ordering by timestamp alone would return them in an
        // arbitrary order and the newest score would sometimes appear second.
        // UUIDv7 is time-ordered (ADR-04), so the id breaks the tie correctly.
        `SELECT score, score_icp, score_engagement, breakdown, reason, created_at
           FROM lead_score_history
          WHERE lead_id = $1
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [leadId, limit],
      ),
    );

    return result.rows.map((row) => ({
      score: row.score,
      scoreIcp: row.score_icp,
      scoreEngagement: row.score_engagement,
      breakdown: row.breakdown,
      reason: row.reason,
      createdAt: row.created_at,
    }));
  }

  /**
   * A dry run against arbitrary field values, for the admin console to show
   * what a rule change would do before it is saved.
   */
  async preview(snapshot: ScoringSnapshot): Promise<ScoreResult> {
    const rules = await this.db.read('scoring.rules', async ({ client }) =>
      client.query<RuleRow>(
        `SELECT id, bucket, key, label, condition, points, cap
           FROM scoring_rule
          WHERE active = true
          ORDER BY bucket, position`,
      ),
    );
    return evaluate(rules.rows, snapshot);
  }

  private async activeRules(tx: TenantTransaction): Promise<RuleRow[]> {
    const result = await tx.client.query<RuleRow>(
      `SELECT id, bucket, key, label, condition, points, cap
         FROM scoring_rule
        WHERE active = true
        ORDER BY bucket, position`,
    );
    return result.rows;
  }

  /**
   * The snapshot: the lead's own fields, its custom fields flattened as
   * `cf.<key>`, its territory code, and its engagement counts.
   *
   * Flattening custom fields is what lets a rule say
   * `{"field":"cf.employee_count"}` without the interpreter knowing anything
   * about JSONB.
   */
  private async snapshotOf(
    tx: TenantTransaction,
    leadId: string,
  ): Promise<ScoringSnapshot | null> {
    const lead = await tx.client.query<{
      id: string;
      status: string;
      business_line: string;
      company_domain: string | null;
      budget: string | null;
      authority: string | null;
      need: string | null;
      timeline: string | null;
      current_tool: string | null;
      custom_fields: Record<string, unknown>;
      territory_code: string | null;
      source_key: string | null;
    }>(
      `SELECT l.id, l.status, l.business_line, l.company_domain,
              l.budget, l.authority, l.need, l.timeline, l.current_tool,
              l.custom_fields,
              t.code AS territory_code,
              s.key  AS source_key
         FROM lead l
         LEFT JOIN territory t ON t.id = l.territory_id
         LEFT JOIN lead_source s ON s.id = l.source_id
        WHERE l.id = $1 AND l.deleted_at IS NULL`,
      [leadId],
    );

    const row = lead.rows[0];
    if (!row) return null;

    const engagement = await tx.client.query<{ kind: string; count: string }>(
      `SELECT kind, count(*)::text AS count
         FROM lead_engagement
        WHERE lead_id = $1
        GROUP BY kind`,
      [leadId],
    );

    const fields: Record<string, unknown> = {
      status: row.status,
      business_line: row.business_line,
      company_domain: row.company_domain,
      budget: row.budget,
      authority: row.authority,
      need: row.need,
      timeline: row.timeline,
      current_tool: row.current_tool,
      territory_code: row.territory_code,
      source_key: row.source_key,
    };

    for (const [key, value] of Object.entries(row.custom_fields ?? {})) {
      fields[`cf.${key}`] = value;
    }

    return {
      leadId,
      fields,
      engagementCounts: Object.fromEntries(
        engagement.rows.map((entry) => [entry.kind, Number(entry.count)]),
      ),
    };
  }
}

/**
 * Applies the rules to a snapshot.
 *
 * Exported so the unit tests can drive it without a database — the scoring
 * *arithmetic* is where the requirement lives, and it should not need Postgres
 * to prove.
 */
export function evaluate(
  rules: readonly RuleRow[],
  snapshot: ScoringSnapshot,
): ScoreResult {
  const breakdown: ScoreBreakdownEntry[] = [];
  let icp = 0;
  let engagement = 0;

  for (const rule of rules) {
    const condition = rule.condition as Record<string, unknown> | null;
    if (!condition || typeof condition !== 'object') continue;

    if (rule.bucket === 'icp') {
      if (!matchesField(condition, snapshot.fields)) continue;
      icp += rule.points;
      breakdown.push({
        key: rule.key,
        label: rule.label,
        bucket: 'icp',
        points: rule.points,
      });
      continue;
    }

    // Engagement rules count occurrences, because Appendix B caps one of them
    // by repetition ("email open: +2, cap 10") rather than by value.
    const eventKind = typeof condition.event === 'string' ? condition.event : null;
    if (!eventKind) continue;

    const occurrences = snapshot.engagementCounts[eventKind] ?? 0;
    if (occurrences === 0) continue;

    const raw = rule.points * occurrences;
    const capped =
      rule.cap !== null && Math.abs(raw) > Math.abs(rule.cap)
        ? rule.cap
        : raw;

    engagement += capped;
    breakdown.push({
      key: rule.key,
      label: rule.label,
      bucket: 'engagement',
      points: capped,
      occurrences,
      ...(capped !== raw ? { capped: true } : {}),
    });
  }

  // Each bucket caps at 50 (Appendix B), and neither floors below zero — an
  // unsubscribe is −50, which should zero the engagement bucket rather than
  // make the ICP fit pay for it.
  const clampedIcp = clamp(icp, 0, BUCKET_CAP);
  const clampedEngagement = clamp(engagement, 0, BUCKET_CAP);

  return {
    score: clampedIcp + clampedEngagement,
    scoreIcp: clampedIcp,
    scoreEngagement: clampedEngagement,
    breakdown,
  };
}

/**
 * The allow-listed condition interpreter (ADR-07).
 *
 * A closed set of operators over a read-only snapshot. An unknown operator
 * returns false rather than throwing: an admin's typo should cost that rule's
 * points, not break scoring for every lead in the system.
 */
function matchesField(
  condition: Record<string, unknown>,
  fields: Readonly<Record<string, unknown>>,
): boolean {
  const fieldName = condition.field;
  if (typeof fieldName !== 'string') return false;

  const actual = fields[fieldName];
  const expected = condition.value;

  switch (condition.op) {
    case 'present':
      return actual !== null && actual !== undefined && actual !== '';

    case 'absent':
      return actual === null || actual === undefined || actual === '';

    case 'eq':
      return actual === expected;

    case 'ne':
      return actual !== expected;

    case 'in':
      return Array.isArray(expected) && expected.includes(actual as never);

    case 'gte':
      return toNumber(actual) !== null && toNumber(actual)! >= Number(expected);

    case 'lte':
      return toNumber(actual) !== null && toNumber(actual)! <= Number(expected);

    case 'between': {
      const value = toNumber(actual);
      if (value === null || !Array.isArray(expected) || expected.length !== 2) {
        return false;
      }
      return value >= Number(expected[0]) && value <= Number(expected[1]);
    }

    case 'contains':
      return (
        typeof actual === 'string' &&
        typeof expected === 'string' &&
        actual.toLowerCase().includes(expected.toLowerCase())
      );

    default:
      return false;
  }
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
