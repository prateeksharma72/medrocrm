import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { newId } from '../../../../shared-kernel/ids/uuidv7.js';
import type {
  PresignedUpload,
  StorageProvider,
} from '../../dto/storage.contract.js';

/**
 * The S3 adapter (ADR-06). MinIO locally, S3 in production — same API, so the
 * only difference is the endpoint and `forcePathStyle`.
 *
 * **The storage key is generated, never derived from the filename.** A
 * user-supplied name in a key is a path-traversal bug in the bucket, and an
 * object called `../../other-tenant/contract.pdf` is not a hypothetical. The
 * key is `<tenant>/<uuidv7>` plus a sanitised extension; the real filename
 * lives in the database row and is handed back at download time through the
 * signed URL's content-disposition.
 */
export interface S3StorageOptions {
  readonly endpoint?: string | undefined;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** MinIO needs path-style addressing; real S3 does not. */
  readonly forcePathStyle?: boolean | undefined;
  readonly uploadExpirySeconds?: number | undefined;
  readonly downloadExpirySeconds?: number | undefined;
}

export class S3StorageAdapter implements StorageProvider {
  private readonly client: S3Client;

  constructor(private readonly options: S3StorageOptions) {
    this.client = new S3Client({
      region: options.region,
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      forcePathStyle: options.forcePathStyle ?? false,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    });
  }

  async presignUpload(input: {
    tenantId: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<PresignedUpload> {
    const storageKey = `${input.tenantId}/${newId()}${extensionOf(input.filename)}`;
    const expiresIn = this.options.uploadExpirySeconds ?? 900;

    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: storageKey,
        ContentType: input.contentType,
        // Part of the signature: a client cannot upload a different size or
        // type from the one the server validated and recorded.
        ContentLength: input.sizeBytes,
      }),
      { expiresIn },
    );

    return {
      url,
      storageKey,
      expiresInSeconds: expiresIn,
      requiredHeaders: {
        'content-type': input.contentType,
        'content-length': String(input.sizeBytes),
      },
    };
  }

  async put(input: {
    tenantId: string;
    filename: string;
    contentType: string;
    body: Uint8Array;
  }): Promise<{ storageKey: string; sizeBytes: number }> {
    // Generated, never derived from the filename — the same rule as uploads.
    const storageKey = `${input.tenantId}/${newId()}${extensionOf(input.filename)}`;

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: storageKey,
        ContentType: input.contentType,
        ContentLength: input.body.byteLength,
        Body: input.body,
      }),
    );

    return { storageKey, sizeBytes: input.body.byteLength };
  }

  async get(storageKey: string): Promise<Uint8Array> {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.options.bucket, Key: storageKey }),
    );
    if (!result.Body) throw new Error(`Object ${storageKey} has no body.`);
    return result.Body.transformToByteArray();
  }

  async presignDownload(
    storageKey: string,
    filename: string,
    expiresInSeconds?: number,
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.options.bucket,
        Key: storageKey,
        // The browser saves it under the name the user uploaded, not the key.
        // Quoted and stripped of quotes, because a filename containing one
        // would otherwise break the header.
        ResponseContentDisposition: `attachment; filename="${filename.replace(/["\\]/g, '')}"`,
      }),
      { expiresIn: expiresInSeconds ?? this.options.downloadExpirySeconds ?? 300 },
    );
  }

  async remove(storageKey: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.options.bucket, Key: storageKey }),
    );
  }

  async head(
    storageKey: string,
  ): Promise<{ exists: boolean; sizeBytes: number } | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.options.bucket, Key: storageKey }),
      );
      return { exists: true, sizeBytes: result.ContentLength ?? 0 };
    } catch {
      // A missing object is an answer, not a failure: the upload simply has not
      // completed yet, which the caller needs to be able to distinguish.
      return { exists: false, sizeBytes: 0 };
    }
  }
}

/** `.pdf` from `quarterly report.pdf`, or nothing if there isn't one. */
function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) return '';
  const extension = filename.slice(dot + 1).toLowerCase();
  // Anything unusual is dropped rather than sanitised: the extension is a
  // convenience for humans reading the bucket, and the real name is in the row.
  return /^[a-z0-9]{1,10}$/.test(extension) ? `.${extension}` : '';
}
