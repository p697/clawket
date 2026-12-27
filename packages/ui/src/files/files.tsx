import type { Img } from '@clawket/inbox';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { useChatHost } from '../conversation/context';
import { t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Pictures } from '../parts/pictures';
import { fileInfo, fileName, InConversation, InReply, kindOf, problem, useFile } from './context';

function Preview({ file, title }: { file: Img; title: string }) {
  const visible = useContext(Pictures);
  const [seen, watch] = useState(false);
  const area = useRef<HTMLSpanElement>(null);
  const [failed, fail] = useState(false);
  const { w, h, small } = file;
  const { url, error } = useFile(file, visible && seen ? small ? 'small' : 'view' : undefined);
  const ratio = w && h ? Math.min(2.4, Math.max(.66, w / h)) : 1;
  useEffect(() => {
    if (seen) return;
    const observer = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) watch(true); }, { rootMargin: '100px' });
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, [seen]);
  return (
    <span className="photo" style={{ aspectRatio: ratio }} ref={area}>
      {error || failed ? <bdi>{title}</bdi> : url && <img src={url} alt={title} onError={() => fail(true)} />}
    </span>
  );
}

function Tile({ file, list }: { file: Img; list: Img[] }) {
  const host = useChatHost();
  const context = useContext(InConversation);
  const blocked = problem(file, host.language, !!context?.copies.far);
  const name = fileName(file);
  const kind = kindOf(file);
  const photo = kind === 'image';
  const film = kind === 'video' || kind === 'audio';
  const playable = !!context && !!file.ref && !blocked;
  // A multi-megabyte original without a thumbnail is a deliberate tap, even on fast connections.
  const inline = file.small || (!file.odd && (file.size ?? Infinity) <= 2_000_000);
  const picture = playable && ((photo && inline) || (kind === 'video' && file.small));
  const why = blocked || fileInfo(file, host.language);
  const title = photo ? t('files.viewBig', { name }) : film ? t('files.play', { name }) : name;
  return (
    <button type="button" className={picture ? 'pictureTile' : 'documentTile'} aria-label={title} disabled={!playable}
      onClick={() => context?.open({ list, index: list.indexOf(file) })}>
      {picture ? <Preview file={file} title={name} /> : <>
        <Icon name={film ? 'play' : 'document'} />
        <span><bdi>{name}</bdi>{why && <small>{why}</small>}</span>
      </>}
      {picture && film && <span className="play"><Icon name="play" /></span>}
    </button>
  );
}

export function Files({ files }: { files?: Img[] }) {
  if (!files?.length) return null;
  const photos = files.filter((file) => kindOf(file) === 'image' && !file.gone && file.ref);
  return (
    <div className="gifts">
      {files.map((file, index) => <Tile file={file} key={`${file.ref}/${index}`}
        list={photos.includes(file) ? photos : [file]} />)}
    </div>
  );
}

/** Only a file the source explicitly paired with the exact path can open. */
export function LocalLink({ path, children, picture }: { path: string; children: ReactNode; picture?: true }) {
  const links = useContext(InReply);
  const context = useContext(InConversation);
  if (!links || !Object.hasOwn(links, path)) return <>{children}</>;
  const file = links[path];
  if (!context || !file || !file.ref || file.gone) return <>{children}</>;
  if (picture && kindOf(file) === 'image') return <Tile file={file} list={[file]} />;
  return <button className="address" role="link" onClick={() => context.open({ list: [file], index: 0 })}>{children}</button>;
}
