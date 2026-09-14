import preset from './tailwind.preset.js';

/** Used by Storybook and the design-system tests. Apps use the preset in their own config. */
export default {
  presets: [preset],
  content: ['./src/**/*.{ts,tsx}', './.storybook/**/*.{ts,tsx}'],
};
