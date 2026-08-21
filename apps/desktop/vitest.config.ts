import { defineConfig } from 'vitest/config';

/**
 * The desktop host has no renderer of its own, so these suites cover only the
 * Electron main process, the preload bridge, and the native contracts.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    exclude: ['tests/e2e/**'],
  },
});
