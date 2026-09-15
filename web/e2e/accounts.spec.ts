import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 5 — Accounts and Contacts, against the real API and the demo tenant.
 * FR-03.1 accounts · FR-03.2 contacts · FR-03.3 the 360 view · FR-03.5 the
 * MedroWorks subscription · FR-03.7 consent · NFR-06 accessibility.
 */

const run = Date.now().toString(36);
let founderToken = '';

async function createAccount(name: string, fields: Record<string, unknown> = {}): Promise<string> {
  const created = await apiAs<{ accountId?: string; id?: string }>(founderToken, 'POST', '/api/v1/accounts', {
    name,
    type: 'customer',
    industry: 'Software',
    employeeCount: 120,
    hqCountry: 'IN',
    ...fields,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return (created.body.accountId ?? created.body.id)!;
}

async function createContact(accountId: string, firstName: string, fields: Record<string, unknown> = {}): Promise<string> {
  const created = await apiAs<{ contactId?: string; id?: string }>(founderToken, 'POST', '/api/v1/contacts', {
    accountId,
    firstName,
    lastName: `Contact ${run}`,
    title: 'Head of People',
    emails: [`${firstName.toLowerCase()}.${run}@acme-${run}.test`],
    ...fields,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return (created.body.contactId ?? created.body.id)!;
}

test.beforeAll(async () => {
  founderToken = (await apiLogin(DEMO.founder.email, 'Playwright accounts setup')).accessToken;
});

test('FR-03.1: the account list filters and opens a record', async ({ page }) => {
  const name = `Filter Co ${run}`;
  await createAccount(name);

  await uiLogin(page, DEMO.founder.email);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Accounts' }).click();
  await expect(page).toHaveURL(/\/accounts/);

  await page.goto(`/accounts?filter=${encodeURIComponent(`name:like:${name}`)}`);
  const grid = page.getByRole('grid', { name: 'Accounts' });
  await grid.getByText(name).click();

  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
  await expect(page).toHaveURL(/\/accounts\/[0-9a-f-]{36}/);
});

test('FR-03.3 / FR-03.1: the 360 view shows contacts, deals and the child roll-up', async ({ page }) => {
  const parent = await createAccount(`Parent Co ${run}`);
  const child = await createAccount(`Child Co ${run}`, { parentAccountId: parent });
  await createContact(parent, 'Asha');

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/accounts/${parent}`);

  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Parent Co ${run}`);
  await expect(page.getByText('Child accounts')).toBeVisible();
  await expect(page.getByRole('link', { name: `Child Co ${run}` })).toBeVisible();

  await page.getByRole('tab', { name: 'Contacts' }).click();
  await expect(page.getByRole('link', { name: `Asha Contact ${run}` })).toBeVisible();

  await page.getByRole('tab', { name: 'Deals' }).click();
  await expect(page.getByRole('tabpanel')).toBeVisible();

  // The child's own record links back through the same hierarchy.
  await page.goto(`/accounts/${child}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Child Co ${run}`);
});

test('FR-03.5: a subscription prices itself from the headcount and shows the renewal countdown', async ({ page }) => {
  const accountId = await createAccount(`Subs Co ${run}`);

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/accounts/${accountId}?tab=subscription`);

  const panel = page.getByRole('tabpanel');
  await panel.getByRole('button', { name: 'Start a subscription' }).click();

  await panel.getByLabel('Employees').fill('250');
  // The price comes from the price book as the number is typed — no saving required.
  await expect(panel.getByText(/per employee/)).toBeVisible();

  // Left empty, the renewal takes the server's one-year default — which is what
  // the countdown below reads. Picking a date is the calendar's own job.
  await panel.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('Subscription created', { exact: true })).toBeVisible();
  await expect(panel.getByText('MRR')).toBeVisible();
  await expect(panel.getByText(/in \d+ days/)).toBeVisible();
});

test('FR-03.7: consent is recorded with a lawful basis and kept as history', async ({ page }) => {
  const accountId = await createAccount(`Consent Co ${run}`);
  const contactId = await createContact(accountId, 'Ravi');

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/contacts/${contactId}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Ravi');

  const consent = page.getByRole('complementary', { name: 'Consent' });
  await consent.getByRole('switch', { name: 'Consent for Email' }).click();

  const dialog = page.getByRole('dialog', { name: 'Record consent' });
  await dialog.getByRole('combobox', { name: 'Lawful basis' }).click();
  await page.getByRole('option', { name: 'Consent', exact: true }).click();
  await dialog.getByLabel('Source').fill('webinar-signup');
  await dialog.getByRole('button', { name: 'Record' }).click();

  await expect(page.getByText('Consent recorded', { exact: true })).toBeVisible();
  await expect(consent.getByText('History')).toBeVisible();
  await expect(consent.getByText(/Email allowed/)).toBeVisible();
  await expect(consent.getByText('webinar-signup')).toBeVisible();
});

test('FR-03.2: the contact list shows which channels each contact allows', async ({ page }) => {
  const accountId = await createAccount(`List Co ${run}`);
  await createContact(accountId, 'Neha');

  await uiLogin(page, DEMO.founder.email);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Contacts' }).click();
  await page.goto(`/contacts?filter=${encodeURIComponent(`first_name:like:Neha`)}`);

  const grid = page.getByRole('grid', { name: 'Contacts' });
  await expect(grid.getByText(`Neha Contact ${run}`)).toBeVisible();
  await expect(grid.getByRole('columnheader', { name: 'Reachable by' })).toBeVisible();
});

test('NFR-06: accounts, the 360 view and a contact record meet WCAG AA in light and dark', async ({ page }) => {
  const accountId = await createAccount(`Axe Co ${run}`);
  const contactId = await createContact(accountId, 'Axe');
  const scan = async (target: Page) => {
    const results = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  await uiLogin(page, DEMO.founder.email);
  await page.goto('/accounts');
  await expect(page.getByRole('grid', { name: 'Accounts' })).toBeVisible();
  await scan(page);

  await page.goto(`/accounts/${accountId}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Axe Co ${run}`);
  await scan(page);

  await page.goto(`/contacts/${contactId}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Axe');
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await scan(page);
});
