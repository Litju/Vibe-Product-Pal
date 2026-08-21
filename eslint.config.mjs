import babelParser from '@babel/eslint-parser';

export default [
  {
    ignores: [
      '**/dist/**',
      '**/out/**',
      '**/.webpack/**',
      '**/coverage/**',
      '**/.next/**',
      // Staged build output for desktop packaging, not source.
      'apps/desktop/next-runtime/**',
      'apps/desktop/preview-runtime/**',
      'apps/desktop/product-pal-agent-runtime/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx,mts,cts,mjs,js}'],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: { plugins: [['@babel/plugin-syntax-typescript', { isTSX: true }]] },
      },
    },
    rules: {
      'no-console': 'warn',
      'no-undef': 'off',
    },
  },
];
