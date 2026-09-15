import { expect, request, type Page } from '@playwright/test';
import { API_ORIGIN, DEMO_PASSWORD } from './env';

export interface TokenPair {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt?: string;
  readonly expiresIn?: number;
}

/** Logs in through the real API (a separate session, labelled so it is recognisable). */
export async function apiLogin(email: string, deviceLabel = 'Playwright API'): Promise<TokenPair> {
  const context = await request.newContext({ baseURL: API_ORIGIN });
  const response = await context.post('/api/v1/auth/login', { data: { email, password: DEMO_PASSWORD, deviceLabel } });
  expect(response.status(), await response.text()).toBe(200);
  const pair = (await response.json()) as TokenPair;
  await context.dispose();
  return pair;
}

/** Calls the API as a user holding `token`. */
export async function apiAs<T = unknown>(token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, data?: unknown): Promise<{ status: number; body: T }> {
  const context = await request.newContext({ baseURL: API_ORIGIN, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  const response = await context.fetch(path, { method, ...(data === undefined ? {} : { data }) });
  const text = await response.text();
  await context.dispose();
  return { status: response.status(), body: (text ? JSON.parse(text) : undefined) as T };
}

/** Signs in through the login form, the way a user does. */
export async function uiLogin(page: Page, email: string, password = DEMO_PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // With the real password, wait until the session is stored and the app has
  // navigated away — a goto before that lands back on /login.
  if (password === DEMO_PASSWORD) await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

export async function storedTokens(page: Page): Promise<{ accessToken: string; refreshToken: string; expiresAt: number } | null> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem('medro.auth');
    return raw ? (JSON.parse(raw) as { accessToken: string; refreshToken: string; expiresAt: number }) : null;
  });
}
