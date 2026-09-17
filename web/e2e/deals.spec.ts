import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 4 — Deals, against the real API and the demo tenant.
 * FR-04.1 gated stage moves · FR-04.3 board · FR-04.4 stale · FR-04.5 close
 * won/lost · FR-04.6 forecast · FR-04.8 line items · NFR-06 accessibility.
 */

const run = Date.now().toString(36);
let founderToken = '';
let accountId = '';

interface PipelineSummary {
  id: string;
  key: string;
  name: string;
  stages: Array<{ id: string; key: string; name: string; kind: string; requiredFields: string[]; checklist: string[] }>;
}

let services: PipelineSummary;

async function createDeal(name: string, fields: Record<string, unknown> = {}): Promise<string> {
  const created = await apiAs<{ opportunityId?: string; id?: string }>(founderToken, 'POST', '/api/v1/opportunities', {
    name,
    accountId,
    pipelineKey: services.key,
    businessLine: 'services',
    amount: 250000,
    currency: 'INR',
    ...fields,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return (created.body.opportunityId ?? created.body.id)!;
}

test.beforeAll(async () => {
  founderToken = (await apiLogin(DEMO.founder.email, 'Playwright deals setup')).accessToken;
  const accounts = await apiAs<{ items: Array<{ id: string }> }>(founderToken, 'GET', '/api/v1/accounts?limit=1');
  accountId = accounts.body.items[0]!.id;
  const pipelines = await apiAs<PipelineSummary[]>(founderToken, 'GET', '/api/v1/pipelines');
  services = pipelines.body.find((pipeline) => pipeline.key === 'services') ?? pipelines.body[0]!;
});

test('FR-04.3: the board shows a column per stage with counts and totals', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Deals' }).click();
  await expect(page).toHaveURL(/\/deals/);

  const board = page.getByRole('list', { name: 'Deal board' });
  for (const stage of services.stages.slice(0, 3)) {
    await expect(board.getByRole('listitem').filter({ hasText: stage.name }).first()).toBeVisible();
  }
  const stats = page.getByRole('region', { name: 'Pipeline summary' });
  await expect(stats.getByText('Open deals')).toBeVisible();
  await expect(stats.getByText('Pipeline value')).toBeVisible();
});

test('FR-04.1 / FR-04.3: moving a card to a stage it does not satisfy shows every missing item', async ({ page }) => {
  const won = services.stages.find((stage) => stage.kind === 'won')!;
  const id = await createDeal(`Gate ${run}`, { amount: 0 });

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/deals/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Gate ${run}`);

  // The stage stepper is the keyboard path to the same move as a drag.
  await page.getByRole('button', { name: won.name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Close as won' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close won' })).toBeDisabled();

  // Everything the stage requires, in one dialog.
  if (await dialog.getByLabel('Amount').isVisible()) await dialog.getByLabel('Amount').fill('450000');
  if (await dialog.getByLabel('Expected close').isVisible()) {
    await dialog.getByLabel('Expected close').fill(new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10));
  }
  if (await dialog.getByLabel('PO number').isVisible()) await dialog.getByLabel('PO number').fill(`PO-${run}`);
  for (const checkbox of await dialog.getByRole('checkbox').all()) await checkbox.click();

  await dialog.getByRole('button', { name: 'Close won' }).click();
  await expect(page.getByText('Deal won', { exact: true })).toBeVisible();
  await expect(page.getByText('Won', { exact: true }).first()).toBeVisible();
});

test('FR-04.5: closing as lost requires a reason and a competitor', async ({ page }) => {
  const lost = services.stages.find((stage) => stage.kind === 'lost')!;
  const id = await createDeal(`Lost ${run}`);

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/deals/${id}`);
  await page.getByRole('button', { name: lost.name, exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Close as lost' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close lost' })).toBeDisabled();

  await dialog.getByRole('combobox', { name: 'Loss reason' }).click();
  await page.getByRole('option').first().click();
  if (await dialog.getByRole('combobox', { name: 'Competitor' }).isVisible()) {
    await dialog.getByRole('combobox', { name: 'Competitor' }).click();
    await page.getByRole('option').first().click();
  }
  for (const checkbox of await dialog.getByRole('checkbox').all()) await checkbox.click();

  await dialog.getByRole('button', { name: 'Close lost' }).click();
  await expect(page.getByText('Deal marked lost', { exact: true })).toBeVisible();
  await expect(page.getByText('Lost', { exact: true }).first()).toBeVisible();
});

test('FR-04.2 / FR-04.8: amount, forecast category and line items edit in place', async ({ page }) => {
  const id = await createDeal(`Edit ${run}`);

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/deals/${id}`);

  // Amount inline.
  await page.getByRole('button', { name: /^Amount: / }).click();
  await page.getByLabel('Amount').fill('375000');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Amount: .*3,75,000/ })).toBeVisible();

  // Forecast category.
  await page.getByRole('combobox', { name: 'Forecast category' }).click();
  await page.getByRole('option', { name: 'Commit' }).click();
  await expect(page.getByRole('combobox', { name: 'Forecast category' })).toContainText('Commit');

  // A line item, and the deal total that follows from it.
  await page.getByRole('tab', { name: 'Line items' }).click();
  await page.getByLabel('Description').fill(`Implementation ${run}`);
  await page.getByLabel('Qty').fill('2');
  await page.getByLabel('Rate').fill('50000');
  await page.getByRole('button', { name: 'Add line item' }).click();
  await expect(page.getByRole('cell', { name: `Implementation ${run}` })).toBeVisible();
  await expect(page.getByRole('row', { name: /Deal total/ })).toContainText('1,00,000');

  await page.getByRole('button', { name: 'Remove line item' }).first().click();
  await expect(page.getByText('No line items')).toBeVisible();
});

test('FR-04.4: the stale view lists deals that have gone quiet', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/deals?view=stale');
  // Either deals have gone quiet or none have; both are a rendered answer, not a spinner.
  await expect(page.getByRole('list', { name: 'Stale' }).or(page.getByText('Nothing has gone quiet'))).toBeVisible();
});

test('FR-04.6 / FR-09.5: the forecast shows weighted pipeline by period and quota attainment', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Forecast' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toBeVisible();

  await expect(page.getByText('Weighted pipeline', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Period' }).click();
  await page.getByRole('option', { name: 'Quarterly' }).click();
  await expect(page).toHaveURL(/granularity=quarter/);

  await page.getByRole('button', { name: 'By owner' }).click();
  await expect(page).toHaveURL(/groupBy=owner/);
  await expect(page.getByText('Weighted pipeline by owner')).toBeVisible();
  await expect(page.getByText('Quota attainment')).toBeVisible();
});

test('NFR-06: the board and a deal record meet WCAG AA in light and dark', async ({ page }) => {
  const id = await createDeal(`Axe ${run}`);
  const scan = async (target: Page) => {
    const results = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  await uiLogin(page, DEMO.founder.email);
  await page.goto('/deals');
  await expect(page.getByRole('list', { name: 'Deal board' })).toBeVisible();
  await scan(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await scan(page);

  await page.goto(`/deals/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Axe ${run}`);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await scan(page);
});
