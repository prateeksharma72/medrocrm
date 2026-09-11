import { Inject, Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import { NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';

/**
 * Bulk actions (FR-02.14).
 *
 * "Assign, change status, add to sequence, add tag, delete (manager), export
 * (manager). Bulk action on 500 records completes asynchronously with a
 * progress indicator and a result summary; partial failures listed."
 *
 * **Progress is a row, not BullMQ job state.** A job's progress lives in Redis
 * and disappears on a flush; a user who started a 500-record assign and
 * refreshed the page would find nothing. `bulk_job` survives, so the progress
 * indicator and the summary are both readable long after the worker finished.
 *
 * **Partial failure is the normal case, not an error.** One lead in a batch may
 * be converted, or deleted, or in a status the transition refuses. Failing the
 * whole batch would make bulk actions useless on real data, so each record is
 * attempted independently and its reason recorded.
 */
export type BulkAction = 'assign' | 'status' | 'tag' | 'delete';

export interface BulkRequest {
  readonly action: BulkAction;
  readonly leadIds: readonly string[];
  readonly params?: Record<string, unknown>;
}

export interface BulkJobRow {
  id: string;
  action: string;
  status: string;
  total: number;
  succeeded: number;
  failed: number;
  failures: Array<{ id: string; reason: string }>;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

/** The queue name the worker drains. Not a `cg-` group: this is work, not fan-out. */
export const BULK_QUEUE = 'lead-bulk';

/**
 * A ceiling on one request. 500 is the FRD's own example; 5,000 is the point
 * past which a caller should be using an import or a filtered action instead
 * of pasting ids.
 */
const MAX_BULK_SIZE = 5_000;

@Injectable()
export class BulkService {
  private queue: Queue | undefined;

  constructor(
    private readonly db: TenantDb,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Records the job and enqueues it.
   *
   * The row is written and committed BEFORE the job is enqueued, so a worker
   * that picks it up instantly finds the row already there. Enqueueing first
   * would make the worker race the transaction that created what it needs.
   */
  async enqueue(request: BulkRequest): Promise<{ jobId: Uuid; total: number }> {
    const ids = [...new Set(request.leadIds)].filter(Boolean);

    if (ids.length === 0) {
      throw new ValidationError([
        { field: 'leadIds', code: 'empty', detail: 'Select at least one lead.' },
      ]);
    }
    if (ids.length > MAX_BULK_SIZE) {
      throw new ValidationError([
        {
          field: 'leadIds',
          code: 'too_many',
          detail: `A bulk action takes at most ${MAX_BULK_SIZE} records.`,
        },
      ]);
    }

    this.assertParams(request);

    const jobId = await this.db.transaction('bulk.enqueue', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO bulk_job
           (id, tenant_id, object_type, action, status, total, params, requested_by)
         VALUES ($1, $2, 'lead', $3, 'queued', $4, $5, $6)`,
        [
          id,
          tx.context.tenantId,
          request.action,
          ids.length,
          JSON.stringify({ ...request.params, leadIds: ids }),
          tx.context.userId,
        ],
      );
      return id;
    });

    await this.queueFor().add(
      request.action,
      { jobId, tenantId: await this.tenantOf(jobId) },
      {
        // The row is the record of what happened; BullMQ only needs to trigger
        // the work, so completed jobs can be discarded quickly.
        jobId: `bulk-${jobId}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2_000 },
        removeOnComplete: { age: 3_600 },
        removeOnFail: false,
      },
    );

    return { jobId, total: ids.length };
  }

  /** Progress and the failure list (FR-02.14). */
  async status(jobId: string): Promise<BulkJobRow> {
    const result = await this.db.read('bulk.status', async ({ client }) =>
      client.query<{
        id: string;
        action: string;
        status: string;
        total: number;
        succeeded: number;
        failed: number;
        failures: Array<{ id: string; reason: string }>;
        created_at: Date;
        started_at: Date | null;
        finished_at: Date | null;
      }>(
        `SELECT id, action, status, total, succeeded, failed, failures,
                created_at, started_at, finished_at
           FROM bulk_job WHERE id = $1`,
        [jobId],
      ),
    );

    const row = result.rows[0];
    if (!row) throw new NotFoundError('Bulk job', jobId);

    return {
      id: row.id,
      action: row.action,
      status: row.status,
      total: row.total,
      succeeded: row.succeeded,
      failed: row.failed,
      failures: row.failures,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }

  /** Claims the job for a worker. Returns null if another worker has it. */
  async claim(jobId: string): Promise<{
    action: BulkAction;
    params: Record<string, unknown>;
    leadIds: string[];
  } | null> {
    return this.db.transaction('bulk.claim', async (tx) => {
      const result = await tx.client.query<{
        action: BulkAction;
        params: { leadIds: string[] } & Record<string, unknown>;
      }>(
        `UPDATE bulk_job
            SET status = 'running', started_at = now()
          WHERE id = $1 AND status = 'queued'
          RETURNING action, params`,
        [jobId],
      );

      const row = result.rows[0];
      if (!row) return null;

      return {
        action: row.action,
        params: row.params,
        leadIds: row.params.leadIds ?? [],
      };
    });
  }

  /**
   * Records one record's outcome.
   *
   * Incremental rather than a single write at the end, so the progress
   * indicator moves while the job runs — which is the point of having one.
   */
  async recordOutcome(
    jobId: string,
    outcome: { leadId: string; ok: boolean; reason?: string },
  ): Promise<void> {
    await this.db.transaction('bulk.progress', async (tx) => {
      if (outcome.ok) {
        await tx.client.query(
          `UPDATE bulk_job SET succeeded = succeeded + 1 WHERE id = $1`,
          [jobId],
        );
        return;
      }

      await tx.client.query(
        `UPDATE bulk_job
            SET failed = failed + 1,
                failures = failures || $2::jsonb
          WHERE id = $1`,
        [
          jobId,
          JSON.stringify([
            { id: outcome.leadId, reason: outcome.reason ?? 'unknown' },
          ]),
        ],
      );
    });
  }

  async finish(jobId: string): Promise<void> {
    await this.db.transaction('bulk.finish', async (tx) => {
      await tx.client.query(
        `UPDATE bulk_job
            SET status = 'completed', finished_at = now()
          WHERE id = $1 AND status = 'running'`,
        [jobId],
      );
    });
  }

  private assertParams(request: BulkRequest): void {
    const params = request.params ?? {};

    if (request.action === 'assign' && typeof params.ownerId !== 'string') {
      throw new ValidationError([
        { field: 'ownerId', code: 'required', detail: 'Choose an owner.' },
      ]);
    }

    if (request.action === 'status' && typeof params.status !== 'string') {
      throw new ValidationError([
        { field: 'status', code: 'required', detail: 'Choose a status.' },
      ]);
    }

    if (request.action === 'tag' && typeof params.tagId !== 'string') {
      throw new ValidationError([
        { field: 'tagId', code: 'required', detail: 'Choose a tag.' },
      ]);
    }
  }

  private async tenantOf(jobId: string): Promise<string> {
    const result = await this.db.read('bulk.tenantOf', async ({ client }) =>
      client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM bulk_job WHERE id = $1`,
        [jobId],
      ),
    );
    return result.rows[0]!.tenant_id;
  }

  /**
   * Lazily built, and given its own connection.
   *
   * A BullMQ Queue closes the connection it is handed, so sharing the injected
   * one would disconnect everything else using it — the same failure the
   * outbox relay hit.
   */
  private queueFor(): Queue {
    this.queue ??= new Queue(BULK_QUEUE, { connection: this.redis.duplicate() });
    return this.queue;
  }

  async close(): Promise<void> {
    await this.queue?.close();
    this.queue = undefined;
  }
}
