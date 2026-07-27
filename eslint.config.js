// ESLint flat config (ESLint 9+). TypeScript-aware via typescript-eslint.
const tseslint = require('typescript-eslint');

module.exports = tseslint.config(
  {
    ignores: ['dist/**', 'coverage/**', 'node_modules/**', '*.js', '*.config.js'],
  },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    rules: {
      // Scaffold-friendly: keep the ruleset meaningful but non-blocking for infra glue.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {argsIgnorePattern: '^_', varsIgnorePattern: '^_'},
      ],
      // express.d.ts augments the global Express namespace.
      '@typescript-eslint/no-namespace': 'off',
      // test bootstrap files use require() by design.
      '@typescript-eslint/no-require-imports': 'off',
      'no-empty': 'off',
    },
  },
);
