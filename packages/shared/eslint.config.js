import tseslint from 'typescript-eslint';

/** Shared schemas and event contracts: TypeScript's recommended rules, nothing app-specific. */
export default tseslint.config(
  { ignores: ['dist/**'] },
  ...tseslint.configs.recommended,
);
