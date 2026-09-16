/**
 * Tailwind preset — every scale maps to a design-token CSS variable (TAD 4.2).
 *
 * Tailwind's defaults are replaced, not extended, for colour, spacing, type,
 * radius, shadow and z-index: a class that is not in this file does not exist,
 * which is how "tokens are the only place colours or spacing are defined" is
 * enforced at the utility level too. Breakpoints are the one scale that must be
 * literal, because media queries cannot read CSS variables; they are read from
 * the same token file.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const foundation = JSON.parse(readFileSync(resolve(here, 'tokens/foundation.json'), 'utf8'));
const v = (name) => `var(--${name})`;

const pair = (group) => ({
  DEFAULT: v(`color-semantic-${group}-base`),
  fg: v(`color-semantic-${group}-fg`),
  bg: v(`color-semantic-${group}-bg`),
  border: v(`color-semantic-${group}-border`),
});
const statusPair = (scope, key) => ({ bg: v(`status-${scope}-${key}-bg`), fg: v(`status-${scope}-${key}-fg`) });

const spacingKeys = Object.keys(foundation.space);
const spacing = Object.fromEntries(spacingKeys.map((key) => [key.replace('-', '.'), v(`space-${key}`)]));

// The space tokens name the steps the design actually uses; the scale they sit
// on is one step = `space.1` (4px), and Tailwind's numeric utilities are on that
// same grid. The remaining steps are derived from the token rather than left
// undefined, because a utility that does not exist fails silently: `h-72` on a
// chart wrapper produced a 0px-tall chart that still passed every test.
const stepPx = parseFloat(foundation.space['1'].$value);
for (const step of [3.5, 7, 9, 11, 18, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96]) {
  const key = String(step);
  if (!(key in spacing)) spacing[key] = `${(step * stepPx) / 16}rem`;
}

export default {
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    screens: Object.fromEntries(Object.entries(foundation.breakpoint).map(([k, t]) => [k, t.$value])),
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      inherit: 'inherit',
      brand: { 50: v('color-brand-50'), 100: v('color-brand-100'), 500: v('color-brand-500'), 700: v('color-brand-700'), 900: v('color-brand-900') },
      accent: v('color-accent-500'),
      canvas: {
        blue: v('color-canvas-blue'),
        lilac: v('color-canvas-lilac'),
        warm: v('color-canvas-warm'),
        mint: v('color-canvas-mint'),
      },
      glass: {
        1: v('color-glass-1-bg'),
        2: v('color-glass-2-bg'),
        3: v('color-glass-3-bg'),
        edge: v('color-glass-edge'),
        highlight: v('color-glass-highlight'),
      },
      action: { DEFAULT: v('color-action-primary'), hover: v('color-action-primary-hover'), on: v('color-action-on-primary') },
      canvas: v('color-bg-canvas'),
      surface: v('color-bg-surface'),
      subtle: v('color-bg-subtle'),
      inset: v('color-bg-inset'),
      hover: v('color-bg-hover'),
      selected: v('color-bg-selected'),
      overlay: v('color-bg-overlay'),
      fg: { DEFAULT: v('color-text-primary'), secondary: v('color-text-secondary'), muted: v('color-text-muted'), inverse: v('color-text-inverse'), link: v('color-text-link') },
      line: { DEFAULT: v('color-border-default'), strong: v('color-border-strong'), subtle: v('color-border-subtle'), focus: v('color-border-focus') },
      success: pair('success'),
      warning: pair('warning'),
      danger: pair('danger'),
      info: pair('info'),
      neutral: pair('neutral'),
      violet: pair('violet'),
      teal: pair('teal'),
      lead: Object.fromEntries(['new', 'contacted', 'working', 'qualified', 'converted', 'unqualified', 'nurture'].map((k) => [k, statusPair('lead', k)])),
      deal: Object.fromEntries(['open', 'won', 'lost'].map((k) => [k, statusPair('deal', k)])),
      sla: Object.fromEntries(['ok', 'warn', 'breached'].map((k) => [k, statusPair('sla', k)])),
      risk: Object.fromEntries(['low', 'med', 'high'].map((k) => [k, statusPair('risk', k)])),
      forecast: Object.fromEntries(['pipeline', 'best_case', 'commit', 'omitted'].map((k) => [k, v(`status-forecast-${k.replace('_', '-')}`)])),
      chart: { grid: v('color-chart-grid'), axis: v('color-chart-axis') },
    },
    spacing,
    fontFamily: { sans: v('font-family-sans'), mono: v('font-family-mono') },
    fontSize: {
      xs: [v('font-size-xs'), { lineHeight: v('font-line-height-normal') }],
      sm: [v('font-size-sm'), { lineHeight: v('font-line-height-normal') }],
      base: [v('font-size-base'), { lineHeight: v('font-line-height-normal') }],
      md: [v('font-size-md'), { lineHeight: v('font-line-height-normal') }],
      lg: [v('font-size-lg'), { lineHeight: v('font-line-height-tight'), letterSpacing: v('font-tracking-heading') }],
      xl: [v('font-size-xl'), { lineHeight: v('font-line-height-tight'), letterSpacing: v('font-tracking-heading') }],
      '2xl': [v('font-size-2xl'), { lineHeight: v('font-line-height-tight'), letterSpacing: v('font-tracking-heading') }],
      '3xl': [v('font-size-3xl'), { lineHeight: v('font-line-height-tight'), letterSpacing: v('font-tracking-heading') }],
    },
    fontWeight: { normal: v('font-weight-regular'), medium: v('font-weight-medium'), semibold: v('font-weight-semibold') },
    lineHeight: { tight: v('font-line-height-tight'), normal: v('font-line-height-normal'), none: '1' },
    borderRadius: { none: '0', xs: v('radius-xs'), sm: v('radius-sm'), DEFAULT: v('radius-md'), md: v('radius-md'), lg: v('radius-lg'), xl: v('radius-xl'), '2xl': v('radius-2xl'), full: v('radius-full') },
    borderWidth: { 0: '0', DEFAULT: v('space-px'), 2: v('space-0-5') },
    boxShadow: { none: 'none', sm: v('shadow-sm'), md: v('shadow-md'), lg: v('shadow-lg') },
    zIndex: { 0: '0', 10: '10', dropdown: v('z-dropdown'), sticky: v('z-sticky'), drawer: v('z-drawer'), modal: v('z-modal'), popover: v('z-popover'), toast: v('z-toast'), command: v('z-command') },
    backdropBlur: { sm: v('blur-sm'), md: v('blur-md'), lg: v('blur-lg') },
    transitionDuration: { fast: v('motion-duration-fast'), DEFAULT: v('motion-duration-base'), base: v('motion-duration-base'), slow: v('motion-duration-slow') },
    transitionTimingFunction: { DEFAULT: v('motion-easing-out'), standard: v('motion-easing-standard'), emphasised: v('motion-easing-emphasised'), out: v('motion-easing-out') },
    extend: {
      height: { row: v('row-height'), control: v('control-height'), topbar: v('layout-topbar'), 'bottom-tabs': v('layout-bottom-tabs') },
      minHeight: { row: v('row-height'), control: v('control-height') },
      width: { rail: v('layout-rail'), nav: v('layout-nav'), drawer: v('layout-drawer'), 'drawer-wide': v('layout-drawer-wide'), 'right-rail': v('layout-right-rail') },
      maxWidth: { drawer: v('layout-drawer'), 'drawer-wide': v('layout-drawer-wide') },
      ringWidth: { DEFAULT: v('focus-ring-width') },
      ringOffsetWidth: { DEFAULT: v('focus-ring-offset') },
      ringColor: { DEFAULT: v('color-border-focus') },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'slide-in-right': { from: { transform: 'translateX(100%)' }, to: { transform: 'translateX(0)' } },
        'scale-in': { from: { opacity: '0', transform: 'scale(0.98)' }, to: { opacity: '1', transform: 'scale(1)' } },
        shimmer: { '0%': { backgroundPosition: '-400px 0' }, '100%': { backgroundPosition: '400px 0' } },
      },
      animation: {
        'fade-in': `fade-in ${v('motion-duration-fast')} ${v('motion-easing-out')}`,
        'slide-in-right': `slide-in-right ${v('motion-duration-base')} ${v('motion-easing-out')}`,
        'scale-in': `scale-in ${v('motion-duration-fast')} ${v('motion-easing-out')}`,
        shimmer: 'shimmer 1.4s linear infinite',
      },
    },
  },
  plugins: [],
};
