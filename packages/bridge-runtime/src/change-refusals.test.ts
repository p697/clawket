import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { changeRefusal, type ChangeRefusal } from '@clawket/agent-protocol';

/**
 * Everything the Bridge throws for a change of a conversation before it makes the change, read from its own
 * source. A sentence that changes or a new one fails here until `change-refusal.ts` knows it, or this list says
 * that it needs no name: `undefined` is a request the app never makes, or a Bridge that is just stopping.
 */
const PLACES: readonly [file: string, from: string, to: string, Readonly<Record<string, ChangeRefusal | undefined>>][] = [
  ['codex/service.ts', "case 'sessions.create': {", "request('thread/fork'", {
    'Invalid title': undefined,
    'Project is unavailable; refresh the project list': 'change_folder_gone',
    'Wait for this task to finish before branching': 'change_busy',
    'Source conversation is unavailable or still running': 'change_busy',
    'Project session limit reached': 'change_full',
  }],
  ['codex/service.ts', '  private create(', 'this.records.push(', { 'Project session limit reached': 'change_full' }],
  ['codex/service.ts', "case 'sessions.archive': ", "'thread/archive'", {
    'Choose an existing conversation to archive or restore': 'change_not_here',
    'Wait for this task to finish before archiving': 'change_busy',
  }],
  ['codex/service.ts', "case 'sessions.reset': case 'sessions.delete': ", "'thread/archive'", {
    'Native conversation metadata is read-only': 'change_not_here',
    'Stop the task and wait for it to finish first': 'change_busy',
  }],
  ['claude-code/service.ts', "case 'sessions.create': ", 'await forkSession(', {
    'A Claude branch keeps its original project': undefined,
    'The selected Claude project no longer exists': 'change_folder_gone',
  }],
  ['claude-code/service.ts', 'private requireRoom(): void {', '\n  }', { 'Claude conversation limit reached': 'change_full' }],
  ['claude-code/service.ts', "case 'sessions.rename': ", 'record.title = title', {
    'Native conversation titles are managed in Claude': 'change_not_here',
  }],
  ['claude-code/service.ts', "case 'sessions.reset': case 'sessions.delete': ", 'await this.releaseSession(', {
    'Native conversations cannot be reset or deleted here': 'change_not_here',
    'Stop the Claude task before changing this conversation': 'change_busy',
  }],
  ['pi/service.ts', '  private create(', 'writeFileSync(', {
    'Project session limit reached': 'change_full',
    'Native session is no longer available': 'change_not_here',
  }],
  ['pi/service.ts', "case 'sessions.rename': ", "request('set_session_name'", {
    'Wait for this task to finish': 'change_busy',
    'Invalid session name': undefined,
  }],
  ['pi/service.ts', "case 'sessions.reset': case 'sessions.delete': ", 'await live.rpc.stop()', {
    'Stop the task before changing this session': 'change_busy',
    'Keep at least one project session': 'change_not_here',
  }],
  ['pi/service.ts', "case 'models.list': case 'models.select': ", "request('set_model'", {
    'Select a model for a session': undefined,
    'Stop the task before changing its model': 'change_busy',
  }],
  ['codex/service.ts', "if (frame.method !== 'models.list') {", 'await this.nativeSettings(r, patch)', {
    'Wait for this task to finish before changing its settings': 'change_busy',
    'Choose an available model for this session': 'change_choice_gone',
    'This model does not support that reasoning level': 'change_choice_gone',
    'This provider does not advertise a supported Fast mode': 'change_not_here',
    'This model does not offer the requested speed': 'change_not_here',
    'Choose whether Fast mode is enabled': undefined,
    'This model does not offer Fast mode': 'change_not_here',
  }],
  ['claude-code/service.ts', "case 'models.select': ", 'await session.setModel(', {
    'Choose a conversation before changing its Claude model': undefined,
    'Claude model changes are session scoped': undefined,
  }],
  ['claude-code/session.ts', 'async setModel(', 'await this.runner!.setModel(', {
    'Wait for Claude to finish before changing models': 'change_busy',
    'Unsupported Claude model': 'change_choice_gone',
  }],
  ['deepseek-harness/service.ts', 'private async selectModel(', 'await this.choose(', {
    'DeepSeek Harness model changes apply to one conversation': undefined,
  }],
  // Its levels go out with the message.
  ['deepseek-harness/service.ts', 'private async choose(', 'await this.setOption(', {
    'Wait for DeepSeek Harness to finish before changing models': 'change_busy',
    'DeepSeek Harness has not reported its usual thinking level yet. Choose a level instead.': undefined,
    'This thinking level is not available for this DeepSeek Harness model': undefined,
  }],
  ['deepseek-harness/models.ts', 'export function dshModelValue(', '\n}', {
    'This DeepSeek Harness model is not available on the computer': 'change_choice_gone',
  }],
  ['local-model/server.ts', "case 'models.select':", 'await this.conversation.select(', { 'Invalid model ID': undefined }],
  ['local-model/conversation.ts', 'async select(', 'this.saved.selected = endpointId', {
    'Wait for the current operation before switching models': 'change_busy',
    'Unknown configured model': 'change_choice_gone',
    'Local model bridge is stopped': undefined,
    'Configured model is unavailable': 'change_choice_gone',
  }],
  // What Hermes itself answers is its own text, and proves nothing.
  ['hermes/commands.ts', 'async setHermesModel(', 'await this.executeModelCommand(', {
    'Hermes bridge supports global model switching only.': undefined,
    'model.set requires a model.': undefined,
  }],
  ['deepseek-harness/service.ts', "case 'sessions.create': ", 'this.store.records.push(', {
    'DeepSeek Harness conversations cannot be branched yet': undefined,
    'The selected folder no longer exists on the computer': 'change_folder_gone',
  }],
  ['deepseek-harness/service.ts', "case 'sessions.delete': ", 'this.store.save()', {
    'Conversations that exist on the computer are managed in DeepSeek Harness': 'change_not_here',
  }],
];

describe('sentences that refuse a change of a conversation', () => {
  it.each(PLACES)('%s: %s', (file, from, to, expected) => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    expect(start, `${file} no longer has "${from}"`).toBeGreaterThan(-1);
    expect(end, `${file} no longer has "${to}"`).toBeGreaterThan(start);
    const thrown = [...source.slice(start, end).matchAll(/(?:throw new \w+|this\.makeRoom)\((['"`])(.*?)\1\)/g)].map((match) => match[2]!);
    expect(thrown.length).toBeGreaterThan(0);
    expect(Object.fromEntries(thrown.map((sentence) => [sentence, changeRefusal(sentence)]))).toEqual(expected);
  });

  it('says nothing of any other text', () => {
    expect([undefined, '', 'Request timed out', 'Codex exited', 'wait for this task to finish'].map(changeRefusal))
      .toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(changeRefusal('label already in use: an invented name')).toBe('change_name_taken');
  });
});
