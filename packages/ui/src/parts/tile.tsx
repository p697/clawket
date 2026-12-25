import type { Source } from '@clawket/inbox';
import { useContext, useEffect, useState } from 'react';
import { pictureOf } from '../store/bytes';
import { Pictures } from './pictures';

const initial = (name: string): string => /[\p{L}\p{N}]\p{M}*/u.exec(name)?.[0].toLocaleUpperCase() ?? '·';

/** What a project or an assistant looks like, or the first letter of its name. `live`: its source can be asked. */
export function Tile({ source, name, icon, size, live }: { source: Source; name: string; icon?: string; size: number; live: boolean }) {
  const [picture, setPicture] = useState<{ source: Source; icon: string; address: string }>();
  const drawn = useContext(Pictures);
  // Asked for again when the source is back, and what is there already stays meanwhile.
  useEffect(() => {
    let left = false;
    if (icon && drawn) pictureOf(source, icon).then((address) => left || setPicture({ source, icon, address }), () => undefined);
    return () => void (left = true);
  }, [source, icon, drawn, live]);
  const address = picture?.source === source && picture.icon === icon ? picture.address : undefined;
  const box = { width: size, height: size, borderRadius: Math.round(size * 0.29) };
  if (address) return <img className="tile" src={address} alt="" style={box} onError={() => setPicture(undefined)} />;
  return <span className="tile letter" style={{ ...box, fontSize: size * 0.42 }} aria-hidden="true">{initial(name)}</span>;
}
