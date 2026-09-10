import boundaries from 'eslint-plugin-boundaries';
import tseslint from 'typescript-eslint';

/**
 * Module-boundary enforcement — the NestJS replacement for Spring Modulith's
 * `verify()` (TAD 2.1, ADR-01).
 *
 * A deep import into another module's internals is a build failure, not a
 * warning, and CI runs this on every PR. If a rule here fires, the dependency
 * is wrong: fix the design. Do not add an exception, and do not disable the
 * rule inline — a boundary with holes in it is not a boundary.
 *
 * The element types below encode the layout CLAUDE.md describes:
 *
 *   shared-kernel     depends on nothing above it
 *   module-public     src/modules/<m>/index.ts     — the only import surface
 *   module-contract   src/modules/<m>/{dto,events} — shareable types
 *   module-internal   src/modules/<m>/internal/**  — private
 *   bootstrap         src/bootstrap/**             — composition root
 */
const MODULE_GLOB = 'src/modules/*';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'drizzle.config.ts'],
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    extends: [tseslint.configs.recommended],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // A floating promise in a queue consumer is a job that silently never
      // finishes, so this is an error rather than a style preference.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // ADR-07: workflow conditions are evaluated by an allow-listed
      // interpreter, never by the JavaScript engine.
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
    },
  },
  {
    // Tests are excluded: a unit test legitimately reaches into the thing it
    // tests, and architecture rules are about shipped code. The boundary that
    // matters is enforced on src, which is what gets deployed.
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.test.ts'],
    plugins: { boundaries },
    settings: {
      'boundaries/include': ['src/**/*.ts'],
      // Without a resolver, an import written as `./x.js` (which is what
      // NodeNext requires in TypeScript source) does not resolve to `x.ts`, the
      // dependency is classified as unknown, and every cross-module rule below
      // silently passes. That failure mode is worse than having no rule at all,
      // so `boundaries/no-unknown` is enabled to make it loud.
      'import/resolver': {
        typescript: { project: './tsconfig.json' },
      },
      // `mode: 'full'` matches the whole path including the filename. The
      // default ('folder') would never match `index.ts` as its own element,
      // which is precisely the element that defines the public surface.
      'boundaries/elements': [
        {
          type: 'module-public',
          mode: 'full',
          pattern: `${MODULE_GLOB}/index.ts`,
          capture: ['module'],
        },
        {
          type: 'module-contract',
          mode: 'full',
          pattern: `${MODULE_GLOB}/(dto|events)/**/*`,
          capture: ['module'],
        },
        {
          type: 'module-internal',
          mode: 'full',
          pattern: `${MODULE_GLOB}/internal/**/*`,
          capture: ['module'],
        },
        // Folder mode: the kernel and the composition root are each ONE element,
        // so a file importing its own sibling is not a boundary crossing.
        { type: 'shared-kernel', mode: 'folder', pattern: 'src/shared-kernel' },
        { type: 'bootstrap', mode: 'folder', pattern: 'src/bootstrap' },
      ],
    },
    rules: {
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          message:
            '${file.type} may not import ${dependency.type}. Cross-module ' +
            'reads go through the other module index.ts; cross-module writes ' +
            'go through domain events on the outbox (ADR-03).',
          rules: [
            // The kernel is the floor. It knows about no feature module.
            { from: ['shared-kernel'], allow: ['shared-kernel'] },

            // Internals: own internals and contracts freely; other modules only
            // through their public barrel.
            {
              from: ['module-internal'],
              allow: [
                'shared-kernel',
                ['module-internal', { module: '${from.module}' }],
                ['module-contract', { module: '${from.module}' }],
                'module-public',
                'module-contract',
              ],
            },

            // The barrel re-exports its own module.
            {
              from: ['module-public'],
              allow: [
                'shared-kernel',
                ['module-internal', { module: '${from.module}' }],
                ['module-contract', { module: '${from.module}' }],
              ],
            },

            // Contracts are types; they must not drag implementation with them.
            {
              from: ['module-contract'],
              allow: ['shared-kernel', 'module-contract'],
            },

            // Composition root wires everything, and is the only thing that may.
            {
              from: ['bootstrap'],
              allow: ['shared-kernel', 'module-public', 'module-contract'],
            },
          ],
        },
      ],
      // Catches the deep import even when the path resolves to a file that
      // element-types would otherwise permit.
      // `boundaries/no-private` is deliberately NOT enabled. It treats every
      // element as a hierarchy and would flag a file importing its own sibling
      // inside the same module. element-types above is the real enforcement:
      // it already refuses account/internal -> lead/internal, which is the
      // crossing that matters.
      //
      // An import the plugin could not classify. Almost always a resolver
      // problem, and it would otherwise make every rule above a silent no-op —
      // which is exactly the bug this config had before the resolver was added.
      'boundaries/no-unknown': 'error',
      // An unmatched file is a new directory nobody classified — fail rather
      // than silently exempting it from every rule above.
      'boundaries/no-unknown-files': 'error',
    },
  },
);
