import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiLogin, uiLogin } from './support/auth';
import { DEMO } from './support/env';

/**
 * Feature 9 — Notifications, against the real API and the demo tenant.
 * FR-13.1 the notification centre and per-channel preferences · NFR-06.
 */

interface Listed {
  items: Array<{ id: string; relatedId: string | null; readAt: string | null; title: string }>;
}

test('FR-13.1: the notification centre lists an assignment, filters unread and opens the record', async ({ page }) => {
  const founder = await apiLogin(DEMO.founder.email, 'Playwright notifications founder');
  const rep = await apiLogin(DEMO.rep.email, 'Playwright notifications rep');
  const repId = (await apiAs<{ user: { id: string } }>(rep.accessToken, 'GET', '/api/v1/me')).body.user.id;

  const leads = await apiAs<{ items: Array<{ id: string; ownerId: string | null }> }>(founder.accessToken, 'GET', '/api/v1/leads?limit=50');
  const lead = leads.body.items.find((item) => item.ownerId !== repId);
  expect(lead, 'a lead owned by someone else').toBeTruthy();
  const assigned = await apiAs(founder.accessToken, 'POST', `/api/v1/leads/${lead!.id}/reassign`, { ownerId: repId });
  expect(assigned.status).toBeLessThan(300);

  // The notification is written by the worker from the outbox, so wait for it to exist.
  await expect
    .poll(async () => {
      const listed = await apiAs<Listed>(rep.accessToken, 'GET', '/api/v1/notifications?unread=true&limit=50');
      return listed.body.items.some((item) => item.relatedId === lead!.id);
    }, { timeout: 20_000 })
    .toBe(true);

  await uiLogin(page, DEMO.rep.email);

  // The bell's "View all" leads to the full centre.
  await page.getByRole('button', { name: /notification/i }).first().click();
  await page.getByRole('link', { name: 'View all' }).click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();

  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Unread' }).click();
  await expect(page).toHaveURL(/show=unread/);

  const row = page.getByRole('main').getByRole('button', { name: /New lead assigned/ }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/leads/${lead!.id}`));

  // Opening it marked it read.
  await expect
    .poll(async () => {
      const listed = await apiAs<Listed>(rep.accessToken, 'GET', '/api/v1/notifications?unread=true&limit=200');
      return listed.body.items.filter((item) => item.relatedId === lead!.id).length;
    }, { timeout: 10_000 })
    .toBeLessThan(1);

  await page.goto('/notifications');
  const markAll = page.getByRole('main').getByRole('button', { name: 'Mark all read' });
  if (await markAll.isEnabled()) await markAll.click();
  await expect(markAll).toBeDisabled();
});

test('FR-13.1: a channel preference is saved per event and survives a reload', async ({ page }) => {
  const rep = await apiLogin(DEMO.rep.email, 'Playwright preferences rep');
  // A known starting point, whatever an earlier run left behind.
  await apiAs(rep.accessToken, 'POST', '/api/v1/notifications/preferences', { eventType: 'deal.idle', channel: 'email', enabled: true });

  await uiLogin(page, DEMO.rep.email);
  await page.goto('/settings/notifications');
  await expect(page.getByRole('heading', { level: 1, name: 'Notification preferences' })).toBeVisible();

  const toggle = page.getByRole('switch', { name: 'A deal has gone quiet — Email' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();

  await expect
    .poll(async () => {
      const prefs = await apiAs<Array<{ eventType: string; channels: Record<string, boolean> }>>(rep.accessToken, 'GET', '/api/v1/notifications/preferences');
      return prefs.body.find((pref) => pref.eventType === 'deal.idle')?.channels.email;
    })
    .toBe(false);

  await page.reload();
  await expect(page.getByRole('switch', { name: 'A deal has gone quiet — Email' })).not.toBeChecked();
  // Urgent events say they skip the digest.
  await expect(page.getByRole('row', { name: /You are mentioned in a note/ }).getByText('Sent immediately')).toBeVisible();

  await apiAs(rep.accessToken, 'POST', '/api/v1/notifications/preferences', { eventType: 'deal.idle', channel: 'email', enabled: true });
});

test('NFR-06: the notification centre and preferences meet WCAG AA in light and dark', async ({ page }) => {
  const scan = async (target: Page) => {
    const results = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };

  await uiLogin(page, DEMO.rep.email);
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  await scan(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await scan(page);

  await page.goto('/settings/notifications');
  await expect(page.getByRole('heading', { level: 1, name: 'Notification preferences' })).toBeVisible();
  await scan(page);
});
