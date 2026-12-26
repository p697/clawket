import { useContext, useEffect, useState } from 'react';
import { Pictures } from '../parts/pictures';
import { useChatHost } from './context';

export function Wallpaper() {
  const host = useChatHost();
  const draw = useContext(Pictures);
  const [wall, set] = useState(host.look.wallpaper);
  const [url, picture] = useState<string>();
  const { id, kind, blur, dim } = wall;
  useEffect(() => host.on((message) => {
    if (message.t === 'look') set(host.look.wallpaper);
  }), [host]);
  useEffect(() => {
    picture(undefined);
    if (!draw || !id || kind === 'plain') return;
    let done = false;
    void host.ask({ t: 'wallpaper', id }).then(({ mime, data }) => {
      if (!done && /^image\/(png|jpeg|webp)$/.test(mime)) picture(`data:${mime};base64,${data}`);
    }, () => {});
    return () => { done = true; };
  }, [draw, host, kind, id]);
  return url && <img className="wallpaper" alt="" src={url} style={{ opacity: 1 - dim, filter: `blur(${blur}px)` }} />;
}
