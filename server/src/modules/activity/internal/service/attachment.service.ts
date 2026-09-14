import { Inject, Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import {
  ALLOWED_CONTENT_TYPES,
  MAX_ATTACHMENT_BYTES,
  type RelatedType,
} from '../../dto/activity.dto.js';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
} from '../../dto/storage.contract.js';

/**
 * Attachments (FR-05.3, FR-15).
 *
 * Two-step by design: the server validates and mints a presigned PUT, the
 * client uploads the bytes straight to the bucket, then the client confirms.
 * Relaying 25 MB through the API tier would occupy a request worker for the
 * length of the transfer and buy nothing.
 *
 * The validation happens **before** the URL is minted, and the declared type
 * and size are part of the signature — so the allow-list and the size cap are
 * enforced by the bucket rather than trusted of the client.
 *
 * **No virus scanning.** Deliberately deferred, and worth being explicit about:
 * these files are downloaded by staff. When it is scheduled, the seam is
 * `confirm()` — an unscanned row stays unconfirmed and undownloadable.
 */
@Injectable()
export class AttachmentService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  async requestUpload(
    principal: SecurityPrincipal,
    input: {
      filename: string;
      contentType: string;
      sizeBytes: number;
      relatedType?: RelatedType | undefined;
      relatedId?: string | undefined;
    },
  ): Promise<{
    attachmentId: Uuid;
    url: string;
    expiresInSeconds: number;
    requiredHeaders: Readonly<Record<string, string>>;
  }> {
    this.access.requirePermission(principal, 'activity.write');

    const errors = [];
    if (!ALLOWED_CONTENT_TYPES.includes(input.contentType as never)) {
      errors.push({
        field: 'contentType',
        code: 'type_not_allowed',
        detail: `${input.contentType} is not an accepted attachment type.`,
      });
    }
    if (input.sizeBytes > MAX_ATTACHMENT_BYTES) {
      errors.push({
        field: 'sizeBytes',
        code: 'too_large',
        detail: `Attachments are limited to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`,
      });
    }
    if (errors.length > 0) throw new ValidationError(errors);

    const presigned = await this.storage.presignUpload({
      tenantId: principal.tenantId,
      filename: input.filename,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
    });

    const attachmentId = newId();

    await this.db.transaction('attachment.register', async (tx) => {
      await tx.client.query(
        `INSERT INTO attachment
           (id, tenant_id, storage_key, filename, content_type, size_bytes,
            uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          attachmentId,
          tx.context.tenantId,
          presigned.storageKey,
          input.filename,
          input.contentType,
          input.sizeBytes,
          principal.userId,
        ],
      );

      if (input.relatedType && input.relatedId) {
        await tx.client.query(
          `INSERT INTO attachment_link
             (attachment_id, tenant_id, related_type, related_id, created_by)
           VALUES ($1, $2, $3::related_type, $4, $5)`,
          [
            attachmentId,
            tx.context.tenantId,
            input.relatedType,
            input.relatedId,
            principal.userId,
          ],
        );
      }
    });

    return {
      attachmentId,
      url: presigned.url,
      expiresInSeconds: presigned.expiresInSeconds,
      requiredHeaders: presigned.requiredHeaders,
    };
  }

  /**
   * Stores a file the system generated and records it as an attachment.
   *
   * Used by the quote PDF renderer (FR-07.3) and exports (FR-12.3). A generated
   * file is an ordinary attachment on purpose: signed downloads, the 25 MB cap
   * and retention then apply to it without a second mechanism.
   *
   * No principal: it runs in a worker, inside the tenant scope the job opened,
   * and the caller has already decided the file should exist. `uploaded_by` is
   * the user the work was done for, when there is one.
   */
  async storeGenerated(input: {
    tenantId: string;
    filename: string;
    contentType: string;
    body: Uint8Array;
    uploadedBy?: string | null | undefined;
    relatedType?: RelatedType | undefined;
    relatedId?: string | undefined;
  }): Promise<{ attachmentId: Uuid; storageKey: string; sizeBytes: number }> {
    if (input.body.byteLength > MAX_ATTACHMENT_BYTES) {
      // A generated file that big is a bug in the generator, not a user
      // mistake — but the database CHECK would refuse the row anyway, and a
      // clear error here beats a constraint violation after the upload.
      throw new ValidationError([
        {
          field: 'body',
          code: 'too_large',
          detail: `Generated file exceeds ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`,
        },
      ]);
    }

    const stored = await this.storage.put({
      tenantId: input.tenantId,
      filename: input.filename,
      contentType: input.contentType,
      body: input.body,
    });

    const attachmentId = newId();

    await this.db.transaction('attachment.storeGenerated', async (tx) => {
      await tx.client.query(
        `INSERT INTO attachment
           (id, tenant_id, storage_key, filename, content_type, size_bytes,
            uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          attachmentId,
          tx.context.tenantId,
          stored.storageKey,
          input.filename,
          input.contentType,
          stored.sizeBytes,
          input.uploadedBy ?? null,
        ],
      );

      if (input.relatedType && input.relatedId) {
        await tx.client.query(
          `INSERT INTO attachment_link
             (attachment_id, tenant_id, related_type, related_id, created_by)
           VALUES ($1, $2, $3::related_type, $4, $5)`,
          [
            attachmentId,
            tx.context.tenantId,
            input.relatedType,
            input.relatedId,
            input.uploadedBy ?? null,
          ],
        );
      }
    });

    return { attachmentId, ...stored };
  }

  /**
   * A signed URL for an attachment, with no principal — for a worker that has
   * already authorised the work, such as emailing an export link (FR-12.3).
   */
  async signedUrlFor(attachmentId: string): Promise<string> {
    const result = await this.db.read('attachment.signedUrl', async ({ client }) =>
      client.query<{ storage_key: string; filename: string }>(
        `SELECT storage_key, filename FROM attachment
          WHERE id = $1 AND deleted_at IS NULL`,
        [attachmentId],
      ),
    );

    const row = result.rows[0];
    if (!row) throw new NotFoundError('Attachment', attachmentId);
    return this.storage.presignDownload(row.storage_key, row.filename);
  }

  /**
   * A signed download URL.
   *
   * Short-lived and minted per request: a permanent URL would be an
   * authorisation decision made once and honoured forever, including after the
   * user lost access to the record.
   */
  async downloadUrl(
    principal: SecurityPrincipal,
    attachmentId: string,
  ): Promise<{ url: string; filename: string }> {
    this.access.requirePermission(principal, 'activity.read');

    const result = await this.db.read('attachment.byId', async ({ client }) =>
      client.query<{ storage_key: string; filename: string }>(
        `SELECT storage_key, filename FROM attachment
          WHERE id = $1 AND deleted_at IS NULL`,
        [attachmentId],
      ),
    );

    const row = result.rows[0];
    if (!row) throw new NotFoundError('Attachment', attachmentId);

    return {
      url: await this.storage.presignDownload(row.storage_key, row.filename),
      filename: row.filename,
    };
  }

  async forRecord(
    principal: SecurityPrincipal,
    relatedType: RelatedType,
    relatedId: string,
  ): Promise<
    Array<{
      id: string;
      filename: string;
      contentType: string;
      sizeBytes: number;
      uploadedBy: string | null;
      createdAt: Date;
    }>
  > {
    this.access.requirePermission(principal, 'activity.read');

    const result = await this.db.read('attachment.forRecord', async ({ client }) =>
      client.query<{
        id: string;
        filename: string;
        content_type: string;
        size_bytes: string;
        uploaded_by: string | null;
        created_at: Date;
      }>(
        `SELECT a.id, a.filename, a.content_type, a.size_bytes::text,
                a.uploaded_by, a.created_at
           FROM attachment_link l
           JOIN attachment a ON a.id = l.attachment_id
          WHERE l.related_type = $1::related_type AND l.related_id = $2
            AND a.deleted_at IS NULL
          ORDER BY a.created_at DESC
          LIMIT 200`,
        [relatedType, relatedId],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      filename: row.filename,
      contentType: row.content_type,
      sizeBytes: Number(row.size_bytes),
      uploadedBy: row.uploaded_by,
      createdAt: row.created_at,
    }));
  }
}
