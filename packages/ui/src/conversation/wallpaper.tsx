import { CHAT_WALLPAPER_STROKE, CHAT_WALLPAPER_TILE, chatDoodles, type Look } from '@clawket/inbox';
import { useContext, useEffect, useId, useState } from 'react';
import { Pictures } from '../parts/pictures';
import { useChatHost } from './context';

function Pattern({ colors }: { colors: NonNullable<Look['chat']> }) {
  const id = 'tile' + useId().replace(/[^a-z0-9]/gi, '');
  return (
    <svg className="wallpaper" aria-hidden="true" style={{ backgroundImage: `linear-gradient(165deg, ${colors.gradient.join(', ')})` }}>
      <defs>
        <pattern id={id} patternUnits="userSpaceOnUse" width={CHAT_WALLPAPER_TILE} height={CHAT_WALLPAPER_TILE}>
          <g fill="none" stroke={colors.doodle} strokeOpacity={colors.doodleOpacity} strokeWidth={CHAT_WALLPAPER_STROKE}
            strokeLinecap="round" strokeLinejoin="round">
            {chatDoodles.map(({ transform, d }) => <path key={transform} transform={transform} d={d} />)}
          </g>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

export function Wallpaper() {
  const host = useChatHost();
  const draw = useContext(Pictures);
  const [look, set] = useState(host.look);
  const [photo, picture] = useState<{ wall: Look['wallpaper']; url?: string }>();
  const { wallpaper: wall, chat } = look;
  useEffect(() => host.on((message) => {
    if (message.t === 'look') set(host.look);
  }), [host]);
  useEffect(() => {
    if (!draw || !wall.id || wall.kind !== 'photo') {
      picture(undefined);
      return;
    }
    // "current" remains the same when the user picks a different photo. Ignore late answers for the old choice.
    let done = false;
    void host.ask({ t: 'wallpaper', id: wall.id }).then(({ mime, data }) => {
      if (!done) picture({ wall, url: /^image\/(png|jpeg|webp)$/.test(mime) ? `data:${mime};base64,${data}` : undefined });
    }, () => { if (!done) picture({ wall }); });
    return () => { done = true; };
  }, [draw, host, wall]);
  if (!draw || wall.kind === 'plain') return null;
  if (wall.kind === 'photo' && wall.id) {
    if (photo?.wall !== wall) return null;
    if (photo.url) return <img className="wallpaper" alt="" src={photo.url} onError={() => picture({ wall })}
      style={{ opacity: 1 - wall.dim, filter: `blur(${wall.blur}px)` }} />;
  }
  return chat ? <Pattern colors={chat} /> : null;
}
