import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 3 — Leads, against the real API and the demo tenant.
 * FR-02.1 create/edit · FR-02.4 duplicates · FR-02.5 merge · FR-02.6 status ·
 * FR-02.7 owner · FR-02.11 views · FR-02.12 qualification · FR-02.13 convert ·
 * FR-02.14 bulk · NFR-06 accessibility.
 */

const run = Date.now().toString(36);
let founderToken = '';
let founderName = '';
let sourceId = '';

async function createLead(fields: Record<string, unknown>): Promise<string> {
  const created = await apiAs<{ leadId: string }>(founderToken, 'POST', '/api/v1/leads', {
    sourceId,
    businessLine: 'services',
    createAnyway: true,
    ...fields,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.leadId;
}

const grid = (page: Page) => page.getByRole('grid', { name: 'Leads' });

test.beforeAll(async () => {
  founderToken = (await apiLogin(DEMO.founder.email, 'Playwright leads setup')).accessToken;
  const sources = await apiAs<Array<{ id: string }>>(founderToken, 'GET', '/api/v1/admin/lead/sources');
  sourceId = sources.body[0]!.id;
  const me = await apiAs<{ user: { fullName: string } }>(founderToken, 'GET', '/api/v1/me');
  founderName = me.body.user.fullName;
});

test('FR-02.11: saved views are tabs, and view and filter live in the URL', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Leads' }).click();
  await expect(page).toHaveURL(/\/leads/);

  const tabs = page.getByRole('tablist', { name: 'Views' });
  for (const name of ['My Leads', 'Team Leads', 'Unassigned', 'SLA at risk']) {
    await expect(tabs.getByRole('tab', { name })).toBeVisible();
  }
  await tabs.getByRole('tab', { name: 'Unassigned' }).click();
  await expect(page).toHaveURL(/view=unassigned/);
  await expect(tabs.getByRole('tab', { name: 'Unassigned' })).toHaveAttribute('aria-selected', 'true');

  await page.goto('/leads?filter=status:eq:working');
  await expect(grid(page).getByText('Working', { exact: true }).first()).toBeVisible();
  await expect(grid(page).getByText('New', { exact: true })).toHaveCount(0);
});

test('FR-02.1 / 02.6 / 02.12 / 02.13: a lead goes from quick view to conversion', async ({ page }) => {
  const company = `Flow Co ${run}`;
  const id = await createLead({ firstName: 'Farah', lastName: `Flow ${run}`, company, emails: [`farah.${run}@flowco-${run}.test`] });

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/leads?filter=${encodeURIComponent(`company:like:${company}`)}`);
  // The name cell opens the quick view; the company cell is an inline editor.
  await grid(page).getByText(`Farah Flow ${run}`).click();
  const drawer = page.getByRole('dialog', { name: `Farah Flow ${run}` });
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`lead=${id}`));
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  await page.goto(`/leads/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Farah');

  // Inline edit, persisted.
  await page.getByRole('button', { name: `Company: ${company}`, exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Company' });
  await input.fill(`${company} Renamed`);
  await input.press('Enter');
  await expect(page.getByRole('button', { name: `Company: ${company} Renamed` })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: `Company: ${company} Renamed` })).toBeVisible();

  // Status: a legal move, then the BANT gate on Qualified.
  await page.getByRole('button', { name: 'Change status: New' }).click();
  await page.getByRole('menuitem', { name: 'Contacted' }).click();
  await expect(page.getByRole('button', { name: 'Change status: Contacted' })).toBeVisible();
  // The closing menu lingers for its animation; wait for it before opening the next.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.getByRole('button', { name: 'Change status: Contacted' }).click();
  // Exact: "Unqualified" also contains "Qualified".
  await expect(page.getByRole('menuitem', { name: 'Qualified', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  const panel = page.getByRole('complementary', { name: 'Qualification' });
  for (const [label, value] of [
    ['Budget', 'INR 20L approved'],
    ['Authority', 'CFO signs'],
    ['Need', 'Replace spreadsheet payroll'],
    ['Timeline', 'This quarter'],
  ] as const) {
    await panel.getByLabel(label).fill(value);
  }
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Qualification saved', { exact: true })).toBeVisible();
  await expect(panel.getByText('BANT complete')).toBeVisible();

  await page.getByRole('button', { name: 'Change status: Contacted' }).click();
  await page.getByRole('menuitem', { name: 'Qualified', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Change status: Qualified' })).toBeVisible();

  // FR-02.7: a deal needs an owner, and the server refuses to convert without one.
  await page.getByRole('combobox', { name: 'Change owner' }).click();
  await page.getByRole('option', { name: founderName }).first().click();
  await expect(page.getByText(`Owner changed to ${founderName}`, { exact: true })).toBeVisible();

  // Convert into a deal.
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Convert lead' });
  await dialog.getByRole('button', { name: 'Convert lead' }).click();
  await expect(page.getByText('Lead converted — deal created', { exact: true })).toBeVisible();
  await expect(page.getByText('Converted', { exact: true }).first()).toBeVisible();
});

test('FR-02.6: Unqualified asks for a reason before it is applied', async ({ page }) => {
  const id = await createLead({ firstName: 'Uma', lastName: `Unq ${run}`, company: `Unq Co ${run}`, emails: [`uma.${run}@unqco-${run}.test`] });
  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/leads/${id}`);
  await page.getByRole('button', { name: 'Change status: New' }).click();
  await page.getByRole('menuitem', { name: 'Unqualified' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark as Unqualified' });
  await expect(dialog.getByRole('button', { name: 'Update status' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Reason' }).click();
  await page.getByRole('option', { name: 'No budget' }).click();
  await dialog.getByRole('button', { name: 'Update status' }).click();
  await expect(page.getByRole('button', { name: 'Change status: Unqualified' })).toBeVisible();
});

test('FR-02.1 / FR-02.4: quick create warns about a duplicate while typing, then creates', async ({ page }) => {
  const email = `dev.${run}@dupeco-${run}.test`;
  await createLead({ firstName: 'Dev', lastName: `Dupe ${run}`, company: `Dupe Co ${run}`, emails: [email] });

  await uiLogin(page, DEMO.founder.email);
  await page.goto('/leads');
  await page.getByRole('button', { name: 'New lead' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'New lead' });

  await sheet.getByLabel('Email').fill(email);
  const warning = sheet.getByRole('status').filter({ hasText: 'Possible duplicates' });
  await expect(warning).toContainText(`Dev Dupe ${run}`);
  await expect(sheet.getByRole('button', { name: 'Create anyway' })).toBeVisible();

  await sheet.getByLabel('Email').fill(`fresh.${run}@freshco-${run}.test`);
  await sheet.getByLabel('Company').fill(`Fresh Co ${run}`);
  await sheet.getByRole('combobox', { name: 'Source', exact: true }).click();
  await page.getByRole('option').first().click();
  await sheet.getByRole('button', { name: 'Create lead' }).click();

  await expect(page).toHaveURL(/\/leads\/[0-9a-f-]{36}/);
  await expect(page.getByRole('button', { name: `Company: Fresh Co ${run}` })).toBeVisible();
});

test('FR-02.4 / FR-02.5: a duplicate on the record is merged field by field', async ({ page }) => {
  const email = `mona.${run}@mergeco-${run}.test`;
  const survivor = await createLead({ firstName: 'Mona', lastName: `Merge ${run}`, company: `Merge Co ${run}`, emails: [email] });
  const losing = await createLead({ firstName: 'Otto', lastName: `Merge ${run}`, company: `Merge Co ${run}`, emails: [email], website: `https://mergeco-${run}.test` });

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/leads/${survivor}`);
  await page.getByRole('listitem').filter({ hasText: `Otto Merge ${run}` }).getByRole('button', { name: 'Merge' }).click();

  const dialog = page.getByRole('dialog', { name: 'Merge leads' });
  await expect(dialog.getByRole('row', { name: /First name/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Merge into this lead' }).click();
  await expect(page.getByText('Leads merged', { exact: true })).toBeVisible();
  // The survivor had no website, so the other lead's value was kept by default.
  await expect(page.getByRole('button', { name: `Website: https://mergeco-${run}.test` })).toBeVisible();

  await page.goto(`/leads/${losing}`);
  await expect(page.getByText('That lead was merged into this one.')).toBeVisible();
});

test('FR-02.14: bulk tag reports progress and the result', async ({ page }) => {
  const company = `Bulk Co ${run}`;
  await createLead({ firstName: 'Bea', lastName: `Bulk ${run}`, company, emails: [`bea.${run}@bulkco-${run}.test`] });
  await createLead({ firstName: 'Bo', lastName: `Bulk ${run}`, company, emails: [`bo.${run}@bulkco-two-${run}.test`] });
  const tagName = `bulk-${run}`;
  expect((await apiAs(founderToken, 'POST', '/api/v1/leads/tags', { name: tagName })).status).toBe(201);

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/leads?filter=${encodeURIComponent(`company:like:${company}`)}`);
  await expect(grid(page).getByRole('checkbox', { name: 'Select row' })).toHaveCount(2);
  await grid(page).getByRole('checkbox', { name: 'Select all rows' }).click();

  const bar = page.getByLabel('Bulk actions');
  await expect(bar).toContainText('2 leads selected');
  await bar.getByRole('button', { name: 'Tag' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add tag' });
  await dialog.getByRole('combobox', { name: 'Tags' }).click();
  await page.getByRole('option', { name: tagName }).click();
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('2 leads updated', { exact: true })).toBeVisible({ timeout: 30_000 });
});

test('FR-02.11: a rep saves the current filter as their own view', async ({ page }) => {
  const name = `Working ${run}`;
  await uiLogin(page, DEMO.rep.email);
  await page.goto('/leads?filter=status:eq:working');
  await page.getByRole('button', { name: 'Save view' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save view' });
  await dialog.getByLabel('View name').fill(name);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(page.getByRole('tab', { name })).toBeVisible();

  const rep = await apiLogin(DEMO.rep.email, 'Playwright cleanup');
  expect((await apiAs(rep.accessToken, 'DELETE', `/api/v1/leads/views/working_${run}`)).status).toBe(204);
});

test('FR-02.7 / FR-01.4: a rep sees the owner as text and no field history', async ({ page }) => {
  const rep = await apiLogin(DEMO.rep.email, 'Playwright rep lookup');
  const mine = await apiAs<{ items: Array<{ id: string }> }>(rep.accessToken, 'GET', '/api/v1/leads?view=my_leads&limit=1');
  const id = mine.body.items[0]!.id;

  await uiLogin(page, DEMO.rep.email);
  await page.goto(`/leads/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Change owner' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByText('Field history is visible to managers and admins.')).toBeVisible();
});

test.describe('accessibility', () => {
  const scan = async (page: Page) => {
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  test('NFR-06: the leads list and a lead record meet WCAG AA in light and dark', async ({ page }) => {
    const id = await createLead({ firstName: 'Axe', lastName: `Check ${run}`, company: `Axe Co ${run}`, emails: [`axe.${run}@axeco-${run}.test`] });
    await uiLogin(page, DEMO.founder.email);
    // A filter every lead meets: the founder's own My Leads view may be empty.
    await page.goto('/leads?filter=score:gte:0');
    await expect(grid(page).getByRole('row').nth(2)).toBeVisible();
    await scan(page);
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await scan(page);

    await page.goto(`/leads/${id}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Axe');
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await scan(page);
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await scan(page);
  });
});
