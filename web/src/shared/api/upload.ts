import { ApiError, api } from './client';
import { authFetch } from './transport';

/**
 * Import file upload (FR-12.2). The endpoint is multipart and the generated
 * client speaks JSON only, so the file goes through the auth transport here —
 * same bearer token, same refresh and request id as every other call.
 */
export async function uploadImportFile(file: File): Promise<unknown> {
  const form = new FormData();
  form.append('file', file);
  const response = await authFetch('/api/v1/imports', {
    method: 'POST',
    body: form,
    headers: { accept: 'application/json, application/problem+json' },
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      (body as ConstructorParameters<typeof ApiError>[1] | null) ?? { type: 'about:blank', title: response.statusText || 'Upload failed', status: response.status },
    );
  }
  return body;
}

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
