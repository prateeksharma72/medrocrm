import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import preset from '../../tailwind.preset.js';

/**
 * The preset REPLACES Tailwind's spacing scale with the token scale, so a
 * utility whose step is not in the scale is not a smaller size — it does not
 * exist, and the class silently does nothing.
 *
 * That is not hypothetical: `h-72` on the dashboard and `h-80` on the forecast
 * left both charts 0px tall, and every test still passed because the elements
 * were all present. This test reads the same source the browser does.
 */
const here = dirname(fileURLToPath(import.meta.url));
const ROOTS = [resolve(here, '..'), resolve(here, '../../../../web/src')];

const PREFIXES = [
  'min-h', 'max-h', 'min-w', 'max-w', 'space-x', 'space-y', 'translate-x', 'translate-y',
  'gap-x', 'gap-y', 'h', 'w', 'size', 'gap', 'px', 'py', 'pt', 'pb', 'pl', 'pr', 'p',
  'mx', 'my', 'mt', 'mb', 'ml', 'mr', 'm', 'top', 'right', 'bottom', 'left', 'inset', 'basis',
];
const DIGIT = '[0-9]';
const UTILITY = new RegExp(
  '(?<![a-z-])(' + PREFIXES.join('|') + ')-(' + DIGIT + '+([.]' + DIGIT + '+)?)(?![a-z0-9.[])',
  'g',
);

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') sourceFiles(full, found);
    } else if (/[.](tsx?|css)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
      found.push(full);
    }
  }
  return found;
}

describe('the spacing scale', () => {
  it('defines every step the design system and the app actually use', () => {
    const scale = new Set(Object.keys((preset as { theme: { spacing: Record<string, string> } }).theme.spacing));
    const missing = new Map<string, string[]>();

    for (const file of ROOTS.flatMap((root) => sourceFiles(root))) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          for (const match of line.matchAll(UTILITY)) {
            const step = match[2]!;
            if (scale.has(step)) continue;
            const where = `${file}:${index + 1}`;
            missing.set(`${match[1]!}-${step}`, [...(missing.get(`${match[1]!}-${step}`) ?? []), where]);
          }
        });
    }

    expect(
      [...missing.entries()].map(([utility, uses]) => `${utility} (${uses.length}) — first at ${uses[0]}`),
    ).toEqual([]);
  });
});
