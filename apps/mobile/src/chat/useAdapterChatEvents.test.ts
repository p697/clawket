import { act, renderHook } from '@testing-library/react-native';
import { preserveCompletedRunPresentation } from './historyMergePolicy';
import {
  createMockAdapter,
  type ConnectionDescriptor,
  type SessionDescriptor,
  type SessionUpdate,
} from '@clawket/agent-protocol';
import {
  mapAdapterChatMessage,
  mapAdapterSessionUpdate,
  useAdapterChatEvents,
} from './useAdapterChatEvents';

jest.mock('../i18n', () => ({
  __esModule: true,
  default: { t: (key: string) => key },
}));

const connection: ConnectionDescriptor = {
  id: 'connection-1',
  backendKind: 'openclaw',
  transportKind: 'relay',
  label: 'Preview',
  environment: 'preview',
  createdAt: 1,
  isFreeSlot: true,
};

const session: SessionDescriptor = {
  connectionId: connection.id,
  agentId: 'main',
  key: 'agent:main:main',
  kind: 'main',
  title: 'Main',
  updatedAt: 10,
  hasActiveRun: false,
  allowedActions: { rename: true, reset: true, delete: false, pin: true },
};

describe('mapAdapterChatMessage', () => {
  it.each(['unknown', 'running'] as const)('clears prior completion clocks when a gap reload merges reported %s into the active turn', status => {
    const user = { id: 'user', role: 'user' as const, text: 'inspect' };
    const recovered = mapAdapterChatMessage({ id: 'tool', role: 'tool', text: '', tool: { name: 'read', status, statusReported: true } })!;
    const live = { ...recovered, presentationRunId: 'run', toolStatus: 'success' as const, toolStartedAt: 100, toolFinishedAt: 200, toolDurationMs: 100 };
    const merged = preserveCompletedRunPresentation([user, live], [user, recovered], { live: true });
    expect(merged[1]).toMatchObject({ toolStatus: status, toolStatusReported: true });
    expect(merged[1].toolFinishedAt).toBeUndefined();
    expect(merged[1].toolDurationMs).toBeUndefined();
  });

  it('retains explicitly reported unknown history without treating it as a live start', () => {
    const message = mapAdapterChatMessage({ id: 'unknown', role: 'tool', text: '', tool: { name: 'read', status: 'unknown', statusReported: true, durationMs: 50, finishedAtMs: 200 } });
    expect(message)
      .toMatchObject({ toolStatus: 'unknown', toolStatusReported: true });
    expect(message?.toolDurationMs).toBeUndefined();
    expect(message?.toolFinishedAt).toBeUndefined();
  });
  it('preserves valid native turn identity for users, paragraphs and tools and rejects malformed metadata', () => {
    for (const role of ['user', 'assistant', 'tool'] as const) {
      expect(mapAdapterChatMessage({ id: role, role, text: '', turnId: 'native-turn' })?.turnId).toBe('native-turn');
      for (const turnId of ['', ' padded ', 'x'.repeat(257), 42]) {
        expect(mapAdapterChatMessage({ id: role, role, text: '', turnId } as any)?.turnId).toBeUndefined();
      }
    }
    const message = mapAdapterSessionUpdate({ type: 'tool_call', sessionKey: 'chat', runId: 'run',
      turnId: 'native-turn', inputMessageId: 'original', toolCallId: 'tool', title: 'exec' });
    expect(message).toMatchObject({ turnId: 'native-turn', inputMessageId: 'original', message: { turnId: 'native-turn' } });
  });

  it('preserves normalized history content in the existing UiMessage shape', () => {
    expect(mapAdapterChatMessage({
      id: 'message-1',
      role: 'user',
      text: 'Inspect this',
      timestampMs: 11,
      idempotencyKey: 'idem-1',
      skill: { id: 'review', name: 'Review' },
      attachments: [
        { type: 'image', mimeType: 'image/jpeg', uri: 'file:///one.jpg' },
        { type: 'image', mimeType: 'image/png', content: 'data:image/png;base64,two' },
        { type: 'image', mimeType: 'image/webp', content: 'three' },
        { type: 'file', mimeType: ' Text/Plain ', content: 'not-retained-by-ui', name: ' a.txt ' },
      ],
      provider: 'provider',
      model: 'model',
      usage: { input: 2, output: 3, cacheRead: 4, cacheWrite: 5, total: 14 },
    })).toEqual({
      id: 'message-1',
      role: 'user',
      text: 'Inspect this',
      userSkill: { id: 'review', name: 'Review' },
      idempotencyKey: 'idem-1',
      timestampMs: 11,
      imageUris: [
        'file:///one.jpg',
        'data:image/png;base64,two',
        'data:image/webp;base64,three',
      ],
      fileAttachments: [{ mimeType: 'text/plain', fileName: 'a.txt' }],
      modelLabel: 'provider/model',
      usage: {
        inputTokens: 2,
        outputTokens: 3,
        cacheReadTokens: 4,
        cacheWriteTokens: 5,
        totalTokens: 14,
      },
      toolName: undefined,
      toolStatus: undefined,
      toolSummary: undefined,
      toolArgs: undefined,
      toolDetail: undefined,
    });

    expect(mapAdapterChatMessage({
      id: 'tool-1',
      role: 'tool',
      text: '',
      tool: {
        name: 'read',
        status: 'success',
        callId: 'call-1',
        summary: 'Read file',
        input: { path: '/tmp/file' },
        output: { lines: 2 },
        durationMs: 50,
        startedAtMs: 100,
        finishedAtMs: 150,
      },
    })).toMatchObject({
      id: 'tool-1',
      toolName: 'read',
      toolStatus: 'success',
      toolSummary: 'Read file',
      toolArgs: '{\n  "path": "/tmp/file"\n}',
      toolDetail: '{\n  "lines": 2\n}',
      toolDurationMs: 50,
      toolStartedAt: 100,
      toolFinishedAt: 150,
    });
  });

  it('hides transport-only delivery mirrors and silent replies', () => {
    expect(mapAdapterChatMessage({
      id: 'mirror',
      role: 'assistant',
      text: 'Delivered',
      provider: 'openclaw',
      model: 'delivery-mirror',
    })).toBeNull();
    expect(mapAdapterChatMessage({
      id: 'silent',
      role: 'assistant',
      text: 'NO_REPLY',
    })).toBeNull();
  });
});

describe('mapAdapterSessionUpdate', () => {
  it.each([undefined, null, NaN, Infinity, -1, 0, 1e20, '900'])('retains receipt-time presentation for omitted or invalid final clock %j', timestampMs => {
    const update = mapAdapterSessionUpdate({
      type: 'run_finished', sessionKey: session.key, runId: 'legacy-final', stopReason: 'end_turn',
      message: { role: 'assistant', content: 'Done', timestampMs },
    } as any, { now: () => 1000 });
    expect(update.type).toBe('run_finished');
    if (update.type === 'run_finished') expect(update.finalMessage?.timestampMs).toBe(1000);
  });
  it('prefers reported step clocks and native run time over receipt time', () => {
    const options = { now: () => 90_000 };
    const start = mapAdapterSessionUpdate({ type: 'tool_call', sessionKey: session.key, runId: 'run', toolCallId: 'exec', title: 'exec',
      status: 'running', startedAtMs: 12_000 }, options);
    expect(start).toMatchObject({ message: { toolStartedAt: 12_000 } });
    const caughtUp = mapAdapterSessionUpdate({ type: 'tool_call', sessionKey: session.key, runId: 'run', toolCallId: 'done', title: 'exec',
      status: 'success', startedAtMs: 13_000 }, options);
    expect(caughtUp).toMatchObject({ message: { toolStartedAt: 13_000 } });
    const settled = mapAdapterSessionUpdate({ type: 'tool_call_update', sessionKey: session.key, runId: 'run', toolCallId: 'exec', status: 'error',
      startedAtMs: 12_000, finishedAtMs: 19_000, durationMs: 6_900 }, options);
    expect(settled).toMatchObject({ message: { toolStartedAt: 12_000, toolFinishedAt: 19_000, toolDurationMs: 6_900 } });
    const running = mapAdapterSessionUpdate({ type: 'tool_call_update', sessionKey: session.key, runId: 'run', toolCallId: 'exec', status: 'running',
      startedAtMs: 12_000, finishedAtMs: 19_000, durationMs: 6_900 }, options);
    if (running.type !== 'tool_call_update') throw new Error('Missing tool update');
    expect(running.message).toMatchObject({ toolStartedAt: 12_000 });
    expect(running.message.toolFinishedAt).toBeUndefined();
    expect(running.message).not.toHaveProperty('toolDurationMs');
  });

  it.each([undefined, null, 0, -1, 1.5, NaN, Infinity, 1e20, '12000'])('keeps receipt timing for an omitted or malformed step clock %j', value => {
    const options = { now: () => 90_000 };
    const start = mapAdapterSessionUpdate({ type: 'tool_call', sessionKey: session.key, runId: 'run', toolCallId: 'exec', title: 'exec', startedAtMs: value } as any, options);
    if (start.type !== 'tool_call') throw new Error('Missing tool call');
    expect(start.message.toolStartedAt).toBe(90_000);
    const settled = mapAdapterSessionUpdate({ type: 'tool_call_update', sessionKey: session.key, runId: 'run', toolCallId: 'exec', status: 'success',
      startedAtMs: value, finishedAtMs: value, durationMs: value === 0 ? -1 : value } as any, options);
    if (settled.type !== 'tool_call_update') throw new Error('Missing tool update');
    expect(settled.message.toolFinishedAt).toBe(90_000);
    expect(settled.message).not.toHaveProperty('toolStartedAt');
    expect(settled.message).not.toHaveProperty('toolDurationMs');
  });

  it('uses an authoritative final clock without retiming a cancellation notice', () => {
    const update = mapAdapterSessionUpdate({
      type: 'run_finished', sessionKey: session.key, runId: 'clock-final', stopReason: 'cancelled',
      message: { role: 'assistant', content: 'Partial reply', timestampMs: 900 },
    }, { now: () => 1000 });
    expect(update.type).toBe('run_finished');
    if (update.type === 'run_finished') {
      expect(update.finalMessage?.timestampMs).toBe(900);
      expect(update.systemMessage?.timestampMs).toBe(1000);
    }
  });
  const options = {
    now: () => 1_000,
    translate: (key: string) => `translated:${key}`,
  };

  it('maps a message outside any run, and leaves a silent or empty one without a row', () => {
    const map = (content: string) => mapAdapterSessionUpdate({
      type: 'agent_message', sessionKey: session.key, messageId: 'heartbeat-1', message: { role: 'assistant', content, provider: 'p', model: 'm' },
    }, options);
    expect(map('The disk is almost full.')).toEqual({
      type: 'agent_message',
      sessionKey: session.key,
      message: expect.objectContaining({
        id: 'final_heartbeat-1', role: 'assistant', text: 'The disk is almost full.', timestampMs: 1_000, modelLabel: 'p/m',
      }),
    });
    for (const nothing of ['NO_REPLY', '  ']) {
      expect(map(nothing)).toEqual({ type: 'agent_message', sessionKey: session.key, message: undefined });
    }
  });

  it('maps history and every run-stream lifecycle update without backend knowledge', () => {
    expect(mapAdapterSessionUpdate({
      type: 'history_reconciled',
      sessionKey: session.key,
      history: {
        key: session.key,
        messages: [
          { id: 'user-1', role: 'user', text: 'Hello' },
          { id: 'assistant-1', role: 'assistant', text: 'Hi' },
          { id: 'silent-1', role: 'assistant', text: 'NO_REPLY' },
        ],
        nextCursor: 'cursor-2',
        hasActiveRun: true,
      },
    }, options)).toMatchObject({
      type: 'history_reconciled',
      sessionKey: session.key,
      messages: [
        { id: 'user-1', role: 'user', text: 'Hello' },
        { id: 'assistant-1', role: 'assistant', text: 'Hi' },
      ],
      nextCursor: 'cursor-2',
      hasActiveRun: true,
    });

    expect(mapAdapterSessionUpdate({
      type: 'run_started',
      sessionKey: session.key,
      runId: 'run-1',
    }, options)).toEqual({
      type: 'run_started',
      sessionKey: session.key,
      runId: 'run-1',
      activeRunId: 'run-1',
      isSending: true,
      startedAtMs: 1_000,
    });

    expect(mapAdapterSessionUpdate({
      type: 'agent_message_chunk',
      sessionKey: session.key,
      runId: 'run-1',
      text: 'Hello',
    }, options)).toMatchObject({
      type: 'agent_message_chunk',
      activeRunId: 'run-1',
      isSending: true,
      visible: true,
      streamingMessage: {
        id: 'streaming',
        role: 'assistant',
        text: 'Hello',
        streaming: true,
      },
    });

    const silentChunk = mapAdapterSessionUpdate({
      type: 'agent_message_chunk',
      sessionKey: session.key,
      runId: 'run-1',
      text: 'NO_',
    }, options);
    expect(silentChunk).toMatchObject({
      type: 'agent_message_chunk',
      visible: false,
    });
    expect(silentChunk).not.toHaveProperty('streamingMessage');

    expect(mapAdapterSessionUpdate({
      type: 'agent_thought_chunk',
      sessionKey: session.key,
      runId: 'run-1',
      text: 'reasoning',
    }, options)).toMatchObject({
      type: 'agent_thought_chunk',
      text: 'reasoning',
      activeRunId: 'run-1',
      isSending: true,
    });

    const commentary = mapAdapterSessionUpdate({
      type: 'agent_commentary_chunk',
      sessionKey: session.key,
      runId: 'run-1',
      itemId: 'msg_1',
      text: 'Checking the folder.',
    }, options);
    expect(commentary).toEqual({
      type: 'agent_commentary_chunk',
      sessionKey: session.key,
      runId: 'run-1',
      itemId: 'msg_1',
      text: 'Checking the folder.',
      activeRunId: 'run-1',
      isSending: true,
    });

    expect(mapAdapterSessionUpdate({
      type: 'tool_call',
      sessionKey: session.key,
      runId: 'run-1',
      toolCallId: 'call-1',
      title: 'Read file',
      kind: 'read',
      rawInput: { path: '/tmp/a' },
    }, options)).toMatchObject({
      type: 'tool_call',
      merge: false,
      message: {
        id: 'toolcall_call-1',
        role: 'tool',
        toolName: 'read',
        toolStatus: 'running',
        toolSummary: 'Read file',
        toolStartedAt: 1_000,
      },
    });

    expect(mapAdapterSessionUpdate({
      type: 'tool_call_update',
      sessionKey: session.key,
      runId: 'run-1',
      toolCallId: 'call-1',
      status: 'success',
      rawOutput: { ok: true },
    }, options)).toMatchObject({
      type: 'tool_call_update',
      merge: true,
      message: {
        id: 'toolcall_call-1',
        toolStatus: 'success',
        toolDetail: '{\n  "ok": true\n}',
        toolFinishedAt: 1_000,
      },
    });

    for (const status of ['running', 'unknown', 'success', 'error'] as const) {
      const start = mapAdapterSessionUpdate({ type: 'tool_call', sessionKey: session.key, runId: 'run-1', toolCallId: status, title: 'Read file', status }, options);
      expect(start).toMatchObject({ message: { toolStatus: status, toolStatusReported: true } });
      if (start.type !== 'tool_call') throw new Error('Missing tool call');
      expect(start.message.toolStartedAt).toBe(status === 'running' ? 1_000 : undefined);
      expect(start.message.toolFinishedAt).toBeUndefined();
      const change = mapAdapterSessionUpdate({ type: 'tool_call_update', sessionKey: session.key, runId: 'run-1', toolCallId: status, status }, options);
      if (change.type !== 'tool_call_update') throw new Error('Missing tool update');
      expect(change.message.toolStatus).toBe(status);
      expect(change.message.toolFinishedAt).toBe(status === 'success' || status === 'error' ? 1_000 : undefined);
    }

    expect(mapAdapterSessionUpdate({
      type: 'run_finished',
      sessionKey: session.key,
      runId: 'run-1',
      stopReason: 'end_turn',
      message: { role: 'assistant', content: 'Done', provider: 'p', model: 'm' },
      usage: { input: 5, output: 7, total: 12 },
    }, options)).toMatchObject({
      type: 'run_finished',
      activeRunId: null,
      isSending: false,
      stopReason: 'end_turn',
      finalMessage: {
        id: 'final_run-1',
        role: 'assistant',
        text: 'Done',
        timestampMs: 1_000,
        modelLabel: 'p/m',
        usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
      },
    });

    expect(mapAdapterSessionUpdate({
      type: 'run_finished',
      sessionKey: session.key,
      runId: 'run-2',
      stopReason: 'cancelled',
    }, options)).toMatchObject({
      type: 'run_finished',
      activeRunId: null,
      isSending: false,
      systemMessage: {
        id: 'sys_abort_run-2',
        text: 'translated:Run aborted by user.',
      },
    });

    expect(mapAdapterSessionUpdate({
      type: 'run_finished',
      sessionKey: session.key,
      runId: 'silent-run',
      stopReason: 'end_turn',
      message: { role: 'assistant', content: 'NO_REPLY' },
    }, options)).toMatchObject({ finalMessage: undefined });
  });

  it.each([
    'Model authentication failed. Sign in again on your computer.',
    'The model account has insufficient credits or quota.',
    'The model is rate limited. Try again shortly.',
    "The agent couldn't complete this reply. Please try again.",
  ])('keeps the same localized terminal error identity in live and recovered history: %s', (text) => {
    const terminalMessage = {
      id: 'codex-turn-error:native-turn', role: 'system' as const,
      text, timestampMs: 900,
    };
    const live = mapAdapterSessionUpdate({
      type: 'run_finished', sessionKey: session.key, runId: 'bridge-run',
      stopReason: 'error', terminalMessage,
      message: { role: 'assistant', content: terminalMessage.text },
    }, options);
    const recovered = mapAdapterSessionUpdate({
      type: 'history_reconciled', sessionKey: session.key,
      history: { key: session.key, messages: [terminalMessage], hasActiveRun: false },
    }, options);
    expect(live).toMatchObject({ finalMessage: undefined, systemMessage: {
      ...terminalMessage, text: `translated:${terminalMessage.text}`,
    } });
    expect(recovered.type === 'history_reconciled' && recovered.messages[0]).toMatchObject({
      ...terminalMessage, text: `translated:${terminalMessage.text}`,
    });
    expect(mapAdapterChatMessage({ ...terminalMessage, role: 'assistant' }, options.translate)?.text)
      .toBe(terminalMessage.text);
    expect(mapAdapterChatMessage({ ...terminalMessage, role: 'user' }, options.translate)?.text)
      .toBe(terminalMessage.text);
    expect(mapAdapterChatMessage({ ...terminalMessage, text: 'Ordinary system prose' }, options.translate)?.text)
      .toBe('Ordinary system prose');
  });

  it('does not turn invalid terminal notices or successful turns into a failure row', () => {
    const base = { type: 'run_finished' as const, sessionKey: session.key, runId: 'bridge-run', stopReason: 'error' as const };
    for (const terminalMessage of [
      undefined,
      { id: '', role: 'system', text: 'Failed' },
      { id: 'notice', role: 'assistant', text: 'Failed' },
      { id: 'notice', role: 'system', text: '' },
      { id: 'x'.repeat(257), role: 'system', text: 'Failed' },
    ]) {
      expect(mapAdapterSessionUpdate({ ...base, terminalMessage } as SessionUpdate, options))
        .toMatchObject({ systemMessage: undefined });
    }
    expect(mapAdapterSessionUpdate({ ...base, stopReason: 'end_turn', terminalMessage: {
      id: 'notice', role: 'system', text: 'Failed',
    } }, options)).toMatchObject({ systemMessage: undefined });
    expect(mapAdapterSessionUpdate({ ...base, terminalMessage: {
      id: 'notice', role: 'system', text: 'Failed', timestampMs: NaN,
    } }, options)).toMatchObject({ systemMessage: { id: 'notice', timestampMs: 1_000 } });
  });

  it('maps compaction, approval, session, usage, system, and error updates', () => {
    expect(mapAdapterSessionUpdate({
      type: 'compaction',
      sessionKey: session.key,
      phase: 'start',
    }, options)).toMatchObject({ notice: 'translated:Compacting context...' });
    expect(mapAdapterSessionUpdate({
      type: 'compaction',
      sessionKey: session.key,
      phase: 'end',
    }, options)).toMatchObject({ notice: null });

    expect(mapAdapterSessionUpdate({
      type: 'approval_requested',
      sessionKey: session.key,
      approval: {
        kind: 'exec',
        id: 'approval-1',
        command: 'npm test',
        cwd: '/workspace',
        expiresAtMs: 2_000,
      },
    }, options)).toMatchObject({
      type: 'approval_requested',
      message: {
        id: 'approval_approval-1',
        role: 'system',
        timestampMs: 1_000,
        approval: {
          id: 'approval-1',
          command: 'npm test',
          cwd: '/workspace',
          expiresAtMs: 2_000,
          status: 'pending',
        },
      },
    });

    const plugin = { kind: 'plugin' as const, id: 'plugin:1', pluginId: null, title: 'Send an email', expiresAtMs: 2_000 };
    expect(mapAdapterSessionUpdate({ type: 'approval_requested', sessionKey: 'main', approval: {
      ...plugin, description: 'To two people', detail: 'Subject: Hello', decisions: ['allow-once', 'deny'],
    } }, options)).toMatchObject({ message: {
      id: 'approval_plugin:1',
      role: 'system',
      timestampMs: 1_000,
      approval: {
        kind: 'plugin',
        id: 'plugin:1',
        command: 'Send an email\n\nSubject: Hello',
        category: 'permissions',
        reason: 'To two people',
        decisions: ['allow-once', 'deny'],
        expiresAtMs: 2_000,
        status: 'pending',
      },
    } });
    expect(mapAdapterSessionUpdate({ type: 'approval_requested', approval: plugin }, options))
      .toMatchObject({ message: { approval: { command: 'Send an email', reason: undefined, decisions: undefined } } });

    const pairUpdate: SessionUpdate = {
      type: 'approval_requested',
      approval: {
        kind: 'pair',
        id: 'pair-1',
        target: 'device',
        displayName: 'Phone',
        platform: 'ios',
        receivedAtMs: 900,
      },
    };
    expect(mapAdapterSessionUpdate(pairUpdate, options)).toMatchObject({
      type: 'approval_requested',
      approval: pairUpdate.approval,
      message: {
        id: 'approval_pair-1',
        role: 'system',
        timestampMs: 900,
        approval: {
          kind: 'pair',
          id: 'pair-1',
          target: 'device',
          displayName: 'Phone',
          platform: 'ios',
          receivedAtMs: 900,
          status: 'pending',
        },
      },
    });

    expect(mapAdapterSessionUpdate({
      type: 'pairing_required',
      requestId: 'self-request',
    }, options)).toEqual({ type: 'pairing_required', requestId: 'self-request' });
    expect(mapAdapterSessionUpdate({
      type: 'pairing_resolved',
      requestId: 'self-request',
      decision: 'approved',
    }, options)).toEqual({
      type: 'pairing_resolved',
      requestId: 'self-request',
      decision: 'approved',
    });

    expect(mapAdapterSessionUpdate({
      type: 'approval_resolved',
      approvalId: 'approval-1',
      decision: 'deny',
    }, options)).toEqual({
      type: 'approval_resolved',
      approvalId: 'approval-1',
      decision: 'deny',
      status: 'denied',
      messageId: 'approval_approval-1',
    });
    expect(mapAdapterSessionUpdate({
      type: 'approval_resolved',
      approvalId: 'approval-2',
      decision: 'expired',
    }, options)).toMatchObject({ status: 'expired' });
    expect(mapAdapterSessionUpdate({
      type: 'approval_resolved',
      approvalId: 'pair-2',
      decision: 'approved',
      kind: 'pair',
      target: 'node',
    }, options)).toMatchObject({
      kind: 'pair',
      target: 'node',
      status: 'allowed',
    });

    expect(mapAdapterSessionUpdate({
      type: 'session_info_update',
      session: { key: session.key, title: 'Renamed', hasActiveRun: true },
    }, options)).toEqual({
      type: 'session_info_update',
      session: { key: session.key, title: 'Renamed', hasActiveRun: true },
    });
    expect(mapAdapterSessionUpdate({
      type: 'usage_update',
      sessionKey: session.key,
      contextUsed: 4,
      contextWindow: 10,
      costToday: 0.25,
    }, options)).toEqual({
      type: 'usage_update',
      sessionKey: session.key,
      contextUsed: 4,
      contextWindow: 10,
      costToday: 0.25,
    });
    expect(mapAdapterSessionUpdate({
      type: 'system_event',
      sessionKey: session.key,
      kind: 'command_ack',
      text: 'Model switched',
      timestampMs: 800,
    }, options)).toMatchObject({
      type: 'system_event',
      message: {
        id: 'system_command_ack_800',
        role: 'system',
        text: 'Model switched',
        timestampMs: 800,
      },
    });
    expect(mapAdapterSessionUpdate({
      type: 'error',
      sessionKey: session.key,
      runId: 'run-1',
      code: 'server',
      message: 'Boom',
    }, options)).toMatchObject({
      type: 'error',
      code: 'server',
      errorMessage: 'Boom',
      message: {
        id: 'error_run-1_1000',
        role: 'system',
        text: 'Boom',
        timestampMs: 1_000,
      },
    });
  });
});

describe('useAdapterChatEvents', () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it.each(['codex', 'openclaw', 'hermes', 'claude-code', 'pi'] as const)(
    'describes %s cancellation without changing the other backends',
    async (backendKind) => {
      const adapter = createMockAdapter({
        connection: { ...connection, backendKind },
        sessions: [session],
        timeline: [{
          atMs: 10,
          update: {
            type: 'run_finished',
            sessionKey: session.key,
            runId: 'cancelled-run',
            stopReason: 'cancelled',
          },
        }],
      });
      const onUpdate = jest.fn();
      const { unmount } = renderHook(() => useAdapterChatEvents({ adapter, onUpdate, now: () => 123 }));
      await act(async () => { await adapter.connect(); });
      act(() => adapter.replayTimeline());

      expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
        type: 'run_finished',
        activeRunId: null,
        isSending: false,
        stopReason: 'cancelled',
        systemMessage: {
          id: 'sys_abort_cancelled-run',
          role: 'system',
          text: backendKind === 'codex'
            ? 'Reply stopped. Commands already running may continue.'
            : 'Run aborted by user.',
          timestampMs: 123,
        },
      }));
      unmount();
      adapter.disconnect();
    },
  );

  it('does not show a stopped notice for a completed Codex reply', async () => {
    const adapter = createMockAdapter({
      connection: { ...connection, backendKind: 'codex' },
      sessions: [session],
      timeline: [{
        atMs: 10,
        update: {
          type: 'run_finished',
          sessionKey: session.key,
          runId: 'completed-run',
          stopReason: 'end_turn',
          message: { role: 'assistant', content: 'Done' },
        },
      }],
    });
    const onUpdate = jest.fn();
    const { unmount } = renderHook(() => useAdapterChatEvents({ adapter, onUpdate }));
    await act(async () => { await adapter.connect(); });
    act(() => adapter.replayTimeline());

    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
      finalMessage: expect.objectContaining({ text: 'Done' }),
      systemMessage: undefined,
    }));
    unmount();
    adapter.disconnect();
  });

  it('subscribes to state, sessions, and mapped update events and cleans them up', async () => {
    const adapter = createMockAdapter({
      connection,
      sessions: [session],
      timeline: [{
        atMs: 10,
        update: {
          type: 'system_event',
          sessionKey: session.key,
          kind: 'connection',
          text: 'Reconnected',
          timestampMs: 10,
        },
      }],
    });
    const onState = jest.fn();
    const onSessions = jest.fn();
    const firstOnUpdate = jest.fn();
    const secondOnUpdate = jest.fn();

    const { rerender, unmount } = renderHook(
      ({ onUpdate }: { onUpdate: typeof firstOnUpdate }) => useAdapterChatEvents({
        adapter,
        onState,
        onSessions,
        onUpdate,
        now: () => 123,
      }),
      { initialProps: { onUpdate: firstOnUpdate } },
    );

    expect(onState).toHaveBeenCalledWith('idle');
    await act(async () => {
      await adapter.connect();
    });
    expect(onState.mock.calls).toEqual([
      ['idle'],
      ['connecting', undefined],
      ['handshaking', undefined],
      ['ready', undefined],
    ]);

    await act(async () => {
      await adapter.createSession?.('main', { title: 'Second' });
    });
    expect(onSessions).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ title: 'Second' }),
    ]));

    act(() => adapter.replayTimeline());
    expect(firstOnUpdate).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system_event',
      message: expect.objectContaining({ text: 'Reconnected' }),
    }));

    rerender({ onUpdate: secondOnUpdate });
    act(() => {
      adapter.resetTimeline();
      adapter.replayTimeline();
    });
    expect(firstOnUpdate).toHaveBeenCalledTimes(1);
    expect(secondOnUpdate).toHaveBeenCalledTimes(1);

    unmount();
    act(() => {
      adapter.disconnect();
      adapter.resetTimeline();
      adapter.replayTimeline();
    });
    expect(onState).toHaveBeenCalledTimes(4);
    expect(secondOnUpdate).toHaveBeenCalledTimes(1);
  });
});


it('does not pass session-list evidence to chat content or transport confirmation handlers', () => {
  const adapter = createMockAdapter({ connection, sessions: [session], timeline: [
    { atMs: 0, update: { type: 'session_activity_update', activity: { key: session.key, state: 'running' } } },
  ] });
  const onUpdate = jest.fn();
  const view = renderHook(() => useAdapterChatEvents({ adapter, onUpdate }));
  act(() => adapter.replayTimeline()); expect(onUpdate).not.toHaveBeenCalled(); view.unmount();
});
