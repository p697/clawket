import type { BackendKind } from '@clawket/agent-protocol';
import type { Text } from './say';
import type { AgentId, Member, Seat } from './types';

/** Only a sole assistant or the Agent's explicit default can be used for free. Never assume list order. */
export const freeMember = ({ members }: Pick<Seat, 'members'>): Member | undefined =>
  members?.find((member) => 'main' in member && member.main === true) ?? (members?.length === 1 ? members[0] : undefined);

/** How a product looks and is called where no source has said so. */
export interface AgentFace {
  /** Product name, never translated, or a phrase where there is no product. A `Seat` may carry a better one. */
  name: Text;
  /** File name of its picture. */
  picture: string;
  /** What its own window is called: a conversation opens in ChatGPT, or runs in Terminal. */
  window: Text;
}

const TERMINAL: Text = { say: 'name.app.terminal' };
const FACES: Readonly<Record<BackendKind, AgentFace>> = {
  openclaw: { name: 'OpenClaw', picture: 'openclaw.png', window: 'OpenClaw' },
  hermes: { name: 'Hermes', picture: 'hermes.png', window: 'Hermes' },
  'local-model': { name: { say: 'name.localModel' }, picture: 'local-model.png', window: TERMINAL },
  pi: { name: 'Pi', picture: 'pi.png', window: TERMINAL },
  codex: { name: 'Codex', picture: 'codex.png', window: 'ChatGPT' },
  'claude-code': { name: 'Claude Code', picture: 'claude-code.png', window: 'Claude' },
  'deepseek-harness': { name: 'DeepSeek Harness', picture: 'deepseek-harness.png', window: 'DeepSeek Harness' },
};

/** A newer source may send an Agent this client does not know. It keeps its id as its name. */
export const agentFace = (agent: AgentId): AgentFace =>
  Object.hasOwn(FACES, agent)
    ? FACES[agent as BackendKind]
    : { name: agent, picture: 'agent.png', window: agent };
