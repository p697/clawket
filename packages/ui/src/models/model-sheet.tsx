import { type Choice, type Model, type Picker, settle, type Text } from '@clawket/inbox';
import { useState } from 'react';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';

const LEVELS = new Set(['off', 'on', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', 'adaptive']);
const NOTES = new Set(['ultra', 'persistent', 'adaptive']);
const speed = (id: string) => say({ say: `model.speed.${id}` });

function level(model: Model, id: string): string {
  const text = model.levels.find((one) => one.id === id)?.label;
  if (text === 'on') return say({ say: 'model.level.on' });
  if (text) return say(text);
  if (id === 'none') return say({ say: 'model.level.off' });
  return LEVELS.has(id) ? say({ say: `model.level.${id}` }) : id;
}

/** Only the current picker can interpret a persisted setting. */
export function summary(picker: Picker | undefined, choice: Choice) {
  const chosen = settle(picker, choice);
  const { model } = chosen;
  if (!model) return t('models.model');
  return [
    model.name, chosen.level && model.levels.length > 1 && level(model, chosen.level),
    chosen.speed !== 'standard' && speed(chosen.speed),
  ].filter(Boolean).join(' · ');
}

function faster(item: Model['speeds'][number]) {
  return [
    item.times && say({ say: 'model.speed.times', with: { times: item.times } }),
    item.paid ? say({ say: 'model.speed.paid' }) : item.more && say({ say: 'model.speed.more' }),
  ].filter(Boolean).join(' · ');
}

interface Props {
  title: string;
  picker?: Picker;
  initial: Choice;
  error?: Text;
  busy: boolean;
  retry(): void;
  apply(choice: Choice): void;
  close(): void;
}

export function ModelSheet({ title, picker, initial, error, busy, retry, apply, close }: Props) {
  const [draft, edit] = useState(initial);
  const { model, level: deep, speed: fast } = settle(picker, draft);
  const [show, more] = useState(false);
  const all = picker?.models ?? [];
  const shown = show || all.length <= 6 ? all : all.filter((one, i) => i < 5 || one === model);
  const row = (id: string, name: string, note: string, on: boolean, act: () => void) => (
    <button className="choiceRow" key={id} aria-pressed={on} onClick={act} disabled={busy}>
      <span><b dir="auto">{name}</b>{note && <small dir="auto">{note}</small>}</span>
      {on && <Icon name="check" size={18} />}
    </button>
  );
  return (
    <Sheet title={title} close={close}>
      {() => (
        <div className="sheetBody choices models">
          {busy && <p role="status" className="help">{t('parts.opening')}</p>}
          {error || (!busy && !all.length) ? (
            <>
              <p className="help" role="alert">{error ? say(error) : t('models.failed')}</p>
              <button className="pill" onClick={retry} disabled={busy}>{t('parts.retry')}</button>
            </>
          ) : all.length ? (
            <>
              <div className="modelRows">
                {shown.map((one) => row(one.id, one.name, say(one.about), one === model, () => {
                  if (model !== one) edit({ model: one.id, speed: 'standard' });
                }))}
                {shown.length < all.length && (
                  <button className="pill" onClick={() => more(true)}>{t('parts.moreCount', { count: all.length - shown.length })}</button>
                )}
                {model && model.levels.length > 0 && <>
                  <h3>{t('models.thinking')}</h3>
                  {model.level && row('default', t('models.modelDefault', { level: level(model, model.level) }), '', !draft.level
                    && deep === model.level, () => edit({ ...draft, level: null }))}
                  {model.levels.map(({ id }) => row(id, level(model, id), NOTES.has(id) ? say({ say: `model.level.${id}Why` }) : '',
                    deep === id && (draft.level != null || model.level !== deep), () => edit({ ...draft, level: id })))}
                </>}
                {model && model.speeds.length > 0 && <>
                  <h3>{t('models.speed')}</h3>
                  {row('standard', speed('standard'), '', fast === 'standard', () => edit({ ...draft, speed: 'standard' }))}
                  {model.speeds.map((one) => row(one.id, speed(one.id), faster(one), fast === one.id,
                    () => edit({ ...draft, speed: one.id })))}
                </>}
              </div>
              <button className="wideBtn" disabled={busy || !model} onClick={() => apply(draft)}>{t('parts.ok')}</button>
            </>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}
