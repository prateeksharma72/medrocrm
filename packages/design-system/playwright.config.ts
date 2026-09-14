import { defineConfig, devices } from '@playwright/test';

/**
 * Real-browser accessibility pass over the built Storybook.
 *
 * The Vitest axe test runs in jsdom, which cannot compute colour contrast. This
 * one runs every story in Chromium, in light and dark themes, with contrast on —
 * the check that proves the token palette is WCAG AA (FR-15.3).
 *
 * Build first: `pnpm build-storybook`.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:6007',
    ...devices['Desktop Chrome'],
  },
  webServer: {
    command: 'node scripts/serve-static.mjs storybook-static 6007',
    url: 'http://127.0.0.1:6007/index.json',
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
