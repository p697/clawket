import { type Img, levelOf, type Pic, type UiHost } from '@clawket/inbox';
import { useState } from 'react';
import { t } from '../i18n/t';
import { isHandedOver, sourceOfEcho } from '../store/echoes';
import { useShared, useStore } from '../store/hooks';
import { sourceOf } from '../store/ids';
import type { State } from '../store/state';

interface Entry {
  kind: 'files.prDraft' | 'conv.queued' | 'conv.unsure' | 'conv.notSent';
  text: string;
  files?: readonly (Pic | Img)[];
}

/** Only a draft or pending message on this computer. Never include the new-chat draft or somebody else's queue. */
export function unsent({ drafts, echoes, convs, access }: Pick<State, 'drafts' | 'echoes' | 'convs' | 'access'>, id: string): Entry[] {
  const list: Entry[] = [];
  const seen = new Set<string>();
  for (const [key, { text, pics }] of Object.entries(drafts)) {
    if (sourceOf(key) === id) list.push({ kind: 'files.prDraft', text, files: pics });
  }
  for (const echo of Object.values(echoes).flat()) {
    if (sourceOfEcho(echo) !== id || isHandedOver(echo)) continue;
    const kind = echo.state === 'failed' ? 'conv.notSent' : echo.to === 'waiting' ? 'conv.queued' : 'conv.unsure';
    list.push({ kind, text: echo.text, files: echo.pics });
    seen.add(echo.nonce);
  }
  for (const { key, item, queued, unsure } of Object.values(convs)) {
    if (sourceOf(key) !== id || access.loading || levelOf(access, item) !== 'open') continue;
    for (const { nonce, text, files, by } of queued) {
      if (!by && !seen.has(nonce)) list.push({ kind: 'conv.queued', text, files });
    }
    for (const { nonce, text, files } of unsure) {
      if (!seen.has(nonce)) list.push({ kind: 'conv.unsure', text, files });
    }
  }
  return list;
}

export function Unsent({ host, entries, removed }: { host: UiHost; entries: Entry[]; removed?: boolean }) {
  const store = useStore();
  const [busy, wait] = useState(false);
  if (!entries.length) return null;
  const text = entries.map((one) => one.text).filter(Boolean).join('\n\n');
  const copy = async () => {
    wait(true);
    try {
      await host.ask({ t: 'copy', text });
      store.toast(t('words.copied'));
    } catch { store.toast({ say: 'error.other' }); }
    finally { wait(false); }
  };
  return <>
    <p>{t(removed ? 'conv.goneText' : 'conv.removeUnsent')}</p>
    <div className="unsent">
      {entries.map((entry, index) => (
        <div key={index}>
          <small>{t(entry.kind)}</small>
          {entry.text && <p dir="auto">{entry.text}</p>}
          {entry.files?.map((file, at) => <small dir="auto" key={at}>{file.name || t('files.file')}</small>)}
        </div>
      ))}
    </div>
    {text && <button className="pill" data-copy-unsent disabled={busy} onClick={copy}>{t('parts.copy')}</button>}
  </>;
}

export function BeforeLeaving({ host, id }: { host: UiHost; id: string }) {
  const drafts = useShared((state) => state.drafts);
  const echoes = useShared((state) => state.echoes);
  const convs = useShared((state) => state.convs);
  const access = useShared((state) => state.access);
  return <Unsent host={host} entries={unsent({ drafts, echoes, convs, access }, id)} />;
}
