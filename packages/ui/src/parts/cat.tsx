import { useContext, useEffect, useRef, useState } from 'react';
import { isCalm } from '../look';
import { Pictures } from './pictures';

const { eyes, height, parts, width } = CLAWKET_CAT;
const HOP: Keyframe[] = [
  { transform: 'none' }, { transform: 'scale(1.08,.86) translateY(3px)' }, { transform: 'scale(.95,1.06) translateY(-9px)' },
  { transform: 'scale(1.05,.94)' }, { transform: 'none' },
];
const TILT: Keyframe[] = [{ transform: 'none' }, { transform: 'rotate(-14deg)' }, { transform: 'rotate(-14deg)' }, { transform: 'none' }];

/** Watches over the list. It looks aside while something runs, sleeps without a connection, and plays when it is touched. */
export function Cat({ size = 34, looks, asleep, glad }: { size?: number; looks?: boolean; asleep?: boolean; glad?: boolean }) {
  const box = useRef<SVGSVGElement>(null);
  const [blinks, setBlinks] = useState(false);
  const drawn = useContext(Pictures);
  const blink = (time: number) => {
    setBlinks(true);
    return setTimeout(() => setBlinks(false), time);
  };
  const twitch = (ear: number) => {
    const turn = (angle: number) => ({ transform: `rotate(${ear ? angle : -angle}deg)` });
    box.current?.querySelectorAll('.ear')[ear]?.animate([{ transform: 'none' }, turn(13), turn(-3), { transform: 'none' }], { duration: 340, easing: 'ease-out' });
  };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(() => {
        if (!isCalm()) {
          blink(130);
          if (Math.random() < 0.3) twitch(Math.random() < 0.5 ? 0 : 1);
        }
        wait();
      }, 2_600 + Math.random() * 4_200);
    };
    wait();
    return () => clearTimeout(timer);
  }, []);
  const play = () => {
    if (isCalm()) return;
    const choice = Math.floor(Math.random() * 3);
    if (choice === 0) box.current?.animate(HOP, { duration: 460, easing: 'ease-out' });
    else if (choice === 1) box.current?.animate(TILT, { duration: 900, easing: 'ease-in-out' });
    else {
      twitch(0);
      setTimeout(() => twitch(1), 130);
    }
    blink(160);
  };
  const mood = [glad && 'glad', looks && 'looks', (asleep || blinks) && 'shut'].filter(Boolean).join(' ');
  return (
    <svg ref={box} className={`cat ${mood}`} aria-hidden="true" width={size} height={(size * height) / width} viewBox={`0 0 ${width} ${height}`} onClick={play}>
      {drawn && parts.map(({ d, pivot, role, transform }) => (pivot ? (
        <g key={role} className="ear" style={{ transformOrigin: `${pivot.x}px ${pivot.y}px` }}><path d={d} transform={transform} /></g>
      ) : <path key={role} d={d} />))}
      {drawn && eyes.map((eye) => <rect key={eye.x} className="eye" {...eye} />)}
      {drawn && eyes.map(({ width: wide, x, y }) => (
        <path key={x} className="smile" d={`M${x - 0.5} ${y + 13}q${wide / 2 + 0.5} -12 ${wide + 1} 0`} />
      ))}
    </svg>
  );
}
