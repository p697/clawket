import { claudeEnvironment } from './environment.js';
import { ClaudeFault } from './errors.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { posix } from 'node:path';
import { query, type Options, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { PromptInput, SessionUpdate } from '@clawket/agent-protocol';
import { ClaudeInteractions } from './interactions.js';
import { claudeModelId } from './models.js';
import { applyChoice, ClaudeChoiceRefused, type ClaudeChoice } from './model-choice.js';
import { claudeSignedOutNotice } from './history.js';

/**
 * macOS asks at the computer before a new executable may read these folders,
 * and the process waits in that prompt: nobody can answer it from the phone.
 */
export function macProtectedFolder(cwd: string, home = homedir(), platform: string = process.platform): boolean {
  if (platform !== 'darwin') return false;
  // macOS paths are POSIX whatever host evaluates this.
  return ['Documents', 'Desktop', 'Downloads'].some(name => cwd === posix.join(home, name) || cwd.startsWith(posix.join(home, name) + '/'));
}

type SessionOptions = {
  key: string;
  cwd: string;
  executable: string;
  /** Clawket's own version, named to Claude Code as the client. */
  clientVersion?: string;
  /** Only a durably mapped session with freshly verified ownership may be supplied here. */
  resume?: string;
  sessionId?: string;
  model?: string;
  /** Thinking level; absent leaves it to Claude Code, null is the model's own default. */
  effort?: string | null;
  /** QA can disable settings; product callers retain native user/project/local settings. */
  settingSources?: Options['settingSources'];
  tools?: Options['tools'];
};
type Run = { id: string; messageId: string; text: string; started: number; cancelling: boolean; toolIds: Set<string>; model?: string; keyframeAt: number;
  /** Native message whose turn failed because Claude Code is signed out on the computer. */
  signedOut?: string };
/**
 * Reply text travels as deltas, and nothing between here and the phone buffers
 * them: a phone that reconnects in the middle of a reply appended the next
 * deltas to the text it had before the gap and showed the reply with a piece
 * missing until the turn ended. Every so often the whole reply so far is sent
 * in place of a delta, so any loss repairs itself within that interval.
 */
const KEYFRAME_MS = 1_500;
/** Beyond this the whole text is too much to repeat; the finished reply still carries all of it. */
const KEYFRAME_MAX_CHARS = 64_000;
/** The reply has ended; the native process is still closing that turn. */
type Closing = { messageId: string; text: string; timestampMs: number; timer: ReturnType<typeof setTimeout> };
/**
 * Claude Code reports a turn's result only after a further model call that
 * summarises the turn: 4–5 s after the last word on a good connection, 10–28 s
 * on a poor one (2.1.319, owner's Mac, 2026-11-22). The reply itself is over
 * when its last message ends with `end_turn`, so the phone's run ends there.
 * A result that never arrives must not hold the process as busy for ever.
 */
const CLOSING_LIMIT_MS = 120_000;

export function claudePromptContent(input: PromptInput): SDKUserMessage['message']['content'] {
  if (typeof input.text !== 'string' || input.text.length > 200_000 || !input.text.trim() && !input.attachments?.length) {
    throw new ClaudeFault('A Claude message must contain text or an image');
  }
  const parts: Exclude<SDKUserMessage['message']['content'], string> = [];
  if (input.text) parts.push({ type: 'text', text: input.text });
  let bytes = 0;
  if ((input.attachments?.length ?? 0) > 4) throw new ClaudeFault('Too many Claude images');
  for (const attachment of input.attachments ?? []) {
    if (!attachment || typeof attachment !== 'object' || attachment.type !== 'image' || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(attachment.mimeType)
      || !attachment.content || !/^[A-Za-z0-9+/]*={0,2}$/.test(attachment.content)) throw new ClaudeFault('Unsupported Claude attachment');
    bytes += Buffer.byteLength(attachment.content);
    if (bytes > 5 * 1024 * 1024) throw new ClaudeFault('Claude images exceed the message size limit');
    parts.push({ type: 'image', source: { type: 'base64', media_type: attachment.mimeType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp', data: attachment.content } });
  }
  return parts;
}

/** A single Clawket-owned, unmodified CLI process. Never attaches to another owner's process. */
export class ClaudeSession extends EventEmitter {
  readonly interactions: ClaudeInteractions;
  private runner?: Query;
  private reader?: Promise<void>;
  private startPromise?: Promise<void>;
  private controller = new AbortController();
  private inbox: SDKUserMessage[] = [];
  private wake?: () => void;
  private closed = false;
  private run?: Run;
  private closing?: Closing;
  private nativeId?: string;
  private model?: string;
  private modelRevision = 0;
  /** This process was told a thinking level. It cannot be told to follow the user's settings again. */
  private levelTold = false;

  constructor(private readonly options: SessionOptions, private readonly sdkQuery: typeof query = query) {
    super();
    this.nativeId = options.resume;
    this.interactions = new ClaudeInteractions(options.key, update => this.update(update));
  }

  get currentModel(): string | undefined { return this.model; }
  get sessionId(): string | undefined { return this.nativeId; }
  get activeRun(): { runId: string; text: string; startedAtMs: number; sessionAbortable: boolean } | undefined {
    return this.run ? { runId: this.run.id, text: this.run.text, startedAtMs: this.run.started, sessionAbortable: true } : undefined;
  }
  /** No run is shown, but the process has not reported the end of its last turn yet. A message sent now waits natively. */
  get settling(): boolean { return !!this.closing; }
  /** Identity of the user message whose reply has just ended; the transcript receives that reply a moment later. */
  get settlingMessageId(): string | undefined { return this.closing?.messageId; }
  private update(update: SessionUpdate): void { this.emit('update', update); }

  start(): Promise<void> {
    if (this.closed) return Promise.reject(new ClaudeFault('Claude session is closed'));
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startOnce();
    return this.startPromise;
  }

  private async startOnce(): Promise<void> {
    this.runner = this.sdkQuery({ prompt: this.inputs(), options: {
      cwd: this.options.cwd, pathToClaudeCodeExecutable: this.options.executable, env: claudeEnvironment(this.options.clientVersion),
      ...(this.options.resume ? { resume: this.options.resume } : {}),
      ...(!this.options.resume && this.options.sessionId ? { sessionId: this.options.sessionId } : {}),
      ...(this.options.model ? { model: this.options.model } : {}),
      ...(this.options.effort ? { effort: this.options.effort as Options['effort'] } : {}),
      ...(this.options.tools ? { tools: this.options.tools } : {}),
      abortController: this.controller, includePartialMessages: true,
      permissionMode: 'default', systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: this.options.settingSources ?? ['user', 'project', 'local'],
      canUseTool: this.interactions.canUseTool,
      // Unexpected SDK dialogs fail closed instead of leaving an invisible dialog waiting on the phone.
      supportedDialogKinds: [],
    } });
    this.reader = this.read(this.runner);
    const deadline = setTimeout(() => this.controller.abort(), 30_000);
    try {
      await this.runner.initializationResult();
      // There is no option for this, and without it the process follows the user's settings. One that refuses still works.
      if (this.options.effort === null) await this.tellLevel(null).catch(() => this.hasEnded());
    } catch {
      await this.close();
      throw new ClaudeFault(macProtectedFolder(this.options.cwd)
        ? 'Claude Code did not start in this folder. If your Mac is asking whether it may access the folder, allow it on the computer, then send again.'
        : 'Claude Code could not initialize. Check native authentication and configuration.');
    }
    finally { clearTimeout(deadline); }
    if (this.closed) throw new ClaudeFault('Claude session closed during initialization');
  }

  private async *inputs(): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      if (!this.inbox.length) await new Promise<void>(resolve => { this.wake = resolve; });
      this.wake = undefined;
      if (this.closed) return;
      const message = this.inbox.shift();
      if (message) yield message;
    }
  }

  /** Caller must persist the acceptance fingerprint before invoking this method. */
  send(runId: string, input: PromptInput): void {
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(runId)) throw new ClaudeFault('Invalid Claude run identity');
    if (!this.runner || this.closed) throw new ClaudeFault('Claude session is unavailable');
    if (this.run) throw new ClaudeFault('Claude is still working on this session');
    const messageContent = claudePromptContent(input);
    const messageId = runId;
    this.run = { id: runId, messageId, text: '', started: Date.now(), cancelling: false, toolIds: new Set(), model: this.model, keyframeAt: 0 };
    this.inbox.push({ type: 'user', uuid: messageId as SDKUserMessage['uuid'], session_id: this.nativeId,
      message: { role: 'user', content: messageContent }, parent_tool_use_id: null });
    this.update({ type: 'run_started', sessionKey: this.options.key, runId });
    this.wake?.();
  }

  private async read(runner: Query): Promise<void> {
    try {
      for await (const message of runner) {
        if (this.closed) break;
        this.receive(message);
      }
      if (!this.closed) {
        this.closed = true;
        this.finish('error');
        this.interactions.close();
        this.emit('closed');
      }
    } catch {
      if (!this.closed) {
        this.closed = true;
        this.finish('error');
        this.interactions.close();
        this.update({ type: 'error', sessionKey: this.options.key, code: 'server',
          message: 'The Claude Code process stopped. Check the connection before continuing.' });
        this.emit('closed');
      }
    }
  }

  private receive(message: SDKMessage): void {
    if (message.type === 'rate_limit_event') {
      if (this.run || this.settling) this.emit('rateLimit', message.rate_limit_info);
      return;
    }
    if (message.type === 'system' && message.subtype === 'init') {
      this.nativeId = message.session_id;
      this.rememberModel(message.model);
      this.emit('identity', this.nativeId);
      if (this.run) this.run.model = message.model;
    }
    const sessionKey = this.options.key;
    const closing = this.closing;
    if (closing && message.type === 'result') {
      // Results arrive in turn order; one without an identity belongs to the turn that is closing.
      if (!message.user_message_uuid || message.user_message_uuid === closing.messageId || message.user_message_uuids?.includes(closing.messageId)) { this.settle(); return; }
    }
    if (closing && !this.run && message.type === 'stream_event' && !message.parent_tool_use_id && message.event.type === 'message_start') {
      // The turn went on after its reply ended (a Stop hook sent Claude back to work). Show the rest as a run of its own.
      clearTimeout(closing.timer); this.closing = undefined;
      this.run = { id: randomUUID(), messageId: closing.messageId, text: '', started: Date.now(), cancelling: false, toolIds: new Set(), model: this.model, keyframeAt: 0 };
      this.update({ type: 'run_started', sessionKey, runId: this.run.id });
    }
    const run = this.run;
    if (!run) return;
    if (message.type === 'stream_event' && !message.parent_tool_use_id) {
      const event = message.event;
      if (event.type === 'message_delta' && event.delta.stop_reason === 'end_turn' && run.text && !run.cancelling) { this.replied(run); return; }
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        run.text += event.delta.text;
        const now = Date.now();
        if (run.text.length <= KEYFRAME_MAX_CHARS && now - run.keyframeAt >= KEYFRAME_MS) {
          run.keyframeAt = now;
          this.update({ type: 'agent_message_chunk', sessionKey, runId: run.id, text: run.text, textMode: 'snapshot' });
        } else this.update({ type: 'agent_message_chunk', sessionKey, runId: run.id, text: event.delta.text, textMode: 'delta' });
      }
      if (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta') {
        this.update({ type: 'agent_thought_chunk', sessionKey, runId: run.id, text: event.delta.thinking });
      }
    } else if (message.type === 'assistant' && !message.parent_tool_use_id) {
      // Claude writes a synthetic reply carrying the raw provider error; the phone gets a fixed notice instead.
      if (message.error === 'authentication_failed') { run.signedOut = message.uuid; return; }
      run.model = message.message.model;
      for (const block of message.message.content) {
        if (block.type !== 'tool_use' || run.toolIds.has(block.id)) continue;
        run.toolIds.add(block.id);
        this.update({ type: 'tool_call', sessionKey, runId: run.id, toolCallId: block.id, title: block.name, kind: block.name, rawInput: block.input });
      }
    } else if (message.type === 'user' && !message.parent_tool_use_id && Array.isArray(message.message.content)) {
      for (const block of message.message.content) {
        if (block.type !== 'tool_result' || !run.toolIds.has(block.tool_use_id)) continue;
        this.update({ type: 'tool_call_update', sessionKey, runId: run.id, toolCallId: block.tool_use_id,
          status: block.is_error ? 'error' : 'success', rawOutput: block.content });
      }
    } else if (message.type === 'result') {
      if (message.user_message_uuid && message.user_message_uuid !== run.messageId
        && !message.user_message_uuids?.includes(run.messageId)) return;
      const aborted = message.terminal_reason === 'aborted_streaming' || message.terminal_reason === 'aborted_tools';
      const reason = run.cancelling && aborted ? 'cancelled' : run.signedOut || message.is_error || message.subtype !== 'success' ? 'error' : 'end_turn';
      if (!run.text && !run.signedOut && message.subtype === 'success' && !message.is_error) run.text = message.result;
      this.finish(reason);
    }
  }

  /** The last message of the reply ended. The phone's run ends now; the process settles when its result arrives. */
  private replied(run: Run): void {
    this.settle();
    this.run = undefined;
    this.interactions.cancelPending();
    const timestampMs = Date.now();
    this.update({ type: 'run_finished', sessionKey: this.options.key, runId: run.id, stopReason: 'end_turn',
      message: { role: 'assistant', content: run.text, model: run.model } });
    const timer = setTimeout(() => { if (this.closing?.timer === timer) this.settle(); }, CLOSING_LIMIT_MS);
    timer.unref?.();
    this.closing = { messageId: run.messageId, text: run.text, timestampMs, timer };
    this.emit('replied', { text: run.text, timestampMs });
  }

  private settle(): void {
    const closing = this.closing;
    if (!closing) return;
    clearTimeout(closing.timer);
    this.closing = undefined;
    // With a later run already shown, that run's own end settles the process.
    if (!this.run) this.emit('settled', { text: closing.text, timestampMs: closing.timestampMs });
  }

  private finish(stopReason: 'end_turn' | 'cancelled' | 'error'): void {
    const run = this.run;
    if (!run) { this.settle(); return; }
    this.run = undefined;
    if (this.closing) { clearTimeout(this.closing.timer); this.closing = undefined; }
    this.interactions.cancelPending();
    const timestampMs = Date.now();
    // Same identity as the history row, so the notice does not appear twice after the transcript reloads.
    const terminalMessage = stopReason === 'error' && run.signedOut ? { ...claudeSignedOutNotice(run.signedOut), timestampMs } : undefined;
    this.update({ type: 'run_finished', sessionKey: this.options.key, runId: run.id, stopReason,
      ...(terminalMessage ? { terminalMessage, message: { role: 'assistant', content: terminalMessage.text } }
        : run.text ? { message: { role: 'assistant', content: run.text, model: run.model } } : {}) });
    this.emit('replied', { text: run.text, timestampMs });
    this.emit('settled', { text: run.text, timestampMs });
  }

  async interrupt(runId: string): Promise<void> {
    if (!this.run || this.run.id !== runId || !this.runner) throw new ClaudeFault('Claude run is no longer active');
    this.run.cancelling = true;
    // Keep the run and pending questions until a native result or process termination arrives.
    try { await this.runner.interrupt(); }
    catch { throw new ClaudeFault('Claude interruption could not be confirmed'); }
  }

  async models(): ReturnType<Query['supportedModels']> {
    await this.start();
    const revision = this.modelRevision;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      // initialize returns the catalog, but system/init may not arrive until the first prompt.
      // Summary is a read-only native model snapshot; full context counting would call the API.
      const usage = await Promise.race([
        this.runner!.getContextUsage({ detail: 'summary' }),
        new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new ClaudeFault('Claude model read timed out')), 10_000); }),
      ]);
      if (!this.closed && revision === this.modelRevision) this.rememberModel(usage.model);
    } catch { /* Older runtimes/read failures retain the last confirmed model and usable catalog. */ }
    finally { if (deadline) clearTimeout(deadline); }
    return this.runner!.supportedModels();
  }

  private rememberModel(value: unknown): void {
    const model = claudeModelId(value);
    if (!model) return;
    this.modelRevision++;
    if (model === this.model) return;
    this.model = model;
    this.emit('model', model);
  }
  async setModel(model: string): Promise<void> {
    if (this.run) throw new ClaudeFault('Wait for Claude to finish before changing models');
    await this.start();
    const models = await this.models();
    if (!models.some(row => row.value === model || row.resolvedModel === model)) throw new ClaudeFault('Unsupported Claude model');
    await this.runner!.setModel(model);
    this.rememberModel(model);
  }
  private tellLevel(effort: string | null): Promise<void> {
    this.levelTold = true;
    return this.runner!.applyFlagSettings({ effortLevel: effort as Parameters<Query['applyFlagSettings']>[0]['effortLevel'] });
  }
  /** After a failed call: whether the process has ended rather than said no. The reader learns of an end in the same moment. */
  private async hasEnded(): Promise<boolean> {
    await new Promise(resolve => setImmediate(resolve));
    return this.closed;
  }
  /**
   * Applies what the user chose for the next message and returns what this process was given. `ClaudeChoiceRefused`: it
   * said no. Any other error: it has ended or did not answer, and nobody can tell what it would use.
   */
  async choose(choice: ClaudeChoice): Promise<ClaudeChoice> {
    const models = await this.models();
    if (this.run) throw new ClaudeFault('Wait for Claude to finish before changing models');
    // After a refused level this process holds one that nobody chose. A new model must not take it over.
    if (choice.model !== undefined && choice.effort === undefined && this.levelTold) choice = { ...choice, effort: null };
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([applyChoice(this.runner!, effort => this.tellLevel(effort), models, choice, this.model),
        new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('No answer')), 10_000); })]);
    } catch (error) {
      if (error instanceof ClaudeChoiceRefused && !await this.hasEnded()) throw error;
      throw new ClaudeFault('Claude Code did not confirm the model or thinking level');
    } finally { clearTimeout(deadline); }
    if (choice.model !== undefined) this.rememberModel(choice.model);
    return choice;
  }
  async close(): Promise<void> {
    this.closed = true;
    this.interactions.close();
    this.inbox.length = 0;
    this.wake?.();
    this.controller.abort();
    this.runner?.close();
    await this.reader;
    this.finish('cancelled');
  }
}
