import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import {
  inspectPiInstallation, piBranch, PiCatalog, piEntries, piMessages, PiRpc, resolvePiExecutable,
  SessionOwnerLock, sessionOwner, type PiNativeSession,
} from '@clawket/bridge-runtime/engine';
import { Refused, type Choice, type Picker, type Seat, type Skill } from '@clawket/inbox';
import type { Backend, BackendEvent, Evidence, Holding, Last, Outbound, Page, Row, Stamp } from '../backend';
import { terminalPrograms } from '../platform';
import { isJson, VersionedFile } from '../store/files';
import { PiTurn } from './events';

interface Options {
  folder: string;
  project: string;
  command?: string;
  env?: NodeJS.ProcessEnv;
  terminals?: typeof terminalPrograms;
}
interface Draft { cwd: string; at: number; choice: Choice; native?: true; applied?: true }
interface Model { id: string; provider: string; name?: string; reasoning?: boolean; input?: string[] }
interface State { sessionId?: string; model?: Model; thinkingLevel?: string; isStreaming?: boolean }
interface Live { rpc: PiRpc; lock: SessionOwnerLock; turn?: PiTurn; close?: Promise<void> }

const idOf = (m: Model): string => m.provider + '/' + m.id;
const full = (path: string): string => { try { return realpathSync.native(path); } catch { return path; } };
const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const program = (cmd: string): boolean => /(?:^|[\s/\\])pi(?:\.(?:js|exe|cmd))?(?=\s|$)|[\\/]pi-coding-agent[\\/]/i.test(cmd);
const missing = () => new Refused({ say: 'error.projectGone' });
const busy = () => new Refused({ say: 'error.busy', with: { agent: 'Pi' } });
const unsupported = () => new Refused({ say: 'error.unsupported' });

/** Pi's own files, with one process per turn and a lock held until that process exits. */
export class Pi implements Backend {
  readonly agent = 'pi';
  readonly sendsWhenFree = true;
  readonly seat: Seat = {
    id: 'pi', name: 'Pi', state: 'connecting', note: { say: 'seat.connecting' }, place: 'project', folders: { say: 'tip.pi.folders' },
    models: 'each', takes: { images: true, files: false }, may: ['model'],
  };
  private tell: (event: BackendEvent) => void = () => {};
  private readonly catalog: PiCatalog;
  private readonly saved: VersionedFile;
  private readonly drafts = new Map<string, Draft>();
  private readonly active = new Map<string, Live>();
  private readonly probes = new Set<PiRpc>();
  private readonly pickers = new Map<string, Picker>();
  private readonly env: NodeJS.ProcessEnv;
  private rows = new Map<string, PiNativeSession>();
  private stopped = false;

  constructor(private readonly options: Options) {
    this.env = options.env ?? process.env;
    this.catalog = new PiCatalog(this.env);
    this.saved = new VersionedFile(join(options.folder, 'pi.json'), { v: 1, min: 1 }, data =>
      isJson(data.drafts) && Object.values(data.drafts).every(r => isJson(r) && typeof r.cwd === 'string' && isAbsolute(r.cwd)
        && Number.isSafeInteger(r.at) && isJson(r.choice)));
    for (const [key, draft] of Object.entries((this.saved.data?.drafts ?? {}) as Record<string, Draft>)) this.drafts.set(key, draft);
  }

  async start(tell: (event: BackendEvent) => void): Promise<void> {
    this.tell = tell;
    this.look();
  }

  look(): void {
    if (this.stopped || this.seat.state === 'ready') return;
    const was = this.seat.state;
    const { command } = resolvePiExecutable(this.options.command, process.platform, this.env.PATH);
    if (!existsSync(command)) Object.assign(this.seat, { state: 'absent', note: { say: 'seat.absent' } });
    else if (was === 'connecting' || was === 'absent') Object.assign(this.seat, { state: 'ready', note: { say: 'seat.installed' } });
    if (was !== this.seat.state) this.tell({ type: 'seat' });
  }

  async check(): Promise<void> {
    this.look();
    if (this.seat.state === 'absent') return;
    try {
      const { version } = await inspectPiInstallation(this.options.command);
      Object.assign(this.seat, { state: 'ready', note: { say: 'seat.connected', with: { version } } });
      delete this.seat.tip;
    } catch {
      Object.assign(this.seat, { state: 'failed', note: { say: 'seat.startFailed' }, tip: { say: 'tip.pi.update' } });
    }
    this.tell({ type: 'seat' });
  }

  private save(): void { this.saved.write({ drafts: Object.fromEntries(this.drafts) }); }

  private async terminals(): Promise<Set<string> | undefined> {
    const ours = new Set([...this.active.values()].map(live => live.rpc.pid));
    const found = await (this.options.terminals ?? terminalPrograms)(program);
    return found && new Set(found.filter(p => !ours.has(p.pid)).map(p => full(p.folder)));
  }

  private holding(id: string, cwd: string, terminals: Set<string> | undefined): Holding {
    if (!isFolder(cwd)) return { folderGone: true };
    if (this.active.has(id)) return {};
    const owner = sessionOwner('pi', id);
    if (owner && owner.pid !== process.pid) return { holder: 'clawket' };
    if (!this.rows.has(id)) return {};
    if (!terminals) return { holder: 'unknown' };
    return terminals.has(full(cwd)) ? { holder: 'terminal' } : {};
  }

  async stand(id: string): Promise<Holding> {
    const cwd = this.rows.get(id)?.cwd ?? this.drafts.get(id)?.cwd;
    return cwd ? this.holding(id, cwd, await this.terminals()) : { holder: 'unknown' };
  }

  async list(): Promise<Row[]> {
    const [sessions, terminals] = await Promise.all([this.catalog.list(), this.terminals()]);
    this.rows = new Map(sessions.map(row => [row.id, row]));
    const rows: Row[] = sessions.map(({ id, cwd, title, preview, lastActivityAt, turnOpen }) => {
      const holding = this.holding(id, cwd, terminals);
      return {
        session: id, folder: cwd, title, preview, at: lastActivityAt ?? 0, holding,
        ...(this.active.get(id)?.turn || (turnOpen && holding.holder === 'terminal') ? { running: true } : {}),
      };
    });
    let changed = false;
    for (const [id, draft] of this.drafts) {
      const row = this.rows.get(id);
      if (row && (draft.applied || row.cwd !== draft.cwd)) {
        // Pi's own history is authoritative once it recorded the session, including model changes from another client.
        this.drafts.delete(id);
        changed = true;
      } else if (!row && !draft.native) {
        rows.push({ session: id, title: '', at: draft.at, folder: draft.cwd, holding: this.holding(id, draft.cwd, terminals) });
      }
    }
    if (changed && !this.stopped) this.save();
    return rows;
  }

  folders(): string[] {
    return [...new Set([...this.rows.values()].map(row => row.cwd).filter(isFolder))];
  }

  stamp(id: string): Stamp | undefined {
    const row = this.rows.get(id);
    return row && !this.active.has(id) ? { mark: row.stamp } : undefined;
  }

  async page(id: string, { cursor }: { cursor?: string; quiet?: true }): Promise<Page> {
    const row = this.rows.get(id);
    if (!row) {
      if (this.drafts.has(id) && !this.drafts.get(id)?.native) return { messages: [] };
      throw missing();
    }
    if ((await stat(row.path)).size > 128 * 1024 * 1024) throw new Error('Pi history is too large');
    const entries = piEntries(await readFile(row.path, 'utf8'));
    if (entries[0]?.id !== id || entries[0]?.cwd !== row.cwd) throw new Error('Pi session changed');
    const messages = piMessages(piBranch(entries));
    const end = cursor === undefined ? messages.length : Number(cursor);
    if (!Number.isSafeInteger(end) || end < 0 || end > messages.length) throw unsupported();
    const start = Math.max(0, end - 150);
    return { messages: messages.slice(start, end), ...(start ? { cursor: String(start) } : {}) };
  }

  async last(id: string): Promise<Last | undefined> {
    const row = this.rows.get(id);
    if (row?.preview) return { is: row.turnOpen ? 'prompt' : 'reply', text: row.preview };
  }

  async evidence(): Promise<Evidence | undefined> { throw new Error('Pi cannot confirm delivery by nonce'); }

  async create({ folder, choice, from }: Parameters<Backend['create']>[0]): Promise<Row> {
    const cwd = full(folder ?? this.options.project);
    if (from || (choice.speed && choice.speed !== 'standard')) throw unsupported();
    if (cwd !== full(this.options.project) && !this.folders().includes(cwd)) throw missing();
    if (!isFolder(cwd)) throw missing();
    this.validate(cwd, choice);
    const session = randomUUID(), at = Date.now();
    this.drafts.set(session, { cwd, choice, at });
    try { this.save(); } catch (error) { this.drafts.delete(session); throw error; }
    return { session, title: '', at, folder: cwd, holding: {} };
  }

  private validate(cwd: string, choice: Choice): void {
    if (choice.speed && choice.speed !== 'standard') throw unsupported();
    if (choice.model && !this.pickers.get(cwd)?.models.some(m => m.id === choice.model)) throw new Refused({ say: 'error.modelGone' });
    if (choice.level && !levels.includes(choice.level)) throw new Refused({ say: 'error.level' });
  }

  async choose(id: string, choice: Choice): Promise<void> {
    const row = this.rows.get(id), draft = this.drafts.get(id);
    const cwd = row?.cwd ?? draft?.cwd;
    if (!cwd) throw missing();
    if (this.active.has(id)) throw busy();
    this.validate(cwd, choice);
    this.drafts.set(id, { ...(row && { native: true }), cwd, at: draft?.at ?? row?.lastActivityAt ?? Date.now(), choice: { ...draft?.choice, ...choice } });
    try { this.save(); } catch (error) {
      if (draft) this.drafts.set(id, draft); else this.drafts.delete(id);
      throw error;
    }
  }

  private rpc(cwd: string, args: string[]): PiRpc {
    if (this.stopped) throw new Refused({ say: 'error.offline' });
    const { command, prefix } = resolvePiExecutable(this.options.command, process.platform, this.env.PATH);
    return new PiRpc(command, [...prefix, '--mode', 'rpc', ...args], cwd, this.env);
  }

  private async probe<T>(cwd: string, run: (rpc: PiRpc) => Promise<T>): Promise<T> {
    if (cwd !== this.options.project && !this.folders().includes(cwd)) throw missing();
    const rpc = this.rpc(cwd, ['--no-session']);
    this.probes.add(rpc);
    try { return await run(rpc); }
    finally { await rpc.stop(); this.probes.delete(rpc); }
  }

  async models(at: { session?: string; folder?: string }, open: boolean): Promise<Picker> {
    const row = this.rows.get(at.session ?? ''), draft = this.drafts.get(at.session ?? '');
    const cwd = row?.cwd ?? draft?.cwd ?? at.folder ?? this.options.project;
    if (open) await this.probe(cwd, async rpc => {
      const state = await rpc.request<State>('get_state');
      const { models } = await rpc.request<{ models: Model[] }>('get_available_models');
      const usual = state.model && idOf(state.model);
      this.pickers.set(cwd, {
        models: models.map(m => ({
          id: idOf(m), name: m.name || m.id, provider: m.provider, speeds: [],
          levels: m.reasoning ? levels.map(id => ({ id })) : [],
        })),
        usual, now: { model: usual, level: state.thinkingLevel, speed: 'standard' },
      });
    });
    const picker = this.pickers.get(cwd) ?? { models: [], now: { speed: 'standard' } };
    const native = row?.model && row.model.provider + '/' + row.model.model;
    return {
      ...picker, now: {
        model: draft?.choice.model ?? native ?? picker.now.model,
        level: draft?.choice.level === null ? undefined : draft?.choice.level ?? row?.thinkingLevel ?? picker.now.level,
        speed: 'standard',
      },
    };
  }

  async skills(at: { session?: string; folder?: string }): Promise<Skill[]> {
    const cwd = this.rows.get(at.session ?? '')?.cwd ?? at.folder ?? this.options.project;
    return this.probe(cwd, async rpc => {
      const { commands } = await rpc.request<{ commands: { name: string; description?: string; source: string }[] }>('get_commands');
      return commands.map(({ name, description, source }) => ({
        id: name, kind: source === 'skill' ? 'skill' : 'command', name, about: description, insert: '/' + name + ' ',
      }));
    });
  }

  private async close(id: string, live: Live): Promise<void> {
    live.close ??= live.rpc.stop().finally(() => {
      live.lock.close();
      if (this.active.get(id) === live) this.active.delete(id);
      this.tell({ type: 'changed' });
    });
    return live.close;
  }

  async send(id: string, message: Outbound): Promise<{ runId: string }> {
    const closing = this.active.get(id)?.close;
    if (closing) await closing;
    const row = this.rows.get(id), draft = this.drafts.get(id);
    const cwd = row?.cwd ?? draft?.cwd;
    if (!cwd || (!row && draft?.native) || !isFolder(cwd)) throw missing();
    const holding = await this.stand(id);
    if (holding.holder) throw new Refused({ say: holding.holder === 'terminal' ? 'route.inTerminal' : 'route.readOnly' });
    if (this.active.has(id) || this.active.size >= 6) throw busy();
    const rpc = this.rpc(cwd, row ? ['--session', row.path] : ['--session-id', id]);
    let lock: SessionOwnerLock;
    try { lock = new SessionOwnerLock('pi', id); }
    catch { throw busy(); }
    const live: Live = { rpc, lock };
    this.active.set(id, live);
    rpc.once('exit', () => live.turn?.finish('error'));
    try {
      const state = await rpc.request<State>('get_state');
      if (state.sessionId !== id || state.isStreaming) throw busy();
      const { model, level } = draft?.choice ?? {};
      if (model) {
        const slash = model.indexOf('/');
        await rpc.request('set_model', { provider: model.slice(0, slash), modelId: model.slice(slash + 1) });
      }
      if (level) await rpc.request('set_thinking_level', { level });
      if (message.files.length) {
        const { model } = await rpc.request<State>('get_state');
        if (!model?.input?.includes('image') || message.files.some(f => !f.mime.startsWith('image/'))) throw new Refused({ say: 'error.noVision' });
      }
    } catch (error) {
      await this.close(id, live);
      if (error instanceof Refused) throw error;
      throw new Refused({ say: 'seat.startFailed' });
    }
    if (draft) {
      if (row) this.drafts.delete(id);
      else draft.applied = true;
      try { this.save(); } catch (error) {
        this.drafts.set(id, draft);
        await this.close(id, live);
        throw error;
      }
    }
    const runId = randomUUID();
    const turn = live.turn = new PiTurn(rpc, id, runId, this.tell, () => { void this.close(id, live); });
    this.tell({ type: 'run_started', sessionKey: id, runId, inputMessageKey: message.nonce });
    const images = message.files.map(f => ({ type: 'image', mimeType: f.mime, data: Buffer.from(f.data).toString('base64') }));
    void rpc.request('prompt', { message: message.text, ...(images.length ? { images } : {}) }).then(async () => {
      if (!turn.ended && !turn.began && !(await rpc.request<State>('get_state')).isStreaming && !turn.began) turn.finish();
    }).catch(() => turn.finish('error'));
    return { runId };
  }

  private run(id: string, runId?: string): PiTurn {
    const turn = this.active.get(id)?.turn;
    if (!turn || turn.ended || (runId && turn.runId !== runId)) throw new Refused({ say: 'error.justFinished' });
    return turn;
  }

  async steer(id: string, runId: string, message: Outbound): Promise<void> {
    if (message.files.length || message.skill) throw unsupported();
    await this.run(id, runId).rpc.request('steer', { message: message.text });
  }

  async interrupt(id: string, runId: string): Promise<void> { await this.run(id, runId).interrupt(); }
  async answer(id: string, ask: string, answer: Parameters<Backend['answer']>[2]): Promise<void> { this.run(id).answer(ask, answer); }

  async stop(): Promise<void> {
    this.stopped = true;
    this.saved.end();
    await Promise.all([...this.active].map(([id, live]) => this.close(id, live)).concat([...this.probes].map(rpc => rpc.stop())));
    this.tell = () => {};
  }
}
