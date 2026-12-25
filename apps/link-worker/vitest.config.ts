import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { 'cloudflare:workers': fileURLToPath(new URL('test/fake.ts', import.meta.url)) } },
  test: {
    include: ['test/**/*.test.ts'],
    maxWorkers: 2,
    minWorkers: 1,
    // A slow runner needs a while to start Wrangler and to move the larger bodies.
    hookTimeout: 60_000,
    testTimeout: 20_000,
  },
});
