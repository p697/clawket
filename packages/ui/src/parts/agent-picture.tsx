import type { AgentId } from '@clawket/inbox';
import { useContext } from 'react';
import { agentPicture } from '../agents';
import { Pictures } from './pictures';
import { Letter } from './tile';

/** The round picture of a product, or its first letter where this build has none. `name`: said aloud, if nothing beside it says it. */
export function AgentPicture({ agent, name, size, spoken }: { agent: AgentId; name: string; size: number; spoken?: boolean }) {
  const drawn = useContext(Pictures);
  const picture = agentPicture(agent);
  if (!picture) return <Letter name={name} size={size} round />;
  const box = { width: size, height: size };
  return drawn ? <img className="tile round" src={picture} alt={spoken ? name : ''} style={box} /> : <span className="tile round" style={box} />;
}

export interface AgentLook {
  agent: AgentId;
  name: string;
}
/** Up to three Agents in the space of one: side by side, or stacked to a triangle that covers none. */
export function Faces({ agents, small }: { agents: readonly AgentLook[]; small?: boolean }) {
  const shown = agents.slice(0, 3);
  const [one, more] = small ? [24, shown.length > 2 ? 13 : 16] : [24, shown.length > 2 ? 15 : 24];
  return (
    <span className={`faces of${shown.length}${small ? ' small' : ''}`}>
      {shown.map(({ agent, name }) => <AgentPicture key={agent} agent={agent} name={name} size={shown.length > 1 ? more : one} />)}
    </span>
  );
}
