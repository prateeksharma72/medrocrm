import { defineConfig, devices } from '@playwright/test';
import { SERVER_ENV, WEB_ORIGIN, API_ORIGIN } from './e2e/support/env';

/**
 * End-to-end against the real stack: docker-compose Postgres/Redis/MinIO, the
 * server's web tier and worker, and Vite. Nothing is mocked — the demo tenant
 * from `server/scripts/seed-demo.ts` supplies the data.
 *
 * One worker: the refresh token rotates on every use, and the demo users are
 * shared, so parallel tests would invalidate each other's sessions.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  globalSetup: './e2e/support/global-setup.ts',
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    {
      // tsx reads the tsconfig of its working directory; the server needs its own (decorators).
      command: `"${process.execPath}" node_modules/tsx/dist/cli.mjs src/bootstrap/main.ts`,
      cwd: '../server',
      url: `${API_ORIGIN}/api/v1/health`,
      env: { ...SERVER_ENV, MEDRO_ROLE: 'web' },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `"${process.execPath}" node_modules/vite/bin/vite.js --port 5173 --strictPort --host 127.0.0.1`,
      url: WEB_ORIGIN,
      env: { API_ORIGIN },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
