import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Every Storybook story, in both themes, through axe in Chromium — including
 * colour contrast, which jsdom cannot evaluate (TAD 4.5, FR-15.3).
 */
interface IndexEntry {
  readonly id: string;
  readonly title: string;
  readonly name: string;
  readonly type: 'story' | 'docs';
}

// Playwright runs from the package root (this package is ESM, so no __dirname).
const index = JSON.parse(readFileSync(resolve(process.cwd(), 'storybook-static/index.json'), 'utf8')) as {
  entries: Record<string, IndexEntry>;
};
const stories = Object.values(index.entries).filter((entry) => entry.type === 'story');

test('the built Storybook has stories', () => {
  expect(stories.length).toBeGreaterThan(10);
});

for (const theme of ['light', 'dark'] as const) {
  for (const story of stories) {
    test(`${theme} · ${story.title} › ${story.name}`, async ({ page }) => {
      await page.goto(`/iframe.html?id=${story.id}&viewMode=story&globals=theme:${theme}`);
      await page.locator('#storybook-root > *').first().waitFor({ state: 'attached' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      // Fonts and the fade-in animation settle before contrast is measured.
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);

      const results = await new AxeBuilder({ page })
        .include('#storybook-root')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();

      const violations = results.violations.map(
        (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.map((node) => node.target.join(' ')).slice(0, 3).join(' | ')}`,
      );
      expect(violations).toEqual([]);
    });
  }
}
