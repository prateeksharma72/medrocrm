import preset from '@medro/design-system/tailwind-preset';

/** Every colour, space and type size comes from the design-system preset (TAD 4.2). */
export default {
  presets: [preset],
  content: ['./index.html', './src/**/*.{ts,tsx}', '../packages/design-system/src/**/*.{ts,tsx}'],
};
