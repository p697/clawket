import { asked, type Choice, type Project, settle } from '@clawket/inbox';
import { useEffect, useRef, useState } from 'react';
import { useSkills } from '../composer/skills';
import { DraftInput } from '../composer/draft-input';
import { Attach, Chosen } from '../composer/pictures';
import { say, t } from '../i18n/t';
import { ModelSheet, summary } from '../models/model-sheet';
import { useModels } from '../models/use-models';
import { Icon } from '../parts/icons';
import { MOST } from '../store/attachments';
import { NEW } from '../store/drafts';
import { useShared, useStore } from '../store/hooks';
import { Projects } from './projects';
import { type Recipient, type Start, which } from './recipients';

interface Props {
  who: Recipient;
  all: Recipient[];
  list?: Project[];
  project?: Project;
  select(next?: Project): void;
  choice: Choice;
  shortcut?: Start['shortcut'];
  change(next: Choice, paid: boolean): void;
  enabled: boolean;
  busy: boolean;
  wait(on: boolean): void;
  open(key: string): void;
}

export function Begin({ who, all, list, project, select, shortcut, choice, change, enabled, busy, wait, open }: Props) {
  const store = useStore();
  const { source, seat, member, id } = who;
  const draft = useShared((s) => s.drafts[NEW]);
  const lost = useShared((s) => s.echoes[NEW]);
  const pending = lost?.filter((echo) => !echo.create?.from && echo.create?.agent === id);
  const [show, projects] = useState(false);
  const model = enabled && source.host?.can.models && seat.models === 'each';
  const place = member?.id || project?.id;
  const query = useModels(source.id, { agent: id, ...(place && { project: place }) }, !!model);
  const here = useRef(true);
  const text = draft?.text ?? '';
  const pics = draft?.pics ?? [];
  const skills = useSkills(NEW, text, enabled && !busy && source.host?.can.skills
    ? { source: source.id, agent: id, ...(place && { project: place }) } : undefined,
    shortcut?.what === 'skills' ? shortcut.done : undefined);
  const { takes } = seat;
  const mismatch = pics.some(({ mime }) => mime.startsWith('image/') ? !takes.images : !takes.files);
  const reason = pics.length > MOST ? t('composer.six') : mismatch ? takes.images ? t('composer.onlyImages') : t('conv.textOnly', { agent: who.name }) : '';
  const owner = which(who, all);
  const hint = busy ? t('create.starting') : owner ? t('create.hintOf', { owner, agent: who.name }) : t('create.hint', { agent: who.name });
  const blocked = !enabled || !!busy || mismatch || pics.length > MOST || (!pics.length && !text.trim()) || !!(model && query.busy && Object.keys(choice).length);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const send = async () => {
    if (blocked || !draft || draft !== store.now().drafts[NEW]) return;
    wait(true);
    store.prefs.set('new.agent', who.token);
    const result = await store.create({
      agent: id, ...(place && { place }), text: text.trim(), pics,
      ...(model && query.picker && asked(query.picker, choice)),
    });
    wait(false);
    if (result.refused || !here.current) return;
    if (result.key) open(result.key);
    else store.toast(t('create.unsure'));
  };
  const apply = (next: Choice) => {
    if (!query.picker) return;
    const chosen = settle(query.picker, next);
    const paid = chosen.model?.speeds.some((one) => one.id === chosen.speed && one.paid) ?? false;
    change(asked(query.picker, next), paid);
    query.close();
  };
  return (
    <footer className="composer begin">
      {pending?.map((echo) => (
        <div key={echo.nonce} className="remain">
          {!!echo.pics.length && <Chosen pics={echo.pics} />}
          <p dir="auto">{echo.text}</p>
          <p>{echo.state === 'unsure' ? t('create.unsure') : echo.why ? say(echo.why) : t('create.starting')}</p>
          {(echo.state === 'unsure' || echo.state === 'failed') && (
            <button className="pill" onClick={() => store.edit(NEW, echo.nonce)}>{t('conv.edit')}</button>
          )}
        </div>
      ))}
      {reason && <p className="hint">{reason}</p>}
      <div className="writing">
        {(list || model || seat.modelHint) && (
          <div className="composeChoices">
            {list && <button className="modelChip projectChip" disabled={busy} onClick={() => projects(true)}>
              <span dir="auto">{project?.name || t('create.chooseProject')}</span><Icon name="fold" size={14} />
            </button>}
            {model ? (
              <button className="modelChip" aria-label={t('create.whichModel')} disabled={busy} onClick={query.open}>
                <span dir="auto">{summary(query.picker, choice)}</span><Icon name="fold" size={14} />
              </button>
            ) : seat.modelHint && <p className="help">{say(seat.modelHint)}</p>}
          </div>
        )}
        {!!pics.length && <Chosen pics={pics} remove={(index) => store.draft(NEW, { text, pics: pics.filter((_, i) => i !== index) })} />}
        {skills.menu}
        <div className="composeLine">
          <Attach id={NEW} takes={takes} shortcut={shortcut && (shortcut.what === 'camera' || shortcut.what === 'photos') ?
            { from: shortcut.what === 'camera' ? 'camera' : 'library', done: shortcut.done } : undefined} />
          <DraftInput id={NEW} skills={skills} placeholder={hint} send={send} shortcut={shortcut?.what === 'voice' ? shortcut.done : undefined} />
          <button className="ib sendMessage" aria-label={t('composer.send')} disabled={blocked} onClick={send}><Icon name="send" /></button>
        </div>
      </div>
      {show && list && <Projects who={who} list={list} current={project} select={select} close={() => projects(false)} />}
      {model && query.visible && <ModelSheet title={t('create.whichModel')} initial={choice} picker={query.picker} busy={query.busy}
        error={query.error} retry={query.open} apply={apply} close={query.close} />}
    </footer>
  );
}
