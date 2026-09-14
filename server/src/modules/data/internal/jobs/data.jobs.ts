import { Inject, Injectable } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import { ExportService } from '../service/export.service.js';
import { ImportService } from '../service/import.service.js';
import { EXPORT_QUEUE, IMPORT_QUEUE, type DataJobPayload } from './data.queue.js';

/**
 * Workers for imports and exports. On-demand jobs, not scheduled ones: each
 * carries its own tenant id, set by the request that created it.
 *
 * Concurrency 1 for imports: two batches assigning leads at once would race the
 * round-robin counters for no benefit a user would notice.
 */
@Injectable()
export class DataJobs {
  private readonly workers: Worker[] = [];

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly imports: ImportService,
    private readonly exports: ExportService,
  ) {}

  async start(): Promise<void> {
    this.workers.push(
      new Worker<DataJobPayload>(
        IMPORT_QUEUE,
        async (job) => this.imports.process(job.data.tenantId, job.data.id),
        { connection: this.redis.duplicate(), concurrency: 1 },
      ),
      new Worker<DataJobPayload>(
        EXPORT_QUEUE,
        async (job) => this.exports.process(job.data.tenantId, job.data.id),
        { connection: this.redis.duplicate(), concurrency: 2 },
      ),
    );
  }

  async stop(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
  }
}
