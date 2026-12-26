import type { SessionUpdate } from '@clawket/agent-protocol';
import { isRequestSettled } from '@clawket/agent-protocol';
import type { CodexElicitation } from '@clawket/bridge-runtime/engine';
import { askOfApproval, askOfQuestion, decisionOf, Refused, responseOf, type Ask } from '@clawket/inbox';
import type { Backend, BackendEvent } from '../backend';

type Answer = Parameters<Backend['answer']>[2];
type Call = (method: string, params: Record<string, unknown>) => Promise<unknown>;
type Waiting = { key: string; id: string; ask: Ask; form?: boolean; allow?: (yes: boolean) => void };
const handled = () => new Refused({ say: 'error.handled' });
const unsupported = () => new Refused({ say: 'error.unsupported' });

/** Service ids are local to a service. A resolution in one must not dismiss a question from another. */
export class Requests {
  private readonly waiting = new Map<string, Waiting>();

  constructor(
    private readonly agent: string,
    private readonly tell: (event: BackendEvent) => void,
    private readonly call: Call,
  ) {}

  update(event: SessionUpdate): void {
    switch (event.type) {
      case 'question_requested': {
        const { question, sessionKey } = event;
        return this.add(sessionKey, askOfQuestion(question), { form: question.kind === 'form' });
      }
      case 'approval_requested': {
        const { sessionKey, approval } = event;
        if (!sessionKey || (approval.kind !== 'exec' && approval.kind !== 'plugin')) return;
        return this.add(sessionKey, askOfApproval(approval));
      }
      case 'approval_resolved':
        return this.finish(this.agent + ':' + event.approvalId);
      case 'question_resolved':
        return this.finish(this.agent + ':' + event.questionId);
      case 'run_finished':
        for (const [id, request] of this.waiting) {
          if (request.key === event.sessionKey) this.finish(id);
        }
    }
  }

  /** Only the runtime can decide whether this is an ordinary yes/no question and what a yes allows. */
  tool({ id, key, app, serverName, highRisk, message, detail, subtitle }: CodexElicitation, allow: (yes: boolean) => void): void {
    this.add(key, {
      id, type: 'approval', picks: ['once', 'deny'], kind: app ? 'app' : 'other',
      title: app ? { say: 'ask.app', with: { name: app } } : { say: 'ask.tool' },
      where: serverName,
      ...(app ? { why: { say: 'ask.appWhy' } } : {}),
      detail: [message, subtitle, highRisk ? '⚠' : '', detail].filter(Boolean).join('\n\n'),
    }, { allow });
  }

  private add(key: string, ask: Ask, extra: Pick<Waiting, 'form' | 'allow'> = {}): void {
    const id = this.agent + ':' + ask.id;
    const shown = { ...ask, id };
    this.waiting.set(id, { key, id: ask.id, ask: shown, ...extra });
    this.tell({ type: 'asked', sessionKey: key, ask: shown });
  }

  private finish(id: string): void {
    if (this.waiting.delete(id)) this.tell({ type: 'settled', askId: id });
  }

  clear(): void {
    for (const id of this.waiting.keys()) this.finish(id);
  }

  async answer(sessionKey: string, id: string, { pick, dismiss, answers }: Answer): Promise<void> {
    const request = this.waiting.get(id);
    if (!request || request.key !== sessionKey) throw handled();
    const { ask, allow } = request;
    try {
      if (ask.type === 'approval') {
        if (!pick || !ask.picks.includes(pick)) throw unsupported();
        if (allow) allow(pick === 'once');
        else await this.call('approvals.resolve', { id: request.id, decision: decisionOf(pick) });
      } else {
        const response = dismiss ? { cancelled: true } : answers && responseOf(ask, !!request.form, answers);
        if (!response) throw unsupported();
        await this.call('questions.respond', { sessionKey, questionId: request.id, ...response });
      }
    } catch (error) {
      if (!(error instanceof Error && isRequestSettled(error.message))) throw error;
      this.finish(id);
      throw handled();
    }
    this.finish(id);
  }
}
