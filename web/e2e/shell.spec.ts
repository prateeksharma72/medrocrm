import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, storedTokens, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 2 — app shell, authentication and plumbing, against the real API.
 * FR-01.5 sessions · FR-01.6 invitations · FR-13.1 in-app notifications ·
 * FR-15.3 externalised strings · NFR-06 accessibility.
 */

const greeting = /Good (morning|afternoon|evening), Shami/;

test.describe('authentication', () => {
  test('FR-01.5: a user signs in and lands in the shell with their name', async ({ page }) => {
    await uiLogin(page, DEMO.founder.email);
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
  });

  test('FR-01.5: a wrong password is refused with a message that does not say which half was wrong', async ({ page }) => {
    // An account that does not exist, so the demo users are never locked out by the suite.
    await uiLogin(page, 'nobody@demo.medro.local', 'definitely-not-it-1');
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');
    await expect(page).toHaveURL(/\/login/);
  });

  test('FR-01.5: a deep link while signed out returns to that page after signing in', async ({ page }) => {
    await page.goto('/settings/sessions');
    await expect(page).toHaveURL(/\/login\?next=%2Fsettings%2Fsessions/);
    await page.getByLabel('Work email').fill(DEMO.founder.email);
    await page.getByLabel('Password').fill('Medro-Demo-2026!');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sessions & devices' })).toBeVisible();
  });

  test('FR-01.5: an expired access token is refreshed transparently and the refresh token rotates', async ({ page }) => {
    await uiLogin(page, DEMO.founder.email);
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();
    const before = await storedTokens(page);
    expect(before).not.toBeNull();

    // Age the access token locally; the next request must rotate rather than fail.
    await page.evaluate(() => {
      const stored = JSON.parse(window.localStorage.getItem('medro.auth')!) as { expiresAt: number };
      window.localStorage.setItem('medro.auth', JSON.stringify({ ...stored, expiresAt: Date.now() - 60_000 }));
    });
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();

    const after = await storedTokens(page);
    expect(after?.refreshToken).toBeTruthy();
    expect(after?.refreshToken).not.toBe(before?.refreshToken);
    expect(after?.expiresAt).toBeGreaterThan(Date.now());
  });

  test('FR-01.5: a session that is no longer valid sends the user to sign in', async ({ page }) => {
    await uiLogin(page, DEMO.founder.email);
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();
    await page.evaluate(() => {
      window.localStorage.setItem('medro.auth', JSON.stringify({ accessToken: 'garbage', refreshToken: 'also-garbage', expiresAt: Date.now() - 1 }));
    });
    await page.reload();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('alert')).toHaveText('Your session ended. Sign in again to continue.');
  });

  test('FR-01.5: signing out ends the server session and the app is no longer reachable', async ({ page }) => {
    await uiLogin(page, DEMO.founder.email);
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();
    const tokens = await storedTokens(page);

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);

    const refreshed = await apiAs('none', 'POST', '/api/v1/auth/refresh', { refreshToken: tokens!.refreshToken });
    expect(refreshed.status).toBe(401);
    await page.goto('/');
    await expect(page).toHaveURL(/\/login/);
  });

  test('FR-01.6: an invitation link without a token explains itself and cannot be submitted', async ({ page }) => {
    await page.goto('/accept-invite');
    await expect(page.getByRole('alert')).toContainText('invitation link is incomplete');
    await expect(page.getByRole('button', { name: 'Activate account' })).toBeDisabled();
  });

  test('FR-01.6: the password policy is checked before the request is sent', async ({ page }) => {
    await page.goto('/accept-invite?token=not-a-real-token');
    await page.getByLabel('New password').fill('short');
    await page.getByLabel('Confirm password').fill('different');
    await page.getByRole('button', { name: 'Activate account' }).click();
    await expect(page.getByText(/at least 12/i).first()).toBeVisible();
  });
});

test.describe('sessions', () => {
  test('FR-01.5: the device list shows this device and signs out another one remotely', async ({ page }) => {
    const other = await apiLogin(DEMO.founder.email, 'Playwright remote device');
    await uiLogin(page, DEMO.founder.email);
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sessions & devices' }).click();
    const list = page.getByRole('list', { name: 'Sessions & devices' });
    await expect(list.getByText('This device')).toBeVisible();

    const remote = list.getByRole('listitem').filter({ hasText: 'Playwright remote device' }).first();
    await remote.getByRole('button', { name: 'Sign out' }).click();
    // Exact: the toast is also announced in a screen-reader-only copy.
    await expect(page.getByText('Signed out of Playwright remote device.', { exact: true })).toBeVisible();

    // The remote device's tokens are dead server-side, not just hidden.
    await expect.poll(async () => (await apiAs(other.accessToken, 'GET', '/api/v1/me')).status).toBe(401);
  });
});

test.describe('shell', () => {
  test.beforeEach(async ({ page }) => {
    await uiLogin(page, DEMO.founder.email);
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();
  });

  test('FR-15.3: theme and density switch from the user menu and persist across reloads', async ({ page }) => {
    const html = page.locator('html');
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Theme: Dark' }).or(page.getByRole('menuitem', { name: 'Theme: Dark' })).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Density: Compact' }).or(page.getByRole('menuitem', { name: 'Density: Compact' })).click();
    await expect(html).toHaveAttribute('data-density', 'compact');

    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await expect(html).toHaveAttribute('data-density', 'compact');

    await page.evaluate(() => window.localStorage.removeItem('medro.ui'));
  });

  test('Ctrl+K opens the command palette and navigates; "/" opens it too; Esc closes', async ({ page }) => {
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog');
    await expect(palette).toBeVisible();
    await page.keyboard.type('Sessions');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Sessions & devices' })).toBeVisible();

    await page.locator('main').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('/');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('the rail expands and collapses, and the choice is remembered', async ({ page }) => {
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    const toggle = nav.getByRole('button', { name: /(Expand|Collapse) navigation/ });
    const startLabel = await toggle.getAttribute('aria-label');
    await toggle.click();
    await expect(nav.getByRole('button', { name: /(Expand|Collapse) navigation/ })).not.toHaveAttribute('aria-label', startLabel!);
    await page.reload();
    await expect(nav.getByRole('button', { name: /(Expand|Collapse) navigation/ })).not.toHaveAttribute('aria-label', startLabel!);
    await nav.getByRole('button', { name: /(Expand|Collapse) navigation/ }).click();
  });

  test('an unknown route shows not-found inside the shell with a way home', async ({ page }) => {
    await page.goto('/definitely/not/a/page');
    await expect(page.getByText('Page not found')).toBeVisible();
    await page.getByRole('link', { name: 'Go home' }).click();
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();
  });
});

test.describe('notifications', () => {
  test('FR-13.1: an assignment made elsewhere reaches the bell live over SSE and can be marked read', async ({ page }) => {
    const founder = await apiLogin(DEMO.founder.email);
    const rep = await apiLogin(DEMO.rep.email);
    const repMe = await apiAs<{ user: { id: string } }>(rep.accessToken, 'GET', '/api/v1/me');

    await uiLogin(page, DEMO.rep.email);
    await expect(page.getByRole('heading', { level: 1, name: /Priya/ })).toBeVisible();
    const bell = page.getByRole('button', { name: /notification/i }).first();
    await expect(bell).toBeVisible();
    // Let the stream connect before the event is produced; the stream has no replay.
    await page.waitForTimeout(1500);
    const before = Number((await bell.getAttribute('aria-label'))?.match(/\d+/)?.[0] ?? 0);

    const leads = await apiAs<{ items: Array<{ id: string; ownerId: string | null }> }>(founder.accessToken, 'GET', '/api/v1/leads?limit=50');
    const lead = leads.body.items.find((item) => item.ownerId !== repMe.body.user.id);
    expect(lead, 'a lead owned by someone else').toBeTruthy();
    const assigned = await apiAs(founder.accessToken, 'POST', `/api/v1/leads/${lead!.id}/reassign`, { ownerId: repMe.body.user.id });
    expect(assigned.status).toBeLessThan(300);

    await expect.poll(async () => Number((await bell.getAttribute('aria-label'))?.match(/\d+/)?.[0] ?? 0), { timeout: 20_000 }).toBeGreaterThan(before);

    await bell.click();
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    await expect(page.getByText(/New lead assigned/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Mark all read' }).click();
    await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  });
});

test.describe('accessibility', () => {
  const scan = async (page: Page) => {
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  test('NFR-06: login meets WCAG AA in light and dark', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in to Medro CRM' })).toBeVisible();
    await scan(page);
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await scan(page);
  });

  test('NFR-06: the shell and sessions page meet WCAG AA in light and dark', async ({ page }) => {
    await uiLogin(page, DEMO.founder.email);
    await expect(page.getByRole('heading', { level: 1, name: greeting })).toBeVisible();
    await scan(page);
    await page.goto('/settings/sessions');
    await expect(page.getByRole('heading', { level: 1, name: 'Sessions & devices' })).toBeVisible();
    await scan(page);
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await scan(page);
  });
});
