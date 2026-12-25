import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/client-engine/**/*.test.ts'], setupFiles: ['tests/isolated-node-home.ts'], maxWorkers: 2, minWorkers: 1, testTimeout: 60_000 },
});
