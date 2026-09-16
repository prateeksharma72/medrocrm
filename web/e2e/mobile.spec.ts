import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 12 — the mobile pass, at phone width against the real stack.
 * FR-15.1 usable on a phone · NFR-06 accessibility.
 */

test.use({ viewport: { width: 390, height: 844 } });

/** Nothing may scroll sideways: a horizontal scrollbar on a phone is a broken layout. */
async function expectNoSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('FR-15.1: the rail is replaced by bottom tabs that navigate', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);

  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeHidden();
  const tabs = page.getByRole('navigation', { name: 'Sections' });
  await expect(tabs).toBeVisible();

  await tabs.getByRole('link', { name: 'Leads' }).click();
  await expect(page).toHaveURL(/\/leads/);
  await expect(tabs.getByRole('link', { name: 'Leads' })).toHaveAttribute('aria-current', 'page');

  await tabs.getByRole('link', { name: 'Deals' }).click();
  await expect(page).toHaveURL(/\/deals/);

  // Everything that does not fit in four tabs is behind More, which is the palette.
  await tabs.getByRole('button', { name: 'More' }).click();
  await expect(page.getByPlaceholder('Search records or type a command…')).toBeVisible();
  await page.keyboard.press('Escape');
  await expectNoSideScroll(page);
});

test('FR-15.1: leads are cards on a phone, and one opens its record', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/leads');

  // The eight-column grid is not rendered at this width.
  await expect(page.getByRole('grid', { name: 'Leads' })).toHaveCount(0);
  const cards = page.getByRole('list', { name: 'Leads' });
  await expect(cards.getByRole('listitem').first()).toBeVisible();
  await expectNoSideScroll(page);

  await cards.getByRole('button').first().click();
  await expect(page).toHaveURL(/lead=[0-9a-f-]{36}/);
});

test('FR-15.1: a record, the board and the dashboard fit the screen', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);

  for (const path of ['/', '/deals', '/tasks', '/quotes']) {
    await page.goto(path);
    await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
    await expectNoSideScroll(page);
  }
});

test('NFR-06: the phone layout meets WCAG AA', async ({ page }) => {
  await uiLogin(page, DEMO.founder.email);
  await page.goto('/leads');
  await expect(page.getByRole('list', { name: 'Leads' }).getByRole('listitem').first()).toBeVisible();

  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
});
