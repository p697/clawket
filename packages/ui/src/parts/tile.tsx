import type { Source } from '@clawket/inbox';
import { useContext, useEffect, useState } from 'react';
import { Pictures } from './pictures';

const pictures = new WeakMap<Source, Map<string, Promise<string>>>();

/** One address per picture for as long as the page lives. Icons are few and small. */
function pictureOf(source: Source, ref: string): Promise<string> {
  let known = pictures.get(source);
  if (!known) pictures.set(source, (known = new Map()));
  let address = known.get(ref);
  if (!address) {
    address = source.bytes(ref, 'small').then(({ data, mime }) =>
      URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mime ?? '' })));
    address.catch(() => known.delete(ref));
    known.set(ref, address);
  }
  return address;
}

const initial = (name: string): string => /[\p{L}\p{N}]\p{M}*/u.exec(name)?.[0].toLocaleUpperCase() ?? '·';

/** What a project or an assistant looks like, or the first letter of its name. */
export function Tile({ source, name, icon, size }: { source: Source; name: string; icon?: string; size: number }) {
  const [address, setAddress] = useState<string>();
  const drawn = useContext(Pictures);
  useEffect(() => {
    let left = false;
    setAddress(undefined);
    if (icon && drawn) pictureOf(source, icon).then((found) => left || setAddress(found), () => undefined);
    return () => void (left = true);
  }, [source, icon, drawn]);
  const box = { width: size, height: size, borderRadius: Math.round(size * 0.29) };
  if (address) return <img className="tile" src={address} alt="" style={box} onError={() => setAddress(undefined)} />;
  return <span className="tile letter" style={{ ...box, fontSize: size * 0.42 }} aria-hidden="true">{initial(name)}</span>;
}
