import js from '@eslint/js';
import globals from 'globals';

const rules = {
  ...js.configs.recommended.rules,
  eqeqeq: ['error', 'smart'],
  'no-var': 'error',
  'prefer-const': 'error',
  // NUL-byte and control-character guards are intentional in path validation.
  'no-control-regex': 'off',
  'no-unused-vars': ['error', {
    args: 'after-used',
    argsIgnorePattern: '^_',
    varsIgnorePattern: '^_',
    caughtErrors: 'none',
  }],
  'no-empty': ['error', { allowEmptyCatch: true }],
};

const languageOptions = { ecmaVersion: 2023, sourceType: 'module' };

export default [
  {
    name: 'fractal-arch/ignores',
    ignores: ['node_modules/**', '.arch/**', 'coverage/**', 'examples/tree-sitter-plugin/node_modules/**'],
  },
  {
    name: 'fractal-arch/node',
    files: ['bin/**/*.mjs', 'src/**/*.mjs', 'test/**/*.mjs', 'examples/**/*.mjs', 'eslint.config.js'],
    languageOptions: { ...languageOptions, globals: globals.node },
    rules,
  },
  {
    name: 'fractal-arch/viewer',
    files: ['src/viewer/**/*.js'],
    languageOptions: { ...languageOptions, globals: globals.browser },
    rules,
  },
  {
    // DOM isolation tests drive happy-dom explicitly, so they legitimately touch browser globals.
    name: 'fractal-arch/viewer-tests',
    files: ['test/viewer.test.mjs'],
    languageOptions: { ...languageOptions, globals: { ...globals.node, ...globals.browser } },
    rules,
  },
];
