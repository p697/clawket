import type { AgentAdapter, AgentQuestion, Capabilities, PendingApproval } from '@clawket/agent-protocol';

/**
 * What a connection may be asked without being in use: which requests wait for the user.
 * Neither a watcher nor a source can load a history or write through it.
 */
export type ConnectionReader = Readonly<{
  capabilities: Capabilities;
  generation: number;
  /** Every approval of the connection, where its backend can say so in one read; else those of one conversation. */
  approvals?: Waiting<PendingApproval>;
  questions?: Waiting<{ sessionKey: string; question: AgentQuestion }>;
}>;

export type Waiting<T> = Readonly<{
  all?: () => Promise<T[]>;
  of?: (sessionKey: string) => Promise<T[]>;
}>;

export function connectionReader(adapter: AgentAdapter, generation: number): ConnectionReader {
  const { capabilities, management, questions } = adapter;
  const approvals = management?.approvals;
  return Object.freeze({
    capabilities,
    generation,
    ...(capabilities.execApproval && approvals ? {
      approvals: {
        ...(approvals.listPending ? { all: () => approvals.listPending!() } : {}),
        ...(approvals.listExec ? { of: (sessionKey: string) => approvals.listExec!(sessionKey) } : {}),
      },
    } : {}),
    ...(capabilities.agentQuestions && questions ? {
      questions: {
        ...(questions.listPending ? { all: () => questions.listPending!() } : {}),
        of: async (sessionKey: string) => (await questions.list(sessionKey)).map((question) => ({ sessionKey, question })),
      },
    } : {}),
  });
}
