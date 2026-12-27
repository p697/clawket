import { type Conv, levelOf, type Live, spell, type Step, type Turn, type WorkEntry, wordEvent, wordProgress, wordReceipt } from '@clawket/inbox';
import { useMemo, useState } from 'react';
import { say, t } from '../i18n/t';
import { Eyes } from '../parts/eyes';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { useShared, useStore } from '../store/hooks';
import { sourceOf } from '../store/ids';
import { Words } from '../words/words';

type Work = NonNullable<Turn['work']>;

function Child({ conversation, close }: { conversation: Conv; close(): void }) {
  const access = useShared((state) => state.access);
  return (
    <Sheet title={say(conversation.item.title)} close={close}>
      {() => (
        <div className="sheetBody">
          {!access.loading && levelOf(access, conversation.item) === 'open'
            ? conversation.turns.map((turn) => (
              <div className="turn" key={turn.id}>
                {turn.me && <div className="me"><div dir="auto" className="bubble">{turn.me.text}</div></div>}
                {turn.reply.map((line) => <Words key={line.id} text={line.text} />)}
              </div>
            ))
            : <p>{say({ say: 'error.locked' })}</p>}
        </div>
      )}
    </Sheet>
  );
}

function Action({ step }: { step: Step }) {
  const { title, ms, detail, failed, child } = step;
  const store = useStore();
  const [opened, setOpened] = useState<Conv>();
  const [expanded, setExpanded] = useState(false);
  const line = (
    <>
      <span dir="auto">{say(title)}</span>
      {failed ? <small className="failed">{t('conv.stepFailed')}</small> : ms !== undefined && ms >= 1_000 && <small>{spell(ms, say)}</small>}
    </>
  );
  const open = async () => {
    if (!child) return;
    const source = sourceOf(child);
    if (!source) return;
    const { access, sources } = store.now();
    const row = sources.find((one) => one.id === source)?.items.find((item) => item.key === child);
    if (access.loading || (row && levelOf(access, row) !== 'open')) return store.toast({ say: 'error.locked' });
    const answer = await store.act(source, 'conv', { key: child });
    if (answer?.key === child) setOpened(answer);
  };
  return (
    <div className="recordStep">
      {detail
        ? <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{line}<Icon name="fold" size={15} /></button>
        : <div>{line}</div>}
      {expanded && <pre>{detail}</pre>}
      {child && <button className="pill" onClick={open}>{t('conv.showAll')}<Icon name="next" size={14} /></button>}
      {opened && <Child conversation={opened} close={() => setOpened(undefined)} />}
    </div>
  );
}

function Entries({ entries }: { entries: WorkEntry[] }) {
  return entries.map((entry, i) => {
    if ('say' in entry) return <Words key={i} text={entry.say} />;
    if ('event' in entry) return <p className="note" key={i}>{wordEvent(entry.event, say)}</p>;
    return <div key={i}>{entry.steps.map((step, j) => <Action key={j} step={step} />)}</div>;
  });
}

export function Receipt({ work }: { work: Work }) {
  const [show, setShow] = useState(false);
  const brief = wordReceipt(work.receipt, say, { time: false });
  const full = show && wordReceipt(work.receipt, say, { time: true });
  return (
    <>
      <button className="receipt" aria-haspopup="dialog" onClick={() => setShow(true)}>
        <span>{brief.text || t('conv.workRecord')}{brief.failed && <span className="failed"> · {brief.failed}</span>}</span>
        <Icon name="next" size={14} />
      </button>
      {full && (
        <Sheet title={t('conv.workRecord')} close={() => setShow(false)}>
          {() => (
            <div className="sheetBody trail">
              <p className="note">{[full.text, full.failed].filter(Boolean).join(' · ')}</p>
              <Entries entries={work.entries} />
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}

export function Activity({ live, work, waiting }: { live?: Live; work?: Work; waiting: boolean }) {
  const [show, setShow] = useState(false);
  // Freeze at the request. Opening the record and changing language do not add the user's wait.
  const pausedAt = useMemo(() => waiting ? Date.now() : undefined, [waiting, live?.runId]);
  const steps = Math.max(live?.steps ?? 0, work?.receipt.steps ?? 0);
  const said = () => live?.said.map((line, index) => <Words key={index} text={line} />);
  const text = live?.text && <Words text={live.text} live={!waiting} />;
  if (waiting && !steps && !show) {
    if (!work?.entries.length && !live?.said.length && !text) return null;
    return <div className="them">{work && <Entries entries={work.entries} />}{said()}{text}</div>;
  }
  const words = live?.text ? t('conv.writing') : say(live?.doing ?? { say: 'doing.thinking' });
  const available = waiting || !!(live?.said.length || work?.entries.length);
  const title = t(waiting ? 'conv.workRecord' : 'conv.doingNow');
  const progress = waiting && wordProgress(steps, live && pausedAt ? pausedAt - live.startedAt : work?.receipt.ms ?? 0, say);
  const label = waiting
    ? <span>{title}{progress && ' · '}{progress}</span>
    : <><Eyes writing={!!live?.text} /><span className="step">{words}</span></>;
  return (
    <div className="them">
      {text}
      {available ? (
        <button className={waiting ? 'receipt' : 'doing'} aria-haspopup="dialog" onClick={() => setShow(true)}>
          {label}<Icon name="next" size={14} />
        </button>
      ) : <div className="doing" role="status">{label}</div>}
      {show && (
        <Sheet title={title} close={() => setShow(false)}>
          {() => (
            <div className="sheetBody trail">
              {work && <Entries entries={work.entries} />}
              {said()}
              {waiting ? <p className="note">{progress}</p> : <div className="doing">{label}</div>}
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}
