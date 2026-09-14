import { composeStories } from '@storybook/react';
import { cleanup, render } from '@testing-library/react';
import axe from 'axe-core';
import type { ComponentType } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import preview from '../../.storybook/preview.js';

/**
 * axe on every story (TAD 4.5, FR-15.3).
 *
 * Every `*.stories.tsx` is composed with the real Storybook preview and
 * rendered into jsdom, and axe runs against the whole document so portalled
 * content (popovers, dialogs, toasts) is included. `color-contrast` cannot be
 * computed in jsdom — it is checked in Storybook's a11y panel and by the
 * Playwright axe pass on real pages instead.
 */
type StoryModule = Parameters<typeof composeStories>[0];
const modules = import.meta.glob<StoryModule>('../**/*.stories.tsx', { eager: true });

afterEach(cleanup);

describe('design-system accessibility', () => {
  it('finds stories to check', () => {
    const count = Object.values(modules).reduce((n, module) => n + Object.keys(composeStories(module, preview)).length, 0);
    expect(count).toBeGreaterThan(10);
  });

  for (const [path, module] of Object.entries(modules)) {
    const stories = composeStories(module, preview);
    for (const [name, composed] of Object.entries(stories)) {
      const Story = composed as ComponentType & { play?: (context: unknown) => Promise<void> };
      it(`${path.replace('../', '')} › ${name} has no axe violations`, async () => {
        render(<Story />);
        await Story.play?.({ canvasElement: document.body } as never);
        const results = await axe.run(document.body, {
          rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
        });
        const violations = results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
        expect(violations).toEqual([]);
      });
    }
  }
});
