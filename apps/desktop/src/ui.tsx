import { createRoot } from 'react-dom/client';
import { useEffect, useState, useRef } from 'react';
import {
  Check,
  PanelLeft,
  Pin,
  ChevronRight,
  Folder,
  FolderOpen,
  Globe,
  LockKeyhole,
  Menu,
  MessagesSquare,
  Monitor,
  Plus,
  QrCode,
  RotateCw,
  Search,
  SlidersHorizontal,
  SquarePen,
  WifiOff,
} from 'lucide-react';
import { api, useConnection, Failure, reason } from './client';
import { Avatar, Empty, Conversation, Popup, Drafts } from './conversation';
import { type Agent, type Thread, type Workspace, names, identity, isGateway, addressOf } from './model';
import './ui.css';

const filters = ['全部', '需要你', '进行中', '离开后'];
const needing = (t: Thread) => t.attention === 'input' || t.attention === 'approval';
function clock(ts: number) {
  const d = new Date(ts);
  if (!ts) return '';
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}
function Welcome() {
  const link = useConnection();
  const { state, phase, offline, request, join, working } = link;
  if (state) return <Home data={state} link={link} />;
  return (
    <main className="welcome">
      <Empty
        title={
          phase === 'initial'
            ? 'Clawket'
            : phase === 'pending'
              ? '请在桌面端核对数字'
              : phase === 'denied'
                ? '本次访问已结束'
                : '在浏览器里继续聊'
        }
      >
        {phase === 'pending' ? (
          <>
            <div className="code">{request?.code}</div>
            <p>在电脑的 Clawket 中打开「设备与权限」，选择可以在这里查看的对话。数字在 90 秒内有效。</p>
            <button
              onClick={() =>
                void api('exit')
                  .catch(() => {})
                  .finally(link.leave)
              }
            >
              取消请求
            </button>
          </>
        ) : phase === 'initial' ? (
          <p>正在检查本机连接…</p>
        ) : (
          <>
            <p>
              {phase === 'denied'
                ? '此页面已清空。继续查看需要电脑重新确认。'
                : '由电脑上的 Clawket 确认。本次访问最长 30 分钟，关闭网页即失去访问凭据。'}
            </p>
            <button className="primary" disabled={working} onClick={join}>
              {phase === 'denied' ? '重新申请访问' : '申请访问'}
            </button>
          </>
        )}
        {offline && <p>未能连接，请检查电脑上的 Clawket 是否仍在运行。</p>}
      </Empty>
    </main>
  );
}
const mainChat = (a: Agent) => a.sessions.find((t) => t.direct === 'main');
type Modal =
  'others' | 'library' | 'devices' | 'create' | 'invite' | 'access' | 'web' | 'forward' | 'nav' | 'computers';
type Invite = { image: string; code?: string; expiresAt?: string };
function Home({ data, link }: { data: Workspace; link: ReturnType<typeof useConnection> }) {
  const { local, agents, machine, grants } = data;
  const { offline, refresh, tick } = link;
  const connected = agents.filter((a) => a.connected);
  const locals = connected.filter((a) => !a.machine);
  const computers = agents.filter((a) => a.machine);
  const hostName = local && !computers.length ? '本机' : machine;
  const [temporaryPins, setTemporaryPins] = useState(new Set<string>());
  const pinned = (t: Thread) => t.pinned === true || temporaryPins.has(identity(t));
  const sessions = connected
    .flatMap((a) => a.sessions)
    .sort((a, b) => Number(pinned(b)) - Number(pinned(a)) || b.updated - a.updated);
  const roster = useRef<HTMLDivElement>(null);
  async function togglePin(t: Thread) {
    const value = !pinned(t);
    if (local && !lookup(t).machine) {
      await api('pin', { id: t.id, key: t.key, pinned: value });
      await refresh();
    } else {
      const next = new Set(temporaryPins);
      if (value) next.add(identity(t));
      else next.delete(identity(t));
      setTemporaryPins(next);
    }
    if (value) roster.current?.scrollTo({ top: 0 });
  }
  const lookup = (t: Thread) => connected.find((a) => a.id === t.id)!;
  const [search, find] = useState('');
  const [filter, filterBy] = useState(0);
  const [project, scope] = useState('');
  const [modal, show] = useState<Modal>();
  const navigation = useRef(0);
  const [composer, focusComposer] = useState<{ key: string; request: number }>();
  const [selected, pick] = useState('');
  const [narrow, open] = useState(false);
  const [which, select] = useState('');
  const [error, warn] = useState('');
  const [working, busy] = useState(false);
  const [approvals, setApproval] = useState<
    Record<string, { target: string; write: boolean; additional?: string[] }>
  >({});
  const [more, extras] = useState<string[]>([]);
  const [allowWrite, permit] = useState(false);
  const [invite, qr] = useState<Invite>();
  const [ip, address] = useState('');
  const [ticket, issued] = useState<{ invitation: string; expires: number; id: string }>();
  const [incoming, paste] = useState('');
  const [copied, done] = useState(false);
  const [text, pass] = useState('');
  const library = useRef(new Map<string, string[]>());
  const [reveal, revealFiles] = useState('');
  const drafts = useRef<Drafts>(new Drafts());
  const previews = useRef(new Map<string, { time: number; text: string }>());
  const searchRef = useRef<HTMLInputElement>(null);
  const scrolls = useRef(new Map<string, number>());
  const baseline = useRef(new Set<string>());
  const lastRead = useRef('');
  const [folded, fold] = useState(false);
  const seen = useRef(new Map<string, number>());
  const [, redraw] = useState(0);
  useEffect(() => {
    let timer: number | undefined;
    const stop = drafts.current.subscribe(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => redraw((n) => n + 1), 150);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, []);
  const [now, time] = useState(Date.now());
  const [destination, sendTo] = useState('');
  const [otherQuery, searchOthers] = useState('');
  const availableGateways = agents.filter(
    (a) => !a.machine && isGateway(a) && a.installed && (!a.connected || a.issue === 'main_unavailable'),
  );
  const direct = locals.flatMap((a) => a.sessions.filter((t) => t.direct === 'main'));
  // A browser or peer already has an explicit, hand-picked list.
  const secondary = (t: Thread) => local && !lookup(t).machine && t.direct === 'other';
  const thread = selected
    ? sessions.find((t) => addressOf(t) === selected)
    : (sessions.find((t) => t.selected && (!secondary(t) || pinned(t)) && (local ? !lookup(t).machine : true)) ??
      (local ? sessions.find((t) => !secondary(t) || pinned(t)) : undefined));
  const current = thread && lookup(thread);
  const pending = grants.filter((g) => !g.thread && g.expires > now);
  const main = local && current && !current.machine ? mainChat(current) : undefined;
  const others = sessions.filter(
    (t) =>
      t.id === main?.id &&
      t.direct === 'other' &&
      [t.title, t.preview].join(' ').toLowerCase().includes(otherQuery.trim().toLowerCase()),
  );
  const choices = locals.filter((a) => a.create && !mainChat(a));
  const chosen = connected.find((a) => a.id === which);
  const needsSetup = local && !connected.length && !computers.length;
  useEffect(() => {
    if (grants.length || invite || ticket) {
      const id = setInterval(() => time(Date.now()), 1000);
      return () => clearInterval(id);
    }
  }, [grants.length, invite, ticket]);
  useEffect(() => {
    if (!selected && thread) pick(addressOf(thread));
    for (const t of sessions) {
      const k = identity(t);
      if (!seen.current.has(k)) seen.current.set(k, t.previous ?? (baseline.current.has(t.id) ? 0 : t.updated));
    }
    for (const a of connected) baseline.current.add(a.id);
  }, [tick, selected]);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (!local || e.isComposing || modal || (!e.metaKey && !e.ctrlKey)) return;
      if (e.key.toLowerCase() === 'n' && !needsSetup) {
        e.preventDefault();
        panel('create');
      }
      if (e.key.toLowerCase() === 'b') {
        e.preventDefault();
        fold((v) => !v);
      }
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        open(false);
        requestAnimationFrame(() => searchRef.current?.focus());
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  const unread = (t: Thread) =>
    (seen.current.get(identity(t)) ?? t.previous ?? (baseline.current.has(t.id) ? 0 : t.updated)) < t.updated;
  const projects = new Map<string, string>();
  const projectKey = (t: Thread) => {
    const a = lookup(t);
    const shared =
      !a.machine && ['codex', 'claude-code'].includes(a.backend) && /^[a-f0-9]{32}$/.test(t.project?.id || '');
    return JSON.stringify([shared ? 'local-directory' : t.id, t.project?.id]);
  };
  for (const t of sessions)
    if (t.project) projects.set(projectKey(t), [t.project.name, lookup(t).machine].filter(Boolean).join(' · '));
  const matches = sessions.filter(
    (t) =>
      (!project || project === projectKey(t)) &&
      (secondary(t)
        ? [t.title, t.preview]
        : [t.title, t.project?.name, names[lookup(t).backend], lookup(t).machine || machine, t.preview]
      )
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const visible = (t: Thread) => !secondary(t) || pinned(t) || thread === t || !!search.trim();
  const predicates = [
    visible,
    (t: Thread) => local && !lookup(t).machine && needing(t),
    (t: Thread) => t.active && !needing(t),
    (t: Thread) => visible(t) && unread(t),
  ];
  const result = matches.filter(predicates[filter]);
  function go(t: Thread) {
    revealFiles('');
    pick(addressOf(t));
    open(true);
    close();
  }
  function openChat(t: Thread) {
    scope('');
    filterBy(0);
    find('');
    go(t);
    focusComposer({ key: identity(t), request: navigation.current });
  }
  function close() {
    navigation.current++;
    searchOthers('');
    setApproval({});
    issued(undefined);
    done(false);
    paste('');
    show(undefined);
    warn('');
    qr(undefined);
    permit(false);
    select('');
    sendTo('');
    extras([]);
  }
  async function run(fn: () => Promise<void>) {
    if (working) return;
    warn('');
    busy(true);
    try {
      await fn();
    } catch (e) {
      warn(e instanceof Failure ? e.message : '连接暂时不可用，请重新检查。');
    } finally {
      busy(false);
    }
  }
  function panel(m: Modal) {
    close();
    show(m);
    if (m === 'invite' && locals.length === 1) select(locals[0].id);
    if (m === 'create' && !direct.length && !availableGateways.length)
      select(choices.find((a) => a.id === current?.id)?.id || choices[0]?.id || '');
    if (m === 'access' || m === 'computers') {
      sendTo(thread && !current?.machine ? identity(thread) : '');
      address(data.addresses?.[0] || '');
    }
  }
  const activate = (a: Agent) =>
    run(async () => {
      const intent = navigation.current;
      const { id } = await api<{ id?: string }>('start', { id: a.id });
      if (!id) return;
      const next = await refresh(true);
      if (intent !== navigation.current) return;
      const connected = next.agents.find((x) => x.id === id && !x.machine);
      if (!connected?.connected) return warn(reason(connected?.issue));
      if (connected.issue === 'main_unavailable') return warn(reason(connected.issue));
      const t = mainChat(connected);
      if (t) openChat(t);
      else close();
    });
  function create(projectId?: string, agent = chosen) {
    if (!agent) return;
    void run(async () => {
      const intent = navigation.current;
      const created = await api<Thread>('create', { id: agent.id, projectId });
      const next = await refresh(true);
      if (intent !== navigation.current) return;
      if (!next.agents.find((a) => a.id === created.id)?.sessions.some((t) => t.key === created.key))
        return warn('已创建，暂时还没同步到列表。请稍后刷新查看。');
      openChat(created);
    });
  }
  const refreshButton = (
    <button
      aria-label="重新检查"
      disabled={working}
      onClick={() =>
        run(async () => {
          await refresh(true);
        })
      }
    >
      <RotateCw />
    </button>
  );
  const devices = (
    <div className="stack">
      {agents
        .filter((a) => !a.machine)
        .sort((a, b) => Number(b.installed) - Number(a.installed))
        .map((a) => (
          <button
            key={a.id}
            className="choice"
            disabled={working || (!a.installed && !a.connected)}
            onClick={() => {
              if (!a.connected || a.issue === 'main_unavailable') return activate(a);
              const t = mainChat(a);
              if (t) return openChat(t);
              panel('invite');
              select(a.id);
            }}
          >
            <Avatar agent={a} />
            <span className="fill">
              {names[a.backend]}
              {a.project ? ' · ' + a.project : ''}
              <small>
                {a.issue === 'main_unavailable'
                  ? '尚未确认主对话'
                  : a.issue === 'sign_in_required'
                    ? '请在电脑上登录 ' + names[a.backend]
                    : a.connected
                      ? '已连接'
                      : !a.installed
                        ? '未在本机找到'
                        : a.backend === 'hermes'
                          ? '需先启动已配对的 Hermes 服务'
                          : a.id === 'pi'
                            ? '选择项目目录'
                            : a.project && a.issue === 'stopped'
                              ? '已停止'
                              : '已在本机找到'}
              </small>
            </span>
            {a.issue === 'main_unavailable' ? (
              <span className="link">重试</span>
            ) : mainChat(a) ? (
              <span className="link">聊天</span>
            ) : a.connected ? (
              <QrCode />
            ) : a.installed ? (
              <span className="link">连接</span>
            ) : null}
          </button>
        ))}
    </div>
  );
  function picker(target: string, additional: string[], change: (target: string, additional: string[]) => void) {
    const available = [...direct, ...sessions.filter((t) => !lookup(t).machine && t.direct !== 'main')];
    const other = available.filter((t) => identity(t) !== target && !additional.includes(identity(t)));
    const options = (items: Thread[]) =>
      items.map((t) => (
        <option value={identity(t)} key={identity(t)}>
          {names[lookup(t).backend]} · {t.project?.name} {t.direct === 'main' ? '主对话' : t.title}
        </option>
      ));
    return (
      <>
        <select aria-label="允许访问的对话" value={target} onChange={(e) => change(e.target.value, [])}>
          <option value="">选择一条对话</option>
          {options(available)}
        </select>
        {target && (
          <>
            {additional.map((k) => (
              <button
                className="choice"
                key={k}
                onClick={() =>
                  change(
                    target,
                    additional.filter((x) => x !== k),
                  )
                }
              >
                <span className="fill">{available.find((t) => identity(t) === k)?.title || '对话不可用'}</span>移除
              </button>
            ))}
            {additional.length < 11 && !!other.length && (
              <select
                aria-label="添加另一条对话"
                value=""
                onChange={(e) => change(target, [...additional, e.target.value])}
              >
                <option disabled value="">
                  ＋ 添加另一条对话
                </option>
                {options(other)}
              </select>
            )}
          </>
        )}
      </>
    );
  }
  const warning = error && (
    <div className="notice" role="alert">
      {error}
    </div>
  );
  const nav = (
    <>
      <div className="brand">
        <img src="/cat.svg" alt="" />
        Clawket
      </div>
      <button className="primary" title="新对话  ⌘ N" onClick={() => panel('create')}>
        <SquarePen />
        新对话
      </button>
      <button
        className={!project && !main ? 'selected' : ''}
        onClick={() => {
          scope('');
          filterBy(0);
          find('');
          close();
        }}
      >
        <MessagesSquare />
        所有对话
      </button>
      <button onClick={() => panel('library')}>
        <FolderOpen />
        最近交付物
      </button>
      <div className="projects">
        {!!direct.length && <small>直接聊天</small>}
        {direct.map((t) => (
          <button
            className="contact"
            key={identity(t)}
            aria-pressed={!project && main === t}
            onClick={() => openChat(t)}
          >
            <img alt="" src={'/' + lookup(t).backend + '.png'} />
            <span>{t.title}</span>
          </button>
        ))}
        {!!projects.size && <small>项目</small>}
        {[...projects].map(([id, name]) => (
          <button
            key={id}
            aria-pressed={project === id}
            onClick={() => {
              scope(project === id ? '' : id);
              filterBy(0);
              find('');
              close();
            }}
          >
            <Folder />
            <span>{name}</span>
            {[...projects.values()].filter((n) => n === name).length > 1 && (
              <img
                className="tiny"
                alt={names[lookup(sessions.find((t) => projectKey(t) === id)!).backend]}
                src={'/' + lookup(sessions.find((t) => projectKey(t) === id)!).backend + '.png'}
              />
            )}
          </button>
        ))}
      </div>
      <button onClick={() => panel('computers')}>
        <Monitor />
        其他电脑
      </button>
      {!!locals.length && (
        <button onClick={() => panel('invite')}>
          <QrCode />
          连接手机
        </button>
      )}
      <button onClick={() => panel('web')}>
        <Globe />
        在网页上打开
      </button>
      <button onClick={() => panel('access')}>
        <SlidersHorizontal />
        设备与权限{!!pending.length && <b className="badge">{pending.length}</b>}
      </button>
      <button className="machine" onClick={() => panel('devices')}>
        <Monitor />
        <span title={machine}>这台电脑</span>
        <i className={offline ? 'off' : ''} />
      </button>
    </>
  );
  if (needsSetup && modal !== 'computers')
    return (
      <main className="setup">
        <div>
          <div className="brand">
            <img src="/cat.svg" alt="" />
            Clawket
          </div>
          <h1>从这台电脑开始</h1>
          <p>
            {' '}
            {agents.some((a) => a.installed)
              ? '选择常用的 Agent，找回这台电脑上的对话。之后可以扫码连接手机。'
              : '先打开 ChatGPT 里的 Codex，或在 Claude 里进入 Code 并登录，再点下方刷新。也可以接入另一台电脑。'}
          </p>
          {devices}
          <button className="secondary" onClick={() => panel('computers')}>
            <Monitor />
            连接另一台电脑
          </button>
          {warning}
          <div className="note">
            {working ? '正在连接…' : '已安装的 Agent 没有出现？'}
            {refreshButton}
          </div>
        </div>
      </main>
    );
  return (
    <main
      className={
        'shell ' +
        (local ? (folded ? 'folded ' : '') : sessions.length > 1 ? 'guest multi ' : 'guest ') +
        (narrow ? 'showChat' : '')
      }
    >
      {local && <nav>{nav}</nav>}
      {(local || sessions.length > 1) && (
        <section className="roster">
          <header>
            {local && (
              <button className="hamburger" aria-label="菜单" onClick={() => panel('nav')}>
                <Menu />
              </button>
            )}
            {local && (
              <button
                className="fold"
                aria-label={folded ? '显示侧栏' : '收起侧栏'}
                title="切换侧栏  ⌘ B"
                onClick={() => fold(!folded)}
              >
                <PanelLeft />
              </button>
            )}
            <h1 className="fill">{projects.get(project) || '对话'}</h1>
            {local && (
              <button aria-label="新对话" className="hamburger link" onClick={() => panel('create')}>
                <SquarePen />
              </button>
            )}
          </header>
          <label className="search">
            <Search />
            <input
              ref={searchRef}
              type="search"
              placeholder="搜索项目或对话"
              value={search}
              onChange={(e) => find(e.target.value)}
            />
            {refreshButton}
          </label>
          <div className="filters">
            {filters.map((name, i) => {
              const count = matches.filter(predicates[i]).length;
              return (
                <button key={name} aria-pressed={i === filter} onClick={() => filterBy(i)}>
                  {name}
                  {i > 0 && !!count && <b>{count}</b>}
                </button>
              );
            })}
          </div>
          {!!pending.length && (
            <button className="banner" onClick={() => panel('access')}>
              <Globe />
              浏览器正在申请访问
              <ChevronRight />
            </button>
          )}
          {offline && (
            <div className="notice">
              <WifiOff />
              正在重新连接…
            </div>
          )}
          <div ref={roster} className="list">
            {result.map((t) => {
              const mark = identity(t),
                draft = drafts.current.get(mark);
              return (
                <button className="entry" key={mark} aria-current={thread === t} onClick={() => go(t)}>
                  <Avatar agent={lookup(t)} />
                  <span className="fill">
                    <span className="line">
                      <strong>{t.title}</strong>
                      {pinned(t) && <Pin className="pinMark" aria-label="已置顶" />}
                      <time>{clock(t.updated)}</time>
                    </span>
                    <small>
                      {t.direct === 'main' ? '主对话' : t.project?.name || names[lookup(t).backend]} ·{' '}
                      {lookup(t).machine || hostName}
                      {t.mode === 'watch' && <LockKeyhole />}
                    </small>
                    <span className="line">
                      <span className={t.active && !needing(t) ? 'link' : ''}>
                        {draft?.text ? (
                          <>
                            <em>
                              {draft.receipt === 'unknown' ? '发送待确认' : draft.pending ? '发送中' : '草稿'}
                            </em>
                            {draft.text}
                          </>
                        ) : (
                          <>
                            {needing(t) ? (
                              <em>
                                {lookup(t).machine || !local
                                  ? '回原电脑处理'
                                  : t.attention === 'input'
                                    ? '等你回答'
                                    : '待确认'}
                              </em>
                            ) : t.active ? (
                              <i />
                            ) : null}
                            {(!needing(t) &&
                              !t.active &&
                              previews.current.get(mark)?.time === t.updated &&
                              previews.current.get(mark)?.text) ||
                              t.preview ||
                              (t.active ? '进行中' : t.direct === 'main' ? '发送第一条消息' : '查看对话')}
                          </>
                        )}
                      </span>
                      {unread(t) && <i />}
                    </span>
                  </span>
                </button>
              );
            })}
            {!sessions.length && (
              <Empty title="还没有对话">
                <button onClick={() => panel('create')}>开始新对话</button>
              </Empty>
            )}
            {!!sessions.length && !result.length && (
              <Empty title={filter === 1 ? '暂时没有待办' : filter === 3 ? '暂时没有新变化' : '没有找到对话'}>
                {filter === 3 ? (
                  <p>打开应用后更新的对话会出现在这里。</p>
                ) : (
                  <button
                    onClick={() => {
                      find('');
                      filterBy(0);
                      scope('');
                    }}
                  >
                    查看全部
                  </button>
                )}
              </Empty>
            )}
          </div>
        </section>
      )}
      {!local && (
        <header className="browser">
          <div className="brand">
            <img src="/cat.svg" alt="" />
            Clawket
          </div>
          <small>{data.write ? '允许发送' : '只读'} · 临时访问</small>
          <button
            onClick={() =>
              void api('exit')
                .catch(() => {})
                .finally(link.leave)
            }
          >
            结束访问
          </button>
        </header>
      )}
      {thread && current ? (
        <Conversation
          key={identity(thread)}
          focusRequest={
            composer?.key === identity(thread) && composer.request === navigation.current
              ? composer.request
              : undefined
          }
          switchChat={main ? (thread === main ? () => panel('others') : () => openChat(main)) : undefined}
          pinned={pinned(thread)}
          togglePin={local || sessions.length > 1 ? () => togglePin(thread) : undefined}
          agent={current}
          thread={thread}
          local={local}
          write={data.write}
          machine={current.machine || hostName}
          offline={offline}
          tick={tick}
          refresh={() => refresh(true)}
          back={() => open(false)}
          drafts={drafts.current}
          scrolls={scrolls.current}
          reveal={reveal === identity(thread)}
          revealed={() => revealFiles('')}
          indexFiles={(names) => {
            const key = identity(thread);
            if (names.length) library.current.set(key, names);
            else library.current.delete(key);
          }}
          previewReply={(text) => {
            const k = identity(thread);
            if (
              previews.current.get(k)?.text !== text.slice(0, 130) ||
              previews.current.get(k)?.time !== thread.updated
            ) {
              previews.current.set(k, { text: text.slice(0, 130), time: thread.updated });
              redraw((n) => n + 1);
            }
          }}
          read={() => {
            const k = identity(thread);
            if (local && !current.machine && lastRead.current !== JSON.stringify([k, thread.updated])) {
              const mark = JSON.stringify([k, thread.updated]);
              lastRead.current = mark;
              void api('read', { id: thread.id, key: thread.key, updated: thread.updated }).catch(() => {
                if (lastRead.current === mark) lastRead.current = '';
              });
            }
            if (seen.current.get(k) !== thread.updated) {
              seen.current.set(k, thread.updated);
              redraw((n) => n + 1);
            }
          }}
          forward={(s) => {
            pass(s);
            panel('forward');
          }}
        />
      ) : (
        <section className="conversation">
          <Empty title={local ? '选择一条对话' : '这条对话暂时不可用'}>
            {local && (
              <button className="primary" onClick={() => panel('create')}>
                <Plus />
                开始新对话
              </button>
            )}
            {refreshButton}
          </Empty>
        </section>
      )}
      {!modal && warning}

      {modal && (
        <Popup
          close={close}
          title={
            {
              others: (main?.title || '') + ' · 其他会话',
              library: '最近交付物',
              devices: '本机 Agent',
              create: '新对话',
              invite: '连接手机',
              access: '设备与权限',
              web: '在网页上打开',
              forward: '转交给另一条对话',
              nav: '菜单',
              computers: '其他电脑',
            }[modal]
          }
        >
          <fieldset disabled={working}>
            {modal === 'library' && (
              <>
                <p>这里汇总了本次打开过的对话中的附件。选择对话查看原件。</p>
                {!sessions.some((t) => library.current.has(identity(t))) && <p>还没有收到附件。</p>}
                {sessions
                  .filter((t) => library.current.has(identity(t)))
                  .map((t) => (
                    <button
                      className="choice"
                      key={identity(t)}
                      onClick={() => {
                        go(t);
                        revealFiles(identity(t));
                      }}
                    >
                      <Avatar agent={lookup(t)} />
                      <span className="fill">
                        {t.title}
                        <small>{library.current.get(identity(t))?.join(' · ')}</small>
                      </span>
                      <ChevronRight />
                    </button>
                  ))}
              </>
            )}
            {modal === 'computers' && (
              <>
                {computers
                  .filter((a, i) => computers.findIndex((x) => x.remoteGroup === a.remoteGroup) === i)
                  .map((a) => (
                    <div className="choice" key={a.id}>
                      <Monitor />
                      <span className="fill">
                        {a.machine}
                        <small>
                          {a.connected
                            ? computers
                                .filter((x) => x.remoteGroup === a.remoteGroup)
                                .reduce((n, x) => n + x.sessions.length, 0) + ' 条对话'
                            : '连接中断'}
                        </small>
                      </span>
                      <button
                        onClick={() =>
                          run(async () => {
                            await api('disconnect', { id: a.id });
                            await refresh();
                          })
                        }
                      >
                        断开
                      </button>
                    </div>
                  ))}
                <p>两台电脑连入同一个局域网或私人网络后，可以选择最多 12 条对话，临时共享 30 分钟。</p>
                <textarea
                  rows={2}
                  aria-label="电脑邀请"
                  placeholder="粘贴另一台电脑的邀请"
                  value={incoming}
                  onChange={(e) => paste(e.target.value)}
                />
                <button
                  className="primary wide"
                  disabled={!incoming.trim()}
                  onClick={() =>
                    run(async () => {
                      const t = await api<Thread>('join', { invitation: incoming });
                      await refresh();
                      go(t);
                    })
                  }
                >
                  接入对话
                </button>
                {locals.length > 0 && (
                  <div className="grant">
                    <strong>从本机共享</strong>
                    {ticket && ticket.expires > now ? (
                      <>
                        <p>邀请 90 秒内有效，只能用一次。请私下交给你信任的电脑，任何拿到邀请的人都可能接入。</p>
                        <button
                          className="secondary"
                          onClick={() =>
                            run(async () => {
                              await navigator.clipboard.writeText(ticket.invitation);
                              done(true);
                            })
                          }
                        >
                          {copied ? '已复制' : '复制邀请'}
                        </button>
                        <button
                          className="secondary"
                          onClick={() =>
                            run(async () => {
                              await api('revoke', { grant: ticket.id });
                              issued(undefined);
                              await refresh();
                            })
                          }
                        >
                          撤销
                        </button>
                      </>
                    ) : !data.addresses?.length ? (
                      <p>暂时找不到可用的私人网络。</p>
                    ) : (
                      <>
                        {picker(destination, more, (target, other) => {
                          sendTo(target);
                          extras(other);
                          permit(false);
                        })}{' '}
                        {data.addresses.length > 1 && (
                          <select value={ip} aria-label="网络地址" onChange={(e) => address(e.target.value)}>
                            {data.addresses.map((addr) => (
                              <option key={addr}>{addr}</option>
                            ))}
                          </select>
                        )}
                        <label className="check">
                          <input type="checkbox" checked={allowWrite} onChange={(e) => permit(e.target.checked)} />
                          允许发送指令
                        </label>
                        <p>共享包括历史和工具结果，审批保留在本机。可在「设备与权限」随时撤销。</p>
                        <button
                          className="secondary"
                          disabled={!destination}
                          onClick={() =>
                            run(async () => {
                              const t = sessions.find((t) => identity(t) === destination)!;
                              issued(
                                await api<{ invitation: string; expires: number; id: string }>('offer', {
                                  ip,
                                  id: t.id,
                                  key: t.key,
                                  write: allowWrite,
                                  additional: more,
                                }),
                              );
                              done(false);
                              time(Date.now());
                              await refresh();
                            })
                          }
                        >
                          生成一次性邀请
                        </button>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
            {modal === 'nav' && <div className="mini">{nav}</div>}
            {modal === 'devices' && (
              <>
                {devices}
                <button
                  className="secondary"
                  onClick={() =>
                    run(async () => {
                      await refresh(true);
                    })
                  }
                >
                  <RotateCw />
                  重新检查
                </button>
              </>
            )}
            {modal === 'web' && (
              <>
                <p>在浏览器中申请访问，再回到这里核对数字。只分享你选中的对话，默认只读，30 分钟后自动结束。</p>
                <p className="address">{data.url}</p>
                {data.url?.startsWith('http:') && (
                  <p>当前网址仅限这台电脑。要从其他地方访问，请先配置专用 HTTPS 入口。</p>
                )}
                <button
                  className="primary wide"
                  onClick={() =>
                    run(async () => {
                      await api('browser');
                      panel('access');
                    })
                  }
                >
                  <Globe />
                  打开本机浏览器
                </button>
              </>
            )}
            {modal === 'access' && (
              <>
                <button className="choice" onClick={() => panel('devices')}>
                  <Monitor />
                  <span className="fill">
                    {machine}
                    <small>{locals.length} 个 Agent 已连接</small>
                  </span>
                  <ChevronRight />
                </button>
                {!grants.length && (
                  <>
                    <p>当前没有浏览器访问这台电脑。</p>
                    <button className="secondary" onClick={() => panel('web')}>
                      在网页上打开
                    </button>
                  </>
                )}
                {grants.map((g) => {
                  const {
                    target,
                    write,
                    additional = [],
                  } = approvals[g.id] || { target: destination, write: false };
                  return (
                    <div className="grant" key={g.id}>
                      {g.thread ? (
                        <>
                          <strong>
                            {sessions.find((t) => identity(t) === g.thread)?.title || '对话不可用'}
                            {!!g.additional?.length && ' 等 ' + (g.additional.length + 1) + ' 条对话'}
                          </strong>
                          <p>
                            {g.peer ? '电脑' : '浏览器'} {g.code} · {g.write ? '允许发送' : '只读'} · 剩余{' '}
                            {Math.max(0, Math.ceil((g.expires - now) / 60000))} 分钟
                          </p>
                        </>
                      ) : (
                        <>
                          <p>请核对浏览器上显示的数字。请勿确认陌生请求。</p>
                          <div className="code">{g.code}</div>
                          {picker(target, additional, (target, additional) =>
                            setApproval({ ...approvals, [g.id]: { target, additional, write: false } }),
                          )}{' '}
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={write}
                              onChange={(e) =>
                                setApproval({
                                  ...approvals,
                                  [g.id]: { target, additional, write: e.target.checked },
                                })
                              }
                            />
                            允许在所选对话中发送指令
                          </label>
                          <p>将分享所选对话的历史、工具结果与后续更新。浏览器无法操作审批。</p>
                        </>
                      )}
                      <div className="actions">
                        <button
                          onClick={() =>
                            run(async () => {
                              await api('revoke', { grant: g.id });
                              await refresh();
                            })
                          }
                        >
                          {g.thread ? '撤销访问' : '拒绝'}
                        </button>
                        {!g.thread && (
                          <button
                            disabled={!target || g.expires <= now}
                            className="primary"
                            onClick={() =>
                              run(async () => {
                                const t = sessions.find((t) => identity(t) === target)!;
                                await api('grant', { grant: g.id, id: t.id, key: t.key, write, additional });
                                permit(false);
                                await refresh();
                              })
                            }
                          >
                            <Check />
                            允许 30 分钟
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </>
            )}
            {modal === 'invite' &&
              (invite ? (
                <div className="scan">
                  <p>在手机打开 Clawket，选择扫码连接 {chosen && names[chosen.backend]}。</p>
                  {invite.expiresAt && Date.parse(invite.expiresAt) <= now ? (
                    <button onClick={() => qr(undefined)}>已过期，重新生成</button>
                  ) : (
                    <>
                      <img alt="配对二维码" src={invite.image} />
                      {invite.code && <div className="code">{invite.code}</div>}
                    </>
                  )}
                  {invite.code && <p>无法扫码？在手机上选择相同的 Agent，输入上方配对码。</p>}
                  <button className="secondary" onClick={close}>
                    关闭配对码
                  </button>
                </div>
              ) : (
                <>
                  <p>
                    选择手机要连接的 Agent。连接后请保持电脑唤醒，Mac 上关掉窗口仍可使用，退出应用会断开内嵌服务。
                  </p>
                  {locals.map((a) => (
                    <button
                      key={a.id}
                      className="choice"
                      aria-pressed={which === a.id}
                      onClick={() => select(a.id)}
                    >
                      <Avatar agent={a} />
                      <span className="fill">
                        {names[a.backend]}
                        {a.project ? ' · ' + a.project : ''}
                      </span>
                      {which === a.id && <Check />}
                    </button>
                  ))}
                  <p>
                    生成新码会让上一个未使用的码失效。官方服务最多保留 8 台设备的凭据，超出后最早的设备需重新配对。
                  </p>
                  <button
                    className="primary wide"
                    disabled={!chosen}
                    onClick={() =>
                      run(async () => {
                        qr(await api<Invite>('invite', { id: which }));
                        time(Date.now());
                      })
                    }
                  >
                    <QrCode />
                    生成配对码
                  </button>
                </>
              ))}
            {modal === 'others' && current && main && (
              <>
                {current.create && (
                  <button className="secondary" onClick={() => create(undefined, current)}>
                    <Plus />
                    另开会话
                  </button>
                )}
                {!!current.sessions.find((t) => t.direct === 'other') && (
                  <label className="search otherSearch">
                    <Search />
                    <input
                      type="search"
                      placeholder="搜索其他会话"
                      aria-label="搜索其他会话"
                      value={otherQuery}
                      onChange={(e) => searchOthers(e.target.value)}
                    />
                  </label>
                )}
                {!others.length && <p>{otherQuery.trim() ? '没有找到匹配的会话' : '还没有其他会话'}</p>}
                {others.map((t) => (
                  <button className="choice" key={identity(t)} onClick={() => openChat(t)}>
                    <span className="fill">
                      {t.title}
                      {t.preview && <small>{t.preview}</small>}
                    </span>
                    {t.mode === 'watch' && <LockKeyhole aria-label="只读" />}
                    {!!t.updated && <time>{clock(t.updated)}</time>}
                  </button>
                ))}
              </>
            )}
            {modal === 'create' && (
              <>
                {direct.map((t) => (
                  <div className="directChoice" key={identity(t)}>
                    <button className="choice" onClick={() => openChat(t)}>
                      <Avatar agent={lookup(t)} />
                      <span className="fill">
                        {t.title}
                        <small>继续主对话</small>
                      </span>
                    </button>
                    {lookup(t).create && (
                      <button
                        className="link"
                        aria-label={t.title + ' 另开会话'}
                        onClick={() => create(undefined, lookup(t))}
                      >
                        另开会话
                      </button>
                    )}
                  </div>
                ))}
                {availableGateways.map((a) => (
                  <button className="choice" key={a.id} onClick={() => activate(a)}>
                    <Avatar agent={a} />
                    <span className="fill">{names[a.backend]}</span>
                    <span className="link">连接并聊天</span>
                  </button>
                ))}
                {choices.map((a) => (
                  <button className="choice" aria-pressed={which === a.id} key={a.id} onClick={() => select(a.id)}>
                    <Avatar agent={a} />
                    <span className="fill">
                      {names[a.backend]}
                      {a.project ? ' · ' + a.project : ''}
                      <small>{a.projects.length ? '选择项目' : '开始新对话'}</small>
                    </span>
                    {which === a.id ? <Check /> : <ChevronRight />}
                  </button>
                ))}
                <button className="secondary" onClick={() => panel('devices')}>
                  <Plus />
                  连接其他 Agent
                </button>
                {chosen &&
                  (chosen.projects.length ? (
                    <>
                      <p>选择{hostName}上的项目</p>
                      {chosen.projects.map((p) => (
                        <button className="choice" disabled={!p.available} key={p.id} onClick={() => create(p.id)}>
                          <Folder />
                          {p.name}
                        </button>
                      ))}
                    </>
                  ) : (
                    <button className="primary wide" onClick={() => create()}>
                      开始对话
                    </button>
                  ))}
              </>
            )}
            {modal === 'forward' && (
              <>
                <p>只带上这段文字，到目标对话后可以编辑和发送。</p>
                <textarea rows={4} value={text} onChange={(e) => pass(e.target.value)} />
                {[...direct, ...sessions.filter((t) => !direct.includes(t))]
                  .filter((t) => t !== thread && t.mode !== 'watch')
                  .map((t) => (
                    <button
                      key={identity(t)}
                      className="choice"
                      disabled={!text.trim()}
                      onClick={() => {
                        const before = drafts.current.get(identity(t));
                        if (before?.pending || before?.receipt === 'unknown') {
                          warn('目标对话还有消息待核对。');
                          return;
                        }
                        drafts.current.set(identity(t), {
                          ...before,
                          text: [
                            before?.text,
                            '引用自 ' + thread?.title + '\n> ' + text.replaceAll('\n', '\n> ') + '\n\n',
                          ]
                            .filter(Boolean)
                            .join('\n'),
                          receipt: undefined,
                        });
                        openChat(t);
                      }}
                    >
                      <Avatar agent={lookup(t)} />
                      <span className="fill">
                        {t.title}
                        <small>
                          {names[lookup(t).backend]} · {t.project?.name || machine}
                        </small>
                      </span>
                      <ChevronRight />
                    </button>
                  ))}
                {!sessions.some((t) => t !== thread && t.mode !== 'watch') && (
                  <p>请先新建一条可接收消息的对话。</p>
                )}
              </>
            )}
          </fieldset>
          {working && <p className="note">正在处理…</p>}
          {warning}
        </Popup>
      )}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Welcome />);
