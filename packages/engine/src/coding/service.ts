import { randomUUID } from 'node:crypto';
import { CAPABILITY_MATRIX, sessionActivityAt, type ProjectDescriptor, type PromptInput, type SessionDescriptor, type SessionHistory, type SessionUpdate, type SkillStatusReport } from '@clawket/agent-protocol';
import { sessionOwner, type SessionBackend } from '@clawket/bridge-runtime/engine';
import { Refused, type Choice, type ItemAction, type Picker, type Seat, type Skill } from '@clawket/inbox';
import type { Attachment, Backend, BackendEvent, Evidence, Holding, Last, Outbound, Page, Row, Stamp } from '../backend';
import { Requests } from './requests';
import { refusal } from './refusals';

interface Service {
  request(frame: { type: 'req'; method: string; id: string; params: Record<string, unknown> }): Promise<unknown>;
  engineSessions(): Promise<SessionDescriptor[]>;
  nativeRef(key: string): { nativeId: string; cwd: string } | undefined;
  addProject(path: string): ProjectDescriptor | Promise<ProjectDescriptor>;
  historyStamp?(key: string): string | undefined;
  stop(): Promise<void>;
  on(event: 'update', listener: (update: SessionUpdate) => void): unknown;
  off(event: 'update', listener: (update: SessionUpdate) => void): unknown;
}

type Connection = Pick<Seat, 'state' | 'note' | 'tip'>;
export type At = { session?: string; folder?: string };
export type Start = Parameters<Backend['create']>[0];

export abstract class CodingService<S extends Service> implements Backend {
  abstract readonly sendsWhenFree: boolean;
  protected readonly requests: Requests;
  protected standing: Connection = { state: 'connecting', note: { say: 'seat.connecting' } };
  protected tell: (event: BackendEvent) => void = () => {};
  protected descriptors = new Map<string, SessionDescriptor>();
  protected current?: S;
  private readonly patches = new Map<string, Partial<SessionDescriptor>>();

  constructor(
    readonly agent: 'claude-code' | 'codex' | 'deepseek-harness',
    protected readonly name: string,
    readonly project: string,
    private readonly lock?: SessionBackend,
  ) {
    this.requests = new Requests(agent, (e) => this.tell(e), (method, params) => this.call(method, params));
  }

  get seat(): Seat {
    const can = CAPABILITY_MATRIX[this.agent];
    const may: ItemAction[] = [];
    if (can.sessionRename) may.push('rename');
    if (can.sessionBranch) may.push('copy');
    if (can.models) may.push('model');
    return {
      ...this.standing, id: this.agent, name: this.name, may, place: 'project',
      models: can.modelPerSession ? 'each' : 'none', takes: { images: can.attachments, files: false },
    };
  }

  protected get service(): S {
    if (!this.current) throw new Refused({ say: 'error.offline' });
    return this.current;
  }

  protected use(service: S): void {
    this.current = service;
    service.on('update', this.hear);
    this.standing = { state: 'ready', note: { say: 'seat.online' } };
  }

  abstract start(tell: (event: BackendEvent) => void): Promise<void>;
  async last(session: string): Promise<Last | undefined> {
    const { messages } = await this.page(session, { quiet: true });
    const last = messages.slice().reverse().find(m => (m.role === 'assistant' || m.role === 'user') && m.text.trim());
    if (last) return { is: last.role === 'user' ? 'prompt' : 'reply', text: last.text };
  }

  protected async installedSkills(at: At): Promise<Skill[]> {
    const { skills } = await this.call<SkillStatusReport>('skills.list', { sessionKey: at.session });
    return skills.flatMap(({ invocation, name, skillKey, description }) =>
      invocation ? [{ id: skillKey, name, about: description, kind: 'skill', insert: invocation }] : []);
  }

  abstract models(at: At, open: boolean): Promise<Picker>;
  abstract choose(session: string, choice: Choice): Promise<void>;

  async stop(): Promise<void> {
    this.tell = () => {};
    this.requests.clear();
    const service = this.current;
    this.current = undefined;
    service?.off('update', this.hear);
    await service?.stop();
  }

  /** Only this module interprets the in-process request envelope. */
  protected call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.service.request({ type: 'req', id: randomUUID(), method, params }) as Promise<T>;
  }

  protected async change<T>(method: string, params: Record<string, unknown>): Promise<T> {
    try {
      return await this.call<T>(method, params);
    } catch (error) {
      refusal(error, 'change', this.name);
    }
  }

  protected external(_session: string): boolean { return false; }

  private readonly hear = (update: SessionUpdate): void => {
    switch (update.type) {
      case 'run_started':
        return this.tell(this.external(update.sessionKey) ? { ...update, there: true } : update);
      case 'run_finished':
        this.requests.update(update);
        return this.tell(update);
      case 'agent_message_chunk':
      case 'agent_commentary_chunk':
      case 'tool_call':
      case 'tool_call_update':
        return this.tell(update);
      case 'session_info_update': {
        const { key } = update.session;
        this.patches.set(key, { ...this.patches.get(key), ...update.session });
        const current = this.descriptors.get(key);
        if (current) this.descriptors.set(key, { ...current, ...update.session });
        this.tell({ type: 'changed' });
        break;
      }
      case 'history_reconciled':
      case 'session_activity_update':
      case 'agent_message':
        this.tell({ type: 'changed' });
        break;
      default:
        this.requests.update(update);
    }
  };

  protected async sessions(): Promise<SessionDescriptor[]> {
    return this.service.engineSessions();
  }

  async list(): Promise<Row[]> {
    this.patches.clear();
    const sessions = await this.sessions();
    // A list that fails must not lose rows from another project.
    if (!Array.isArray(sessions) || sessions.some((row) => !row.key || !row.project?.path)) throw new Error('Invalid session list');
    const next = new Map(sessions.map((item) => [item.key, { ...item, ...this.patches.get(item.key) }]));
    const rows = [...next.values()].map((item) => this.row(item));
    this.descriptors = next;
    return rows;
  }

  folders(): string[] {
    return [...new Set([...this.descriptors.values()].flatMap(({ project }) => project?.available ? [project.path] : []))];
  }

  protected canCopy(_row: SessionDescriptor): boolean { return CAPABILITY_MATRIX[this.agent].sessionBranch === true; }

  protected holding(row: SessionDescriptor): Holding {
    if (!row.project?.available || row.continuationBlockedReason === 'project_unavailable') return { folderGone: true };
    const native = this.service.nativeRef(row.key);
    const owner = native && this.lock && sessionOwner(this.lock, native.nativeId);
    if (owner && owner.pid !== process.pid) return { holder: 'clawket' };
    const copy = this.canCopy(row) ? { branches: true as const } : {};
    if (row.canContinue === false || (row.source === 'native' && !row.canContinue)) {
      if (row.continuationBlockedReason !== 'in_use') return { holder: 'unknown', ...copy };
      return { holder: 'program', ...copy };
    }
    return copy;
  }

  protected row(item: SessionDescriptor): Row {
    const may = this.seat.may.filter((action) =>
      (action !== 'rename' || item.allowedActions.rename) &&
      (action !== 'copy' || this.canCopy(item)));
    return {
      session: item.key, nativeId: this.service.nativeRef(item.key)?.nativeId, title: item.title, holding: this.holding(item), may,
      at: sessionActivityAt(item) ?? item.updatedAt ?? 0,
      ...(item.preview ? { preview: item.preview } : {}),
      ...(item.project ? { folder: item.project.path } : {}),
      ...(item.hasActiveRun ? { running: true } : {}),
      ...(item.archived ? { archived: true } : {}),
      ...(item.nativeOrigin === 'openclaw' ? { of: 'openclaw' } : {}),
    };
  }

  async stand(session: string): Promise<Holding> {
    const row = this.descriptors.get(session);
    return row ? this.holding(row) : { holder: 'unknown' };
  }

  stamp(session: string): Stamp | undefined {
    const mark = this.service.historyStamp?.(session);
    return mark ? { mark } : undefined;
  }

  async page(session: string, options: Parameters<Backend['page']>[1]): Promise<Page> {
    const { messages, nextCursor, incomplete } = await this.call<SessionHistory>('chat.history', { sessionKey: session, ...options });
    return { messages, ...(nextCursor ? { cursor: nextCursor } : {}), ...(incomplete ? { incomplete } : {}) };
  }

  async create({ folder, from, choice }: Start): Promise<Row> {
    const project = !from && folder ? await this.service.addProject(folder) : undefined;
    const item = await this.change<SessionDescriptor>('sessions.create', {
      ...(project ? { projectId: project.id } : {}), ...(from ? { fromSession: from } : {}),
    });
    this.descriptors.set(item.key, item);
    try {
      if (choice.model !== undefined || choice.speed !== undefined || choice.level !== undefined) await this.choose(item.key, choice);
    } catch (error) {
      // This is the new, still empty conversation only. Never remove the one it was copied from.
      await this.call('sessions.delete', { sessionKey: item.key });
      this.descriptors.delete(item.key);
      throw error;
    }
    return this.row(item);
  }

  async send(session: string, message: Outbound): Promise<{ runId: string }> {
    let text = message.text;
    if (message.skill) {
      const installed = await this.installedSkills({ session });
      const skill = installed.find(s => s.id === message.skill);
      if (!skill) throw new Refused({ say: 'error.unsupported' });
      if (!text.startsWith(skill.insert) && text.trim() !== skill.insert.trim()) text = skill.insert + text;
    }
    const prompt: PromptInput = {
      text, idempotencyKey: message.nonce,
      ...(message.files.length ? { attachments: message.files.map(({ name, mime, data }) => ({
        type: 'image' as const, name, mimeType: mime, content: Buffer.from(data).toString('base64'),
      })) } : {}),
    };
    if (prompt.attachments?.some((file) => !file.mimeType.startsWith('image/'))) throw new Refused({ say: 'error.unsupported' });
    try {
      return await this.call('chat.send', { sessionKey: session, ...prompt });
    } catch (error) {
      refusal(error, 'send', this.name);
    }
  }

  /** A service receipt is written before native dispatch. It never proves that the Agent got a message. */
  async evidence(_nonce: string, _session?: string): Promise<Evidence | undefined> {
    throw new Error('No native delivery receipt');
  }

  async interrupt(session: string, runId: string): Promise<void> {
    try {
      await this.call('chat.abort', { sessionKey: session, runId });
    } catch (error) {
      refusal(error, 'run', this.name);
    }
  }

  answer(...args: Parameters<Backend['answer']>): Promise<void> {
    return this.requests.answer(...args);
  }

  async rename(sessionKey: string, title: string): Promise<void> {
    await this.change('sessions.rename', { sessionKey, title });
  }

  async file(sessionKey: string, artifactId: string): Promise<Attachment | undefined> {
    const { id, name, mimeType, size } = await this.call<{ id: string; name: string; mimeType: string; size: number }>(
      'clawket.artifacts.open', { sessionKey, artifactId },
    );
    if (!Number.isSafeInteger(size) || size < 1 || size > 60 * 1024 * 1024) return;
    const data = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const part = await this.call<{ offset: number; total: number; data: string }>('clawket.artifacts.read', { sessionKey, id, offset });
      const bytes = Buffer.from(part.data, 'base64');
      if (part.offset !== offset || part.total !== size || !bytes.length || offset + bytes.length > size) return;
      bytes.copy(data, offset);
      offset += bytes.length;
    }
    return { name, mime: mimeType, data };
  }
}
