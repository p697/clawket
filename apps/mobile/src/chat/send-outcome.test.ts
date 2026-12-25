import { AdapterError, LocalSendRejectedError, resolveCapabilities, SEND_REFUSALS, type BackendKind } from '@clawket/agent-protocol';
import { classifySendError, sendErrorDetails, type SendOutcome } from './send-outcome';

const KINDS: BackendKind[] = ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'];
const permissions = () => new AdapterError('unauthorized', 'Select and confirm permissions before sending.', 'confirm_permissions');

/** One failure of every class, and what it proves on each backend. */
const failures: Array<[string, () => unknown, SendOutcome]> = [
  ['a frame this phone refused to send', () => new LocalSendRejectedError(), 'tooLarge'],
  ['a remote refusal that looks like it', () => Object.assign(new AdapterError('frame_too_large', 'remote frame refused'), { dispatchOutcome: 'not_sent' }), 'unsure'],
  ['a lost socket', () => new AdapterError('network', 'socket closed'), 'unsure'],
  ['a timeout', () => new AdapterError('timeout', 'chat.send timed out'), 'unsure'],
  ['a server error', () => new AdapterError('server', 'Internal error'), 'unsure'],
  ['a plain error', () => new Error('file unavailable'), 'unsure'],
  ['a string', () => 'closed', 'unsure'],
  ['nothing at all', () => undefined, 'unsure'],
  ['a busy conversation another program holds', () => new Error('This conversation is in use by Codex on your computer. Send again when it is idle there.'), 'send_in_use'],
  ['the same sentence as a remote error', () => new AdapterError('server', 'A native task may still be running. Continue it on your computer.'), 'send_task_running'],
  ['a sentence that only resembles a refusal', () => new Error('A native task may still be running. Continue it on your computer!'), 'unsure'],
];

it(`classifies ${failures.length} kinds of failure on ${KINDS.length} backends`, () => {
  let checked = 0;
  for (const kind of KINDS) {
    for (const [name, make, outcome] of failures) {
      expect([kind, name, classifySendError(make(), resolveCapabilities(kind))]).toEqual([kind, name, outcome]);
      checked += 1;
    }
  }
  expect(checked).toBe(77);
});

it('takes a missing permission confirmation as proof only where the backend has that guard', () => {
  const guarded = KINDS.filter(kind => classifySendError(permissions(), resolveCapabilities(kind)) === 'permissions');
  expect(guarded).toEqual(KINDS.filter(kind => resolveCapabilities(kind).sessionPermissions));
  expect(guarded).toContain('codex');
  expect(classifySendError(permissions(), resolveCapabilities('openclaw'))).toBe('unsure');
  expect(classifySendError(new AdapterError('unauthorized', 'Sign in'), resolveCapabilities('codex'))).toBe('unsure');
});

it('knows every refusal the Bridges word themselves', () => {
  // `sendRefusal` and its sentences are tested where they live; here only that none is lost on the way.
  expect(SEND_REFUSALS).toHaveLength(7);
  expect(sendErrorDetails(new Error(' Claude Code could not initialize. Check native authentication and configuration. ')))
    .toBe('Claude Code could not initialize. Check native authentication and configuration.');
  expect(classifySendError(new Error('Claude Code could not initialize. Check native authentication and configuration.'), {})).toBe('send_agent_start');
});
