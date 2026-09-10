import 'reflect-metadata';
import { readConfig } from './config.js';
import { startWeb } from './web.js';
import { startWorker } from './worker.js';

/**
 * The single entry point for the single deployable (ADR-01, TAD 2.12).
 *
 * `MEDRO_ROLE` selects the half of the system this process runs. There is no
 * combined mode, even in development: a web process that also drained queues
 * would behave differently from production in exactly the situations —
 * backpressure, retry storms, slow handlers — where the difference matters.
 */
async function main(): Promise<void> {
  const config = readConfig();

  if (config.role === 'worker') {
    const worker = await startWorker();
    onShutdown(() => worker.stop());
    return;
  }

  const app = await startWeb(config);
  onShutdown(() => app.close());
}

/**
 * ECS sends SIGTERM and waits before SIGKILL. Draining in that window is what
 * makes a blue-green cutover lose no in-flight request and no claimed job.
 */
function onShutdown(close: () => Promise<unknown>): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      console.log(`[${signal}] shutting down`);
      void close()
        .then(() => process.exit(0))
        .catch((error: unknown) => {
          console.error('Shutdown failed:', error);
          process.exit(1);
        });
    });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
