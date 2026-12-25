import { useContext } from 'react';
import { agentPicture } from '../agents';
import { say } from '../i18n/t';
import type { Row } from '../store/merge';
import { Pictures } from './pictures';
import { Tile } from './tile';

/** Whose conversation it is: its project with the Agent in the corner, or the Agent alone. `busy` runs a line around it. */
export function Face({ row, size = 46, busy, bare }: { row: Row; size?: number; busy?: boolean; bare?: boolean }) {
  const { item, source } = row;
  const drawn = useContext(Pictures);
  const agentName = say(row.agentName);
  const picture = agentPicture(item.agent);
  const alone = item.place.kind === 'none';
  const ring = size + 8;
  const box = { width: size, height: size };
  const live = row.asOf === undefined;
  const small = { width: size * 0.4, height: size * 0.4 };
  return (
    <span className="face" style={box}>
      {item.place.kind !== 'none' ? (
        <Tile source={source} name={item.place.name} icon={item.place.icon} size={size} live={live} />
      ) : picture ? (
        drawn ? <img className="tile round" src={picture} alt={agentName} style={box} /> : <span className="tile round" style={box} />
      ) : (
        <Tile source={source} name={agentName} size={size} live={live} />
      )}
      {busy && (
        <svg className="arc" viewBox={`0 0 ${ring} ${ring}`} aria-hidden="true">
          <rect x="1" y="1" width={ring - 2} height={ring - 2} rx={alone ? ring / 2 : size * 0.29 + 3} pathLength="100" />
        </svg>
      )}
      {drawn && !alone && !bare && picture && <img className="badge" src={picture} alt={agentName} style={small} />}
    </span>
  );
}
