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

  /**
   * Writes bytes the SERVER generated — a quote PDF, an export file.
   *
   * The presigned path is for user uploads, where the point is to keep large
   * bytes off the API tier. A file the worker itself rendered is already in the
   * worker's memory, so there is nothing to keep off anything; minting a URL
   * and then PUTting to it from the same process would be ceremony. The key is
   * still generated here, never taken from the caller's filename.
   */
  put(input: {
    tenantId: string;
    filename: string;
    contentType: string;
    body: Uint8Array;
  }): Promise<{ storageKey: string; sizeBytes: number }>;

  /**
   * A short-lived URL for reading one object. `expiresInSeconds` overrides the
   * adapter's default — an emailed export link has to outlive the inbox delay.
   */
  presignDownload(
    storageKey: string,
    filename: string,
    expiresInSeconds?: number,
  ): Promise<string>;

  /**
   * Reads bytes back, for the worker that processes a file it stored itself
   * (an import). Never used to relay a user download — those are presigned.
   */
  get(storageKey: string): Promise<Uint8Array>;

  /** Removes an object. Used by retention, never by an ordinary delete. */
  remove(storageKey: string): Promise<void>;

  /** Whether the object actually arrived, and how big it is. */
  head(storageKey: string): Promise<{ exists: boolean; sizeBytes: number } | null>;
}

export const STORAGE_PROVIDER = Symbol.for('medro.activity.storage');
