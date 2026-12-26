import type { Pic, Seat } from '@clawket/inbox';
import { useContext, useState } from 'react';
import { useChatHost } from '../conversation/context';
import { t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Pictures } from '../parts/pictures';
import { Sheet } from '../parts/sheet';
import { useStore } from '../store/hooks';
import { whyOf } from '../store/outbox';

const SOURCES = ['camera', 'library', 'files'] as const;
type From = typeof SOURCES[number];
const NAME = { camera: 'composer.camera', library: 'composer.library', files: 'composer.addFile' } as const;

export function Attach({ id, takes }: { id: string; takes: Seat['takes'] }) {
  const host = useChatHost();
  const store = useStore();
  const [open, show] = useState(false);
  const [busy, set] = useState(false);
  const choices = SOURCES.filter((from) => host.can[from] && (from === 'files' ? takes.files : takes.images));
  if (!choices.length) return null;
  const pick = async (from: From) => {
    if (busy) return;
    set(true);
    try {
      const pics = await host.ask({ t: 'pick', from, max: 6 });
      const draft = store.now().drafts[id];
      if (pics.length) store.draft(id, { text: draft?.text ?? '', pics: [...(draft?.pics ?? []), ...pics] });
    } catch (error) {
      store.toast(whyOf(error));
    } finally {
      set(false);
    }
  };
  const title = t(takes.files ? 'composer.addFile' : 'composer.addImage');
  return (
    <>
      <button className="ib" aria-label={title} disabled={busy} onClick={() => choices.length === 1 ? pick(choices[0]) : show(true)}>
        <Icon name="plus" size={22} />
      </button>
      {open && (
        <Sheet title={title} close={() => show(false)}>
          {(leave) => (
            <div className="sheetBody">
              {choices.map((from) => (
                <button key={from} className="pill" onClick={() => { leave(); void pick(from); }}>{t(NAME[from])}</button>
              ))}
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}

export function Chosen({ pics, remove }: { pics: Pic[]; remove(index: number): void }) {
  const draw = useContext(Pictures);
  return (
    <div className="chosen">
      {pics.map(({ thumb, id, name }, i) => (
        <div key={`${id}/${i}`}>
          {draw && thumb && /^data:image\/(png|jpeg|webp);base64,/.test(thumb)
            ? <img alt={name} src={thumb} /> : <bdi>{name}</bdi>}
          <button className="ib" aria-label={t('composer.removeFile')} onClick={() => remove(i)}><Icon name="x" size={16} /></button>
        </div>
      ))}
    </div>
  );
}
