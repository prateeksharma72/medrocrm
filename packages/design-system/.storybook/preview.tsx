import type { Decorator, Preview } from '@storybook/react';
import { useEffect } from 'react';
import '../src/styles/index.css';

/** Theme and density toolbar, applied the same way the app applies them: data attributes on <html>. */
const withTheme: Decorator = (Story, context) => {
  const theme = context.globals.theme as string;
  const density = context.globals.density as string;
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.density = density;
  }, [theme, density]);
  return (
    <div className="bg-canvas p-6 text-fg">
      <Story />
    </div>
  );
};

const preview: Preview = {
  decorators: [withTheme],
  globalTypes: {
    theme: {
      description: 'Colour theme',
      toolbar: { title: 'Theme', icon: 'mirror', items: ['light', 'dark'], dynamicTitle: true },
    },
    density: {
      description: 'Density',
      toolbar: { title: 'Density', icon: 'component', items: ['comfortable', 'compact'], dynamicTitle: true },
    },
  },
  initialGlobals: { theme: 'light', density: 'comfortable' },
  parameters: {
    layout: 'fullscreen',
    controls: { expanded: true },
    // axe runs on every story in the a11y panel, and the same rules run headless
    // in src/test/stories.a11y.test.tsx so a violation fails the build.
    a11y: { config: { rules: [{ id: 'color-contrast', enabled: true }] } },
  },
};

export default preview;
