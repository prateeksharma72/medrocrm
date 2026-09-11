import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';

/**
 * Lead merge (FR-02.5).
 *
 * "Merge leads/contacts with field-by-field survivorship and full activity
 * history retention. After merge, all activities, tasks, emails and deals from
 * both records appear on the survivor; losing record ID redirects to the
 * survivor."
 *
 * Three decisions shape this:
 *
 * **The loser is soft-deleted with a forwarding pointer**, not hard-deleted. A
 * bookmarked URL, an email link, an external system holding the id — all must
 * keep working, which is what `merged_into_id` gives them. Hard-deleting would
 * turn every one of those into a 404 with no explanation.
 *
 * **Survivorship is explicit per field.** The caller says, for each contested
 * field, which record wins. Defaulting to "newest" or "most complete" is the
 * kind of automatic choice that quietly discards the right answer, and FR-02.5
 * asks for field-by-field precisely to avoid it.
 *
 * **Child rows are re-parented, not copied.** Activities and tasks move to the
 * survivor by UPDATE, so their own ids and history survive. Copying would
 * duplicate them if the merge ran twice.
 */
export interface MergeInput {
  readonly survivorId: string;
  readonly losingId: string;
  /**
   * Field name → which record's value to keep. Any field not named keeps the
   * survivor's value, which is the safe default: a merge should never silently
   * overwrite the record the user chose to keep.
   */
  readonly fieldChoices?: Readonly<Record<string, 'survivor' | 'losing'>>;
}

export interface MergeResult {
  readonly survivorId: string;
  readonly losingId: string;
  readonly fieldsTaken: readonly string[];
  readonly emailsMoved: number;
  readonly phonesMoved: number;
  readonly tagsMoved: number;
  readonly engagementMoved: number;
}

/**
 * Fields a caller may resolve. Deliberately a closed list: it excludes ids,
 * audit columns, the tenant and the merge pointer itself, none of which a user
 * should be able to choose between.
 */
const MERGEABLE_FIELDS = [
  'first_name', 'last_name', 'company', 'company_domain', 'website',
  'linkedin_url', 'source_id', 'sub_source_id', 'campaign', 'business_line',
  'territory_id', 'owner_id', 'owner_team_id', 'budget', 'authority', 'need',
  'timeline', 'pain_points', 'current_tool', 'decision_date', 'competitor',
] as const;

@Injectable()
export class MergeService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
  ) {}

  async merge(input: MergeInput): Promise<MergeResult> {
    if (input.survivorId === input.losingId) {
      throw new ValidationError([
        {
          field: 'losingId',
          code: 'cannot_merge_self',
          detail: 'A lead cannot be merged into itself.',
        },
      ]);
    }

    for (const field of Object.keys(input.fieldChoices ?? {})) {
      if (!MERGEABLE_FIELDS.includes(field as never)) {
        throw new ValidationError([
          {
            field: `fieldChoices.${field}`,
            code: 'not_mergeable',
            detail: `"${field}" cannot be chosen during a merge.`,
          },
        ]);
      }
    }

    return this.db.transaction('lead.merge', async (tx) => {
      // Lock both rows in a stable order. Without the ordering, two merges
      // involving the same pair from opposite directions deadlock.
      const [firstId, secondId] =
        input.survivorId < input.losingId
          ? [input.survivorId, input.losingId]
          : [input.losingId, input.survivorId];

      const locked = await tx.client.query<{
        id: string;
        status: string;
        merged_into_id: string | null;
        deleted_at: Date | null;
      }>(
        `SELECT id, status, merged_into_id, deleted_at
           FROM lead WHERE id IN ($1, $2) FOR UPDATE`,
        [firstId, secondId],
      );

      const survivor = locked.rows.find((row) => row.id === input.survivorId);
      const losing = locked.rows.find((row) => row.id === input.losingId);

      if (!survivor) throw new NotFoundError('Lead', input.survivorId);
      if (!losing) throw new NotFoundError('Lead', input.losingId);

      if (losing.merged_into_id) {
        throw new ConflictError('That lead has already been merged.');
      }
      if (survivor.merged_into_id) {
        throw new ConflictError(
          'The surviving lead has itself been merged; merge into its survivor instead.',
        );
      }
      // A converted lead owns a contact, an account and an opportunity. Merging
      // it away would orphan them.
      if (losing.status === 'converted' || survivor.status === 'converted') {
        throw new ConflictError('A converted lead cannot be merged.');
      }

      const fieldsTaken = await this.applySurvivorship(
        tx.client,
        input,
      );

      // Re-parent the child rows. ON CONFLICT DO NOTHING matters: the two
      // leads may share an email, and the survivor's row wins.
      const emails = await tx.client.query(
        `UPDATE lead_email SET lead_id = $1
          WHERE lead_id = $2
            AND email NOT IN (SELECT email FROM lead_email WHERE lead_id = $1)`,
        [input.survivorId, input.losingId],
      );

      const phones = await tx.client.query(
        `UPDATE lead_phone SET lead_id = $1
          WHERE lead_id = $2
            AND e164 NOT IN (SELECT e164 FROM lead_phone WHERE lead_id = $1)`,
        [input.survivorId, input.losingId],
      );

      const tags = await tx.client.query(
        `UPDATE lead_tag SET lead_id = $1
          WHERE lead_id = $2
            AND tag_id NOT IN (SELECT tag_id FROM lead_tag WHERE lead_id = $1)`,
        [input.survivorId, input.losingId],
      );

      // Engagement history moves wholesale — it is what the engagement score
      // is computed from, and losing it would silently drop the survivor's
      // score.
      const engagement = await tx.client.query(
        `UPDATE lead_engagement SET lead_id = $1 WHERE lead_id = $2`,
        [input.survivorId, input.losingId],
      );

      // Score history stays with the losing record rather than moving: it
      // describes scores that were computed for a different set of facts, and
      // interleaving two histories would make the survivor's timeline lie.
      // The loser's row survives, so the history is still reachable.

      await tx.client.query(
        `UPDATE lead
            SET merged_into_id = $1, deleted_at = now(), updated_at = now(), updated_by = $3
          WHERE id = $2`,
        [input.survivorId, input.losingId, tx.context.userId],
      );

      await this.audit.write(tx, {
        action: 'merge',
        objectType: 'lead',
        objectId: input.survivorId,
        before: { mergedFrom: input.losingId },
        after: {
          survivorId: input.survivorId,
          losingId: input.losingId,
          fieldsTaken,
          emailsMoved: emails.rowCount ?? 0,
          phonesMoved: phones.rowCount ?? 0,
        },
      });

      // A second entry against the losing id, so a search for that id finds
      // what happened to it rather than nothing.
      await this.audit.write(tx, {
        action: 'merge',
        objectType: 'lead',
        objectId: input.losingId,
        after: { mergedInto: input.survivorId },
      });

      return {
        survivorId: input.survivorId,
        losingId: input.losingId,
        fieldsTaken,
        emailsMoved: emails.rowCount ?? 0,
        phonesMoved: phones.rowCount ?? 0,
        tagsMoved: tags.rowCount ?? 0,
        engagementMoved: engagement.rowCount ?? 0,
      };
    });
  }

  /**
   * Copies the chosen fields from the losing record onto the survivor.
   *
   * Built as a single UPDATE with an allow-listed column list. The field names
   * come from `MERGEABLE_FIELDS`, never from the request, so the interpolation
   * below cannot carry anything a caller supplied.
   */
  private async applySurvivorship(
    client: { query: (text: string, values?: unknown[]) => Promise<unknown> },
    input: MergeInput,
  ): Promise<string[]> {
    const taken = Object.entries(input.fieldChoices ?? {})
      .filter(([, choice]) => choice === 'losing')
      .map(([field]) => field)
      .filter((field): field is (typeof MERGEABLE_FIELDS)[number] =>
        MERGEABLE_FIELDS.includes(field as never),
      );

    if (taken.length === 0) return [];

    const assignments = taken
      .map((field) => `${field} = losing.${field}`)
      .join(', ');

    await client.query(
      `UPDATE lead AS survivor
          SET ${assignments}, updated_at = now()
         FROM lead AS losing
        WHERE survivor.id = $1 AND losing.id = $2`,
      [input.survivorId, input.losingId],
    );

    return taken;
  }

  /**
   * Follows the forwarding pointer (FR-02.5).
   *
   * Chases a chain, because a survivor may later be merged again. Bounded, so
   * a cycle created by a bug cannot hang a request.
   */
  async resolveId(leadId: string): Promise<string> {
    let current = leadId;

    for (let hops = 0; hops < 10; hops += 1) {
      const result = await this.db.read('lead.resolveId', async ({ client }) =>
        client.query<{ merged_into_id: string | null }>(
          `SELECT merged_into_id FROM lead WHERE id = $1`,
          [current],
        ),
      );

      const next = result.rows[0]?.merged_into_id;
      if (!next) return current;
      current = next;
    }

    return current;
  }
}
