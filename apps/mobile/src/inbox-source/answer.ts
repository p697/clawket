import type { AgentAdapter, BackendKind } from '@clawket/agent-protocol';
import { Refused, type Params } from '@clawket/inbox';

import { decisionOf, responseOf } from './ask-shapes';
import type { Asks, PendingAsk } from './asks';
import type { SourceBroker } from './broker';
import type { Post } from './post';
import { HANDLED, isLateAnswer, refuse, UNCERTAIN, UNSUPPORTED } from './refusals';
import type { SendReport } from './report';
import type { Rows } from './rows';
import { nonceOf } from './letter';

const MOST_KEPT = 50;

export interface AnswerDeps {
  backend: BackendKind;
  connectionId: string;
  asks: Asks;
  broker: Pick<SourceBroker, 'withActive'>;
  post: Post;
  rows: Rows;
  report: SendReport;
}

type Call = (adapter: AgentAdapter, key: string) => Promise<unknown>;

/** Answers of the user to what an Agent asks. Each reaches it once. */
export class Answer {
  /** By nonce, for a page that asks twice. */
  private readonly given = new Map<string, Promise<Record<string, never>>>();
  private readonly inFlight = new Set<string>();

  constructor(private readonly deps: AnswerDeps) {}

  answer(params: Params<'answer'>): Promise<Record<string, never>> {
    const nonce = nonceOf(params.nonce);
    const known = this.given.get(nonce);
    if (known) return known;
    const result = this.give(params);
    this.given.set(nonce, result);
    if (this.given.size > MOST_KEPT) this.given.delete(this.given.keys().next().value!);
    result.catch((error: unknown) => {
      // It never reached the Agent, so the same answer may be given again.
      if (!(error instanceof Refused) || error.why !== UNCERTAIN) this.given.delete(nonce);
    });
    return result;
  }

  private async give(params: Params<'answer'>): Promise<Record<string, never>> {
    const { asks, broker, connectionId, post, rows } = this.deps;
    const { id } = params;
    const { session } = post.row(params.key);
    const find = (): PendingAsk => asks.pending(session, id) ?? refuse(HANDLED);
    const call = this.callFor(find(), params);
    const lock = `${session} ${id}`;
    if (this.inFlight.has(lock)) return refuse({ say: 'error.sendingPrevious' });
    this.inFlight.add(lock);
    try {
      await broker.withActive(connectionId, async (loan) => {
        // It may have been answered elsewhere, or be too old, by the time it is its turn.
        const pending = find();
        const answered = call(loan.adapter, pending.session ?? rows.scopeOf(post.row(params.key)).key);
        loan.written();
        try {
          await answered;
        } catch (error) {
          if (isLateAnswer(error) || !asks.pending(session, id)) {
            asks.answered(pending);
            return refuse(HANDLED);
          }
          asks.refresh(pending.session ?? session);
          return refuse(UNCERTAIN);
        }
        asks.answered(pending);
        this.tell(pending, params);
      }, { errand: 'urgent' });
      return {};
    } finally {
      this.inFlight.delete(lock);
    }
  }

  /** Only what was offered is passed on. */
  private callFor({ ask, form, of }: PendingAsk, { answers, dismiss, id, pick }: Params<'answer'>): Call {
    if (ask.type === 'question') {
      const response = dismiss ? { cancelled: true } : responseOf(ask, form === true, answers ?? {});
      if (!response) return refuse(answers ? UNSUPPORTED : { say: 'error.empty' });
      return async (adapter, key) => (adapter.questions ?? refuse(UNSUPPORTED)).respond(key, id, response);
    }
    const decision = pick && ask.picks.includes(pick) ? decisionOf(pick) : undefined;
    if (!decision) return refuse(UNSUPPORTED);
    return async ({ management }) => {
      const approvals = management?.approvals ?? refuse(UNSUPPORTED);
      return of === 'plugin' ? (approvals.resolvePlugin ?? refuse(UNSUPPORTED))(id, decision) : approvals.resolveExec(id, decision);
    };
  }

  private tell({ of }: PendingAsk, { pick }: Params<'answer'>): void {
    const decision = pick && decisionOf(pick);
    if (of !== 'question' && decision) this.deps.report.approvalResolved({ kind: of, decision });
  }
}
