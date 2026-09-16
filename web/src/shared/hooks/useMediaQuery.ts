import { tokens } from '@medro/design-system';
import { useEffect, useState } from 'react';

/**
 * Whether the viewport matches `query` right now.
 *
 * Layout that only changes appearance belongs in CSS; this is for the cases
 * where the mobile and desktop versions are different components — rendering
 * both and hiding one would duplicate every accessible name on the page.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);

  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

/**
 * Below the `md` breakpoint, where the rail becomes bottom tabs and tables
 * become cards. The range syntax means this flips at exactly the width
 * Tailwind's `md:` does, from the same token.
 */
const COMPACT = `(width < ${tokens.breakpoint.md})`;

export function useIsCompact(): boolean {
  return useMediaQuery(COMPACT);
}
