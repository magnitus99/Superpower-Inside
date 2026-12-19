import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['scripts/**/*.test.{mjs,ts}'],
    exclude: ['**/node_modules/**', '**/.test-vault/**', '**/.agents/**', '**/marketing/**', '**/.local/**'],
    setupFiles: ['./src/test/setup.ts'],
    maxWorkers: 2,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
