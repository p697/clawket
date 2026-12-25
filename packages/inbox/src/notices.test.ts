import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { failureOf } from './notices';

const REPOSITORY = join(__dirname, '../../..');
/** The 3.x clients translate the same rows. A sentence that changes there must change here. */
const listed = [...readFileSync(join(REPOSITORY, 'apps/mobile/src/chat/agentSystemNotice.ts'), 'utf8').matchAll(/^ {4}case (['"])(.*)\1:$/gm)].map(
  (match) => match[2]!,
);
/** Rows that say something else than how a reply ended. */
const OTHERS = ['Session reset', 'Context compacted', 'The Agent carried on after the Gateway restarted', 'System message'];

it('knows every sentence with which a source says that a reply failed', () => {
  const codes = new Map(listed.map((text) => [text, failureOf({ role: 'system', text }, 'Codex')?.say]));
  expect([...codes].filter(([, code]) => !code).map(([text]) => text)).toEqual(OTHERS);
  expect(codes.size).toBe(11);
  console.log(`${codes.size - OTHERS.length} failure sentences have a phrase`);
});

it('takes the sentence only from a system row, and names the Agent that needs a sign-in', () => {
  const text = listed.find((sentence) => sentence.startsWith('Claude Code on your computer'))!;
  expect(failureOf({ role: 'system', text }, 'Claude Code')).toEqual({ say: 'stop.signIn', with: { agent: 'Claude Code' } });
  expect(failureOf({ role: 'assistant', text }, 'Claude Code')).toBeUndefined();
});
