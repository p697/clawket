import { describe, expect, it } from 'vitest';
import { isRequestSettled, isSendRefusal, RUN_REFUSALS, runRefusal, SEND_REFUSALS, sendRefusal } from './send-refusal';

const held = 'This conversation is in use by Codex on your computer. Send again when it is idle there.';

describe('send refusals', () => {
  it.each([
    [held, 'send_in_use'],
    ['This conversation is controlled by another Codex process. Continue there or release it before trying again.', 'send_in_use'],
    ['This conversation is still open in Claude. Close that conversation on your computer, then try again.', 'send_in_use'],
    ['A native task may still be running. Continue it on your computer.', 'send_task_running'],
    ['This session is busy. Stop it or send guidance.', 'send_task_running'],
    ['Model is busy', 'send_task_running'],
    ['Claude Code did not start in this folder. If your Mac is asking whether it may access the folder, allow it on the computer, then send again.', 'send_folder_access'],
    ['Claude Code could not initialize. Check native authentication and configuration.', 'send_agent_start'],
    ['The previous speed setting cannot be verified safely. Open this conversation on your computer before continuing.', 'send_settings_unconfirmed'],
    ['This older conversation is stored compressed. Update Node.js on your computer to 22.15 or later, restart Clawket there, then send again.', 'send_node_outdated'],
    ['Codex Desktop is unavailable. Open it on your computer to continue this conversation.', 'send_bridge_outdated'],
  ])('reads %s', (sentence, code) => {
    expect(sendRefusal(sentence)).toBe(code);
    expect(isSendRefusal(code)).toBe(true);
  });

  it.each([
    undefined, null, '', 7, {}, held.toLowerCase(), ' ' + held, 'Error: ' + held, held.slice(0, -1),
    'Codex request timed out', 'Desktop has not confirmed this operation. Do not send it again automatically.', 'send_in_use',
  ])('leaves any other text unknown (%s)', message => {
    expect(sendRefusal(message)).toBeUndefined();
  });

  it('accepts only its own fixed codes from a peer', () => {
    expect(SEND_REFUSALS.every(isSendRefusal)).toBe(true);
    for (const code of [undefined, null, '', 'in_use', 'unavailable', held, ['send_in_use'], 'toString']) {
      expect(isSendRefusal(code)).toBe(false);
    }
  });
});

describe('refusals of a guidance or a stop', () => {
  // `run-refusals.test.ts` of the Bridge runtime holds these to the sentences the Bridge throws.
  it.each([
    ['Task is no longer running', 'run_over'],
    ['Task changed or is still starting', 'run_changed'],
    ['This task is running in Codex on your computer. Guide it there.', 'run_in_app'],
    ['Current-run steering is unavailable.', 'run_unsupported'],
  ])('reads %s', (sentence, code) => {
    expect(runRefusal(sentence)).toBe(code);
    expect(RUN_REFUSALS).toContain(code);
    // A released client shows only the refusals of a send in words of its own.
    expect(sendRefusal(sentence)).toBeUndefined();
  });

  it.each([
    undefined, null, 7, '', held, 'task is no longer running', 'Task is no longer running.', 'Error: Task changed',
    'Hermes did not confirm steering.', 'Hermes did not confirm steering (502). Check the current task before retrying.', 'Codex request timed out',
  ])('leaves any other text unknown (%s)', (message) => {
    expect(runRefusal(message)).toBeUndefined();
  });
});

describe('answers that came too late', () => {
  it('knows the exact sentences and nothing like them', () => {
    expect(isRequestSettled('Approval is no longer pending.')).toBe(true);
    expect(isRequestSettled('Claude question is no longer available')).toBe(true);
    for (const message of [undefined, 7, '', 'approval is no longer pending', 'Hermes did not confirm this approval.', 'Approval is still pending']) {
      expect(isRequestSettled(message)).toBe(false);
    }
  });
});
