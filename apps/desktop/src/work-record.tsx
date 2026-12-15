import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bot,
  CalendarClock,
  Check,
  ChevronRight,
  CircleX,
  Copy,
  Database,
  FileText,
  Globe,
  ListChecks,
  MessageCircleQuestion,
  PanelRight,
  Pause,
  Pencil,
  Plug,
  RotateCcw,
  Search,
  Send,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { HistoryMessage } from './model';
import { shortTime } from './inbox';
import {
  clock,
  groupKey,
  groupSpan,
  receipt,
  stepTime,
  stepsPhrase,
  spokenText,
  textOf,
  VERB,
  type Kind,
  type Step,
  type Turn,
} from './work';
import { failedPhrase } from '../../mobile/src/chat/turn-model';
import { t } from './copy';

const ICON: Record<Kind, typeof Terminal> = {
  command: Terminal,
  read: FileText,
  edit: Pencil,
  search: Search,
  web: Globe,
  memory: Database,
  schedule: CalendarClock,
  message: Send,
  plan: ListChecks,
  agent: Bot,
  mcp: Plug,
  question: MessageCircleQuestion,
  other: Wrench,
};

/** One line under a finished turn. It never expands in place. */
export const WorkReceipt = memo(function WorkReceipt({
  turn,
  earlier,
  open,
  toggle,
}: {
  turn: Turn;
  earlier: boolean;
  open: boolean;
  toggle: () => void;
}) {
  const { text, failed } = receipt(turn, earlier);
  return (
    <div className={'workReceipt' + (turn.anchor < 0 ? ' alone' : '')}>
      <button className={open ? 'on' : undefined} aria-expanded={open} onClick={toggle} title="查看工作记录">
        <PanelRight aria-hidden="true" />
        <span>
          {text}
          {failed && <b> · {failed}</b>}
        </span>
        <ChevronRight aria-hidden="true" />
      </button>
    </div>
  );
});

/** A fixed two-line bar while the newest turn runs. */
export function LiveWork({
  turn,
  all,
  said,
  thought,
  waiting,
  sending,
  open,
}: {
  turn?: Turn;
  all: HistoryMessage[];
  said?: string;
  thought?: string;
  waiting: boolean;
  sending: boolean;
  open?: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  const since = useRef(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const steps = turn?.steps ?? [];
  const running = steps.filter((s) => s.status === 'running');
  const current = running.at(-1) ?? steps.at(-1);
  const lastSaid = [...(turn?.entries ?? [])].reverse().find((e) => e.type === 'said');
  const line = said?.trim() || (lastSaid && spokenText(all[lastSaid.row])) || '';
  const start = turn?.startedAt ?? since.current;
  return (
    <button
      className={'liveWork' + (sending ? ' sending' : '')}
      role="status"
      onClick={open}
      disabled={!open || !steps.length}
      aria-label={steps.length ? '查看工作记录' : undefined}
    >
      <span className={'l1' + (!line && thought ? ' thinking' : '')}>
        {line ? lastParagraph(line) : thought ? lastSentence(thought) : ' '}
      </span>
      <span className="l2">
        {waiting ? <Pause aria-hidden="true" /> : <span className="spin" aria-hidden="true" />}
        {waiting ? (
          <span>等你处理</span>
        ) : sending ? (
          <span>正在发送</span>
        ) : running.length > 1 ? (
          <span>
            同时 {running.length} 步 · {VERB[current!.kind]} <code>{current!.target ?? current!.name}</code> 等
          </span>
        ) : current && current.status === 'running' ? (
          <span>
            {VERB[current.kind]} <code>{current.target ?? current.title ?? current.name}</code>
          </span>
        ) : (
          <span>{thought ? '正在思考' : '正在处理'}</span>
        )}
        <span className="time">
          {steps.length > 0 && `第 ${steps.length} 步 · `}
          {clock(now - start)}
          {steps.length > 0 && <ChevronRight aria-hidden="true" />}
        </span>
      </span>
    </button>
  );
}

function lastParagraph(text: string) {
  const parts = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return (parts.at(-1) ?? text).replace(/\s+/g, ' ');
}
function lastSentence(text: string) {
  const line = text.replace(/\s+/g, ' ').trim();
  const cut = Math.max(line.lastIndexOf('。', line.length - 2), line.lastIndexOf('. ', line.length - 3));
  return (cut > 0 && line.length - cut > 12 ? line.slice(cut + 1) : line).trim().slice(-160);
}

type Filter = 'all' | 'failed' | 'edits';

/** The work record for one turn, beside the conversation. Everything expands here. */
export function WorkRecord({
  turn,
  all,
  earlier,
  close,
}: {
  turn: Turn;
  all: HistoryMessage[];
  earlier: boolean;
  close: () => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [groups, setGroups] = useState<Record<string, boolean>>({});
  const [openSteps, setOpenSteps] = useState<Record<string, boolean>>({});
  const [raw, setRaw] = useState<Record<number, boolean>>({});
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  const edits = turn.steps.filter((s) => s.kind === 'edit');
  const files = new Set(edits.map((s) => s.target ?? s.message.id)).size;
  const want = (s: Step) =>
    filter === 'all' || (filter === 'failed' ? s.status === 'error' : s.kind === 'edit');
  const groupsList = turn.entries.filter((e) => e.type === 'steps');
  const single = groupsList.length === 1 && turn.steps.length <= 8;
  const lastGroup = groupsList.at(-1);
  const isOpen = (steps: Step[]) => {
    const k = groupKey(steps);
    if (k in groups) return groups[k];
    return (
      single ||
      steps.some((s) => s.status === 'error') ||
      (turn.live && lastGroup?.type === 'steps' && lastGroup.steps === steps)
    );
  };
  const stepKey = (s: Step) => (s.message.tool?.callId ? 'call:' + s.message.tool.callId : s.message.id);
  const stepOpen = (s: Step) => openSteps[stepKey(s)] ?? (filter !== 'all' || s.status === 'error');
  const end = turn.endedAt;
  const lines: ReactNode[] = [];
  const entries = turn.entries;
  entries.forEach((e, index) => {
    if (e.type === 'prompt') {
      lines.push(
        <li key="prompt" className="prompt">
          <span className="dot" aria-hidden="true" />
          <p>{all[e.row].text}</p>
        </li>,
      );
      return;
    }
    if (e.type === 'said') {
      const next = entries[index + 1];
      if (filter !== 'all' && !(next?.type === 'steps' && next.steps.some(want))) return;
      lines.push(
        <li key={'said' + e.row} className="said">
          <span className="dot" aria-hidden="true" />
          <p>{spokenText(all[e.row])}</p>
        </li>,
      );
      return;
    }
    if (e.type === 'event') {
      if (filter !== 'all') return;
      lines.push(
        <li key={'event' + e.row} className="event">
          <span className="dot icon" aria-hidden="true">
            <RotateCcw />
          </span>
          <button className="ghead" aria-expanded={!!raw[e.row]} onClick={() => setRaw({ ...raw, [e.row]: !raw[e.row] })}>
            <span className="lab">{e.label}</span>
            <ChevronRight aria-hidden="true" />
          </button>
          {raw[e.row] && <pre className="term">{all[e.row].text}</pre>}
        </li>,
      );
      return;
    }
    const steps = e.steps.filter(want);
    if (!steps.length) return;
    const open = filter !== 'all' || isOpen(e.steps);
    const failed = e.steps.filter((s) => s.status === 'error').length;
    const running = e.steps.some((s) => s.status === 'running');
    const span = groupSpan(e.steps);
    const k = groupKey(e.steps);
    lines.push(
      <li key={k} className={'group' + (open ? ' open' : '')}>
        <span className="dot icon" aria-hidden="true">
          {running ? <span className="spin" /> : failed ? <CircleX /> : <Check />}
        </span>
        <button
          className="ghead"
          aria-expanded={open}
          disabled={filter !== 'all'}
          onClick={() => setGroups({ ...groups, [k]: !open })}
        >
          <ChevronRight aria-hidden="true" />
          <span className="lab">
            {stepsPhrase(e.steps)}
            {failed > 0 && <b> · {failedPhrase(failed, t)}</b>}
          </span>
          {span !== undefined && <span className="t">{stepTime(span)}</span>}
        </button>
        {open && (
          <ol className="steps">
            {steps.map((s) => {
              const sk = stepKey(s);
              const shown = stepOpen(s);
              return (
                <li key={sk}>
                  <StepRow step={s} open={shown} toggle={() => setOpenSteps({ ...openSteps, [sk]: !shown })} />
                  {shown && <StepDetail step={s} />}
                </li>
              );
            })}
          </ol>
        )}
      </li>,
    );
  });
  if (!turn.live && end && filter === 'all')
    lines.push(
      <li key="end" className="said end">
        <span className="dot" aria-hidden="true" />
        <p>结束 · {shortTime(new Date(end))}</p>
      </li>,
    );
  const start = turn.startedAt;
  return (
    <aside className="record" aria-label="工作记录">
      <header>
        <div className="row">
          <button ref={heading} className="title" onClick={() => body.current?.scrollTo({ top: 0 })}>
            工作记录
          </button>
          <button className="x" aria-label="关闭工作记录" onClick={close}>
            <X />
          </button>
        </div>
        <p className="meta">
          {[
            start && (end && !turn.live ? `${shortTime(new Date(start))} – ${shortTime(new Date(end))}` : `${shortTime(new Date(start))} 开始`),
            `${turn.steps.length} 步`,
            groupsList.length > 1 && `${groupsList.length} 个阶段`,
            turn.live && '进行中',
            earlier && turn.prompt === undefined && '更早的步骤在旧消息里',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {(turn.failed > 0 || files > 0) && (
          <div className="tabs" role="group" aria-label="筛选">
            {(
              [
                ['all', '全部'],
                turn.failed > 0 && ['failed', `出错 ${turn.failed}`],
                files > 0 && ['edits', `改动 ${files}`],
              ].filter(Boolean) as [Filter, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value);
                  setOpenSteps({});
                  body.current?.scrollTo({ top: 0 });
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </header>
      <div className="recordBody" ref={body} tabIndex={-1}>
        <ol className="rail">{lines}</ol>
      </div>
    </aside>
  );
}

function StepRow({ step, open, toggle }: { step: Step; open: boolean; toggle: () => void }) {
  const Icon = ICON[step.kind];
  const diff = step.kind === 'edit' ? editDiff(step) : undefined;
  return (
    <button className={'step' + (step.status === 'error' ? ' bad' : '')} aria-expanded={open} onClick={toggle}>
      {step.status === 'running' ? <span className="spin" aria-hidden="true" /> : <Icon aria-hidden="true" />}
      <span className="v">{VERB[step.kind]}</span>
      <span className="d" title={step.target}>
        {step.title && step.target && step.kind !== 'command' ? step.title : (step.target ?? step.title ?? step.name)}
      </span>
      <span className="r">
        {step.status === 'error' ? (
          <>
            <CircleX aria-hidden="true" />
            出错
          </>
        ) : step.neutral ? (
          step.neutral
        ) : step.status === 'running' ? (
          '进行中'
        ) : diff && (diff.added || diff.removed) ? (
          `+${diff.added} −${diff.removed}`
        ) : step.status === 'unknown' && step.message.tool?.statusReported ? (
          '结果未知'
        ) : (
          stepTime(step.durationMs)
        )}
      </span>
    </button>
  );
}

function parse(args?: string): Record<string, unknown> | undefined {
  if (!args) return;
  try {
    const value: unknown = JSON.parse(args);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return;
  }
}
const s = (v: unknown) => (typeof v === 'string' ? v : undefined);

type DiffLine = { t: '+' | '-' | ' ' | '@'; s: string };
type Diff = { lines: DiffLine[]; added: number; removed: number };

function pair(before: string, after: string): DiffLine[] {
  const a = before.split('\n'),
    b = after.split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const out: DiffLine[] = [];
  a.slice(Math.max(0, head - 2), head).forEach((line) => out.push({ t: ' ', s: line }));
  a.slice(head, a.length - tail).forEach((line) => out.push({ t: '-', s: line }));
  b.slice(head, b.length - tail).forEach((line) => out.push({ t: '+', s: line }));
  a.slice(a.length - tail, a.length - tail + 2).forEach((line) => out.push({ t: ' ', s: line }));
  return out;
}
function patchLines(text: string): DiffLine[] {
  return text
    .split('\n')
    .filter((line) => !/^(\*\*\* (Begin|End) Patch|diff --git|index |--- |\+\+\+ )/.test(line))
    .map((line) =>
      line.startsWith('@@') || line.startsWith('*** ')
        ? { t: '@' as const, s: line.replace(/^\*\*\* /, '') }
        : line.startsWith('+')
          ? { t: '+' as const, s: line.slice(1) }
          : line.startsWith('-')
            ? { t: '-' as const, s: line.slice(1) }
            : { t: ' ' as const, s: line.replace(/^ /, '') },
    );
}

/** Edits from Claude Code, Codex, OpenClaw, Pi and patches, as one diff. */
export function editDiff(step: Step): Diff | undefined {
  const input = step.message.tool?.input;
  const a = parse(step.args) ?? {};
  let lines: DiffLine[] | undefined;
  const before = s(a.old_string) ?? s(a.oldText) ?? s(a.old_str) ?? s(a.old);
  const after = s(a.new_string) ?? s(a.newText) ?? s(a.new_str) ?? s(a.new);
  if (before !== undefined && after !== undefined) lines = pair(before, after);
  else if (Array.isArray(a.edits))
    lines = (a.edits as Record<string, unknown>[]).flatMap((e, i) => [
      ...(i ? [{ t: '@' as const, s: '…' }] : []),
      ...pair(s(e.old_string) ?? s(e.oldText) ?? '', s(e.new_string) ?? s(e.newText) ?? ''),
    ]);
  else if (Array.isArray(a.changes))
    lines = (a.changes as Record<string, unknown>[]).flatMap((c) => [
      { t: '@' as const, s: s(c.path) ?? '' },
      ...patchLines(s(c.diff) ?? s(c.unified_diff) ?? ''),
    ]);
  else if (typeof s(a.content) === 'string')
    lines = s(a.content)!
      .split('\n')
      .map((line) => ({ t: '+' as const, s: line }));
  else {
    const text = s(a.patch) ?? s(a.input) ?? (typeof input === 'string' ? input : undefined);
    if (text && /^(\*\*\* Begin Patch|diff --git|@@|--- )/m.test(text)) lines = patchLines(text);
  }
  if (!lines) return;
  return {
    lines,
    added: lines.filter((l) => l.t === '+').length,
    removed: lines.filter((l) => l.t === '-').length,
  };
}

const EXIT = /\(?\s*(?:Command )?exited with code (\d+)\s*\)?\.?\s*$/i;

function StepDetail({ step }: { step: Step }) {
  const [copied, setCopied] = useState(false);
  const [more, setMore] = useState(false);
  const tool = step.message.tool!;
  const output = textOf(tool.output ?? (step.message.text || undefined));
  const rawInput = step.args ?? textOf(tool.input);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText([rawInput, output].filter(Boolean).join('\n\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* The text stays selectable. */
    }
  };
  const foot = (extra?: ReactNode) => (
    <div className="dfoot">
      {extra}
      {tool.status === 'error' && <span>工具报错</span>}
      {step.durationMs !== undefined && <span>{stepTime(step.durationMs)}</span>}
      <button onClick={copy}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? '已复制' : '复制'}
      </button>
    </div>
  );
  if (step.kind === 'command') {
    const code = EXIT.exec(output)?.[1];
    const body = output.replace(EXIT, '').trimEnd();
    return (
      <div className="det">
        <pre className="term">
          <span className="p">$ </span>
          {step.target ?? rawInput}
          {body && '\n' + body}
        </pre>
        {foot(<span>{code ? `退出码 ${code}` + (step.neutral ? ` · ${step.neutral}` : '') : step.status === 'success' ? '退出码 0' : ''}</span>)}
      </div>
    );
  }
  if (step.kind === 'edit') {
    const diff = editDiff(step);
    if (diff)
      return (
        <div className="det">
          <div className="diff">
            {step.target && <div className="h">{step.target}</div>}
            {diff.lines.slice(0, more ? undefined : 80).map((l, i) => (
              <div key={i} className={l.t === '+' ? 'a' : l.t === '-' ? 'd' : l.t === '@' ? 'h' : undefined}>
                {l.t === '+' || l.t === '-' ? l.t + ' ' : '  '}
                {l.s}
              </div>
            ))}
          </div>
          {diff.lines.length > 80 && !more && (
            <button className="more" onClick={() => setMore(true)}>
              还有 {diff.lines.length - 80} 行
            </button>
          )}
          {foot(<span>{`+${diff.added} −${diff.removed}`}</span>)}
          {tool.status === 'error' && output && <pre className="term">{output}</pre>}
        </div>
      );
  }
  if (step.kind === 'plan') {
    const a = parse(step.args) ?? {};
    const items = (Array.isArray(a.todos) ? a.todos : Array.isArray(a.plan) ? a.plan : []) as Record<string, unknown>[];
    if (items.length)
      return (
        <div className="det">
          <ul className="todo">
            {items.map((item, i) => {
              const status = s(item.status) ?? '';
              const done = /complete|done/.test(status);
              return (
                <li key={i} className={done ? 'done' : /progress/.test(status) ? 'now' : undefined}>
                  <span className="box" aria-hidden="true">
                    {done && <Check />}
                  </span>
                  {s(item.content) ?? s(item.step) ?? s(item.title) ?? ''}
                </li>
              );
            })}
          </ul>
          {foot()}
        </div>
      );
  }
  const fields = Object.entries(parse(step.args) ?? {}).filter(
    ([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean',
  );
  const long = output.length > 1200 || output.split('\n').length > 16;
  const quiet = step.kind === 'read' && !more;
  return (
    <div className="det">
      {fields.length > 0 ? (
        <dl className="kv">
          {fields.slice(0, 6).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{String(v).slice(0, 400)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        rawInput && <pre className="term">{rawInput.slice(0, 4000)}</pre>
      )}
      {output &&
        (quiet ? (
          <button className="more" onClick={() => setMore(true)}>
            看内容 · {output.split('\n').length} 行
          </button>
        ) : (
          <pre className={'term' + (long && !more ? ' clip' : '')}>{output.slice(0, more ? 200000 : 6000)}</pre>
        ))}
      {long && !more && !quiet && (
        <button className="more" onClick={() => setMore(true)}>
          展开全部输出
        </button>
      )}
      {foot()}
    </div>
  );
}
