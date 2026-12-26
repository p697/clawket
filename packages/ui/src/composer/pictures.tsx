import type { Pic, Seat } from '@clawket/inbox';
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useChatHost } from '../conversation/context';
import { NoAnswer } from '../host/no-answer';
import { t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Pictures } from '../parts/pictures';
import { Sheet } from '../parts/sheet';
import { keepFile, MOST, observe, progressOf } from '../store/attachments';
import { newNonce } from '../store/bytes';
import { useStore } from '../store/hooks';
import { whyOf } from '../store/outbox';

const SOURCES = ['camera', 'library', 'files', 'paste'] as const;
type From = typeof SOURCES[number];
const NAME = { camera: 'composer.camera', library: 'composer.library', files: 'composer.addFile', paste: 'composer.paste' } as const;

interface Props {
  id: string;
  takes: Seat['takes'];
  shortcut?: { from: 'camera' | 'library'; done(): void };
}

export function Attach({ id, takes, shortcut }: Props) {
  const host = useChatHost();
  const store = useStore();
  const phone = host.kind === 'phone';
  const [open, show] = useState(false);
  const [over, drag] = useState(false);
  const [busy, set] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const choices = SOURCES.filter((from) => host.can[from] && (from === 'files' ? takes.files : takes.images));
  const supported = takes.files || takes.images;
  const title = t(takes.files ? 'composer.addFile' : 'composer.addImage');
  const pick = async (from: From | File[]) => {
    if (busy) return;
    const max = MOST - (store.now().drafts[id]?.pics?.length ?? 0);
    if (max <= 0 || (Array.isArray(from) && from.length > max)) return store.toast(t('composer.six'));
    set(true);
    try {
      let pics: Pic[] = [];
      let pasted: string | undefined;
      if (Array.isArray(from)) {
        // Read one image at a time, including when the user drops a whole group.
        for (const file of from) pics.push(await keepFile(file, newNonce()));
      } else if (from === 'paste') {
        const clip = await host.ask({ t: 'paste' });
        pics = clip.pics;
        pasted = clip.text;
      } else pics = await host.ask({ t: 'pick', from, max });
      if (!pics.length && !pasted) return;
      const draft = store.now().drafts[id];
      if ((draft?.pics?.length ?? 0) + pics.length > MOST) return store.toast(t('composer.six'));
      if (pics.some((pic) => pic.mime.startsWith('image/') ? !takes.images : !takes.files)) {
        return store.toast(takes.images ? t('composer.onlyImages') : { say: 'error.unsupported' });
      }
      store.draft(id, { text: [draft?.text, pasted].filter(Boolean).join('\n'), pics: [...(draft?.pics ?? []), ...pics] });
    } catch (error) {
      if (error instanceof NoAnswer && error.code === 'cancelled') return;
      store.toast(error instanceof NoAnswer && error.why ? error.why : whyOf(error));
    } finally {
      set(false);
    }
  };
  useEffect(() => {
    if (!shortcut || !phone) return;
    shortcut.done();
    if (choices.includes(shortcut.from)) void pick(shortcut.from);
  }, [shortcut, phone]);
  useEffect(() => {
    const area = button.current?.closest<HTMLElement>('.conv');
    if (!area || phone || !supported) return;
    const place = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      drag(event.type !== 'drop');
      if (event.type === 'drop') void pick([...event.dataTransfer.files]);
    };
    const leave = (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node) || !area.contains(event.relatedTarget)) drag(false);
    };
    const paste = (event: ClipboardEvent) => {
      if (!event.clipboardData?.files.length) return;
      event.preventDefault();
      void pick([...event.clipboardData.files]);
    };
    area.addEventListener('dragover', place);
    area.addEventListener('drop', place);
    area.addEventListener('dragleave', leave);
    area.addEventListener('paste', paste);
    return () => {
      area.removeEventListener('dragover', place);
      area.removeEventListener('drop', place);
      area.removeEventListener('dragleave', leave);
      area.removeEventListener('paste', paste);
    };
  }, [id, phone, supported, takes, busy, store]);
  if (!supported || (phone && !choices.length)) return null;
  return (
    <>
      <button className="ib attach" ref={button} aria-label={title} disabled={busy}
        onClick={() => !phone ? input.current?.click() : choices.length === 1 ? pick(choices[0]) : show(true)}>
        <Icon name="plus" size={22} />
      </button>
      {!phone && <input hidden ref={input} type="file" multiple accept={takes.files ? undefined : 'image/png,image/jpeg,image/gif,image/webp'}
        onChange={({ currentTarget }) => {
          void pick([...(currentTarget.files ?? [])]);
          currentTarget.value = '';
        }} />}
      {over && <div className="putFiles" role="status">{t('composer.drop')}</div>}
      {open && (
        <Sheet title={title} close={() => show(false)}>
          {(leave) => (
            <div className="sheetBody">
              {choices.map((from) => (
                <button key={from} className="pill" data-pick-from={from} onClick={() => { leave(); void pick(from); }}>{t(NAME[from])}</button>
              ))}
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}

function Progress({ pic }: { pic: Pic }) {
  const value = useSyncExternalStore((update) => observe(pic, update), () => progressOf(pic));
  return value === undefined ? null : <progress max={100} value={value} aria-label={pic.name} />;
}

export function Chosen({ pics, remove }: { pics: Pic[]; remove?(index: number): void }) {
  const draw = useContext(Pictures);
  return (
    <div className="chosen">
      {pics.map(({ thumb, id, name }, i) => (
        <div key={`${id}/${i}`}>
          {draw && thumb && /^data:image\/(png|jpeg|webp);base64,/.test(thumb)
            ? <img alt={name} src={thumb} /> : <bdi>{name}</bdi>}
          {remove ? <button className="ib" aria-label={t('composer.removeFile')} onClick={() => remove(i)}><Icon name="x" size={16} /></button>
            : <Progress pic={pics[i]} />}
        </div>
      ))}
    </div>
  );
}
