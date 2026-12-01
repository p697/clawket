import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/deepseek-harness-relay/*.test.ts'], fileParallelism: false, hookTimeout: 60000, testTimeout: 60000 } });
