import type { Img } from '@clawket/inbox';
import { useContext, useEffect, useState } from 'react';
import { useChatHost, useCopy } from '../conversation/context';
import { NoAnswer } from '../host/no-answer';
import { say, t } from '../i18n/t';
import { useStore } from '../store/hooks';
import { whyOf } from '../store/outbox';
import { fileInfo, fileName, InConversation, kindOf, problem, useFile } from './context';
import { PEEK } from './fetch';
import { save } from './save';

export function Reader({ file, owner }: { file: Img; owner: boolean }) {
  const host = useChatHost();
  const store = useStore();
  const { copies } = useContext(InConversation)!;
  const kind = kindOf(file);
  const blocked = problem(file, host.language, copies.far);
  const text = kind === 'text' && (file.size ?? 0) <= PEEK;
  const photo = kind === 'image' && (!file.odd || file.small);
  const film = kind === 'video' || kind === 'audio';
  const request = blocked ? undefined : text ? 'text' : photo && file.odd ? 'small' : photo || film ? 'view' : undefined;
  const { url, loaded, progress, error } = useFile(file, request);
  const small = useFile(file, photo && !file.odd && file.small && !blocked && !url ? 'small' : undefined);
  const copy = useCopy();
  const [content, set] = useState<string>();
  const [why, fail] = useState<string>();
  const [busy, wait] = useState(false);
  const [zoom, enlarge] = useState(false);
  const [saving, update] = useState<number>();
  const local = owner && copies.source.kind === 'local';
  const name = fileName(file);
  const reveal = async (how: 'open' | 'find') => {
    if (!file.ref || !local) return;
    const shown = await store.act(copies.source.id, 'show', { ref: file.ref, how });
    if (shown?.how === 'find') store.toast(t('files.shownFolder'));
  };
  useEffect(() => {
    if (!loaded || !text) return;
    if (loaded.blob.size > PEEK) return fail(say({ say: 'file.large' }));
    void loaded.blob.text().then(set, () => fail(say({ say: 'file.failed' })));
  }, [loaded, text]);
  const exportFile = async (then: 'save' | 'preview' | 'share') => {
    if (busy) return;
    wait(true);
    const copy = copies.use(file, false, update);
    try {
      await save(host, name, await copy.loaded, then);
    } catch (error) {
      if (error instanceof NoAnswer && error.code === 'cancelled') return;
      store.toast(error instanceof NoAnswer && error.why ? error.why : whyOf(error));
    } finally {
      copy.release();
      wait(false);
      update(undefined);
    }
  };
  const folder = kind === 'folder';
  const info = blocked || error || why || (folder ? t('files.folder') : '');
  const percent = saving ?? progress;
  const fileError = () => fail(film ? t('files.noVideo') : say({ say: 'file.unreadable' }));
  const canSave = !blocked && !folder && (host.kind !== 'phone' || host.can.save || host.can.share);
  return (
    <>
      {info ? <p role="status">{info}</p> : <>
        {photo && (url || small.url) && <button className={zoom ? 'sharp widePhoto' : 'sharp'} onClick={() => enlarge(!zoom)}>
          <img src={url ?? small.url} alt={name} onError={fileError} />
        </button>}
        {film && url && (kind === 'video'
          ? <video controls playsInline autoPlay src={url} onError={fileError} />
          : <audio controls autoPlay src={url} onError={fileError} />)}
        {text && content !== undefined && <pre dir="ltr">{content}</pre>}
        {request && !url && !small.url && percent == null && <p role="status">{t('parts.opening')}</p>}
      </>}
      <div className="fileActions">
        {percent !== undefined && percent < 100
          ? <span role="status">{t('files.loading', { percent })}</span>
          : <span>{fileInfo(file, host.language)}</span>}
        {content && <button className="pill" onClick={() => copy(content)}>{t('parts.copy')}</button>}
        {local && <button className="pill" onClick={() => reveal('find')}>
          {t(host.os === 'mac' ? 'files.finder' : 'files.showFolder')}
        </button>}
        {!folder && (local || host.can.preview) && (
          <button className="pill" disabled={busy} onClick={() => local ? reveal('open') : exportFile('preview')}>{t('files.openWith')}</button>
        )}
        {canSave && <button className="pill" disabled={busy} onClick={() => exportFile(host.kind === 'phone' && !host.can.save ? 'share' : 'save')}>
          {t(host.kind === 'phone' && !host.can.save ? 'conv.share' : 'files.save')}
        </button>}
      </div>
    </>
  );
}
