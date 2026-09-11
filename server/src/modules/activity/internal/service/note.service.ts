import { Injectable } from '@nestjs/common';
import DOMPurify from 'isomorphic-dompurify';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import type { RelatedType } from '../../dto/activity.dto.js';
import { ActivityService } from './activity.service.js';

/**
 * Notes (FR-05.3).
 *
 * "Rich text, @mentions that notify, pinning, attachments."
 *
 * **Sanitising happens here, on the server.** A client-side sanitiser protects
 * only the client that ran it; this body is stored and then rendered in
 * everyone else's browser, so the untrusted input has to be cleaned before it
 * is persisted. The allow-list below is what a note legitimately needs —
 * formatting and links — and nothing that executes.
 *
 * **A note is both an activity and a record.** The `activity` row is what puts
 * it on the timeline; the `note` row holds what the timeline does not need on
 * every scroll — the full HTML, the pin, the mentions. They commit together.
 *
 * **Mentions notify through an event, not a call.** `activity` may not write
 * `notification`'s table (ADR-03), so the mention list rides on
 * `ActivityLogged` and the notification module's consumer decides what to do
 * with it — which is also what lets an @mention be "always immediate" (FR-13.1)
 * without this module knowing that rule.
 */
const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'em', 'u', 's', 'blockquote', 'code', 'pre',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'a', 'span', 'hr',
];

const ALLOWED_ATTR = ['href', 'title', 'target', 'rel', 'data-mention-user-id'];

export interface NoteRow {
  id: string;
  activityId: string;
  bodyHtml: string;
  pinned: boolean;
  createdBy: string | null;
  createdAt: Date;
  mentions: string[];
}

@Injectable()
export class NoteService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
    private readonly activities: ActivityService,
  ) {}

  /**
   * Sanitises note HTML.
   *
   * Exposed (and pure) so the rule can be unit-tested without a database — the
   * interesting cases are all inputs, not stored state.
   */
  static sanitise(html: string): string {
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      // A link that navigates the app's own window to a hostile origin is the
      // thing rich text is most often used for.
      ADD_ATTR: ['target'],
      FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form'],
      FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick'],
      // `javascript:` and `data:` hrefs are the other half of that.
      ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|#)/i,
    });
  }

  async create(
    principal: SecurityPrincipal,
    input: {
      relatedType: RelatedType;
      relatedId: string;
      bodyHtml: string;
      pinned?: boolean | undefined;
      mentions?: readonly string[] | undefined;
      attachmentIds?: readonly string[] | undefined;
    },
  ): Promise<{ noteId: Uuid; activityId: string }> {
    this.access.requirePermission(principal, 'activity.write');

    const bodyHtml = NoteService.sanitise(input.bodyHtml);
    if (bodyHtml.replace(/<[^>]*>/g, '').trim().length === 0) {
      throw new ValidationError([
        {
          field: 'bodyHtml',
          code: 'empty_note',
          detail: 'A note needs some text once formatting is stripped.',
        },
      ]);
    }

    const mentions = await this.resolveMentions(input.mentions ?? []);

    return this.db.transaction('note.create', async (tx) => {
      const { activityId, occurredAt } = await this.activities.logInTransaction(tx, {
        type: 'note',
        relatedType: input.relatedType,
        relatedId: input.relatedId,
        // The timeline shows a plain-text preview; the full HTML lives on the
        // note. Storing the markup twice would mean sanitising it twice.
        body: bodyHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500),
        userId: principal.userId,
        metadata: { mentions },
      });

      const noteId = newId();
      await tx.client.query(
        `INSERT INTO note
           (id, tenant_id, activity_id, activity_at, related_type, related_id,
            body_html, pinned, created_at, created_by, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5::related_type, $6, $7, $8, now(), $9,
                 now(), $9)`,
        [
          noteId,
          tx.context.tenantId,
          activityId,
          occurredAt,
          input.relatedType,
          input.relatedId,
          bodyHtml,
          input.pinned ?? false,
          principal.userId,
        ],
      );

      for (const userId of mentions) {
        await tx.client.query(
          `INSERT INTO note_mention (note_id, tenant_id, user_id)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [noteId, tx.context.tenantId, userId],
        );
      }

      for (const attachmentId of input.attachmentIds ?? []) {
        await tx.client.query(
          `INSERT INTO attachment_link
             (attachment_id, tenant_id, related_type, related_id, created_by)
           VALUES ($1, $2, $3::related_type, $4, $5)
           ON CONFLICT DO NOTHING`,
          [
            attachmentId,
            tx.context.tenantId,
            input.relatedType,
            input.relatedId,
            principal.userId,
          ],
        );
      }

      return { noteId, activityId };
    });
  }

  async setPinned(
    principal: SecurityPrincipal,
    noteId: string,
    pinned: boolean,
  ): Promise<void> {
    this.access.requirePermission(principal, 'activity.write');

    const updated = await this.db.transaction('note.pin', async (tx) =>
      tx.client.query(
        `UPDATE note SET pinned = $2, updated_at = now(), updated_by = $3
          WHERE id = $1 AND deleted_at IS NULL`,
        [noteId, pinned, principal.userId],
      ),
    );

    if (updated.rowCount === 0) throw new NotFoundError('Note', noteId);
  }

  async forRecord(
    principal: SecurityPrincipal,
    relatedType: RelatedType,
    relatedId: string,
  ): Promise<NoteRow[]> {
    this.access.requirePermission(principal, 'activity.read');

    const result = await this.db.read('note.forRecord', async ({ client }) =>
      client.query<{
        id: string;
        activity_id: string;
        body_html: string;
        pinned: boolean;
        created_by: string | null;
        created_at: Date;
        mentions: string[] | null;
      }>(
        `SELECT n.id, n.activity_id, n.body_html, n.pinned, n.created_by,
                n.created_at,
                array_remove(array_agg(m.user_id), NULL) AS mentions
           FROM note n
           LEFT JOIN note_mention m ON m.note_id = n.id
          WHERE n.related_type = $1::related_type AND n.related_id = $2
            AND n.deleted_at IS NULL
          GROUP BY n.id
          ORDER BY n.pinned DESC, n.created_at DESC
          LIMIT 200`,
        [relatedType, relatedId],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      activityId: row.activity_id,
      bodyHtml: row.body_html,
      pinned: row.pinned,
      createdBy: row.created_by,
      createdAt: row.created_at,
      mentions: row.mentions ?? [],
    }));
  }

  /**
   * Keeps only mentions that name a real, active user in this tenant.
   *
   * The client parses @mentions out of the text; this is where that becomes
   * trustworthy. An id that does not resolve is dropped rather than rejected —
   * a typo in a mention should not lose the note.
   */
  private async resolveMentions(userIds: readonly string[]): Promise<string[]> {
    if (userIds.length === 0) return [];

    const result = await this.db.read('note.resolveMentions', async ({ client }) =>
      client.query<{ id: string }>(
        `SELECT id FROM app_user
          WHERE id = ANY(ARRAY[${userIds.map((_, i) => `$${i + 1}`).join(', ')}]::uuid[])
            AND status = 'active' AND deleted_at IS NULL`,
        [...userIds],
      ),
    );

    return result.rows.map((row) => row.id);
  }
}
