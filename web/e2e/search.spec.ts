import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 10 — Search, against the real API and the demo tenant.
 * FR-12.1 grouped global search with typeahead · NFR-06 accessibility.
 */

const run = Date.now().toString(36);
const word = `Zephyr${run}`;
let founderToken = '';
let leadId = '';

test.beforeAll(async () => {
  founderToken = (await apiLogin(DEMO.founder.email, 'Playwright search setup')).accessToken;
  const sources = await apiAs<Array<{ id: string }>>(founderToken, 'GET', '/api/v1/admin/lead/sources');
  const created = await apiAs<{ leadId: string }>(founderToken, 'POST', '/api/v1/leads', {
    firstName: 'Searchable',
    lastName: word,
    company: `${word} Labs`,
    emails: [`searchable.${run}@search-${run}.test`],
    sourceId: sources.body[0]!.id,
    businessLine: 'services',
    createAnyway: true,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  leadId = created.body.leadId;

  // The search vector is written with the row, but wait rather than assume it.
  await expect
    .poll(async () => {
      const found = await apiAs<{ lead?: Array<{ id: string }> }>(founderToken, 'GET', `/api/v1/search?q=${word}&types=lead`);
      return (found.body.lead ?? []).some((hit) => hit.id === leadId);
    }, { timeout: 15_000 })
    .toBe(true);
});

async function openPalette(page: Page, text: string) {
  // The shell owns the shortcut, and pages load with their route: wait for the
  // topbar before pressing, or the key lands while the route is still resolving.
  await expect(page.getByRole('button', { name: 'Search and commands' })).toBeVisible();
  await page.keyboard.press('Control+K');
  const input = page.getByPlaceholder('Search records or type a command…');
  await expect(input).toBeVisible();
  await input.fill(text);
}

test('FR-12.1: typing in the command palette finds a record and opens it', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await openPalette(page, word);

  const hit = page.getByRole('option', { name: new RegExp(`Searchable ${word}`) });
  await expect(hit).toBeVisible({ timeout: 10_000 });
  await hit.click();
  await expect(page).toHaveURL(new RegExp(`/leads/${leadId}`));
});

test('FR-12.1: the results page groups matches, filters by type and keeps both in the URL', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await openPalette(page, word);
  await page.getByRole('option', { name: `See all results for “${word}”` }).click();

  await expect(page).toHaveURL(new RegExp(`/search\\?q=${word}`));
  await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();
  const leads = page.getByRole('list', { name: 'Leads' });
  await expect(leads.getByRole('link', { name: new RegExp(`Searchable ${word}`) })).toBeVisible();

  const filter = page.getByRole('group', { name: 'Record type' });
  await filter.getByRole('button', { name: 'Accounts' }).click();
  await expect(page).toHaveURL(/type=account/);
  await expect(page.getByText('No matches', { exact: true })).toBeVisible();

  await filter.getByRole('button', { name: 'Leads' }).click();
  await expect(page).toHaveURL(/type=lead/);
  await leads.getByRole('link', { name: new RegExp(`Searchable ${word}`) }).click();
  await expect(page).toHaveURL(new RegExp(`/leads/${leadId}`));

  await page.goto('/search');
  await page.getByLabel('Search records').fill('z');
  await expect(page.getByText('Type at least two characters.')).toBeVisible();
});

test('NFR-06: the search page meets WCAG AA in light and dark', async ({ page }) => {
  const scan = async (target: Page) => {
    const results = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  await uiLogin(page, DEMO.founder.email);
  await page.goto(`/search?q=${word}`);
  await expect(page.getByRole('list', { name: 'Leads' })).toBeVisible();
  await scan(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await scan(page);
});
