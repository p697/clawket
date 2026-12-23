import { describe, expect, it } from 'vitest';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { lastVisiblePreview } from '../session-preview.js';
import { claudeHistory, claudeHistoryModel } from './history.js';

const message = (type: SessionMessage['type'], uuid: string, content: unknown): SessionMessage => ({
  type, uuid, session_id: 'fixture', parent_tool_use_id: null, parent_agent_id: null, message: { content },
});

describe('Claude native history', () => {
  it('recovers the latest main-session model while excluding subagents, tool output and synthetic replies', () => {
    const model = (uuid: string, value: unknown) => ({ ...message('assistant', uuid, []), message: { model: value, content: [] } });
    expect(claudeHistoryModel([
      model('old', 'claude-old'), model('new', 'claude-new'),
      { ...model('child', 'claude-child'), parent_tool_use_id: 'tool' },
      { ...model('sidechain', 'claude-child'), isSidechain: true } as SessionMessage,
      model('synthetic', '<synthetic>'), model('invalid', 42),
      message('user', 'tool-output', [{ type: 'tool_result', content: 'claude-other' }]),
    ])).toBe('claude-new');
  });

  it('shows a fixed sign-in notice for Claude’s synthetic signed-out replies, keeping other replies verbatim', () => {
    const synthetic = (uuid: string, text: string, model = '<synthetic>') => ({ ...message('assistant', uuid, []),
      timestamp: '2026-12-02T00:45:00.000Z', message: { model, content: [{ type: 'text', text }] } }) as SessionMessage;
    const rows = claudeHistory([
      synthetic('expired', 'Failed to authenticate: OAuth session expired and could not be refreshed'),
      synthetic('logged-out', 'Not logged in · Please run /login'),
      synthetic('quoted', 'Failed to authenticate is what the log said', 'claude-opus-5-5'),
      synthetic('overloaded', 'API Error: overloaded'),
    ]);
    expect(rows.map(row => [row.id, row.role])).toEqual([
      ['claude-signed-out:expired', 'system'], ['claude-signed-out:logged-out', 'system'],
      ['quoted:text:0', 'assistant'], ['overloaded:text:0', 'assistant'],
    ]);
    expect(rows[0]).toMatchObject({ text: expect.stringContaining('claude auth login'), timestampMs: Date.parse('2026-12-02T00:45:00.000Z') });
  });

  it('uses only native-completed model switches, and withdraws stale evidence after an unknown switch', () => {
    const prior = { ...message('assistant', 'reply', []), message: { model: 'claude-prior', content: [] } };
    const switched = message('user', 'switch', '<local-command-stdout>Set model to `sonnet (claude-next)`</local-command-stdout>');
    expect(claudeHistoryModel([prior, switched])).toBe('claude-prior');
    const command = message('user', 'command', '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>sonnet</command-args>');
    expect(claudeHistoryModel([prior, command, { ...switched, isCompletedLocalCommand: true } as SessionMessage])).toBe('sonnet');
    const unknown = message('user', 'unknown', '<local-command-stdout>Set model to Unknown display name</local-command-stdout>');
    expect(claudeHistoryModel([prior, { ...unknown, isCompletedLocalCommand: true } as SessionMessage])).toBeUndefined();
  });

  it('omits native model-switch envelopes while preserving human discussion of commands', () => {
    const text = 'Explain <command-name>/model</command-name> please';
    expect(claudeHistory([
      message('user', 'switch', '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>sonnet</command-args>'),
      message('user', 'status', '<local-command-stdout>Set model to `sonnet (claude-sonnet-5)`</local-command-stdout>'),
      message('user', 'interrupted', [{ type: 'text', text: '[Request interrupted by user for tool use]' }]),
      message('user', 'interrupted-text', '[Request interrupted by user]'),
      message('user', 'task', '<task-notification>\n<task-id>b1</task-id>\n<status>failed</status>\n<summary>Background command failed</summary>\n</task-notification>'),
      message('user', 'image-note', '[Image: original 1206x2622, displayed at 920x2000. Multiply coordinates by 1.31 to map to original image.]'),
      message('user', 'image-note-block', [{ type: 'text', text: '[Image: original 800x600, displayed at 400x300. Multiply coordinates by 2 to map to original image.]' }]),
      message('user', 'human', text),
    ])).toEqual([{ id: 'human', role: 'user', text }]);
    const mentioned = 'What does "[Image: original 1206x2622, displayed at 920x2000." mean?';
    expect(claudeHistory([message('user', 'mentioned', mentioned)])).toEqual([{ id: 'mentioned', role: 'user', text: mentioned }]);
    const quoted = 'Why did <task-notification> appear?';
    expect(claudeHistory([message('user', 'quoted', quoted)])).toEqual([{ id: 'quoted', role: 'user', text: quoted }]);
  });
  it('preserves text exactly and reconciles tools without rendering their results as human messages', () => {
    const rows = claudeHistory([
      message('user', 'user', '  inspect\n'),
      message('assistant', 'tool', [{ type: 'tool_use', id: 'call', name: 'Read', input: { file_path: 'README.md' } }]),
      message('user', 'result', [{ type: 'tool_result', tool_use_id: 'call', content: 'file content', is_error: false }]),
      message('assistant', 'answer', [{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: '\nDone.\n' }]),
    ]);
    expect(rows.map(row => [row.role, row.text])).toEqual([['user', '  inspect\n'], ['tool', ''], ['assistant', '\nDone.\n']]);
    expect(rows[1]).toMatchObject({ id: 'toolcall_call', tool: { callId: 'call', status: 'success', output: 'file content' } });
  });

  it('leaves unfinished tools unknown and ignores duplicate frames, subagents and orphan results', () => {
    const tool = message('assistant', 'one', [{ type: 'tool_use', id: 'call', name: 'Bash', input: {} }]);
    const rows = claudeHistory([tool, tool,
      { ...message('assistant', 'child', 'subagent text'), parent_tool_use_id: 'call' },
      message('user', 'orphan', [{ type: 'tool_result', tool_use_id: 'not-on-page', content: 'result' }]),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].tool?.status).toBe('unknown');
  });

  it('keeps each native entry clock and never invents one', () => {
    const at = (entry: SessionMessage, timestamp: unknown) => ({ ...entry, timestamp }) as SessionMessage;
    const rows = claudeHistory([
      at(message('user', 'question', 'hello'), '2026-09-27T07:32:38.608Z'),
      at(message('assistant', 'call', [{ type: 'tool_use', id: 'c', name: 'Bash', input: {} }]), '2026-09-27T07:32:40.000Z'),
      at(message('assistant', 'answer', [{ type: 'text', text: 'hi' }]), '2026-09-27T07:32:41.500Z'),
      at(message('assistant', 'broken', [{ type: 'text', text: 'no clock' }]), 'not a date'),
      message('assistant', 'missing', [{ type: 'text', text: 'no field' }]),
    ]);
    expect(rows.map(row => row.timestampMs)).toEqual([
      Date.parse('2026-09-27T07:32:38.608Z'),
      Date.parse('2026-09-27T07:32:40.000Z'),
      Date.parse('2026-09-27T07:32:41.500Z'),
      undefined,
      undefined,
    ]);
    expect(rows[3]).not.toHaveProperty('timestampMs');
  });

  it('marks denied or failed tool results as errors and bounds their display output', () => {
    const rows = claudeHistory([
      message('assistant', 'call', [{ type: 'tool_use', id: 'x', name: 'Write', input: {} }]),
      message('user', 'result', [{ type: 'tool_result', tool_use_id: 'x', content: 'x'.repeat(40_000), is_error: true }]),
    ]);
    expect(rows[0].tool?.status).toBe('error');
    expect(rows[0].tool?.output).toHaveLength(32_000);
  });

  describe('system-written user rows', () => {
    const REMINDER = '<system-reminder>\nAnother conversation finished.\n</system-reminder>';
    const said = (uuid: string, text: string, stop: string | null = 'end_turn') => ({ ...message('assistant', uuid, []),
      message: { id: `api-${uuid}`, model: 'claude-test', stop_reason: stop, content: [{ type: 'text', text }] } });
    const call = (uuid: string) => ({ ...message('assistant', uuid, []),
      message: { id: `api-${uuid}`, model: 'claude-test', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: uuid, name: 'Bash', input: {} }] } });
    const shape = (rows: SessionMessage[]) => claudeHistory(rows).map(row => [row.id, ...(row.startsTurn ? ['starts'] : [])].join(' '));

    it.each([
      ['a task notification', '<task-notification>\n<task-id>t</task-id>\n</task-notification>'],
      ['a task notification with a trailing reminder', `<task-notification>\n<task-id>t</task-id>\n</task-notification>\n${REMINDER}`],
      ['a side-session event behind reminders', `${REMINDER}\n${REMINDER}\n<side-sessions-event>Nothing is running.</side-sessions-event>`],
      ['a CI event', '<ci-monitor-event>checks passed</ci-monitor-event>'],
      ['a message from another conversation', `${REMINDER}\n<cross-session-message from="other">Done.</cross-session-message>`],
      ['a bare reminder', REMINDER],
    ])('hides %s and starts a turn with the reply it woke', (_, text) => {
      expect(shape([
        message('user', 'ask', 'Add a filter'), call('c1'), said('first', 'Added.'),
        message('user', 'wake', text), call('c2'), said('second', 'Also updated.'),
      ])).toEqual(['ask', 'toolcall_c1', 'first:text:0', 'toolcall_c2 starts', 'second:text:0']);
    });

    it('trusts the native origin over the wording', () => {
      const from = (kind: string, text: string) => ({ ...message('user', kind, text), origin: { kind } }) as SessionMessage;
      expect(shape([from('task-notification', 'Background work ended')])).toEqual([]);
      const pasted = '<task-notification>why do I see this?</task-notification>';
      expect(claudeHistory([from('human', pasted)])).toEqual([{ id: 'human', role: 'user', text: pasted }]);
    });

    it('hides compaction summaries and native meta rows', () => {
      const row = (uuid: string, text: string, flags: object) => ({ ...message('user', uuid, text), ...flags }) as SessionMessage;
      expect(shape([
        row('summary', '<artifact-content-authored-by-others/>\nThe summarized conversation included artifacts.', { isCompactSummary: true, is_meta: true }),
        row('older', 'This session is being continued from a previous conversation.', { isCompactSummary: true }),
        row('meta', '<local-command-caveat>generated</local-command-caveat>', { isMeta: true }),
      ])).toEqual([]);
    });

    it('keeps what the person wrote after a client-added block, and text that only mentions one', () => {
      const mentioned = 'Why does <system-reminder>x</system-reminder> appear?';
      expect(claudeHistory([
        message('user', 'joined', `${REMINDER}\n\nAdd a filter`),
        message('user', 'blocks', [{ type: 'text', text: REMINDER }, { type: 'text', text: '  Add a sort\n' }]),
        message('user', 'viewing', '<artifact-view-context>page</artifact-view-context>\nMake it blue'),
        message('user', 'mentioned', mentioned),
      ]).map(row => row.text)).toEqual(['Add a filter', '  Add a sort\n', 'Make it blue', mentioned]);
    });

    it('starts a turn after a finished reply even when the SDK omits the row that woke Claude', () => {
      expect(shape([message('user', 'ask', 'Go'), said('first', 'Done.'), said('second', 'One more thing.')]))
        .toEqual(['ask', 'first:text:0', 'second:text:0 starts']);
    });

    it('separates replies around a notice when an older client recorded no stop reason', () => {
      expect(shape([message('user', 'ask', 'Go'), said('first', 'Done.', null),
        message('user', 'wake', '<task-notification>\n<task-id>t</task-id>\n</task-notification>'), said('second', 'Updated.', null)]))
        .toEqual(['ask', 'first:text:0', 'second:text:0 starts']);
    });

    it('does not split one turn', () => {
      const blocks = said('one', 'Part one.');
      expect(shape([
        message('user', 'ask', 'Go'),
        said('note', 'Looking first.', 'tool_use'), call('c1'),
        message('user', 'queued', '<task-notification>\n<task-id>t</task-id>\n</task-notification>'), call('c2'),
        said('error', 'API Error: overloaded', 'stop_sequence'),
        blocks, { ...blocks, uuid: 'two' },
        message('user', 'again', 'Next'), said('last', 'Sure.'),
      ])).toEqual(['ask', 'note:text:0', 'toolcall_c1', 'toolcall_c2', 'error:text:0', 'one:text:0', 'two:text:0', 'again', 'last:text:0']);
    });

    it('never previews a system-written row', () => {
      expect(lastVisiblePreview(claudeHistory([
        message('user', 'ask', 'Go'), said('first', 'Done.'),
        message('user', 'wake', `${REMINDER}\n<side-sessions-event>Nothing is running.</side-sessions-event>`),
      ]))?.preview).toBe('Done.');
    });
  });
});
