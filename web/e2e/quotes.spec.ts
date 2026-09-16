import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 7 — Quotes, against the real API and the demo tenant.
 * FR-07.1 the builder · FR-07.2 totals and terms · FR-07.3 the PDF ·
 * FR-07.4 approval on send · NFR-06 accessibility.
 */

const run = Date.now().toString(36);
let founderToken = '';
let repToken = '';
let repId = '';
let accountId = '';
let pipelineKey = '';

async function createDeal(name: string): Promise<string> {
  const created = await apiAs<{ opportunityId?: string; id?: string }>(founderToken, 'POST', '/api/v1/opportunities', {
    name,
    accountId,
    pipelineKey,
    businessLine: 'services',
    amount: 400000,
    currency: 'INR',
    ownerId: repId,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return (created.body.opportunityId ?? created.body.id)!;
}

test.beforeAll(async () => {
  founderToken = (await apiLogin(DEMO.founder.email, 'Playwright quotes setup')).accessToken;
  repToken = (await apiLogin(DEMO.rep.email, 'Playwright quotes rep')).accessToken;
  repId = (await apiAs<{ user: { id: string } }>(repToken, 'GET', '/api/v1/me')).body.user.id;

  const accounts = await apiAs<{ items: Array<{ id: string }> }>(founderToken, 'GET', '/api/v1/accounts?limit=1');
  accountId = accounts.body.items[0]!.id;
  const pipelines = await apiAs<Array<{ key: string; businessLine: string }>>(founderToken, 'GET', '/api/v1/pipelines');
  pipelineKey = pipelines.body.find((pipeline) => pipeline.businessLine === 'services')?.key ?? pipelines.body[0]!.key;
});

test('FR-07.1 / FR-07.2: a quote starts from a deal, and its lines drive the totals', async ({ page }) => {
  const dealId = await createDeal(`Quote Deal ${run}`);

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/deals/${dealId}?tab=quotes`);

  await page.getByRole('button', { name: 'New quote' }).click();
  const dialog = page.getByRole('dialog', { name: 'New quote' });
  await dialog.getByLabel('Description').fill(`Implementation ${run}`);
  await dialog.getByLabel('Qty').fill('2');
  await dialog.getByLabel('Rate').fill('150000');
  await dialog.getByRole('button', { name: 'Create draft' }).click();

  // The builder opens on the new draft.
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}/);
  await expect(page.getByText('Draft').first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('QUO-');

  // A second line, then save: the totals come back from the server with tax applied.
  await page.getByRole('button', { name: 'Add line' }).click();
  const rows = page.getByRole('row');
  await rows.last().getByRole('textbox', { name: 'Description' }).fill(`Training ${run}`);
  await rows.last().getByRole('textbox', { name: 'Qty' }).fill('1');
  await rows.last().getByRole('textbox', { name: 'Rate' }).fill('50000');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('Quote saved', { exact: true })).toBeVisible();
  // The figure appears as both subtotal and net until tax applies.
  await expect(page.getByText('3,50,000').first()).toBeVisible();

  // The list is its own query: it must show the quote the builder just saved.
  const number = (await page.getByRole('heading', { level: 1 }).textContent())?.trim() ?? '';
  await page.goto('/quotes');
  await expect(page.getByRole('grid', { name: 'Quotes' }).getByText(number)).toBeVisible();
});

test('FR-07.4: sending a discounted quote asks for approval, and a manager decides it', async ({ page }) => {
  const dealId = await createDeal(`Approval Deal ${run}`);

  // The rep builds and sends; a 20% discount trips the "Discount above 15%" rule.
  const created = await apiAs<{ quoteId: string; number: string }>(repToken, 'POST', '/api/v1/quotes', {
    opportunityId: dealId,
    discountPct: 20,
    lines: [{ description: `Discounted work ${run}`, quantity: 1, unitRate: 200000 }],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const sent = await apiAs<{ status: string }>(repToken, 'POST', `/api/v1/quotes/${created.body.quoteId}/send`);
  expect(sent.body.status).toBe('pending_approval');

  // The rep sees why it is waiting, and cannot edit the version.
  await uiLogin(page, DEMO.rep.email);
  await page.goto(`/quotes/${created.body.quoteId}`);
  await expect(page.getByText('Pending approval').first()).toBeVisible();
  await expect(page.getByText(/Waiting for approval/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add line' })).toHaveCount(0);

  // The approver picks it up from the queue on the Quotes page.
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/quotes');

  const queue = page.getByRole('list', { name: 'Waiting for you' });
  const row = queue.getByRole('listitem').filter({ hasText: created.body.number });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Approve' }).click();

  const dialog = page.getByRole('dialog', { name: 'Approve quote' });
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Quote approved', { exact: true })).toBeVisible();

  await page.goto(`/quotes/${created.body.quoteId}`);
  await expect(page.getByText('Approved and ready to send.')).toBeVisible();
});

test('FR-07.4: a rejection has to say what to change', async ({ page }) => {
  const dealId = await createDeal(`Reject Deal ${run}`);
  const created = await apiAs<{ quoteId: string; number: string }>(repToken, 'POST', '/api/v1/quotes', {
    opportunityId: dealId,
    discountPct: 25,
    lines: [{ description: `Too cheap ${run}`, quantity: 1, unitRate: 300000 }],
  });
  await apiAs(repToken, 'POST', `/api/v1/quotes/${created.body.quoteId}/send`);

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/quotes/${created.body.quoteId}`);
  await page.getByRole('button', { name: 'Reject' }).click();

  const dialog = page.getByRole('dialog', { name: 'Reject quote' });
  // The button stays disabled until there is a comment — the server refuses one without.
  await expect(dialog.getByRole('button', { name: 'Reject' })).toBeDisabled();
  await dialog.getByLabel('Comment').fill(`Discount too deep ${run}`);
  await dialog.getByRole('button', { name: 'Reject' }).click();

  await expect(page.getByText('Quote rejected', { exact: true })).toBeVisible();
  await expect(page.getByText(new RegExp(`Rejected. Discount too deep ${run}`))).toBeVisible();
});

test('NFR-06: the quotes list and the builder meet WCAG AA in light and dark', async ({ page }) => {
  const dealId = await createDeal(`Axe Quote ${run}`);
  const created = await apiAs<{ quoteId: string }>(founderToken, 'POST', '/api/v1/quotes', {
    opportunityId: dealId,
    lines: [{ description: `Axe line ${run}`, quantity: 1, unitRate: 120000 }],
  });

  const scan = async (target: Page) => {
    const results = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  await uiLogin(page, DEMO.founder.email);
  await page.goto('/quotes');
  await expect(page.getByRole('heading', { level: 1, name: 'Quotes' })).toBeVisible();
  await scan(page);

  await page.goto(`/quotes/${created.body.quoteId}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('QUO-');
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await scan(page);
});
