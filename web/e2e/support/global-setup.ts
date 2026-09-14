import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { SERVER_ENV } from './env';

/**
 * Starts the worker (`MEDRO_ROLE=worker`) for the run.
 *
 * The worker has no HTTP port, so it cannot be a Playwright `webServer`; but
 * notifications, assignment and every other outbox consumer run there, and a
 * suite without it would test a system that never reacts. It is started here
 * and stopped by the returned teardown. `E2E_EXTERNAL_WORKER=1` skips it when
 * one is already running.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  if (process.env.E2E_EXTERNAL_WORKER) return async () => {};

  const server = resolve(process.cwd(), '../server');
  const worker: ChildProcess = spawn(process.execPath, [resolve(server, 'node_modules/tsx/dist/cli.mjs'), resolve(server, 'src/bootstrap/main.ts')], {
    cwd: server,
    env: { ...process.env, ...SERVER_ENV, MEDRO_ROLE: 'worker' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise<void>((ready, fail) => {
    const timer = setTimeout(() => fail(new Error('worker did not start within 90 s')), 90_000);
    const onData = (chunk: Buffer) => {
      if (/\[worker\]|worker (started|ready|listening)|relay/i.test(chunk.toString())) {
        clearTimeout(timer);
        worker.stdout?.off('data', onData);
        ready();
      }
    };
    worker.stdout?.on('data', onData);
    worker.stderr?.on('data', onData);
    worker.once('exit', (code) => {
      clearTimeout(timer);
      fail(new Error(`worker exited early with code ${code}`));
    });
  });
  worker.stdout?.resume();
  worker.stderr?.resume();

  return async () => {
    worker.removeAllListeners('exit');
    worker.kill();
  };
}
