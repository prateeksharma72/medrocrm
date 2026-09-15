import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 8 — Dashboards & Reports, against the real API and the demo tenant.
 * FR-09.1 role dashboards · FR-09.2 standard reports and their export ·
 * NFR-06 accessibility.
 */

async function pickRange(page: Page, label: string) {
  await page.getByRole('combobox', { name: 'Date range' }).click();
  await page.getByRole('option', { name: label }).click();
}

test('FR-09.1: the founder lands on the company dashboard and can switch to the other views', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/');

  await expect(page.getByRole('region', { name: 'Forecast vs quota' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Win rate' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Top open deals' }).getByRole('link').first()).toBeVisible();

  const view = page.getByRole('group', { name: 'Dashboard' });
  await view.getByRole('button', { name: 'My work' }).click();
  await expect(page).toHaveURL(/dashboard=rep/);
  await expect(page.getByRole('region', { name: 'Overdue tasks' })).toBeVisible();

  await view.getByRole('button', { name: 'Customer success' }).click();
  await expect(page).toHaveURL(/dashboard=csm/);
  await expect(page.getByRole('region', { name: 'Renewals due in 90 days' })).toBeVisible();

  // The range is a URL filter too, so a shared link opens the same figures.
  await pickRange(page, 'Last 12 months');
  await expect(page).toHaveURL(/range=365d/);
  await expect(page.getByRole('region', { name: 'Trial to paid' })).toBeVisible();
});

test('FR-09.1: a rep lands on their own work and cannot open the company view', async ({ page }) => {
  await uiLogin(page, DEMO.rep.email);
  await page.goto('/?dashboard=founder');

  await expect(page.getByRole('region', { name: 'Overdue tasks' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Meetings vs target' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Dashboard' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Forecast vs quota' })).toHaveCount(0);
});

test('FR-09.1: customer success lands on renewals and the trial funnel', async ({ page }) => {
  await uiLogin(page, DEMO.csm.email);
  await page.goto('/');

  await expect(page.getByRole('region', { name: 'Renewals due in 90 days' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Active MRR' })).toBeVisible();
  await expect(page.getByText('MedroWorks trial funnel', { exact: true })).toBeVisible();
});

test('FR-09.2: a standard report runs with its filters and exports through the export job', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/reports');

  const catalogue = page.getByRole('navigation', { name: 'Standard reports' });
  await expect(catalogue.getByRole('button')).toHaveCount(9);
  await catalogue.getByRole('button', { name: 'Activity per rep' }).click();
  await expect(page).toHaveURL(/report=activity-per-rep/);

  const grid = page.getByRole('grid', { name: 'Activity per rep' });
  await expect(grid.getByRole('columnheader', { name: 'Calls' })).toBeVisible();
  await expect(grid.getByRole('columnheader', { name: 'Talk hours' })).toBeVisible();

  await pickRange(page, 'Last 12 months');
  await expect(page).toHaveURL(/range=365d/);

  // FR-12.3: the CSV is a capped, audited job; the button turns into the download once it lands.
  await page.getByRole('button', { name: 'Export CSV' }).click();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeVisible({ timeout: 30_000 });
});

test('NFR-06: the dashboard and reports meet WCAG AA in light and dark', async ({ page }) => {
  const scan = async (target: Page) => {
    const results = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  await uiLogin(page, DEMO.founder.email);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Forecast vs quota' })).toBeVisible();
  await scan(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await scan(page);

  await page.goto('/reports?report=win-loss');
  await expect(page.getByRole('grid', { name: /Win\/loss/ })).toBeVisible();
  await scan(page);
});
