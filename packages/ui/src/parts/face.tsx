import { useContext } from 'react';
import { agentPicture } from '../agents';
import { say } from '../i18n/t';
import type { Row } from '../store/merge';
import { AgentPicture } from './agent-picture';
import { Pictures } from './pictures';
import { Tile } from './tile';

/** Whose conversation it is: its project with the Agent in the corner, or the Agent alone. `busy` runs a line around it. */
export function Face({ row, size = 46, busy, bare }: { row: Pick<Row, 'item' | 'source' | 'agentName' | 'asOf'>; size?: number; busy?: boolean; bare?: boolean }) {
  const { item, source } = row;
  const drawn = useContext(Pictures);
  const agentName = say(row.agentName);
  const picture = agentPicture(item.agent);
  const alone = item.place.kind === 'none';
  const ring = size + 8;
  const small = { width: size * 0.4, height: size * 0.4 };
  return (
    <span className="face" style={{ width: size, height: size }}>
      {item.place.kind === 'none'
        ? <AgentPicture agent={item.agent} name={agentName} size={size} spoken />
        : <Tile source={source} name={item.place.name} icon={item.place.icon} size={size} live={row.asOf === undefined} />}
      {busy && (
        <svg className="arc" viewBox={`0 0 ${ring} ${ring}`} aria-hidden="true">
          <rect x="1" y="1" width={ring - 2} height={ring - 2} rx={alone ? ring / 2 : size * 0.29 + 3} pathLength="100" />
        </svg>
      )}
      {drawn && !alone && !bare && picture && <img className="badge" src={picture} alt={agentName} style={small} />}
    </span>
  );
}
