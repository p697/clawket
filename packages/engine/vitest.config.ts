import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Every test file gets its own home folder, so none reads or writes the user's.
    setupFiles: ['../../tests/isolated-node-home.ts'],
    maxWorkers: 2,
    minWorkers: 1,
    // Many tests start real processes, which hosted Windows does slowly.
    testTimeout: slow ? 60_000 : 20_000,
    hookTimeout: slow ? 60_000 : 20_000,
  },
});
