/**
 * The object-storage port (ADR-06, FR-05.3, FR-15).
 *
 * S3 in production with SSE-KMS, MinIO locally. The adapter is the same code
 * with a different endpoint — which is the point of the interface: swapping the
 * provider must be a new adapter and nothing else, and no provider SDK type may
 * leak past it.
 *
 * Uploads and downloads are both **presigned**, so file bytes never travel
 * through the API tier. A 25 MB attachment relayed through Node would occupy a
 * request worker for the duration of the transfer and give us nothing in
 * return; the browser talks to the bucket directly, and the server only ever
 * mints a short-lived URL and records the metadata.
 */
export interface PresignedUpload {
  readonly url: string;
  /** The key the object will land under. The caller stores it; it is opaque. */
  readonly storageKey: string;
  readonly expiresInSeconds: number;
  /** Headers the client must send with the PUT for the signature to match. */
  readonly requiredHeaders: Readonly<Record<string, string>>;
}

export interface StorageProvider {
  /**
   * A URL the client may PUT the bytes to.
   *
   * `contentType` and `sizeBytes` are part of the signature, so a client cannot
   * upload something other than what it declared — which is what makes the
   * content-type allow-list and the 25 MB cap enforceable rather than advisory.
   */
  presignUpload(input: {
    tenantId: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<PresignedUpload>;

  /** A short-lived URL for reading one object. */
  presignDownload(storageKey: string, filename: string): Promise<string>;

  /** Removes an object. Used by retention, never by an ordinary delete. */
  remove(storageKey: string): Promise<void>;

  /** Whether the object actually arrived, and how big it is. */
  head(storageKey: string): Promise<{ exists: boolean; sizeBytes: number } | null>;
}

export const STORAGE_PROVIDER = Symbol.for('medro.activity.storage');
