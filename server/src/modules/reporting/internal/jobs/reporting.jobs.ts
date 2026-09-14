import { Inject, Injectable } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import {
  ReadModelRefresher,
  type RefreshResult,
} from '../service/read-model.refresher.js';

/**
 * The hourly read-model rebuild (FR-09.1, FR-09.2).
 *
 * The table-is-the-record rule does not apply the usual way: the read models
 * are derived, so a missed run loses nothing — the next one rebuilds from the
 * source tables. A run at startup means a freshly deployed worker does not
 * serve an empty dashboard for up to an hour.
 */
export const REPORTING_QUEUE = 'reporting-refresh';

@Injectable()
export class ReportingJobs {
  private readonly workers: Worker[] = [];
  private readonly queues: Queue[] = [];

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly refresher: ReadModelRefresher,
  ) {}

  async start(): Promise<void> {
    const queue = new Queue(REPORTING_QUEUE, { connection: this.redis });
    this.queues.push(queue);

    // Seven past the hour, off the top of the hour when the other sweeps fire.
    await queue.add(
      'refresh',
      {},
      {
        repeat: { pattern: '7 * * * *' },
        jobId: 'reporting-refresh',
        removeOnComplete: 50,
        removeOnFail: 200,
      },
    );
    await queue.add('refresh', {}, { removeOnComplete: 10, removeOnFail: 50 });

    this.workers.push(
      new Worker(REPORTING_QUEUE, async () => this.refreshReadModels(), {
        connection: this.redis.duplicate(),
        concurrency: 1,
      }),
    );
  }

  async stop(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
    await Promise.all(this.queues.map((queue) => queue.close()));
  }

  /** The function the scheduler calls — no tenant scope, every tenant. */
  async refreshReadModels(): Promise<RefreshResult> {
    return this.refresher.refreshAll();
  }
}
