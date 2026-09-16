import { expect, test } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 13 — the golden flow, end to end through the UI against the real API.
 *
 * One lead becomes revenue: captured (FR-02.1), qualified (FR-02.12), converted
 * into an account, contact and deal (FR-02.13), quoted and sent (FR-07.1–07.4),
 * visible on the board (FR-04.3) and on the account's 360 view (FR-03.3).
 *
 * Every feature has its own suite; this one exists to prove they join up.
 */

const run = Date.now().toString(36);

test('the golden flow: a lead is captured, qualified, converted, quoted and sent', async ({ page }) => {
  const token = (await apiLogin(DEMO.founder.email, 'Playwright golden flow')).accessToken;
  const me = await apiAs<{ user: { id: string; fullName: string } }>(token, 'GET', '/api/v1/me');
  const founderName = me.body.user.fullName;
  const company = `Golden Co ${run}`;

  // 1. Capture (FR-02.1) — the quick create sheet, duplicates checked as you type.
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/leads');
  await page.getByRole('button', { name: 'New lead' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'New lead' });
  await sheet.getByLabel('First name').fill('Golden');
  await sheet.getByLabel('Last name').fill(`Lead ${run}`);
  await sheet.getByLabel('Company').fill(company);
  await sheet.getByLabel('Email').fill(`golden.${run}@golden-${run}.test`);
  await sheet.getByRole('combobox', { name: 'Source', exact: true }).click();
  await page.getByRole('option').first().click();
  await sheet.getByRole('button', { name: 'Create lead' }).click();
  await expect(page).toHaveURL(/\/leads\/[0-9a-f-]{36}/);

  // 2. Qualify (FR-02.12) — BANT gates the Qualified status.
  const panel = page.getByRole('complementary', { name: 'Qualification' });
  for (const [label, value] of [
    ['Budget', 'INR 30L approved'],
    ['Authority', 'Managing director signs'],
    ['Need', 'Replace the spreadsheet'],
    ['Timeline', 'This quarter'],
  ] as const) {
    await panel.getByLabel(label).fill(value);
  }
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Qualification saved', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Change status: New' }).click();
  await page.getByRole('menuitem', { name: 'Contacted' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.getByRole('button', { name: 'Change status: Contacted' }).click();
  await page.getByRole('menuitem', { name: 'Qualified', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Change status: Qualified' })).toBeVisible();

  // 3. Convert (FR-02.13) — a deal needs an owner first.
  await page.getByRole('combobox', { name: 'Change owner' }).click();
  await page.getByRole('option', { name: founderName }).first().click();
  await expect(page.getByText(`Owner changed to ${founderName}`, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  await page.getByRole('dialog', { name: 'Convert lead' }).getByRole('button', { name: 'Convert lead' }).click();
  await expect(page.getByText('Lead converted — deal created', { exact: true })).toBeVisible();

  // The conversion created the account, contact and deal; find the deal it made.
  const deals = await apiAs<{ items: Array<{ id: string; name: string; accountId: string }> }>(
    token,
    'GET',
    '/api/v1/opportunities?limit=50&sort=-created_at',
  );
  const deal = deals.body.items.find((entry) => entry.name.includes(company) || entry.name.includes(`Lead ${run}`));
  expect(deal, 'the converted deal').toBeTruthy();

  // 4. Quote it (FR-07.1, FR-07.2) and send it (FR-07.4 — under the discount rule, so no approval).
  await page.goto(`/deals/${deal!.id}?tab=quotes`);
  await page.getByRole('button', { name: 'New quote' }).click();
  const quote = page.getByRole('dialog', { name: 'New quote' });
  await quote.getByLabel('Description').fill(`Implementation ${run}`);
  await quote.getByLabel('Qty').fill('1');
  await quote.getByLabel('Rate').fill('250000');
  await quote.getByRole('button', { name: 'Create draft' }).click();
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('QUO-');

  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Sent').first()).toBeVisible();

  // 5. It is on the board (FR-04.3) and on the account's 360 view (FR-03.3).
  await page.goto('/deals?view=board');
  await expect(page.getByRole('list', { name: 'Board' }).getByText(deal!.name).first()).toBeVisible();

  await page.goto(`/accounts/${deal!.accountId}?tab=deals`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(company);
  await expect(page.getByText(deal!.name).first()).toBeVisible();
});
