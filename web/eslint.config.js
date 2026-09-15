import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';

/**
 * Web app lint (TAD 4.5, 4.6).
 *
 * Feature code may not define design values: a raw hex colour, a px literal or
 * an arbitrary Tailwind value with either is an error — use a token. Hand-written
 * `fetch` is banned too: every request goes through @medro/api-client
 * (CLAUDE.md), so the generated types cover every call.
 */
const noRawDesignValues = [
  { selector: 'Literal[value=/#[0-9a-fA-F]{3,8}\\b/]', message: 'Raw hex colour in feature code. Use a design token.' },
  { selector: 'Literal[value=/(^|[^\\w-])-?\\d+(\\.\\d+)?px\\b/]', message: 'Raw px value in feature code. Use a spacing/size token.' },
  { selector: 'TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}\\b|\\d+px\\b/]', message: 'Raw hex or px in a template string. Use a design token.' },
];

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'playwright-report/**', 'test-results/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommended, jsxA11y.flatConfigs.recommended],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-syntax': ['error', ...noRawDesignValues],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use the generated API client (src/shared/api), never a hand-written fetch.' },
      ],
    },
  },
  {
    // The only places allowed to call fetch: the client transport, the SSE
    // stream, and the presigned PUT that sends attachment bytes straight to the
    // bucket — that one is not an API call and must not carry our bearer token.
    files: ['src/shared/api/transport.ts', 'src/shared/api/sse.ts', 'src/shared/api/upload.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
);
