import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SessionUpdate } from '@clawket/agent-protocol';
import { inspectDshInstallation } from './executable.js';
import { DshService } from './service.js';

/**
 * Explicit live check: real `dsh --profile acp` in an isolated DSH_HOME, real
 * DeepSeek inference. Run with CLAWKET_DSH_LIVE=1 and DEEPSEEK_API_KEY set:
 *   npm run --workspace @clawket/bridge-runtime test:dsh-integration
 * Fails when prerequisites are absent; excluded from the CI-safe gate.
 */
const live = process.env.CLAWKET_DSH_LIVE === '1';
describe.runIf(live)('DeepSeek Harness live ACP', () => {
  it('creates, continues, reads back and resumes a conversation after a restart', async () => {
    if (!process.env.DEEPSEEK_API_KEY) throw new Error('DEEPSEEK_API_KEY is required for the live DeepSeek Harness test');
    const installation = await inspectDshInstallation(process.env.CLAWKET_DSH_COMMAND ?? 'dsh');
    const root = mkdtempSync(join(tmpdir(), 'dsh-live-'));
    const home = join(root, 'home'), project = join(root, 'project');
    mkdirSync(project, { recursive: true });
    const make = () => new DshService({ home, directory: join(root, 'state'), executable: installation.executable, helperNode: installation.helperNode,
      defaultProject: project, idleCloseMs: 50, lockHolders: async () => new Set() });
    const ask = async (service: DshService, key: string, text: string, id: string) => {
      const updates: SessionUpdate[] = [];
      const listener = (update: SessionUpdate) => updates.push(update);
      service.on('update', listener);
      const { runId } = await service.request({ type: 'req', id, method: 'chat.send', params: { sessionKey: key, text, idempotencyKey: id } }) as { runId: string };
      for (let i = 0; i < 1200 && !updates.some(update => update.type === 'run_finished' && update.runId === runId); i++) await new Promise(resolve => setTimeout(resolve, 100));
      service.off('update', listener);
      return updates.find(update => update.type === 'run_finished' && update.runId === runId) as Extract<SessionUpdate, { type: 'run_finished' }>;
    };
    try {
      let service = make();
      const created = await service.request({ type: 'req', id: 'c', method: 'sessions.create' }) as { key: string };
      const first = await ask(service, created.key, 'Reply with exactly the word: apple', 'm1');
      expect(first.stopReason).toBe('end_turn');
      expect(String(first.message?.content).toLowerCase()).toContain('apple');
      const second = await ask(service, created.key, 'What word did you reply with last time? Answer with that one word.', 'm2');
      expect(String(second.message?.content).toLowerCase()).toContain('apple');
      await new Promise(resolve => setTimeout(resolve, 500));
      await service.stop();

      service = make();
      const sessions = await service.request({ type: 'req', id: 'l', method: 'sessions.list' }) as Array<{ key: string; canContinue?: boolean }>;
      expect(sessions.find(row => row.key === created.key)).toMatchObject({ canContinue: true });
      const history = await service.request({ type: 'req', id: 'h', method: 'chat.history', params: { sessionKey: created.key } }) as { messages: Array<{ role: string; text: string }> };
      expect(history.messages.filter(row => row.role === 'user').map(row => row.text)).toHaveLength(2);
      const third = await ask(service, created.key, 'Repeat the same single word once more.', 'm3');
      expect(String(third.message?.content).toLowerCase()).toContain('apple');
      const usage = await service.request({ type: 'req', id: 'u', method: 'profile.usage' }) as { daily: Array<{ tokens: number }> };
      expect(usage.daily.reduce((sum, row) => sum + row.tokens, 0)).toBeGreaterThan(0);
      await service.stop();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 180_000);
});
