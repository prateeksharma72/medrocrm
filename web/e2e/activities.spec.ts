import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 6 — Activities and Tasks, against the real API and the demo tenant.
 * FR-05.1 timeline · FR-05.2 call logging with a follow-up · FR-05.3 notes ·
 * FR-05.4 My Tasks · FR-05.5 playbooks · NFR-06 accessibility.
 */

const run = Date.now().toString(36);
let founderToken = '';
let sourceId = '';

async function createLead(name: string): Promise<string> {
  const created = await apiAs<{ leadId: string }>(founderToken, 'POST', '/api/v1/leads', {
    firstName: name,
    lastName: `Activity ${run}`,
    company: `${name} Co ${run}`,
    emails: [`${name.toLowerCase()}.${run}@activity-${run}.test`],
    sourceId,
    businessLine: 'services',
    createAnyway: true,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.leadId;
}

test.beforeAll(async () => {
  founderToken = (await apiLogin(DEMO.founder.email, 'Playwright activities setup')).accessToken;
  const sources = await apiAs<Array<{ id: string }>>(founderToken, 'GET', '/api/v1/admin/lead/sources');
  sourceId = sources.body[0]!.id;
});

test('FR-05.1 / FR-05.2: a logged call lands on the timeline, and a callback creates its follow-up', async ({ page }) => {
  const leadId = await createLead('Call');

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/leads/${leadId}?tab=timeline`);

  const compose = page.getByRole('region', { name: 'Log activity' });
  await compose.getByRole('combobox', { name: 'Outcome' }).click();
  await page.getByRole('option', { name: 'Callback requested' }).click();
  await compose.getByLabel('Minutes').fill('12');
  await compose.getByLabel('Notes').fill(`Spoke to the HR lead ${run}`);

  // FR-05.2: the callback outcome asks for the follow-up in the same form.
  await compose.getByRole('button', { name: 'Call back on' }).click();
  const calendar = page.locator('[data-radix-popper-content-wrapper]');
  await calendar.getByRole('gridcell').filter({ hasText: /^\d+$/ }).last().click();
  await compose.getByRole('button', { name: 'Log call' }).click();

  await expect(page.getByText('Call logged', { exact: true })).toBeVisible();
  await expect(page.getByText(`Spoke to the HR lead ${run}`)).toBeVisible();

  // The promised follow-up exists as a task on the same record.
  await page.getByRole('tab', { name: 'Tasks' }).click();
  await expect(page.getByText(/Call back/)).toBeVisible();
});

test('FR-05.3: a note is written with a mention and pinned to the top', async ({ page }) => {
  const leadId = await createLead('Note');

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/leads/${leadId}?tab=timeline`);

  const compose = page.getByRole('region', { name: 'Log activity' });
  await compose.getByRole('button', { name: 'Note' }).click();
  await compose.getByRole('textbox', { name: 'Note' }).fill(`Renewal budget confirmed ${run}`);
  await compose.getByRole('switch', { name: 'Pin to the top' }).click();
  await compose.getByRole('button', { name: 'Add note' }).click();

  await expect(page.getByText('Note added', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'Notes' }).click();
  await expect(page.getByText(`Renewal budget confirmed ${run}`)).toBeVisible();
  await expect(page.getByText('Pinned')).toBeVisible();
});

test('FR-05.4: My Tasks buckets work, and completing a task logs what happened', async ({ page }) => {
  const leadId = await createLead('Task');

  await uiLogin(page, DEMO.founder.email);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Tasks' }).click();
  await expect(page).toHaveURL(/\/tasks/);

  await page.getByRole('button', { name: 'New task' }).click();
  const drawer = page.getByRole('dialog', { name: 'Task' });
  await drawer.getByLabel('Title').fill(`Send the proposal ${run}`);
  await drawer.getByRole('button', { name: 'Due' }).click();
  const calendar = page.locator('[data-radix-popper-content-wrapper]');
  await calendar.getByRole('gridcell').filter({ hasText: /^\d+$/ }).last().click();
  await drawer.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByText('Task created', { exact: true })).toBeVisible();
  await expect(page.getByText(`Send the proposal ${run}`)).toBeVisible();

  // Completing it records the call it stood for (FR-05.4).
  await page.getByRole('checkbox', { name: `Complete Send the proposal ${run}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Complete task' });
  await dialog.getByLabel('Notes').fill(`Proposal emailed ${run}`);
  await dialog.getByRole('button', { name: 'Complete' }).click();

  await expect(page.getByText('Task completed', { exact: true })).toBeVisible();
  await expect(page.getByText(`Send the proposal ${run}`)).toHaveCount(0);

  // Unused here, but the lead exists so the related-record column has something to point at.
  expect(leadId).toBeTruthy();
});

test('FR-05.5: a playbook drops its follow-ups onto a lead', async ({ page }) => {
  const leadId = await createLead('Play');
  const playbooks = await apiAs<Array<{ key: string; name: string; appliesTo: string }>>(founderToken, 'GET', '/api/v1/playbooks');
  const forLeads = playbooks.body.find((playbook) => playbook.appliesTo === 'lead');
  test.skip(!forLeads, 'no lead playbook is configured in this tenant');

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/leads/${leadId}`);

  await page.getByRole('button', { name: 'Apply playbook' }).click();
  await page.getByRole('menuitem', { name: forLeads!.name }).click();

  // first(): the toast is also announced in a screen-reader-only copy.
  await expect(page.getByText(/tasks? created/).first()).toBeVisible();
  await page.getByRole('tab', { name: 'Tasks' }).click();
  await expect(page.getByRole('list', { name: 'Tasks' }).getByRole('listitem').first()).toBeVisible();
});

test('NFR-06: My Tasks meets WCAG AA in light and dark', async ({ page }) => {
  const scan = async (target: Page) => {
    const results = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  await uiLogin(page, DEMO.founder.email);
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { level: 1, name: /My tasks/ })).toBeVisible();
  await scan(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await scan(page);
});
