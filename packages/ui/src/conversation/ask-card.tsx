import type { Ask, Field, Params, Pick } from '@clawket/inbox';
import { useEffect, useRef, useState } from 'react';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { newNonce } from '../store/bytes';
import { useStore } from '../store/hooks';
import type { Row } from '../store/merge';

const PICKS: Pick[] = ['once', 'always', 'deny'];
const PICK = { once: 'notify.allowOnce', always: 'notify.allowAlways', deny: 'notify.deny' };
type Reply = Omit<Params<'answer'>, 'key' | 'id' | 'nonce'>;
type Value = { typed: string } | { option: string[] };
const isText = (field: Field) => field.kind === 'text' || field.kind === 'long';
/** Older sources grant answers with write. A source can also make one request read-only. */
export const viewOnlyAsk = (ask: Ask) => 'viewOnly' in ask && ask.viewOnly === true;

function Inputs({ field, value, set }: { field: Field; value: Value; set(value: Value): void }) {
  const selected = 'option' in value ? value.option : [];
  return (
    <div className="inputs" role="group" aria-label={say(field.title)}>
      {field.header && <small dir="auto">{field.header}</small>}
      <strong dir="auto">{say(field.title)}</strong>
      {field.options.map(({ id, label, description }) => {
        const picked = selected.includes(id);
        const choose = () => set({ option: field.multi ? (picked ? selected.filter((one) => one !== id) : [...selected, id]) : [id] });
        return (
          <button key={id} className="answerOption" aria-pressed={picked} onClick={choose}>
            <span dir="auto">{say(label)}{description && <small dir="auto">{description}</small>}</span>
            {picked && <Icon name="check" size={17} />}
          </button>
        );
      })}
      {field.custom && !('typed' in value) && (
        <button className="answerOption" onClick={() => set({ typed: '' })}>{t('conv.noneOfThese')}</button>
      )}
      {'typed' in value && (
        <textarea className="answerText" dir="auto" aria-label={say(field.title)} rows={field.kind === 'long' ? 5 : 2}
          placeholder={say(field.hint) || t('conv.writeOwn')} value={value.typed} onChange={(e) => set({ typed: e.target.value })} />
      )}
    </div>
  );
}

function Question({ question, send }: { question: Extract<Ask, { type: 'question' }>; send(reply: Reply): void }) {
  const { fields, message } = question;
  const [values, set] = useState<Value[]>(() => fields.map((field) => isText(field) ? { typed: field.prefill ?? '' } : { option: [] }));
  const answers = fields.map(({ id }, i) => {
    const value = values[i];
    return [id, 'typed' in value ? (value.typed.trim() ? [value.typed] : []) : value.option] as const;
  });
  return (
    <>
      {message && <p className="askMessage" dir="auto">{say(message)}</p>}
      {fields.map((field, index) => (
        <Inputs key={field.id} field={field} value={values[index]}
          set={(value) => set((all) => all.map((was, i) => i === index ? value : was))} />
      ))}
      <div className="answerButtons">
        <button className="pill primary" disabled={!answers.length || answers.some(([, chosen]) => !chosen.length)}
          onClick={() => send({ answers: Object.fromEntries(answers) })}>{t('conv.answerThis')}</button>
        <button className="pill" onClick={() => send({ dismiss: true })}>{t('parts.cancel')}</button>
      </div>
    </>
  );
}

function Approval({ ask, name, send }: { ask: Extract<Ask, { type: 'approval' }>; name: string; send(reply: Reply): void }) {
  const { title, why, where, detail, picks } = ask;
  return (
    <>
      <strong dir="auto">{say(title)}</strong>
      <p className="note">{t('conv.onComputer', { name })}</p>
      {why && <p dir="auto">{say(why)}</p>}
      {detail && <pre dir="ltr">{detail}</pre>}
      {where && <code dir="ltr">{where}</code>}
      <div className="answerButtons" role="group" aria-label={say(title)}>
        {PICKS.filter((pick) => picks.includes(pick)).map((pick) => (
          <button className="pill" key={pick} data-pick={pick}
            onClick={() => send({ pick })}>{say({ say: PICK[pick] })}</button>
        ))}
      </div>
      {picks.includes('always') && <p className="note">{say({ say: PICK.always })} · {t('conv.alwaysWhy')}</p>}
    </>
  );
}

export function AskCard({ ask, row, ready }: { ask: Ask; row: Row; ready: boolean }) {
  const store = useStore();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [expired, expire] = useState<number>();
  const { id, until } = ask;
  useEffect(() => {
    if (until === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = until - Date.now();
      if (remaining <= 0) expire(until);
      else timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
    };
    check();
    return () => clearTimeout(timer);
  }, [until]);
  const answer = async (reply: Reply) => {
    if (!ready || sending.current || (until !== undefined && until <= Date.now())) return;
    const { opened, convs } = store.now();
    const current = convs[row.key];
    if (opened?.key !== row.key || !opened.me?.write || opened.level !== 'open'
      || current?.old || current?.gone || !current?.asks.includes(ask) || viewOnlyAsk(ask)) return;
    sending.current = true;
    setBusy(true);
    // Remains disabled after acceptance even if the updated list of asks takes a while to arrive.
    if (!await store.act(row.source.id, 'answer', { ...reply, id, key: row.key, nonce: newNonce() })) {
      sending.current = false;
      setBusy(false);
    }
  };
  if (!row.me?.write || viewOnlyAsk(ask)) return (
    <div className="askCard">
      {ask.type === 'approval' ? (
        <>
          <strong dir="auto">{say(ask.title)}</strong>
          {ask.detail && <pre dir="ltr">{ask.detail}</pre>}
        </>
      ) : ask.fields.map((field) => <p key={field.id} dir="auto">{say(field.title)}</p>)}
      <p className="note">{say({ say: 'route.answerElsewhere' })}</p>
    </div>
  );
  if (until !== undefined && (expired === until || until <= Date.now())) return <p className="note">{say({ say: 'notify.tooLate' })}</p>;
  return (
    <fieldset disabled={!ready || busy} className="askCard">
      {ask.type === 'approval'
        ? <Approval ask={ask} name={row.host.name} send={answer} />
        : <Question key={JSON.stringify(ask.fields)} question={ask} send={answer} />}
    </fieldset>
  );
}
