import { Inject, Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';

/**
 * The two work queues of FR-12.2 and FR-12.3.
 *
 * Same pattern as the lead module's bulk actions: the job row is committed
 * first and then the job is enqueued, so a worker that picks it up instantly
 * finds its row. The job id is the row id, so a double submit enqueues once.
 */
export const IMPORT_QUEUE = 'data-import';
export const EXPORT_QUEUE = 'data-export';

export interface DataJobPayload {
  readonly tenantId: string;
  readonly id: string;
}

@Injectable()
export class DataQueue {
  private imports: Queue | undefined;
  private exports: Queue | undefined;

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async enqueueImport(payload: DataJobPayload): Promise<void> {
    this.imports ??= new Queue(IMPORT_QUEUE, { connection: this.redis });
    await this.imports.add('run', payload, {
      jobId: `import-${payload.id}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: 100,
      removeOnFail: 500,
    });
  }

  async enqueueExport(payload: DataJobPayload): Promise<void> {
    this.exports ??= new Queue(EXPORT_QUEUE, { connection: this.redis });
    await this.exports.add('run', payload, {
      jobId: `export-${payload.id}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: 100,
      removeOnFail: 500,
    });
  }

  async close(): Promise<void> {
    await this.imports?.close();
    await this.exports?.close();
  }
}
