import {
  askOfApproval, askOfQuestion, decisionOf, isSettledOpenClawAsk, openClawAnswers, readOpenClawExecApproval, readOpenClawPluginApproval,
  readOpenClawQuestion, Refused, responseOf, type Ask, type OpenClawOwner, type OpenClawQuestion,
} from '@clawket/inbox';
import type { Backend, BackendEvent } from '../backend';
import { json, list } from './read';
import type { Wire } from './wire';

type Kind = 'exec' | 'plugin' | 'question';
interface Open {
  kind: Kind;
  ask: Ask;
  /** Who asked, which is not always the conversation that shows it. */
  owner: OpenClawOwner;
  /** The conversation that shows it. */
  place: string;
  values?: OpenClawQuestion['values'];
}

const LISTS: Record<Kind, string> = { exec: 'exec.approval.list', plugin: 'plugin.approval.list', question: 'question.list' };

interface AsksParts {
  wire: Pick<Wire, 'has' | 'request' | 'rows'>;
  tell(event: BackendEvent): void;
  /** The conversation that shows the request of this one. */
  shownIn(owner: OpenClawOwner): string;
}

/** What waits for the user, whoever may answer it first. */
export class GatewayAsks {
  private readonly open = new Map<string, Open>();

  constructor(private readonly parts: AsksParts) {}

  hear(kind: Kind, row: unknown): void {
    const now = Date.now();
    if (kind === 'question') {
      const read = readOpenClawQuestion(row, now);
      if (read) this.add({ kind, ask: askOfQuestion(read.question), owner: read.owner, values: read.values });
      return;
    }
    const read = kind === 'exec' ? readOpenClawExecApproval(row) : readOpenClawPluginApproval(row);
    const ask = read && askOfApproval(read.approval);
    if (ask && (ask.until === undefined || ask.until > now)) this.add({ kind, ask, owner: read!.owner });
  }

  settle(id: string): void {
    if (this.open.delete(id)) this.parts.tell({ type: 'settled', askId: id });
  }

  /** After connecting: what has been asked meanwhile, and what somebody has answered. */
  async read(): Promise<void> {
    const { wire } = this.parts;
    await Promise.all((Object.keys(LISTS) as Kind[]).filter((kind) => wire.has(LISTS[kind])).map(async (kind) => {
      const before = [...this.open.values()].filter((open) => open.kind === kind);
      const rows = kind === 'question' ? list((await wire.request(LISTS[kind])).questions) : await wire.rows(LISTS[kind]);
      const ids = new Set(rows.map((row) => json(row).id));
      for (const { ask } of before) if (!ids.has(ask.id)) this.settle(ask.id);
      for (const row of rows) this.hear(kind, row);
    }));
  }

  /** After a new list, which says who started a sub-agent. */
  place(): void {
    for (const { place, ...open } of this.open.values()) {
      if (this.parts.shownIn(open.owner) === place) continue;
      this.parts.tell({ type: 'settled', askId: open.ask.id });
      this.add(open);
    }
  }

  /** Nobody is there to take an answer. What still waits then is told again after connecting. */
  forget(): void {
    for (const id of [...this.open.keys()]) this.settle(id);
  }

  async answer(id: string, reply: Parameters<Backend['answer']>[2]): Promise<void> {
    const open = this.open.get(id);
    if (!open) throw new Refused({ say: 'error.handled' });
    const { ask, kind, owner, values } = open;
    if (ask.type === 'approval') {
      const decision = reply.pick && decisionOf(reply.pick);
      if (!decision) throw new Refused({ say: 'error.unsupported' });
      return this.resolve(id, `${kind}.approval.resolve`, { decision });
    }
    if (reply.dismiss) {
      await this.resolve(id, 'question.resolve', { cancel: true });
      // Without its answer the run would go on and guess. The button says that the task stops.
      if (owner.sessionKey) await this.parts.wire.request('chat.abort', { sessionKey: owner.sessionKey }).catch(() => {});
      return undefined;
    }
    const response = responseOf(ask, true, reply.answers ?? {});
    if (!response?.answers) throw new Refused({ say: 'error.unsupported' });
    return this.resolve(id, 'question.resolve', { answers: { answers: openClawAnswers(values, response.answers) } });
  }

  private async resolve(id: string, method: string, answer: object): Promise<void> {
    try {
      await this.parts.wire.request(method, { id, ...answer });
    } catch (error) {
      if (!isSettledOpenClawAsk(error)) throw error;
      this.settle(id);
      throw new Refused({ say: 'error.handled' });
    }
    this.settle(id);
  }

  private add(open: Omit<Open, 'place'>): void {
    const place = this.parts.shownIn(open.owner);
    this.open.set(open.ask.id, { ...open, place });
    // The Gateway says when it is settled. A command can wait for half an hour after the Agent has ended its turn.
    this.parts.tell({ type: 'asked', sessionKey: place, ask: open.ask, lasts: true });
  }
}
