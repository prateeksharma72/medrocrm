import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * The deliverable screenshots (feature 13), written to `docs/screenshots/`.
 *
 * They are produced by the same suite that tests the app, against the same real
 * stack — a screenshot generated any other way is a picture of something that
 * was never proven to work.
 */

const DIR = join(process.cwd(), '..', 'docs', 'screenshots');
mkdirSync(DIR, { recursive: true });

const shot = (page: Page, name: string) => page.screenshot({ path: join(DIR, `${name}.png`), fullPage: false });

let token = '';
let leadId = '';
let dealId = '';
let accountId = '';
let quoteId = '';
let pipelineKey = '';

test.beforeAll(async () => {
  token = (await apiLogin(DEMO.founder.email, 'Playwright screenshots')).accessToken;
  leadId = (await apiAs<{ items: Array<{ id: string }> }>(token, 'GET', '/api/v1/leads?limit=1')).body.items[0]!.id;
  const deals = await apiAs<{ items: Array<{ id: string; accountId: string }> }>(token, 'GET', '/api/v1/opportunities?limit=20');
  dealId = deals.body.items[0]!.id;
  accountId = deals.body.items[0]!.accountId;
  quoteId = (await apiAs<{ items: Array<{ id: string }> }>(token, 'GET', '/api/v1/quotes?limit=1')).body.items[0]!.id;
  const pipelines = await apiAs<Array<{ key: string; businessLine: string }>>(token, 'GET', '/api/v1/pipelines');
  pipelineKey = pipelines.body.find((entry) => entry.businessLine === 'services')?.key ?? pipelines.body[0]!.key;
});

test('captures the desktop screenshots', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);

  await expect(page.getByRole('region', { name: 'Forecast vs quota' })).toBeVisible();
  await shot(page, 'dashboard-founder');

  await page.goto('/leads');
  await expect(page.getByRole('grid', { name: 'Leads' })).toBeVisible();
  await shot(page, 'leads-list');

  await page.goto(`/leads/${leadId}`);
  await expect(page.getByRole('complementary', { name: 'Qualification' })).toBeVisible();
  await shot(page, 'lead-record');

  await page.goto('/deals?view=board');
  await expect(page.getByRole('list', { name: 'Board' })).toBeVisible();
  await shot(page, 'deals-kanban');

  await page.goto(`/deals/${dealId}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, 'deal-record');

  await page.goto(`/accounts/${accountId}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, 'account-360');

  await page.goto(`/quotes/${quoteId}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('QUO-');
  await shot(page, 'quote-builder');

  await page.goto(`/settings/pipelines?pipeline=${pipelineKey}`);
  await expect(page.getByRole('list', { name: 'Stages' })).toBeVisible();
  await shot(page, 'settings-pipelines');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('captures the mobile screenshot', async ({ page }) => {
    await uiLogin(page, DEMO.founder.email);
    await page.goto('/leads');
    await expect(page.getByRole('list', { name: 'Leads' }).getByRole('listitem').first()).toBeVisible();
    await shot(page, 'leads-mobile');
  });
});
