import { useState, useRef, useEffect, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import {
  Pin,
  ArrowUp,
  History as HistoryIcon,
  MessagesSquare,
  ArrowLeft,
  ChevronRight,
  CheckCheck,
  Forward,
  FolderOpen,
  Paperclip,
  Square,
  FileText,
  X,
  Copy,
  RotateCw,
  Reply,
} from 'lucide-react';
import Markdown from 'react-markdown';
import type { ChatMessage } from '@clawket/agent-protocol';
import { type Agent, type Thread, type History, type Receipt, identity, names, isGateway } from './model';
import { api, Failure } from './client';
import { gatewayOverlap, gatewayTimeline, recentReply, withEcho, type Echo } from './transcript';
import { following, preserveReadingPosition, TimelineScroll } from './timeline-scroll';
import { Question, ApprovalCard } from './questions';

export const Avatar = ({ agent }: { agent: Agent }) => (
  <span className={'avatar ' + agent.backend}>
    <img alt={names[agent.backend]} src={'/' + agent.backend + '.png'} />
  </span>
);
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <img alt="" src="/cat.svg" />
      <h2>{title}</h2>
      {children}
    </div>
  );
}
export function Popup({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="inner">
        <header>
          <h2>{title}</h2>
          <button aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
type FilePart = NonNullable<ChatMessage['attachments']>[number];
type Draft = {
  text: string;
  pending?: boolean;
  image?: FilePart;
  receipt?: Receipt['status'];
  nonce?: string;
  queue?: boolean;
  anchor?: string;
  echo?: Echo;
  queuedText?: string;
};
const blank: Draft = { text: '' };
export class Drafts extends Map<string, Draft> {
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  set(key: string, value: Draft) {
    super.set(key, value);
    for (const fn of this.listeners) fn();
    return this;
  }
}

function Thumbnail({ item, open }: { item: FilePart; open: () => void }) {
  const src = imageSource(item);
  return (
    <button className="file" onClick={open} disabled={!src && !item.artifactId && !item.content}>
      {src && <img loading="lazy" src={src} alt={item.name || '图片'} />}
      <span>
        <FileText />
        {item.name || '附件'}
      </span>
    </button>
  );
}
const imageSource = (i: FilePart) =>
  i.content && /^image\/(png|jpeg|webp|gif)$/.test(i.mimeType)
    ? 'data:' + i.mimeType + ';base64,' + i.content
    : undefined;
function Preview({ item }: { item: FilePart }) {
  const src = imageSource(item);
  if (src) return <img className="full" src={src} alt={item.name} />;
  if (item.content && /^(text\/|application\/json)/.test(item.mimeType)) {
    try {
      return <pre>{new TextDecoder().decode(Uint8Array.from(atob(item.content), (c) => c.charCodeAt(0)))}</pre>;
    } catch {
      /* invalid */
    }
  }
  return <p>这种文件暂不能预览，请回到原项目中查看。</p>;
}
function Steps({ group }: { group: ChatMessage[] }) {
  const single = group.length === 1;
  const running = group.some((m) => m.tool?.status === 'running');
  const details = group.map((m, i) => (
    <details key={m.id || i} className={single ? 'steps' : undefined}>
      <summary>
        {m.tool?.name === 'read' ? '读取文件' : m.tool?.name || '工具'} ·{' '}
        {{ running: '进行中', error: '出错', success: '已完成', unknown: '记录' }[m.tool?.status || 'unknown']}{' '}
        <ChevronRight />
      </summary>
      <pre>
        {[m.tool?.summary, m.tool?.input, m.tool?.output ?? m.text]
          .filter(Boolean)
          .map((x) => (typeof x === 'string' ? x : JSON.stringify(x, null, 2)))
          .join('\n')}
      </pre>
    </details>
  ));

  if (single) return details;
  const failed = group.some((m) => m.tool?.status === 'error');
  return (
    <details className="steps">
      <summary>
        <CheckCheck />
        {running ? '执行中' : failed ? '有步骤出错' : '工具调用'} · {group.length} 个步骤 <ChevronRight />
      </summary>
      {details}
    </details>
  );
}
export function Conversation({
  agent,
  thread: t,
  pinned,
  togglePin,
  switchChat,
  focusRequest,
  local,
  write,
  machine,
  offline,
  tick,
  refresh,
  back,
  forward,
  drafts,
  scrolls,
  previewReply,
  reveal,
  revealed,
  indexFiles,
  read,
}: {
  agent: Agent;
  thread: Thread;
  pinned: boolean;
  togglePin?: () => Promise<void>;
  switchChat?: () => void;
  focusRequest?: number;
  local: boolean;
  write: boolean;
  machine: string;
  offline: boolean;
  tick: number;
  refresh: () => Promise<unknown>;
  back: () => void;
  forward: (text: string) => void;
  drafts: Drafts;
  scrolls: Map<string, number>;
  previewReply: (text: string) => void;
  reveal: boolean;
  revealed: () => void;
  indexFiles: (names: string[]) => void;
  read: () => void;
}) {
  const key = identity(t);
  const target = { id: agent.id, key: t.key };
  const [h, set] = useState<History>();
  const [pages, prepend] = useState<ChatMessage[]>([]);
  const [cursor, older] = useState<string>();
  const [pageError, setPageError] = useState('');
  const [loadingPage, setLoadingPage] = useState(false);
  const paging = useRef(false);
  const restore = useRef<(() => void) | undefined>(undefined);
  const [scroll] = useState(() => new TimelineScroll());
  const [arrival, arrived] = useState(0);
  const readingHead = useRef(false);
  function checkLatest() {
    if (!offline && !document.hidden && !readingHead.current && scroll.refresh(performance.now()))
      arrived((v) => v + 1);
  }
  const loaded = useRef(false);
  const pageGeneration = useRef(0);
  const head = useRef<History | undefined>(undefined);
  const openClaw = agent.backend === 'openclaw';
  const [error, warn] = useState('');
  const [file, preview] = useState<FilePart>();
  const [files, showFiles] = useState(false);
  const [busy, lock] = useState(false);
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(key) || blank);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(!scrolls.has(key));
  const positioned = useRef(false);
  const [away, setAway] = useState(!stick.current);
  const bottom = () => {
    const area = list.current;
    if (!area) return;
    area.scrollTop = area.scrollHeight;
    scroll.position(area);
    stick.current = true;
    scrolls.delete(key);
    setAway(false);
    if (!document.hidden && area.clientHeight > 0 && h && !stale && !offline) read();
  };
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!focusRequest || !h || document.querySelector('dialog[open], input:focus, textarea:focus')) return;
    input.current?.focus({ preventScroll: true });
  }, [focusRequest, !!h]);
  const upload = useRef<HTMLInputElement>(null);
  const calls = useRef(0);
  const [stale, mark] = useState(false);
  const echo = draft.echo;
  useEffect(() => {
    if (draft.receipt !== 'accepted') return;
    const expiry = setTimeout(() => {
      const current = drafts.get(key);
      if (current && current.nonce === draft.nonce && current.receipt === 'accepted')
        drafts.set(key, { ...current, receipt: undefined });
    }, 1800);
    return () => clearTimeout(expiry);
  }, [draft.receipt, draft.nonce, key]);
  function edit(patch: Partial<Draft>) {
    const latest = drafts.get(key) ?? blank;
    if (
      (latest.pending || latest.receipt === 'unknown') &&
      patch.nonce !== latest.nonce &&
      patch.receipt !== undefined
    )
      return;
    if (latest.pending && !patch.nonce) return;
    drafts.set(key, { ...latest, ...patch });
  }
  useEffect(() => {
    let alive = true;
    const seq = ++calls.current;
    readingHead.current = true;
    api<History>('history', target)
      .then((v) => {
        if (!alive || seq !== calls.current) return;
        const previous = head.current;
        if (previous && openClaw) {
          const boundary = gatewayOverlap(previous, v);
          if (boundary < 0 || (boundary > 0 && !loaded.current)) {
            pageGeneration.current++;
            restore.current = undefined;
            prepend([]);
            loaded.current = false;
            setPageError('');
          } else if (boundary > 0) {
            prepend((rows) => rows.concat(previous.messages.slice(0, boundary)));
          }
        }
        head.current = v;
        set(v);
        const latestReply = recentReply(t, v);
        if (latestReply) previewReply(latestReply);
        mark(false);
        if (!loaded.current) older(v.cursor);
        if (v.messages.some((m) => m.idempotencyKey && m.idempotencyKey === draft.nonce)) {
          const latest = drafts.get(key);
          if (
            latest?.nonce === draft.nonce &&
            (latest?.receipt === 'queued' || latest?.echo?.nonce === draft.nonce) &&
            latest
          ) {
            const done = { ...latest, echo: undefined, receipt: undefined, queuedText: undefined };
            drafts.set(key, done);
          }
        }
      })
      .catch(() => {
        if (alive) mark(true);
      })
      .finally(() => {
        if (alive) readingHead.current = false;
      });
    return () => {
      alive = false;
    };
  }, [tick, arrival]);
  useLayoutEffect(() => {
    const area = list.current;
    if (!area || !h || !area.clientHeight) return;
    if (!positioned.current) {
      positioned.current = true;
      const top = scrolls.get(key);
      if (top !== undefined) area.scrollTop = top;
      scroll.position(area);
    }
    if (stick.current) bottom();
  }, [h, echo]);
  useLayoutEffect(() => {
    const el = input.current;
    if (el) {
      el.rows = 1;
      el.rows = Math.max(1, Math.min(7, Math.round((el.scrollHeight - 20) / 22)));
    }
  }, [draft.text, h !== undefined]);
  async function action(fn: () => Promise<void>) {
    if (busy) return;
    lock(true);
    warn('');
    try {
      await fn();
    } catch (e) {
      warn(e instanceof Failure ? e.message : '状态未确认，请刷新核对。');
    } finally {
      lock(false);
    }
  }
  const perform = (op: string, data: Record<string, unknown>) =>
    action(async () => {
      await api(op, { ...target, ...data });
      await refresh();
    });
  const queue = t.mode === 'queue';
  const blocked = busy || draft.pending || offline || stale || !h;
  const unknown = draft.receipt === 'unknown';
  const gateway = isGateway(agent);
  const [startMain, beginMain] = useState(false);
  const fresh = !!(local && t.canStartMain && startMain);
  const canWrite = write && (t.mode !== 'watch' || fresh);
  function acknowledge(r: Receipt, nonce: string, queued: boolean) {
    if (drafts.get(key)?.nonce !== nonce) return;
    if (r.status === 'accepted' || r.status === 'queued') {
      edit({
        pending: false,
        receipt: r.status,
        text: '',
        image: undefined,
        nonce,
        queue: queued,
        queuedText: r.status === 'queued' ? draft.text.slice(0, 180) : undefined,
        echo:
          r.status === 'accepted'
            ? { nonce, text: draft.text, image: draft.image, after: drafts.get(key)?.anchor }
            : undefined,
      });
    } else edit({ pending: false, receipt: r.status, nonce, queue: queued });
  }
  const submit = () =>
    action(async () => {
      if (!draft.text.trim() || blocked || unknown || !canWrite || (!queue && active) || (queue && draft.image))
        return;
      const nonce = crypto.randomUUID();
      edit({ pending: true, nonce, queue, receipt: undefined, anchor: h?.messages.at(-1)?.id });
      stick.current = true;
      let result: Receipt;
      try {
        result = await api<Receipt>(fresh ? 'send' : t.mode, {
          ...target,
          ...(fresh && { startMain: true }),
          nonce,
          text: draft.text,
          image: draft.image,
        });
      } catch (e) {
        result = { status: e instanceof Failure && e.status === 403 ? 'rejected' : 'unknown' };
      }
      acknowledge(result, nonce, queue);
      await refresh();
    });
  const open = (item: FilePart) =>
    action(async () => {
      if (item.content) preview(item);
      else if (item.artifactId && local)
        preview(await api<FilePart>('artifact', { ...target, artifactId: item.artifactId }));
      else warn('请在桌面端打开此附件。');
    });
  const combined = pages.concat(h?.messages || []);
  const all = withEcho(openClaw ? gatewayTimeline(combined) : combined, echo);
  const items = all.flatMap((m) => m.attachments || []);
  useEffect(() => {
    if (!h || stale) return;
    indexFiles(items.slice(-20).map((a) => (a.name || '附件').slice(0, 120)));
    if (reveal) {
      showFiles(true);
      revealed();
    }
  }, [h, pages, reveal, stale]);
  async function loadEarlier() {
    if (!cursor || loadingPage || paging.current || offline || !list.current) return;
    paging.current = true;
    const generation = pageGeneration.current;
    setLoadingPage(true);
    setPageError('');
    try {
      const page = await api<History>('history', { ...target, cursor });
      if (!list.current || generation !== pageGeneration.current) return;
      if (page.transcript !== head.current?.transcript || page.cursor === cursor) {
        setPageError('记录已更新，请刷新后再试。');
        return;
      }
      restore.current = stick.current ? undefined : preserveReadingPosition(list.current);
      loaded.current = true;
      prepend((rows) => page.messages.concat(rows));
      older(page.cursor);
    } catch (e) {
      if (!list.current || generation !== pageGeneration.current) return;
      if (e instanceof Failure && e.code === 'history_changed') void refresh().catch(() => {});
      setPageError(e instanceof Failure && e.code === 'history_changed' ? e.message : '更早的消息加载失败');
    } finally {
      paging.current = false;
      setLoadingPage(false);
    }
  }
  useLayoutEffect(() => {
    const area = list.current;
    if (!area || !loaded.current) return;
    if (stick.current) bottom();
    else {
      restore.current?.();
      scroll.position(area);
    }
    restore.current = undefined;
  }, [pages]);
  useEffect(() => {
    const area = list.current;
    if (
      area &&
      h &&
      cursor &&
      !offline &&
      !stale &&
      !loadingPage &&
      !pageError &&
      !document.hidden &&
      scroll.fill(area)
    )
      void loadEarlier();
  }, [h, cursor, offline, stale, loadingPage, pageError]);
  const lines: ReactNode[] = [];
  const dateFor = (m: ChatMessage) =>
    openClaw && m.timestampMs ? new Date(m.timestampMs).toLocaleDateString() : '';
  let date = '';
  for (let i = 0; i < all.length; i++) {
    const m = all[i];
    const stamp = dateFor(m);
    if (stamp && stamp !== date) {
      lines.push(
        <div className="stamp" key={'date-' + m.id}>
          {stamp}
        </div>,
      );
      date = stamp;
    }
    if (m.role === 'tool') {
      const start = i;
      while (all[i + 1]?.role === 'tool' && (!dateFor(all[i + 1]) || dateFor(all[i + 1]) === stamp)) i++;
      lines.push(<Steps key={openClaw ? m.id : m.id + start} group={all.slice(start, i + 1)} />);
      continue;
    }
    if (
      i === all.length - 1 &&
      m.role === 'assistant' &&
      !m.attachments?.length &&
      h?.questions.some((q) => q.title === m.text)
    )
      continue;
    const mine = m.role === 'user';
    lines.push(
      <article
        key={openClaw ? m.id : m.id + i}
        className={mine ? 'mine' : ''}
        tabIndex={-1}
        onClick={(e) => {
          if (e.target instanceof Element && e.target.closest('.bubble') && !window.getSelection()?.toString())
            e.currentTarget.focus({ preventScroll: true });
        }}
      >
        {m.text.trim() && (
          <div className="bubble" dir="auto">
            {mine ? (
              m.text
            ) : (
              <Markdown
                skipHtml
                components={{ img: ({ alt }) => <span>{alt}</span>, a: ({ children }) => <span>{children}</span> }}
              >
                {m.text}
              </Markdown>
            )}
          </div>
        )}
        {m.attachments?.map((a, i) => (
          <Thumbnail key={i} item={a} open={() => open(a)} />
        ))}
        {m.text.trim() && (
          <div className="tools">
            <button title="复制" onClick={() => action(() => navigator.clipboard.writeText(m.text))}>
              <Copy />
            </button>
            {canWrite && (
              <button
                title="引用回复"
                disabled={busy || draft.pending || unknown}
                onClick={() => {
                  edit({ text: '> ' + m.text.replaceAll('\n', '\n> ') + '\n\n' + draft.text });
                  input.current?.focus();
                }}
              >
                <Reply />
              </button>
            )}
            {local && (
              <button title="转交其他 Agent" onClick={() => forward(m.text)}>
                <Forward />
              </button>
            )}
          </div>
        )}
      </article>,
    );
  }
  const active = t.active || !!h?.run;
  return (
    <section className="conversation">
      <header className="chatbar">
        <button className="back" aria-label="返回对话" onClick={back}>
          <ArrowLeft />
        </button>
        <Avatar agent={agent} />
        <div className="fill">
          <h3>{t.title}</h3>
          <small>
            {[
              t.direct === 'main' ? '主对话' : names[agent.backend],
              machine,
              t.origin === 'desktop' ? '来自桌面应用' : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </div>
        {togglePin && (
          <button
            className="subtle pinChat"
            aria-pressed={pinned}
            title={(pinned ? '取消置顶' : '置顶对话') + (local && !agent.machine ? '' : '（仅本次访问）')}
            aria-label={pinned ? '取消置顶' : '置顶对话'}
            disabled={busy}
            onClick={() =>
              action(async () => {
                try {
                  await togglePin();
                } catch {
                  warn('未能确认置顶状态，请刷新后重试。');
                }
              })
            }
          >
            <Pin />
          </button>
        )}
        {switchChat && (
          <button className="subtle" title={t.direct === 'main' ? '其他会话' : '返回主对话'} onClick={switchChat}>
            {t.direct === 'main' ? <HistoryIcon /> : <MessagesSquare />}
            <span>{t.direct === 'main' ? '其他会话' : '主对话'}</span>
          </button>
        )}
        <button className="subtle" title="交付物" onClick={() => showFiles(true)}>
          <FolderOpen />
          <span>交付物</span>
        </button>
      </header>
      <div
        className="timeline"
        ref={list}
        onClickCapture={(e) => {
          if (!stick.current || !(e.target instanceof Element) || !e.target.closest('summary')) return;
          const previous = list.current?.scrollHeight ?? 0;
          requestAnimationFrame(() => {
            const area = list.current;
            if (area && area.scrollHeight - previous < area.clientHeight * 0.45) bottom();
          });
        }}
        onScroll={(e) => {
          const a = e.currentTarget;
          const edge = scroll.move(a);
          stick.current = following(a) && edge !== 'older';
          if (edge === 'older' && !pageError && !stale) void loadEarlier();
          if (edge === 'latest') checkLatest();
          setAway(!stick.current);
          if (!stick.current) scrolls.set(key, a.scrollTop);
          else {
            scrolls.delete(key);
            if (!document.hidden && a.clientHeight > 0 && h && !stale && !offline) read();
          }
        }}
      >
        {cursor && (
          <div className="historyNav">
            {pageError && <span role="status">{pageError}</span>}
            <button
              className="older"
              disabled={loadingPage || offline}
              onClick={() => {
                stick.current = false;
                void loadEarlier();
              }}
            >
              {loadingPage ? '正在加载…' : pageError ? '重试' : '查看更早的消息'}
            </button>
          </div>
        )}
        {h && !openClaw && (!t.direct || (all.length > 0 && t.updated > 0)) && (
          <div className="stamp">
            {!t.direct && (t.project?.name || names[agent.backend])}
            {t.updated > 0 ? (t.direct ? '' : '　·　') + new Date(t.updated).toLocaleDateString() : ''}
          </div>
        )}
        {!h && !stale && <div className="stamp">正在读取对话…</div>}
        {h &&
          !all.length &&
          !active &&
          (t.direct === 'main' ? (
            <div className="empty">
              <Avatar agent={agent} />
              <h2>{canWrite ? '和 ' + t.title + ' 聊聊' : '还没有消息'}</h2>
            </div>
          ) : (
            <Empty title="想让它做点什么？">
              <p>
                消息会发给 {machine} 上的 {names[agent.backend]}。
              </p>
            </Empty>
          ))}
        {lines}
        {h?.run?.text && (
          <article>
            <div className="bubble">{h.run.text}</div>
          </article>
        )}
        {active && !offline && !stale && !h?.questions.length && !h?.approvals.length && (
          <div className="live">
            <i />
            正在处理
            {h?.run?.stoppable && local && (
              <button disabled={blocked} onClick={() => perform('abort', { runId: h.run!.runId })}>
                <Square />
                停止
              </button>
            )}
          </div>
        )}
        {(!local || agent.machine) && t.attention && <p className="note">请回到 {machine} 处理这条请求。</p>}
        {h?.partial && <p className="note">未能核对全部待办，请查看原应用。</p>}
        <fieldset disabled={blocked}>
          {h?.questions.map((q) => (
            <Question key={q.id} q={q} reply={(answer) => perform('answer', { answer, ref: q.id })} />
          ))}
          {h?.approvals.map((a) => (
            <ApprovalCard key={a.id} item={a} decide={(decision) => perform('approve', { ref: a.id, decision })} />
          ))}
        </fieldset>
      </div>
      {away && (
        <button
          className="latest"
          onClick={() => {
            bottom();
            checkLatest();
          }}
        >
          回到最新消息
        </button>
      )}
      <footer className="composer">
        {(stale || offline || error) && (
          <div role="alert" className="notice">
            {offline ? '电脑暂时离线，已保留草稿。' : stale ? '未能更新对话，请重新核对。' : error}
            <button
              onClick={() =>
                action(async () => {
                  await refresh();
                })
              }
            >
              <RotateCw />
              刷新
            </button>
          </div>
        )}
        {draft.pending && <div className="note">正在发送…</div>}
        {write &&
          draft.receipt &&
          (draft.receipt !== 'accepted' ||
            (!active &&
              !h?.questions.length &&
              !h?.approvals.length &&
              h?.messages.at(-1)?.role !== 'assistant')) && (
            <div className="note" role="status">
              {unknown ? (
                '发送待确认，未重发。'
              ) : draft.receipt === 'rejected' ? (
                '未发送，请刷新对话。'
              ) : draft.receipt === 'queued' ? (
                <span className="queueText" title={draft.queuedText}>
                  已加入 Codex 原队列 · {draft.queuedText}
                </span>
              ) : (
                'Agent 已接收'
              )}
              {unknown && (
                <>
                  {gateway ? (
                    <button
                      disabled={blocked}
                      onClick={() =>
                        action(async () => {
                          await refresh();
                          bottom();
                        })
                      }
                    >
                      刷新并核对历史
                    </button>
                  ) : (
                    <button
                      disabled={blocked}
                      onClick={() =>
                        action(async () => {
                          acknowledge(
                            await api<Receipt>('receipt', { ...target, nonce: draft.nonce, queue: draft.queue }),
                            draft.nonce!,
                            !!draft.queue,
                          );
                        })
                      }
                    >
                      检查是否已发送
                    </button>
                  )}
                  <button
                    disabled={busy || draft.pending}
                    onClick={() => edit({ text: '', receipt: undefined, image: undefined, nonce: undefined })}
                  >
                    丢弃草稿
                  </button>
                </>
              )}
            </div>
          )}
        {local && t.canStartMain && (
          <div className="note">
            上方是 Hermes 原有的只读记录。发送后会开启独立主对话，不带入这些消息。
            {!fresh && (
              <button className="link" onClick={() => beginMain(true)}>
                开启主对话
              </button>
            )}
          </div>
        )}
        {!canWrite ? (
          local && t.canStartMain ? null : (
            <div className="note">
              {!write
                ? '本次网页访问为只读'
                : t.reason === 'in_use'
                  ? '原应用正在使用这条对话，可在这里跟进进度。'
                  : '暂时只能查看这条对话。'}
            </div>
          )
        ) : (
          <>
            {queue && !draft.receipt && (
              <div className="note">原应用正在使用这条对话。新消息将加入原队列，执行时间由 Codex 决定。</div>
            )}
            {draft.image && (
              <button
                className="remove"
                disabled={busy || draft.pending || unknown}
                onClick={() => edit({ image: undefined })}
              >
                {draft.image.name}
                <X />
              </button>
            )}
            <div className="row">
              {local && agent.images && !queue && (
                <>
                  <input
                    hidden
                    ref={upload}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      const f = e.currentTarget.files?.[0];
                      e.currentTarget.value = '';
                      if (!f) return;
                      if (f.size > 5 * 1024 ** 2 || !/^image\/(png|jpeg|webp)$/.test(f.type)) {
                        warn('请选择不超过 5 MB 的 PNG、JPEG 或 WebP 图片。');
                        return;
                      }
                      const reader = new FileReader();
                      const before = drafts.get(key)?.nonce;
                      reader.onload = () => {
                        if (drafts.get(key)?.nonce === before)
                          edit({
                            image: {
                              name: f.name,
                              type: 'image',
                              mimeType: f.type,
                              content: String(reader.result).split(',')[1],
                            },
                          });
                      };
                      reader.readAsDataURL(f);
                    }}
                  />
                  <button
                    className="round"
                    disabled={busy || draft.pending || unknown}
                    aria-label="添加图片"
                    onClick={() => upload.current?.click()}
                  >
                    <Paperclip />
                  </button>
                </>
              )}
              <div className="input">
                <textarea
                  ref={input}
                  rows={1}
                  maxLength={65536}
                  value={draft.text}
                  disabled={busy || draft.pending || unknown || (!h && !stale)}
                  placeholder={
                    queue
                      ? '给原对话补一句…'
                      : active
                        ? '可以先写下下一条指令…'
                        : t.direct === 'main'
                          ? '发消息给 ' + t.title + '…'
                          : '发消息…'
                  }
                  aria-label="消息"
                  onChange={(e) => edit({ text: e.target.value, receipt: undefined })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                />
                <button
                  className="primary send"
                  aria-label={queue ? '加入原队列' : '发送'}
                  disabled={
                    blocked || !draft.text.trim() || unknown || (!queue && active) || !!(queue && draft.image)
                  }
                  onClick={submit}
                >
                  {queue ? '加入原队列' : <ArrowUp />}
                </button>
              </div>
            </div>
          </>
        )}
      </footer>
      {file ? (
        <Popup title={file.name || '预览'} close={() => preview(undefined)}>
          <Preview item={file} />
        </Popup>
      ) : (
        files && (
          <Popup title="交付物" close={() => showFiles(false)}>
            {items.length ? (
              items.map((a, i) => <Thumbnail key={i} item={a} open={() => open(a)} />)
            ) : (
              <p>已加载的消息里还没有附件。</p>
            )}
          </Popup>
        )
      )}
    </section>
  );
}
