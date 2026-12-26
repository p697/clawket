import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

const source = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    // Both are published as built files. The tests read their source, so nothing has to be built first.
    alias: {
      // Resolve the fake SDK to the exact dependency used by ClaudeService, including a nested install.
      '@anthropic-ai/claude-agent-sdk': createRequire(source('bridge-runtime/package.json')).resolve('@anthropic-ai/claude-agent-sdk'),
      '@clawket/bridge-core': source('bridge-core/src/index.ts'),
      '@clawket/bridge-runtime/engine': source('bridge-runtime/src/engine.ts'),
    },
  },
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
