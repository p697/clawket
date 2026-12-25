import { ROUTE_CASES } from '@clawket/inbox/route-cases';
import { describe, expect, it } from 'vitest';
import { FakeBackend } from '../test/fake-backend';
import { OWNER, startHub } from '../test/fake-hub';

const AGENTS: Record<string, string> = {
  Codex: 'codex', 'Claude Code': 'claude-code', OpenClaw: 'openclaw', Hermes: 'hermes', Pi: 'pi', 'DeepSeek Harness': 'deepseek-harness',
};

describe('where a message goes', () => {
  // What locks a conversation is a rule of an account on a phone. An engine has none.
  const cases = ROUTE_CASES.filter(({ standing }) => !standing.locked);

  it.each(cases)('$name', async ({ route, standing }) => {
    const { agent, asked, channel, down, live, locked: _, seat, viewOnly, ...holding } = standing;
    expect(AGENTS, agent).toHaveProperty([agent]);
    const backend = new FakeBackend({ agent: AGENTS[agent], without: live?.steer === false ? ['steer'] : [] });
    backend.row('a', { holding, ...(channel ? { via: { id: 'channel', name: channel } } : {}) });
    const { ask, hub } = await startHub([backend]);
    const viewer = viewOnly ? { ...OWNER, id: 'guest', owner: false, write: false } : OWNER;
    if (live) backend.begin('a');
    if (asked) backend.asks('a', { id: 'q', type: 'approval', kind: 'command', title: 'Run it?', picks: ['once'] });
    if (seat) backend.seated({ state: 'signed-out', note: seat });
    if (down) {
      // Nothing can be asked any more, so the route is what the open pages are told.
      const events: unknown[] = [];
      hub.attach(viewer, (event) => events.push(event)).view(`${AGENTS[agent]}:a`);
      await hub.close();
      backend.asks('a', { id: 'q', type: 'approval', kind: 'command', title: 'Run it?', picks: ['once'] });
      expect(events.at(-1)).toMatchObject({ t: 'asks', route });
      return;
    }
    expect((await ask('conv', { key: `${AGENTS[agent]}:a` }, viewer)).route).toEqual(route);
  });

  it('has cases to check', () => {
    expect(cases.length).toBeGreaterThan(15);
    console.log(`Checked ${cases.length} of ${ROUTE_CASES.length} routes against a fake Agent`);
  });
});
