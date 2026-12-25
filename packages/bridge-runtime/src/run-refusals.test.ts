import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isRequestSettled, runRefusal, sendRefusal, type RunRefusal } from '@clawket/agent-protocol';

/**
 * Everything the Bridge throws for `chat.steer` and `chat.abort` before it asks the Agent, read from its own
 * source. A sentence that changes or a new one fails here until `send-refusal.ts` knows it.
 */
const PLACES: readonly [file: string, from: string, to: string, Readonly<Record<string, RunRefusal>>][] = [
  ['codex/service.ts', "case 'chat.abort': {", 'await (run.desktop', {
    'Task changed or is still starting': 'run_changed',
    'This task is running in Codex on your computer. Stop it there.': 'run_in_app',
  }],
  ['codex/service.ts', "case 'chat.steer': {", 'await (run.desktop', {
    'Task is no longer running': 'run_over',
    'This task is running in Codex on your computer. Guide it there.': 'run_in_app',
  }],
  ['pi/service.ts', "case 'chat.abort': {", "live.rpc.request('abort')", { 'Task changed': 'run_changed' }],
  ['pi/service.ts', "case 'chat.steer': {", "live.rpc.request('steer'", { 'Task is no longer running': 'run_over' }],
  ['hermes/run-control.ts', 'async handleChatSteer(', 'await fetch(', {
    'Current-run steering is unavailable.': 'run_unsupported',
    'Invalid steering request.': 'run_unsupported',
    'This run is no longer accepting input.': 'run_over',
  }],
  ['claude-code/service.ts', "case 'chat.abort': {", 'await session.interrupt(', { 'Claude run is no longer active': 'run_over' }],
  ['claude-code/session.ts', 'async interrupt(', 'await ', { 'Claude run is no longer active': 'run_over' }],
  ['deepseek-harness/service.ts', "case 'chat.abort': {", "notify('session/cancel'", {
    'DeepSeek Harness is no longer working on this conversation': 'run_over',
    'DeepSeek Harness run is no longer active': 'run_over',
  }],
];

const ANSWERED = [
  'claude-code/interactions.ts', 'claude-code/service.ts', 'codex/service.ts', 'deepseek-harness/service.ts',
  'hermes/run-control.ts', 'pi/service.ts',
];

describe('sentences that refuse a guidance or a stop', () => {
  it.each(PLACES)('%s: %s', (file, from, to, expected) => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    expect(start, `${file} no longer has "${from}"`).toBeGreaterThan(-1);
    expect(end, `${file} no longer has "${to}"`).toBeGreaterThan(start);
    const thrown = [...source.slice(start, end).matchAll(/throw new \w+\((['"`])(.*?)\1\)/g)].map((match) => match[2]!);
    expect(Object.fromEntries(thrown.map((sentence) => [sentence, runRefusal(sentence)]))).toEqual(expected);
  });
});

describe('the sentence that refuses a message during a run', () => {
  it.each(['codex/service.ts', 'pi/service.ts'])('%s throws it only before the message is recorded', (file) => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const start = source.indexOf('  private prompt(');
    const recorded = source.indexOf('Object.defineProperty(', start);
    expect(start).toBeGreaterThan(-1);
    expect(recorded).toBeGreaterThan(start);
    const places = [...source.matchAll(/throw new Error\('(This session is busy\.[^']*)'\)/g)];
    expect(places.map(([, sentence]) => sendRefusal(sentence))).toEqual(['send_task_running', 'send_task_running']);
    expect(places.filter(({ index }) => index < start || index > recorded)).toEqual([]);
  });
});

describe('sentences that refuse an answer that came too late', () => {
  it.each(ANSWERED)('%s', (file) => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const thrown = [...source.matchAll(/throw new \w+\('([^']*(?:approval|question) is no longer [^']*)'\)/gi)].map((match) => match[1]!);
    expect(thrown.length, `${file} no longer refuses a late answer`).toBeGreaterThan(0);
    expect(thrown.filter((sentence) => !isRequestSettled(sentence))).toEqual([]);
  });
});
