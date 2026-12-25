import { type AgentId, agentFace } from '@clawket/inbox';
import { asset } from './host/asset';

/** The picture of a product, or nothing where this build has none. Then its first letter stands in. */
export function agentPicture(agent: AgentId): string | undefined {
  const { picture } = agentFace(agent);
  return CLAWKET_PICTURES.includes(picture) ? asset(picture) : undefined;
}
