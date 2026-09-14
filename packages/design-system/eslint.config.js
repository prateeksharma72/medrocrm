import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';

/**
 * Design-system lint (TAD 4.6).
 *
 * Components may use token utilities only. A raw hex colour or a px literal in a
 * component is a lint error — values live in tokens/*.json. The generated token
 * file is the single exemption.
 */
export const noRawDesignValues = {
  'no-restricted-syntax': [
    'error',
    {
      selector: 'Literal[value=/#[0-9a-fA-F]{3,8}\\b/]',
      message: 'Raw hex colour. Use a design token (Tailwind preset class or CSS var).',
    },
    {
      selector: 'Literal[value=/(^|[^\\w-])-?\\d+(\\.\\d+)?px\\b/]',
      message: 'Raw px value. Use a spacing/size token.',
    },
    {
      selector: 'TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}\\b|\\d+px\\b/]',
      message: 'Raw hex or px in a template string. Use a design token.',
    },
    {
      selector: 'Literal[value=/\\[(#|\\d+px)/]',
      message: 'Arbitrary Tailwind value with a raw colour or px. Add a token instead.',
    },
  ],
};

export default tseslint.config(
  { ignores: ['src/generated/**', 'storybook-static/**', 'node_modules/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommended, jsxA11y.flatConfigs.recommended],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...noRawDesignValues,
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
);
