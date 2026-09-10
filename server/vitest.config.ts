import { defineConfig } from 'vitest/config';

/**
 * Two projects, because they have very different costs.
 *
 *   unit        — pure functions, no I/O. Runs in milliseconds, always.
 *   integration — real PostgreSQL and Redis via Testcontainers. Requires a
 *                 working Docker daemon; skipped with a clear message when
 *                 none is available so a laptop without Docker still gets a
 *                 green unit run instead of a wall of connection errors.
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['test/**/*.integration.test.ts'],
          environment: 'node',
          // Containers are slow to pull on a cold cache.
          testTimeout: 120_000,
          hookTimeout: 180_000,
          // One container set, shared by the files in this project.
          fileParallelism: false,
          globalSetup: ['./test/support/containers.ts'],
        },
      },
    ],
  },
});
