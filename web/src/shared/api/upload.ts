import { api } from './client';

/**
 * Attachment upload (FR-05.3).
 *
 * The API mints a presigned PUT and the bytes go straight to the bucket —
 * relaying 25 MB through the API tier would hold a request worker for the whole
 * transfer. That PUT is the one request in the SPA that is not an API call, so
 * it uses `fetch` directly: there is no generated client for someone else's
 * storage endpoint, and the auth transport's bearer token must not be attached
 * to it.
 */
export interface PresignedUpload {
  readonly attachmentId: string;
  readonly url: string;
  readonly expiresInSeconds: number;
  readonly requiredHeaders: Record<string, string>;
}

export async function uploadAttachment(
  file: File,
  related?: { relatedType: 'lead' | 'contact' | 'account' | 'opportunity'; relatedId: string },
): Promise<{ attachmentId: string }> {
  const presigned = (await api.post('/api/v1/activities/attachments', {
    body: {
      filename: file.name,
      contentType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      ...(related ? { relatedType: related.relatedType, relatedId: related.relatedId } : {}),
    },
  })) as PresignedUpload;

  const response = await fetch(presigned.url, {
    method: 'PUT',
    headers: presigned.requiredHeaders,
    body: file,
  });
  if (!response.ok) {
    throw new Error(`The file could not be uploaded (${response.status}). Try again.`);
  }

  return { attachmentId: presigned.attachmentId };
}
