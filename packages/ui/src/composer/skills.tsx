import type { Params, Skill } from '@clawket/inbox';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { useStore } from '../store/hooks';
import { whyOf } from '../store/outbox';

interface Scope extends Params<'skills'> { source: string }
interface List { scope: string; items: Skill[]; error?: string }

/** A skill is a visible part of the draft. The adapter supplies the complete invocation, including its punctuation. */
export function useSkills(id: string, text: string, scope?: Scope, shortcut?: () => void) {
  const store = useStore();
  const [list, show] = useState<List>();
  const [active, select] = useState(0);
  const [chosen, set] = useState<{ prefix: string; scope: string }>();
  const [dismissed, hide] = useState<string>();
  const [browse, open] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const target = scope ? JSON.stringify(scope) : '';
  const prefix = chosen && chosen.scope === target && text.startsWith(chosen.prefix) ? chosen.prefix : '';
  const command = !prefix && /^\/[^\s/]*$/.test(text);
  const visible = !!scope && (browse || (command && dismissed !== text));
  const term = command ? text.slice(1).toLowerCase() : '';
  const current = list?.scope === target ? list : undefined;
  const options = current?.items.filter((item) => {
    const line = [item.name, item.insert, say(item.about)].join(' ').toLowerCase();
    return line.includes(term) && item.insert.trim();
  }) ?? [];
  const index = Math.min(active, options.length - 1);
  const dismiss = () => { open(false); hide(text); };
  useEffect(() => {
    if (chosen && !prefix) set(undefined);
    if (dismissed !== text) hide(undefined);
    select(0);
  }, [text, target]);
  useEffect(() => {
    if (!shortcut) return;
    shortcut();
    if (scope) open(true);
  }, [shortcut]);
  useEffect(() => {
    if (!scope || !visible) return;
    let gone = false;
    const { source, ...params } = scope;
    show(undefined);
    void store.ask(source, 'skills', params).then(
      (items) => { if (!gone) show({ scope: target, items }); },
      (error) => { if (!gone) show({ scope: target, items: [], error: say(whyOf(error)) }); },
    );
    return () => { gone = true; };
  }, [target, visible, store]);
  const write = (next: string) => {
    const draft = store.now().drafts[id];
    if ((draft?.text ?? '') !== text) return;
    store.draft(id, { ...draft, text: next });
    input.current?.focus({ preventScroll: true });
  };
  const pick = (one: Skill) => {
    if (!scope) return;
    const prefix = one.insert.trimEnd() + ' ';
    set({ prefix, scope: target });
    dismiss();
    write(prefix + (command ? '' : text));
  };
  const remove = () => {
    set(undefined);
    write(text.slice(prefix.length));
  };
  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (prefix && event.key === 'Backspace' && !event.currentTarget.value) {
      event.preventDefault();
      remove();
      return true;
    }
    if (!visible) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
      return true;
    }
    if (index < 0) return false;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = (index + (event.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length;
      select(next);
      input.current?.closest('.writing')?.querySelectorAll('.suggestion')[next]?.scrollIntoView({ block: 'nearest' });
      return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      pick(options[index]);
      return true;
    }
    return false;
  };
  const menu = prefix ? (
    <button className="skillPrefix" onClick={remove}>
      <bdi>{prefix.trimEnd()}</bdi><Icon name="x" size={14} />
    </button>
  ) : visible && (
    <div className="suggestions">
      <div>
        <b>{t('conv.skills')}</b>
        <button className="ib" aria-label={t('parts.close')} onClick={dismiss}><Icon name="x" size={16} /></button>
      </div>
      {!current ? <p role="status">{t('home.reading')}</p> : current.error ? <p role="alert">{current.error}</p>
        : !options.length && <p>{t('parts.notFound', { text: term || t('conv.skills') })}</p>}
      {options.map((item, i) => (
        <button key={item.id} className="suggestion" aria-current={index === i} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(item)}>
          <bdi>{item.name}</bdi>
          {item.about && <small dir="auto">{say(item.about)}</small>}
        </button>
      ))}
    </div>
  );
  return { prefix, input, key, menu };
}
