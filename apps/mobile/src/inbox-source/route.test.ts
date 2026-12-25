import { resolveCapabilities, type BackendKind, type SessionDescriptor } from '@clawket/agent-protocol';
import type { Route } from '@clawket/inbox';
import { ROUTE_CASES } from '@clawket/inbox/route-cases';

import { routeFor, type RouteInputs } from './route';

const NAMES: Record<BackendKind, string> = {
  openclaw: 'OpenClaw', hermes: 'Hermes', 'local-model': 'My model', pi: 'Pi', codex: 'Codex',
  'claude-code': 'Claude Code', 'deepseek-harness': 'DeepSeek Harness',
};
const BACKENDS = Object.keys(NAMES) as BackendKind[];
const project = { id: 'p', name: 'Garden', path: '/work/garden', available: true };
const native: Partial<SessionDescriptor> = { source: 'native', project, canContinue: true };
const held: Partial<SessionDescriptor> = { ...native, canContinue: false, continuationBlockedReason: 'in_use' };

type State = Partial<Omit<RouteInputs, 'agent' | 'session'>> & { session?: Partial<SessionDescriptor> };

function route(backend: BackendKind, { session, ...state }: State = {}): Route {
  return routeFor({
    agent: NAMES[backend], up: true, level: 'open', capabilities: resolveCapabilities(backend), unconfirmed: false, asked: false,
    session: { key: 'talk', kind: 'direct', hasActiveRun: false, ...session } as SessionDescriptor,
    ...state,
  });
}

/** How each case of the shared table comes about on a 3.x connection. */
const SCENES: Record<string, { on: BackendKind; state: State }> = {
  'the source is paused, down or needs the user': { on: 'codex', state: { up: false, session: held } },
  'the account may not open it': { on: 'codex', state: { level: 'preview', session: held } },
  'its folder is gone, so a copy could not run either': {
    on: 'claude-code', state: { session: { ...native, canContinue: false, continuationBlockedReason: 'project_unavailable' } },
  },
  'its folder is gone while an app holds it, so nobody is asked to quit': {
    on: 'codex', state: { session: { ...held, continuationHolderApp: 'ChatGPT', project: { ...project, available: false } } },
  },
  'nobody can tell who holds it': { on: 'deepseek-harness', state: { session: { ...native, canContinue: false } } },
  'nobody can tell who holds it, and it can branch': {
    on: 'claude-code', state: { session: { ...native, canContinue: false, continuationBlockedReason: 'ownership_unknown' } },
  },
  'a permission was never confirmed, and a native page does it': { on: 'codex', state: { unconfirmed: true, session: native } },
  'its run waits for an answer': { on: 'codex', state: { asked: true, runId: 'r1', session: native } },
  'the app that holds it takes a message, also while it runs': {
    on: 'codex', state: { runId: '', session: { ...held, canQueue: true, hasActiveRun: true, continuationHolderApp: 'ChatGPT' } },
  },
  'a program without a name we know holds it, and the queue takes a message': { on: 'codex', state: { session: { ...held, canQueue: true } } },
  'the app that holds it can be asked to quit': { on: 'codex', state: { session: { ...held, continuationHolderApp: 'ChatGPT' } } },
  'the app that could be asked to quit runs a task': {
    on: 'codex', state: { runId: '', session: { ...held, hasActiveRun: true, continuationHolderApp: 'ChatGPT' } },
  },
  'an app holds it that neither takes a message nor quits for us': {
    on: 'claude-code', state: { session: { ...held, continuationHolderApp: 'Claude' } },
  },
  'a program without a name we know holds it': { on: 'claude-code', state: { session: held } },
  'a run takes a message': { on: 'codex', state: { runId: 'r1', session: native } },
  'a run takes no message, or its id is not known': { on: 'claude-code', state: { runId: 'r1', session: native } },
  'nothing stands in the way': { on: 'openclaw', state: {} },
  'a message in a channel conversation stays in Clawket': { on: 'openclaw', state: { channel: 'Slack' } },
};

/** A 3.x connection never tells these: no Bridge reports the sign-in, a terminal or another Clawket, and OpenClaw cannot steer. */
const NEVER = new Set([
  'the Agent is signed out',
  'the device may only look',
  'a permission was never confirmed, and the interface does it',
  'another Clawket process holds it',
  'it is open in a terminal',
  'the note stays while a channel conversation waits',
  'a refusal needs no note',
]);

describe('the route of a 3.x conversation', () => {
  it('passes every case of the shared table that can happen here', () => {
    const open = ROUTE_CASES.filter(({ name }) => !NEVER.has(name));
    expect(open.map(({ name }) => name).filter((name) => !SCENES[name])).toEqual([]);
    expect(Object.keys(SCENES)).toHaveLength(open.length);
    for (const { name, route: expected } of open) {
      expect([name, route(SCENES[name]!.on, SCENES[name]!.state)]).toEqual([name, expected]);
    }
    console.info(`${open.length} of ${ROUTE_CASES.length} shared cases ran`);
  });

  it('comes out for each Agent as its capabilities allow', () => {
    const word = (value: Route) => value.how === 'no'
      ? `no ${(value.why as { say: string }).say}${value.copy ? ' copy' : ''}` : value.how;
    const table = Object.fromEntries(BACKENDS.map((backend) => [backend, [
      route(backend),
      route(backend, { runId: 'r1' }),
      route(backend, { runId: '' }),
      route(backend, { session: { source: 'native', project } }),
      route(backend, { session: { ...held, canQueue: true, continuationHolderApp: 'App' } }),
    ].map(word).join(' | ')]));
    expect(table).toEqual({
      openclaw: 'send | wait | wait | send | no route.openIn',
      hermes: 'send | steer | wait | send | no route.openIn',
      'local-model': 'send | wait | wait | send | no route.openIn',
      pi: 'send | steer | wait | no route.readOnly copy | no route.openIn copy',
      codex: 'send | steer | wait | no route.readOnly copy | official',
      'claude-code': 'send | wait | wait | no route.readOnly copy | no route.openIn copy',
      'deepseek-harness': 'send | wait | wait | send | no route.openIn',
    });
  });

  it('is open for a standing conversation nobody has written to', () => {
    expect(routeFor({
      agent: 'Hermes', up: true, level: 'open', capabilities: resolveCapabilities('hermes'), unconfirmed: false, asked: false,
    })).toEqual({ how: 'send' });
  });
});
