import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['tests/live/**/*.test.ts'],
    testTimeout: 900_000,
    fileParallelism: false,
  },
});
