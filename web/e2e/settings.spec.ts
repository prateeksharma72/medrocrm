import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 11 — Settings (admin console), against the real API and the demo tenant.
 * FR-01.4 capability-gated sections · FR-01.6 invite and deactivate · FR-04.1
 * stage configuration · FR-12.2 import · FR-12.4 custom fields · FR-16.1
 * picklists · FR-14.1 audit log · NFR-06 accessibility.
 */

const run = Date.now().toString(36);

async function pick(page: Page, combobox: ReturnType<Page['getByRole']>, option: string | RegExp) {
  await combobox.click();
  await page.getByRole('option', { name: option }).first().click();
}

test('FR-01.6: a Super Admin invites a user, gets the link, and deactivates them with a transfer', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/settings/users');
  await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();

  await page.getByRole('button', { name: 'Invite user' }).click();
  const invite = page.getByRole('dialog', { name: 'Invite a user' });
  await invite.getByLabel('Full name').fill(`Invitee ${run}`);
  await invite.getByLabel('Work email').fill(`invitee.${run}@demo.medro.local`);
  await pick(page, invite.getByRole('combobox', { name: 'Role' }), 'Sales Rep');
  await invite.getByRole('button', { name: 'Create invitation' }).click();

  // No mail adapter sends it, so the link is shown once, to be passed on.
  await expect(invite.getByLabel('Invitation link')).toHaveValue(/\/accept-invite\?token=/);
  await invite.getByRole('button', { name: 'Done' }).click();

  const row = page.getByRole('grid', { name: 'Users' }).getByRole('row').filter({ hasText: `invitee.${run}@demo.medro.local` });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Deactivate' }).click();

  const deactivate = page.getByRole('dialog', { name: `Deactivate Invitee ${run}` });
  await expect(deactivate.getByRole('button', { name: 'Deactivate' })).toBeDisabled();
  await pick(page, deactivate.getByRole('combobox', { name: 'Transfer records to' }), 'Priya Nair');
  await deactivate.getByRole('button', { name: 'Deactivate' }).click();

  await expect(page.getByText(`Invitee ${run} is deactivated`, { exact: true }).first()).toBeVisible();
  await expect(row).toContainText(/deactivated/i);
});

test('FR-04.1: a stage’s probability and exit checklist are edited from Settings > Pipelines', async ({ page }) => {
  const token = (await apiLogin(DEMO.founder.email, 'Playwright settings pipelines')).accessToken;
  const pipelines = await apiAs<Array<{ key: string; businessLine: string; stages: Array<{ id: string; name: string; kind: string; probability: number; checklist: string[] }> }>>(
    token,
    'GET',
    '/api/v1/pipelines',
  );
  const pipeline = pipelines.body.find((entry) => entry.businessLine === 'services') ?? pipelines.body[0]!;
  const stage = pipeline.stages.find((entry) => entry.kind === 'open')!;
  const nextProbability = stage.probability === 42 ? 43 : 42;
  const item = `Playwright check ${run}`;

  try {
    await uiLogin(page, DEMO.founder.email);
    await page.goto(`/settings/pipelines?pipeline=${pipeline.key}`);

    const listed = page.getByRole('list', { name: 'Stages' }).getByRole('listitem').filter({ hasText: stage.name }).first();
    await listed.getByRole('button', { name: 'Edit' }).click();

    const dialog = page.getByRole('dialog', { name: `Edit ${stage.name}` });
    await dialog.getByLabel('Win probability (%)').fill(String(nextProbability));
    await dialog.getByLabel('Exit checklist').fill([...stage.checklist, item].join('\n'));
    await dialog.getByRole('button', { name: 'Save' }).click();

    await expect(listed).toContainText(`${nextProbability}% probability`);
    await expect
      .poll(async () => {
        const fresh = await apiAs<Array<{ stages: Array<{ id: string; probability: number; checklist: string[] }> }>>(token, 'GET', '/api/v1/pipelines');
        const saved = fresh.body.flatMap((entry) => entry.stages).find((entry) => entry.id === stage.id);
        return saved ? saved.probability === nextProbability && saved.checklist.includes(item) : false;
      })
      .toBe(true);
  } finally {
    await apiAs(token, 'PATCH', `/api/v1/pipelines/stages/${stage.id}`, { probability: stage.probability, checklist: stage.checklist });
  }
});

test('FR-12.4 / FR-16.1: a custom field and a picklist value are added and retired', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/settings/fields?object=lead&picklist=loss_reason');

  await page.getByRole('button', { name: 'New field' }).click();
  const dialog = page.getByRole('dialog', { name: 'New custom field' });
  await dialog.getByLabel('Label').fill(`PW Field ${run}`);
  await pick(page, dialog.getByRole('combobox', { name: 'Type' }), 'Number');
  await dialog.getByRole('button', { name: 'Create field' }).click();

  const fields = page.getByRole('list', { name: 'Custom fields' });
  await expect(fields.getByText(`PW Field ${run}`, { exact: true })).toBeVisible();
  await fields.getByRole('button', { name: `Retire PW Field ${run}` }).click();
  await page.getByRole('dialog', { name: `Retire PW Field ${run}?` }).getByRole('button', { name: 'Retire' }).click();
  await expect(fields.getByText(`PW Field ${run}`, { exact: true })).toHaveCount(0);

  const values = page.getByRole('list', { name: 'Values' });
  await page.getByLabel('New value').fill(`PW reason ${run}`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(values.getByText(`PW reason ${run}`, { exact: true })).toBeVisible();
  await values.getByRole('button', { name: `Retire PW reason ${run}` }).click();
  await expect(values.getByText(`PW reason ${run}`, { exact: true })).toHaveCount(0);
});

test('FR-12.2: a CSV is uploaded, mapped, previewed, imported and rolled back', async ({ page }) => {
  const csv = [
    'First Name,Last Name,Company,Email',
    `Imported,One ${run},Import Co ${run},import.one.${run}@import-${run}.test`,
    `Imported,Two ${run},Import Co ${run},import.two.${run}@import-${run}.test`,
  ].join('\n');

  await uiLogin(page, DEMO.founder.email);
  await page.goto('/settings/import');
  await page.getByLabel('File').setInputFiles({ name: `leads-${run}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('button', { name: 'Upload file' }).click();

  await expect(page.getByText(`Map the columns of leads-${run}.csv`)).toBeVisible();
  await pick(page, page.getByRole('combobox', { name: 'Source', exact: true }), /.+/);
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('region', { name: 'Valid rows' })).toContainText('2');

  await page.getByRole('button', { name: 'Import 2 rows' }).click();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('2 of 2 rows processed')).toBeVisible();

  await page.getByRole('button', { name: 'Roll back' }).click();
  await expect(page.getByText('Rolled back', { exact: true })).toBeVisible({ timeout: 15_000 });
});

test('FR-14.1: the audit log filters by action and opens an entry’s before and after', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/settings/audit');

  const grid = page.getByRole('grid', { name: 'Audit log' });
  await expect(grid.getByRole('row').nth(1)).toBeVisible();

  await pick(page, page.getByRole('combobox', { name: 'Action' }), 'update');
  await expect(page).toHaveURL(/action=update/);
  await grid.getByRole('row').nth(1).dblclick();
  await expect(page.getByRole('region', { name: 'After' })).toBeVisible();
});

test('FR-01.4: a rep sees only their own settings sections and is told when a page is not theirs', async ({ page }) => {
  await uiLogin(page, DEMO.rep.email);
  await page.goto('/settings/users');

  const sections = page.getByRole('navigation', { name: 'Settings sections' });
  await expect(sections.getByRole('link', { name: 'Sessions & devices' })).toBeVisible();
  await expect(sections.getByRole('link', { name: 'Users & teams' })).toHaveCount(0);
  await expect(sections.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
  await expect(page.getByText('You don’t have access to this page')).toBeVisible();
});

test('NFR-06: the settings console meets WCAG AA in light and dark', async ({ page }) => {
  const scan = async (target: Page) => {
    const results = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  await uiLogin(page, DEMO.founder.email);
  for (const [path, heading] of [
    ['/settings/users', 'Users'],
    ['/settings/pipelines', 'Pipelines'],
    ['/settings/fields', 'Fields & picklists'],
    ['/settings/import', 'Import leads'],
    ['/settings/audit', 'Audit log'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await scan(page);
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await scan(page);
});
