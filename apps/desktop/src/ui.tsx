import { useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react';
import { flushSync } from 'react-dom';
import { ComparisonDigits } from './comparison-digits';
import {
  ArrowLeft,
  Check,
  PanelLeft,
  ChevronRight,
  Folder,
  FolderCheck,
  FolderOpen,
  Globe,
  X,
  ListFilter,
  LockKeyhole,
  Menu,
  MessagesSquare,
  History as HistoryIcon,
  Monitor,
  Plus,
  QrCode,
  RotateCw,
  Search,
  SlidersHorizontal,
  SquarePen,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { Guest } from '../../mobile/src/web-access/guest';
import { numberedLabel } from '../../mobile/src/chat/recipientLabels';
import { desktopPairingLabels } from '../../mobile/src/web-access/desktop-review';
import { useConnection, Failure, reason } from './client';
import { Avatar, ChatTitle, Empty, Conversation } from './conversation';
import { fileScope, fileSource } from './deliverables';
import { Highlight, Popup } from './elements';
import { EndAccess } from './end-access';
import { manualStarts, needsGatewaySetup, remainingStarts, startable, startLocal, webSelection, type ManualStart } from './local-agents';
import { ContinueSetup, DeviceList, InstallHelp, TryDemo } from './setup';
import { PhonePanel } from './phone-panel';
import { WebPanel, LinkedPhone } from './web-panel';
import { Brand, WelcomePanel } from './brand';
import { AgentChip, AgentFilters, InboxEntry } from './inbox-view';
import { inboxWorking } from '../../mobile/src/chat/inbox-status';
import { projectItems, projectKey, type ProjectItem } from './project-list';
import { butler, needsStatusPicker, statusChoices, statusLabels, summaryOutsideList } from './butler';
import { ButlerLine, NotifySwitch, useOpenRequest } from './butler-view';
import { ForwardDraft, type Handoff } from './forward-draft';
import { reviewedSource } from './recipients';
import { Drafts, scopedDraft, unresolved } from './outbox';
import { type Agent, type Thread, type Workspace, names, identity, isGateway, addressOf } from './model';
import {
  clock,
  agentChoices,
  chatName,
  contactMatch,
  newChatChoices,
  inboxPreview,
  inboxLabels,
  matchesAgent,
  draftSnippet,
  matchingLine,
  needing,
  canRespond,
  orders,
  projectBasename,
  type InboxPreferences,
  isMirror,
  listOrder,
  listTitle,
  recipientHint,
} from './inbox';
import type { ReadingPosition } from './timeline-scroll';
import './ui.css';
import './reading.css';

const filters = ['全部', '进行中', '未读'];
const inRoster = (a: Agent) => a.connected || a.reconnecting;
const commandKey = /Mac|iPad|iPhone/.test(navigator.platform) ? '⌘' : 'Ctrl';
type WebMenu = (data: Workspace) => ReactNode;
export function Welcome({ guest, menu, guestDrafts }: { guest?: Guest; menu?: WebMenu; guestDrafts?: Drafts }) {
  const link = useConnection(guest);
  const { api, state, phase, offline, request, join, working } = link;
  if (state) return <Home data={state} link={link} menu={menu} guestDrafts={guestDrafts} />;
  if (phase === 'initial')
    return (
      <main className="welcome">
        <div className="locating" role="status">
          <Brand />
          {offline ? '连接暂时中断，正在重试…' : link.hosted ? '正在载入对话…' : '正在检查本机连接…'}
          {link.hosted && <button onClick={link.leave}>结束访问</button>}
        </div>
      </main>
    );
  return (
    <main className="welcome">
      <WelcomePanel
        title={
          phase === 'pending'
            ? '请在桌面端核对数字'
            : phase === 'denied'
              ? '本次访问已结束'
              : '在网页上继续聊'
        }
      >
        {phase === 'pending' ? (
          <>
            <ComparisonDigits layout="code" code={request?.code} />
            <p>在电脑的 Clawket 中打开「设备与权限」，选择可以在这里查看的对话。数字在 90 秒内有效。</p>
            <button
              onClick={() => {
                void api('exit').catch(() => {});
                link.leave();
              }}
            >
              取消请求
            </button>
          </>
        ) : (
          <>
            <p>
              {phase === 'denied'
                ? '此页面已清空。继续查看需要电脑重新确认。'
                : '由原电脑选择对话，默认只读。访问最长 30 分钟，关闭网页后需重新申请。'}
            </p>
            <button className="primary" disabled={working} onClick={join}>
              {phase === 'denied' ? '重新申请访问' : '申请访问'}
            </button>
          </>
        )}
        {offline && <p>未能连接，请检查电脑上的 Clawket 是否仍在运行。</p>}
      </WelcomePanel>
    </main>
  );
}
const mainChat = (a: Agent) => a.sessions.find((t) => t.direct === 'main');
type Modal =
  | 'attention'
  | 'issues'
  | 'filters'
  | 'others'
  | 'library'
  | 'devices'
  | 'create'
  | 'invite'
  | 'access'
  | 'web'
  | 'forward'
  | 'nav'
  | 'computers';
function ProjectCaption({ item, match }: { item: ProjectItem; match?: string }) {
  return (
    <span className="fill projectCaption">
      <ChatTitle title={item.name} ordinal={item.ordinal} match={match} />
      {item.hint && <small><ChatTitle title={item.hint} ordinal={item.hintOrdinal} /></small>}
    </span>
  );
}
const creatingIcon = <span className="spin creatingIcon" aria-hidden="true" />;

function ChooseProject({
  agent,
  items,
  filter,
  current,
  local,
  back,
  pending,
  create,
}: {
  agent: Agent;
  items: Map<string, ProjectItem>;
  filter: string;
  current?: string;
  local: boolean;
  back?: () => void;
  pending?: { projectId?: string };
  create: (id?: string) => void;
}) {
  const [query, edit] = useState('');
  const inDefault = pending && !pending.projectId;
  const term = query.trim().toLowerCase();
  const match = agent.projects.map((p) => {
    const key = projectKey(agent, p.id);
    return { p, item: items.get(key)!, key };
  })
    .filter(({ item }) => item.label.toLowerCase().includes(term));
  return (
    <>
      {back && (
        <button className="link changeAgent" onClick={back}>
          <ArrowLeft />
          更换 Agent
        </button>
      )}
      {agent.projects.length > 6 && (
        <label className="search otherSearch">
          <Search />
          <input
            autoFocus
            type="search"
            aria-label="搜索项目"
            placeholder="搜索项目"
            value={query}
            onChange={(e) => edit(e.currentTarget.value)}
          />
        </label>
      )}
      {local && !query.trim() && (
        <button className="choice" aria-busy={inDefault} onClick={() => create()}>
          {inDefault ? creatingIcon : <MessagesSquare />}
          在默认目录开始对话
        </button>
      )}
      {!match.length && !!query.trim() && <p>没有找到这个项目。</p>}
      {match.map(({ p, item, key }) => (
        <button
          className="choice"
          disabled={!p.available}
          aria-busy={pending?.projectId === p.id || undefined}
          key={p.id}
          onClick={() => create(p.id)}
        >
          {pending?.projectId === p.id ? creatingIcon : <Folder />}
          <ProjectCaption item={item} match={term} />
          {!p.available ? <small>不可用</small> : key === filter ? <small>筛选中</small> :
            item.ordinal && p.id === current ? <small>当前对话</small> : null}
        </button>
      ))}
    </>
  );
}

function Home({
  data,
  link,
  menu,
  guestDrafts,
}: {
  data: Workspace;
  link: ReturnType<typeof useConnection>;
  menu?: WebMenu;
  guestDrafts?: Drafts;
}) {
  const { local, agents, machine, grants } = data;
  const canCompose = local || (data.computer && data.write && agents.some(a => a.create));
  const searchLabel = local || data.write ? '搜索对话、项目或草稿' : '搜索对话或项目';
  const { api, offline, refresh, tick } = link;
  const connected = agents.filter((a) => a.connected);
  const locals = connected.filter((a) => !a.machine);
  const computers = agents.filter((a) => a.machine);
  const hostName = machine || (local ? '本机' : '原电脑');
  const [temporaryPins, setTemporaryPins] = useState(new Set<string>());
  const pinned = (t: Thread) => t.pinned === true || temporaryPins.has(identity(t));
  const rostered = useMemo(() => agents.filter(inRoster), [agents]);
  const contacts = useMemo(
    () => new Map(rostered.map((a) => [a.id, chatName(a, rostered, hostName)])),
    [rostered, hostName],
  );
  const sessions = rostered.flatMap((a) => a.sessions).sort(listOrder(pinned, local));
  const roster = useRef<HTMLDivElement>(null);
  async function togglePin(t: Thread) {
    const value = !pinned(t);
    if (local && !lookup(t).machine) {
      await api('pin', { id: t.id, key: t.key, epoch: lookup(t).epoch, pinned: value });
      await refresh();
    } else {
      const next = new Set(temporaryPins);
      if (value) next.add(identity(t));
      else next.delete(identity(t));
      setTemporaryPins(next);
    }
    if (value) roster.current?.scrollTo({ top: 0 });
  }
  const lookup = (t: Thread) => rostered.find((a) => a.id === t.id)!;
  const defaults: InboxPreferences = { order: 'standard', hideRuns: local };
  const [options, setOptions] = useState(data.inbox ?? defaults);
  const [agentFilter, byAgent] = useState('');
  const [editing, editOptions] = useState({ ...options, agentFilter });
  const [search, find] = useState('');
  function quickFilter(value: string) {
    byAgent(value);
    roster.current?.scrollTo({ top: 0 });
  }
  function searchList(value: string) {
    find(value);
    roster.current?.scrollTo({ top: 0 });
  }
  function clearSearch() {
    searchList('');
    searchRef.current?.focus();
  }
  const [filter, filterBy] = useState(0);
  const [project, scope] = useState('');
  const [modal, show] = useState<Modal>();
  const approvalVersion = useRef(data.connections ?? 0);
  useEffect(() => {
    if (
      (modal === 'access' || modal === 'computers' || modal === 'invite' || modal === 'web') &&
      approvalVersion.current !== (data.connections ?? 0)
    ) {
      if (modal === 'invite') {
        panel('devices');
        warn('连接有变化，请重新选择要连接到手机的 Agent。');
      } else {
        close();
        warn('连接已更换，请重新选择要共享的对话。');
      }
    }
  }, [data.connections, modal]);
  const navigation = useRef(0);
  const firstRecipient = useRef('');
  const [composer, focusComposer] = useState<{ key: string; request: number; review: boolean }>();
  const [selected, pick] = useState('');
  // Reveal the requested row once, after navigation updates the list. Later
  // catalog reads, resorting and typing must not undo a manual scroll.
  const revealRow = useRef('');
  useLayoutEffect(() => {
    const target = revealRow.current;
    if (!target) return;
    revealRow.current = '';
    if (target === selected)
      roster.current?.querySelector('.entry[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
  });
  const [narrow, open] = useState(false);
  const [which, select] = useState('');
  const [error, warn] = useState('');
  const [working, busy] = useState(false);
  const [creating, markCreation] = useState<{
    id: string;
    epoch?: number;
    projectId?: string;
    noticeHeight?: number;
  }>();
  const errorNotice = useRef<HTMLDivElement>(null);
  const retryFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (working) return;
    const button = retryFocus.current;
    retryFocus.current = null;
    // A disabled fieldset drops keyboard focus. Leave a later choice alone.
    if (error && modal === 'create' && button?.isConnected && document.activeElement === document.body)
      button.focus();
  }, [working, error, modal]);
  function creationFor(agent: Agent) {
    return creating?.id === agent.id && creating.epoch === agent.epoch ? creating : undefined;
  }
  // Agents this window is starting, the current one first.
  const [starting, queueStarts] = useState<string[]>([]);
  const [batch, startBatch] = useState<string[]>();
  const [issues, report] = useState(new Map<string, string>());
  const [unfinished, rememberSteps] = useState<ManualStart[]>([]);
  const devicesButton = useRef<HTMLButtonElement>(null);
  const [autoChoice, chooseAuto] = useState<boolean>();
  const [approvals, setApproval] = useState<
    Record<string, { target: string; write: boolean; additional?: string[] }>
  >({});
  const [more, extras] = useState<string[]>([]);
  const [allowWrite, permit] = useState(false);
  const [ip, address] = useState('');
  const [ticket, issued] = useState<{ invitation: string; expires: number; id: string }>();
  const [incoming, paste] = useState('');
  const [copied, done] = useState(false);
  const [handoff, transfer] = useState<Handoff>();
  const library = useRef(new Map<string, string[]>());
  const [reveal, revealFiles] = useState('');
  const drafts = useRef(guestDrafts ?? new Drafts());
  const previews = useRef(new Map<string, { time: number; text: string; epoch?: number }>());
  const searchRef = useRef<HTMLInputElement>(null);
  const closeRecord = useRef<() => void>(null);
  const scrolls = useRef(new Map<string, ReadingPosition>());
  const baseline = useRef(new Set<string>());
  const lastRead = useRef('');
  const [folded, setFolded] = useState(!data.sidebar);
  function fold(value: boolean) {
    setFolded(value);
    void api('sidebar', { expanded: !value }).catch(() => {});
  }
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
    (a) => local && !a.machine && !a.remoteGroup && isGateway(a) && a.installed && (!a.connected || a.issue === 'main_unavailable'),
  );
  const direct = sessions.filter((t) => t.direct === 'main' && !lookup(t).machine && lookup(t).connected);
  const mirror = (t: Thread) => isMirror(t, lookup(t));
  const runCount = sessions.filter(mirror).length;
  const hidden = (t: Thread) => options.hideRuns && mirror(t);
  const secondary = (t: Thread) => local && !lookup(t).machine && t.direct === 'other';
  const initial = (t: Thread) => !hidden(t) && (!secondary(t) || pinned(t));
  const writableSources = sessions.filter((t) => lookup(t).connected && !lookup(t).machine);
  const [showRuns, toggleRuns] = useState(false);
  const thread = selected
    ? sessions.find((t) => addressOf(t) === selected)
    : (sessions.find((t) => t.selected && initial(t) && (local ? !lookup(t).machine : true)) ??
      (local || data.computer ? sessions.find(initial) : undefined));
  const current = thread && lookup(thread);
  // Only the mounted chat can supplement this window's list. Its history
  // cannot change delivery, send permissions or the owner's tray snapshot.
  const [observed, reportRun] = useState<string>();
  const liveScope = thread && !offline && current?.connected && !thread.active && observed === identity(thread)
    ? observed
    : undefined;
  const running = (t: Thread) =>
    !offline && lookup(t).connected && inboxWorking(t.attention, t.active, liveScope === identity(t));
  // Derived from the rows this viewer was given. A guest's sentence covers its grant only.
  const cat = useMemo(
    () => butler(agents, { local, offline, liveScope, hideRuns: options.hideRuns && !showRuns }),
    [agents, local, offline, liveScope, options.hideRuns, showRuns],
  );
  const lead = cat.lead && sessions.find((t) => identity(t) === cat.lead);
  const statuses = useMemo(() => statusLabels(cat), [cat]);
  useOpenRequest(local ? data.open : undefined, openFromTray, tick, local ? refresh : undefined);
  // A writable grant can still cover a temporarily read-only conversation.
  const chatAccess = data.write &&
    (thread?.mode === 'watch' ? '此对话只读' : thread?.mode === 'queue' ? '仅可排队' : undefined);
  const pending = grants.filter((g) => !g.computer && !g.thread && g.expires > now);
  const main = local && current && !current.machine ? mainChat(current) : undefined;
  const lines = new Map<Thread, ReturnType<typeof inboxPreview>>();
  function previewFor(t: Thread) {
    const cached = lines.get(t);
    if (cached) return cached;
    const id = identity(t);
    const agent = lookup(t);
    const reply = previews.current.get(id);
    const draft = local || data.write ? drafts.current.get(id) : undefined;
    const line = inboxPreview(t, agent, draft, reply?.epoch === agent.epoch ? reply : undefined);
    lines.set(t, line);
    return line;
  }
  // Match only the display fields of this visible thread. Return the part
  // the list can show when the usual source line is switched off.
  function sourceHit(t: Thread, query: string) {
    if (!query || secondary(t)) return;
    const agent = lookup(t);
    const project = projectFor(t)?.label || projectBasename(t.project?.name);
    const fields = [listTitle(t, agent), project, names[agent.backend], agent.machine || hostName];
    const field = fields.find((name) => name?.toLowerCase().includes(query));
    if (field) return field;
    // Existing searches can span two adjacent fields.
    const combined = fields.join(' ');
    if (combined.toLowerCase().includes(query)) return combined;
    const contact = contacts.get(t.id);
    if (contact && contactMatch(query, agent, contact)) return contact.label;
  }
  function textMatch(t: Thread, query: string) {
    if (!query) return true;
    const agent = lookup(t);
    const title = listTitle(t, agent);
    if (numberedLabel(title, labels.get(t)?.ordinal).toLowerCase().includes(query)) return true;
    if (t.openClawName && (t.openClawName.toLowerCase().includes(query) || names.openclaw.toLowerCase() === query))
      return true;
    return !!sourceHit(t, query) || !!matchingLine(previewFor(t), query);
  }
  const choices = useMemo(() => newChatChoices(rostered), [rostered]);
  const creationTargets = direct.length + choices.length + availableGateways.length;
  const chosen = choices.find((a) => a.id === which);
  const choosingProject = chosen?.create && !!chosen.projects.length;
  // Starts from this window or the desktop's automatic connect, shown in
  // place on each Agent. Setup stays until the whole batch has finished.
  const queue = starting.length ? starting : (local && data.connecting) || [];
  const started = useRef(false);
  useEffect(() => {
    if ((rostered.length || computers.length) && !queue.length) started.current = true;
  }, [rostered.length, computers.length, queue.length]);
  const setupShown = useRef(false);
  const needsSetup =
    local &&
    !started.current &&
    ((!rostered.length && !computers.length) || (setupShown.current && !!queue.length));
  if (needsSetup) setupShown.current = true;
  useEffect(() => {
    if (grants.length || ticket || data.webPhones?.length) {
      time(Date.now());
      const id = setInterval(() => time(Date.now()), 1000);
      return () => clearInterval(id);
    }
  }, [grants.length, ticket, data.webPhones?.length]);
  useEffect(() => {
    if (!selected && thread && !needsSetup) pick(addressOf(thread));
    for (const t of sessions) {
      const k = identity(t);
      const stored = drafts.current.get(k);
      if (stored?.receipt === 'queued') {
        const next = scopedDraft(stored, t.mode, lookup(t).epoch);
        if (next !== stored) drafts.current.set(k, next);
      }
      if (!seen.current.has(k))
        seen.current.set(k, t.previous ?? (baseline.current.has(t.id) ? 0 : t.updated));
    }
    for (const a of connected) baseline.current.add(a.id);
  }, [tick, selected, needsSetup]);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || modal || document.querySelector('dialog[open]'))
        return;
      if (e.key === 'Escape' && agentFilter && !(e.target instanceof HTMLTextAreaElement)) {
        quickFilter('');
        return;
      }
      if ((!local && !data.computer) || (!e.metaKey && !e.ctrlKey)) return;
      if (!local && e.key.toLowerCase() !== 'k') return;
      if (e.key.toLowerCase() === 'n' && !needsSetup) {
        e.preventDefault();
        panel('create');
      }
      if (e.key.toLowerCase() === 'b') {
        e.preventDefault();
        fold(!folded);
      }
      if (e.key.toLowerCase() === 'k' && searchRef.current) {
        e.preventDefault();
        const search = searchRef.current;
        // The record can replace the inbox. Reveal it before focus or a
        // quickly typed query and Enter can send the current draft instead.
        flushSync(() => {
          open(false);
          if (!search.offsetWidth) closeRecord.current?.();
        });
        search.focus();
        search.select();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  const unread = (t: Thread) =>
    (seen.current.get(identity(t)) ?? t.previous ?? (baseline.current.has(t.id) ? 0 : t.updated)) < t.updated;
  const query = search.trim().toLowerCase();
  // Number the same visible set as the destination picker, before narrowing
  // the list or excluding the source and read-only conversations.
  const labelRows = sessions.filter((t) => showRuns || !hidden(t));
  const listed = showRuns ? labelRows.filter(mirror) : labelRows;
  const labels = inboxLabels(labelRows, rostered, hostName);
  const visibleProjects = sessions.filter((t) => t.project && !hidden(t));
  const projects = projectItems(visibleProjects, lookup, labels);
  const projectFor = (t: Thread) => t.project && projects.get(projectKey(lookup(t), t.project.id));
  const selectedProject = projects.get(project);
  const otherTerm = otherQuery.trim().toLowerCase();
  const otherChoices = modal === 'others'
    ? labelRows.filter((t) => t.id === main?.id && t.direct === 'other')
    : [];
  const others = otherChoices.filter((t) => textMatch(t, otherTerm));
  // A two-line .choice is 68px including padding and the gap. Reserve
  // short lists before filtering so the input stays under the pointer.
  const longList = otherChoices.length > 5;
  const reservedHeight = longList ? undefined : otherChoices.length * 68;
  const fileRows =
    modal === 'library'
      ? listed.flatMap((t) => {
          const agent = lookup(t);
          const previews = library.current.get(fileScope(t, agent));
          return previews ? [{ t, agent, previews }] : [];
        })
      : [];
  const matchesQuery = (t: Thread) => textMatch(t, query) || statuses.get(identity(t))?.includes(query);
  const matches = listed.filter(
    (t) =>
      (showRuns || matchesAgent(lookup(t), agentFilter)) &&
      (!project || (t.project && project === projectKey(lookup(t), t.project.id))) &&
      matchesQuery(t),
  );
  const visible = (t: Thread) =>
    !secondary(t) || pinned(t) || thread === t || !!query || needing(t) || !!previewFor(t).drafts.length;
  const statusPanel = cat.waiting ? 'attention' : 'issues';
  // A newly actionable request or a different grant must never repurpose
  // an open list of view-only destinations under the user's pointer.
  const access = JSON.stringify([local, !!data.computer, data.write]);
  const openedFor = useRef('');
  const statusRows = modal === statusPanel && openedFor.current === access ? statusChoices(cat, labelRows) : [];
  const expiredList =
    (modal === 'attention' && !statusRows.length) || (modal === 'issues' && statusRows.length < 2) ||
    (modal === 'create' && (!canCompose || openedFor.current !== access));
  useEffect(() => {
    if (expiredList) close();
  }, [expiredList]);
  const predicates = [
    visible,
    running,
    (t: Thread) => visible(t) && unread(t),
  ];
  const result = matches.filter(predicates[filter]);
  const widerMatch = query && !matches.length && (project || agentFilter || showRuns) &&
    sessions.some((t) => !hidden(t) && matchesQuery(t));
  const scoped = !!(query || project || agentFilter || showRuns);
  const outside = (scoped || filter !== 0) && summaryOutsideList(cat, result);
  const emptyTitle = [
    '没有找到对话',
    scoped ? '没有匹配的进行中对话' : '暂时没有进行中的对话',
    scoped ? '没有匹配的未读对话' : '没有未读对话',
  ][filter];
  const agentScope = { agents: rostered, selected: agentFilter, hostName, change: quickFilter };
  if (options.order !== 'standard') result.sort(listOrder(pinned, local, options.order, unread));
  function filterProject(id: string) {
    scope(id);
    toggleRuns(false);
    roster.current?.scrollTo({ top: 0 });
    if (modal === 'nav') close();
  }
  function viewRuns(value: boolean) {
    byAgent('');
    scope('');
    if (value) find('');
    filterBy(0);
    toggleRuns(value);
    roster.current?.scrollTo({ top: 0 });
    if (modal) close();
  }
  function filterPanel() {
    editOptions({ ...options, agentFilter });
    panel('filters');
  }
  function applyFilters() {
    const { agentFilter: agent, ...next } = editing;
    void run(async () => {
      if (
        local &&
        (options.order !== next.order ||
          options.hideRuns !== next.hideRuns ||
          !!options.showSource !== !!next.showSource)
      ) {
        try {
          await api('inbox', { options: next });
        } catch {
          return warn('未能保存筛选设置，请重试。');
        }
      }
      setOptions(next);
      byAgent(agent);
      if (thread && next.hideRuns && !options.hideRuns && mirror(thread) && !showRuns) {
        const replacement = matches.find(
          (t) => !mirror(t) && matchesAgent(lookup(t), agent) && predicates[filter](t),
        );
        pick(replacement ? addressOf(replacement) : '');
      }
      roster.current?.scrollTo({ top: 0 });
      close();
    });
  }
  function go(t: Thread, review = false) {
    revealFiles('');
    revealRow.current = addressOf(t);
    pick(revealRow.current);
    open(true);
    close();
    if ((local || data.write) && (review || window.matchMedia('(pointer: fine)').matches))
      focusComposer({ key: identity(t), request: navigation.current, review });
  }
  // A newly connected agent is not yet in this render's roster.
  function openChat(t: Thread, agent = lookup(t), review = false) {
    byAgent('');
    scope('');
    toggleRuns(options.hideRuns && isMirror(t, agent));
    filterBy(0);
    find('');
    go(t, review);
  }
  function openFromTray(scope: string) {
    const t = sessions.find((t) => identity(t) === scope);
    if (t) openChat(t, lookup(t), canRespond(t, lookup(t), local && !offline));
    return !!t;
  }
  function close() {
    navigation.current++;
    markCreation(undefined);
    retryFocus.current = null;
    firstRecipient.current = '';
    searchOthers('');
    transfer(undefined);
    setApproval({});
    issued(undefined);
    done(false);
    paste('');
    show(undefined);
    warn('');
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
      markCreation(undefined);
      busy(false);
    }
  }
  function panel(m: Modal) {
    approvalVersion.current = data.connections ?? 0;
    openedFor.current = access;
    close();
    show(m);
    if (m === 'create' && creationTargets === 1 && choices[0]?.projects.length)
      select(choices[0].id);
    if (m === 'access' || m === 'computers' || m === 'web') {
      sendTo(thread && current?.connected && !current.machine ? identity(thread) : '');
      address(data.addresses?.[0] || '');
    }
  }
  function reviewSetup(a?: Agent) {
    panel('devices');
    if (a && needsGatewaySetup(a)) select(a.id);
  }
  function showAgent(a: Agent) {
    const main = mainChat(a);
    if (main) return openChat(main, a);
    if (isGateway(a)) return warn(reason('main_unavailable'));
    const recent = a.sessions
      .filter((t) => !options.hideRuns || !isMirror(t, a))
      .sort((x, y) => y.updated - x.updated)[0];
    if (recent) return openChat(recent, a);
    if (a.sessions.length && !a.create) return viewRuns(true);
    if (!a.create) return warn('还没有可用的对话，请在原应用里打开一条对话。');
    panel('create');
    select(a.id);
  }
  const activate = (a: Agent) =>
    run(async () => {
      const intent = navigation.current;
      queueStarts([a.id]);
      try {
        const { id } = await api<{ id?: string }>('start', { id: a.id });
        if (!id) return;
        const next = await refresh(true);
        if (intent !== navigation.current) return;
        const connected = next.agents.find((x) => x.id === id && !x.machine && !x.remoteGroup);
        if (!connected?.connected || connected.issue) {
          if ((connected?.connected && needsSetup) || modal === 'create') panel('devices');
          report((previous) => new Map(previous).set(connected?.id ?? a.id, connected?.issue || 'unavailable'));
          return;
        }
        report((previous) => {
          const resolved = new Map(previous);
          resolved.delete(a.id);
          resolved.delete(id);
          return resolved;
        });
        if (needsSetup) {
          keepManualSteps(manualStarts(available));
          // A first connection can already offer the exact start action in the inbox.
          // Check the returned inventory, including Agents that connected meanwhile.
          if (
            !modal && firstChat && !isGateway(connected) && connected.create && !connected.reconnecting &&
            !connected.sessions.length && !connected.projects.length && next.agents.filter(inRoster).length === 1
          ) {
            firstRecipient.current = id;
            return;
          }
        }
        showAgent(connected);
      } catch (e) {
        if (intent !== navigation.current) return;
        if (!needsSetup && modal !== 'devices' && modal !== 'create') throw e;
        if (modal === 'create') panel('devices');
        // The Gateway can now require device approval. Replace the stale
        // sign-in inventory before showing the next step, without starting it.
        if (needsGatewaySetup(a) && e instanceof Failure && e.code !== a.issue) {
          await refresh(true).catch(() => {});
          if (intent !== navigation.current) return;
        }
        report((previous) => new Map(previous).set(a.id, e instanceof Failure ? e.code : 'unavailable'));
      } finally {
        queueStarts([]);
      }
    });
  function create(projectId?: string, agent = chosen) {
    if (!agent) return;
    void run(async () => {
      const intent = navigation.current;
      if (modal === 'create') {
        // On retry, replace the previous error in its existing space.
        markCreation({ id: agent.id, epoch: agent.epoch, projectId, noticeHeight: errorNotice.current?.offsetHeight });
        const target = document.activeElement;
        if (target instanceof HTMLButtonElement && target.matches(':focus-visible')) retryFocus.current = target;
      }
      const created = await api<Thread>('create', { id: agent.id, epoch: agent.epoch, projectId });
      // The write succeeded. A slow roster refresh is not a reason to create it again.
      retryFocus.current = null;
      const next = await refresh(true);
      if (intent !== navigation.current) return;
      if (!next.agents.find((a) => a.id === created.id)?.sessions.some((t) => t.key === created.key))
        return warn('已创建，暂时还没同步到列表。请稍后刷新查看。');
      openChat(created, agent);
    });
  }
  function startChat(a: Agent) {
    if (!canCompose || offline || working || !choices.includes(a)) return;
    if (!a.projects.length) return create(undefined, a);
    if (modal !== 'create') panel('create');
    select(a.id);
  }
  const refreshButton = (
    <button
      aria-label="重新检查"
      title="重新检查连接"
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
  // A filtered-out or hidden history is not a new contact. The filter alone
  // never changes the open conversation or commits a project selection.
  const peers = rostered.filter((a) => matchesAgent(a, agentFilter));
  const target = peers.length === 1 && !peers[0].sessions.length ? peers[0] : undefined;
  const firstChat =
    (local || data.computer) && !filter && !query && !project && !showRuns &&
    (target || (!sessions.length && !agentFilter));
  const canStart = canCompose && (!target || choices.includes(target));
  const startLabel = target?.projects.length ? '选择项目' : '开始新对话';
  const targetName = target && contacts.get(target.id)!.label;
  function focusRecipient(heading: HTMLHeadingElement | null) {
    if (!heading || !target || firstRecipient.current !== target.id) return;
    // Only the visible pane can take focus. A held Enter must not start a chat.
    heading.focus();
    if (document.activeElement === heading) firstRecipient.current = '';
  }
  function firstHint() {
    if (target?.issue) return reason(target.issue);
    if (!rostered.length) return '请先在电脑上连接 Agent。';
    return local ? '请先在原应用里开始对话。' : '请先在电脑上开始对话。';
  }
  const firstStep = firstChat && (
    <div className="empty firstStep">
      {target ? <span aria-hidden="true"><Avatar agent={target} /></span> : <img alt="" src="/cat.svg" />}
      <h2 ref={focusRecipient} tabIndex={-1}>
        <bdi>{targetName || (rostered.length ? '还没有对话' : '还没有连接 Agent')}</bdi>
      </h2>
      {offline || target?.reconnecting ? (
        <p role="status">正在重新连接…</p>
      ) : canStart ? (
        <button
          className="primary"
          disabled={working}
          aria-label={targetName ? startLabel + ' · ' + targetName : undefined}
          onClick={() => target ? startChat(target) : panel('create')}
        >
          {target?.projects.length ? <Folder /> : <Plus />}
          {startLabel}
        </button>
      ) : (
        <p>{firstHint()}</p>
      )}
      {!local && !sessions.length && refreshButton}
    </div>
  );
  const here = agents.filter((a) => !a.machine && !a.remoteGroup);
  const available = here.filter((a) => a.connected || a.installed || a.reconnecting);
  const installed = new Set(available.map((a) => a.backend));
  const missing = [
    ...new Map(here.filter((a) => !installed.has(a.backend)).map((a) => [a.backend, a])).values(),
  ];
  const hints = new Map(issues);
  for (const a of available) if (a.connected && !a.issue) hints.delete(a.id);
  const candidates = startable(available.filter((a) => !hints.has(a.id)));
  const steps = local && unfinished.length ? manualStarts(available, unfinished) : [];
  function keepManualSteps(discovered: Agent[]) {
    rememberSteps(discovered.map(({ id, backend }) => ({ id, backend })));
  }
  useEffect(() => {
    if (!offline && !working && steps.length < unfinished.length) keepManualSteps(steps);
  }, [offline, working, unfinished, steps]);
  const order = candidates.map((a) => a.id);
  const together = () =>
    run(async () => {
      const intent = navigation.current;
      startBatch(order);
      try {
        const failures = await startLocal(candidates, (id) => {
          queueStarts(order.slice(order.indexOf(id)));
          return api('start', { id });
        });
        const next = await refresh(true);
        if (intent !== navigation.current) return;
        const pending = remainingStarts(candidates, next.agents, failures, (e) =>
          e instanceof Failure ? e.code : undefined,
        );
        report(new Map([...hints, ...pending]));
        if (needsSetup && pending.size < candidates.length) keepManualSteps(manualStarts(available));
        if (pending.size) {
          if (needsSetup && next.agents.some((a) => a.connected)) panel('devices');
          const count = candidates.length - pending.size;
          warn(`本次已连接 ${count} / ${candidates.length} 个，可单独重试未连接的 Agent。`);
        } else if (modal === 'devices') close();
      } finally {
        queueStarts([]);
        startBatch(undefined);
      }
    });
  const connecting = working || !!queue.length;
  // Saving the preference is immediate. Any starts it triggers report their
  // progress on the rows and never lock the rest of the window.
  const automatic = local && data.autoConnect !== undefined && (
    <label className="check autoConnect">
      <input
        type="checkbox"
        checked={autoChoice ?? data.autoConnect}
        disabled={autoChoice !== undefined || !!starting.length}
        onChange={(e) => {
          const enabled = e.target.checked;
          chooseAuto(enabled);
          warn('');
          api('autoConnect', { enabled })
            .then(() => refresh(true))
            .catch(() => warn('未能保存自动连接设置，请重试。'))
            .finally(() => chooseAuto(undefined));
        }}
      />
      自动连接本机 Agent
    </label>
  );
  const devices = (
    <>
      {!!available.length && (
        <DeviceList
          agents={available}
          initialGuide={modal === 'devices' ? which || undefined : undefined}
          group={batch ?? order}
          batch={!!batch}
          queue={queue}
          issues={hints}
          busy={connecting}
          start={(a) => (!a.connected || a.issue ? activate(a) : showAgent(a))}
          together={together}
        />
      )}
      {!available.length && !!missing.length && <InstallHelp missing={missing} />}
      {automatic}
      {!!available.length && !!missing.length && (
        <details className="supported">
          <summary>
            添加其他 Agent
            <ChevronRight />
          </summary>
          <InstallHelp missing={missing} />
        </details>
      )}
    </>
  );
  const checkAgain = (
    <button
      className={available.length ? 'checkAgain' : 'primary wide'}
      disabled={connecting}
      onClick={() =>
        run(async () => {
          await refresh(true);
          report(new Map());
        })
      }
    >
      <RotateCw />
      重新检查
    </button>
  );
  function picker(
    target: string,
    additional: string[],
    change: (target: string, additional: string[]) => void,
  ) {
    const available = [...direct, ...writableSources.filter((t) => t.direct !== 'main')];
    const suggested = modal === 'web' ? webSelection(locals) : [];
    const other = available.filter((t) => identity(t) !== target && !additional.includes(identity(t)));
    const describe = (t?: Thread) => t
      ? [names[lookup(t).backend], t.project?.name, t.direct === 'main' ? t.openClawName : recipientHint(t),
        t.direct === 'main' ? '主对话' : t.title].filter(Boolean).join(' · ')
      : '对话不可用';
    const options = (items: Thread[]) =>
      items.map((t) => (
        <option value={identity(t)} key={identity(t)}>
          {describe(t)}
        </option>
      ));
    return (
      <>
        {suggested.length > 1 && <button className="secondary" onClick={() => change(suggested[0], suggested.slice(1))}>
          选取 {suggested.length} 个 Agent 的主对话或最近对话（各一条）
        </button>}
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
                <span className="fill">
                  {describe(available.find(t => identity(t) === k))}
                </span>
                移除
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
  const shareable = writableSources.find((t) => identity(t) === destination);
  const validSelection = shareable && more.every((k) => writableSources.some((t) => identity(t) === k));
  const warning = error && (
    <div ref={errorNotice} className="notice" role="alert">
      {error}
    </div>
  );
  const nav = (
    <>
      <Brand />
      <button className={!project && !showRuns && !main ? 'selected' : ''} onClick={() => viewRuns(false)}>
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
            aria-pressed={!project && !showRuns && main === t}
            onClick={() => openChat(t)}
          >
            <img alt="" src={'/' + lookup(t).backend + '.png'} />
            <span>{t.title}</span>
          </button>
        ))}
        {!!projects.size && <small>项目</small>}
        {[...projects]
          .sort(([, x], [, y]) => x.name.localeCompare(y.name, 'zh-CN') || (x.ordinal ?? 0) - (y.ordinal ?? 0))
          .map(([id, item]) => (
            <button
              key={id}
              aria-pressed={project === id}
              onClick={() => filterProject(project === id ? '' : id)}
            >
              {project === id ? <FolderCheck /> : <Folder />}
              <ProjectCaption item={item} />
            </button>
          ))}
      </div>
      {runCount > 0 && (
        <button
          className={'runs' + (showRuns ? ' selected' : '')}
          aria-pressed={showRuns}
          onClick={() => viewRuns(!showRuns)}
        >
          <HistoryIcon />
          OpenClaw 运行记录
        </button>
      )}
    </>
  );
  if (needsSetup && modal !== 'computers')
    return (
      <main className="setup">
        <WelcomePanel title={available.length ? '连接你的 Agent' : '还没找到 Agent'} extra={<TryDemo />}>
          <p>
            {available.length
              ? '先在本机聊天，再到「设备与连接」授权手机或网页。'
              : '选一个查看安装方法，设置好后点「重新检查」。'}
          </p>
          {devices}
          {warning}
          <div className="setupLinks">
            <button onClick={() => panel('computers')} disabled={connecting}>
              <Monitor />
              连接另一台电脑
            </button>
            {checkAgain}
          </div>
        </WelcomePanel>
      </main>
    );
  const InboxTitle = local ? 'h1' : 'h2';
  return (
    <main
      className={
        'shell ' +
        (local ? (folded ? 'folded ' : '') : sessions.length > 1 ? 'guest multi ' : 'guest ') +
        (narrow ? 'showChat' : '')
      }
    >
      {local && <nav aria-label="项目与设备">{nav}</nav>}
      {(local || sessions.length > 1) && (
        <section className="roster" aria-label="对话列表">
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
                title={'切换侧栏  ' + commandKey + ' B'}
                onClick={() => fold(!folded)}
              >
                <PanelLeft />
              </button>
            )}
            <InboxTitle className="fill inboxTitle">
              {showRuns ? '运行记录' : (agentFilter || project) ? (
                <>
                  {agentFilter && <AgentChip {...agentScope} compact={!!project} />}
                  {project && (
                    <button
                      className="scopeReset"
                      onClick={(e) => {
                        filterProject('');
                        if (!e.detail) searchRef.current?.focus({ preventScroll: true });
                      }}
                      aria-label={'清除项目筛选 · ' + (selectedProject?.label || '项目已不可用')}
                      title={'清除项目筛选 · ' + (selectedProject?.label || '项目已不可用')}
                    >
                      <ChatTitle title={selectedProject?.name || '项目已不可用'} ordinal={selectedProject?.ordinal} />
                      <X />
                    </button>
                  )}
                </>
              ) : (local && folded ? <Brand /> : '对话')}
            </InboxTitle>
            {showRuns && (
              <button
                className="subtle"
                onClick={() => viewRuns(false)}
                aria-label="查看全部对话"
              >
                全部对话
              </button>
            )}
            {canCompose && (
              <button
                aria-label="新对话"
                className="composeButton"
                title={local ? '新对话  ' + commandKey + ' N' : '新对话'}
                onClick={() => panel('create')}
              >
                <SquarePen />
              </button>
            )}
          </header>
          {!showRuns && (
            <AgentFilters
              {...agentScope}
              unread={(t) => !offline && !hidden(t) && visible(t) && unread(t)}
            />
          )}
          <div className="search">
            <Search />
            <input
              ref={searchRef}
              type="search"
              placeholder={searchLabel}
              aria-label={searchLabel}
              maxLength={256}
              aria-keyshortcuts={local || data.computer ? 'Meta+K Control+K' : undefined}
              value={search}
              onChange={(e) => searchList(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const rows = roster.current?.querySelectorAll<HTMLButtonElement>('.entry');
                  if (rows?.length) rows[e.key === 'ArrowDown' ? 0 : rows.length - 1].focus();
                } else if (e.key === 'Enter' && search.trim() && result[0]) {
                  e.preventDefault();
                  e.currentTarget.blur();
                  go(result[0]);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  if (search) clearSearch();
                  else {
                    quickFilter('');
                    e.currentTarget.blur();
                  }
                }
              }}
            />
            {search ? (
              <button aria-label="清除搜索" title="清除搜索" onClick={clearSearch}><X /></button>
            ) : local && <kbd aria-hidden="true">{commandKey} K</kbd>}
            <button
              className={
                'listFilter' +
                (agentFilter ||
                options.showSource ||
                options.order !== 'standard' ||
                options.hideRuns !== defaults.hideRuns
                  ? ' changed'
                  : '')
              }
              onClick={filterPanel}
              aria-haspopup="dialog"
              title="排序和筛选"
              aria-label="排序和筛选"
            >
              <ListFilter />
            </button>
            {!local && refreshButton}
          </div>
          <div className="filters" role="group" aria-label="对话状态">
            {filters.map((name, i) => {
              const count = matches.filter(predicates[i]).length;
              return (
                <button
                  key={name}
                  aria-pressed={i === filter}
                  aria-label={i > 0 && count ? name + '，' + count + ' 条' : undefined}
                  onClick={() => {
                    filterBy(i);
                    roster.current?.scrollTo({ top: 0 });
                  }}
                >
                  {name}
                  {i > 0 && !!count && <b aria-hidden="true">{count > 99 ? '99+' : count}</b>}
                </button>
              );
            })}
          </div>
          <ButlerLine
            transient={!!liveScope}
            state={cat}
            outside={outside}
            open={
              needsStatusPicker(cat) ? () => panel(statusPanel) : lead ? () => go(lead, !!cat.waiting) : undefined
            }
          />
          {!!pending.length && (
            <button className="banner" onClick={() => panel('access')}>
              <Globe />
              浏览器正在申请访问
              <ChevronRight />
            </button>
          )}
          <div
            ref={roster}
            className="list"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !(e.target instanceof HTMLButtonElement)) return;
              if (!e.target.matches('.entry')) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next =
                  e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling;
                if (next instanceof HTMLButtonElement) next.focus();
                else if (e.key === 'ArrowUp') searchRef.current?.focus();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                searchRef.current?.focus();
              }
            }}
          >
            {result.map((t) => {
              const mark = identity(t);
              const agent = lookup(t);
              const item = projectFor(t);
              const source = item?.label || projectBasename(t.project?.name);
              return (
                <InboxEntry
                  key={mark}
                  thread={t}
                  running={running(t)}
                  agent={agent}
                  current={t === thread}
                  preview={previewFor(t)}
                  contact={contacts.get(t.id)!}
                  recipient={labels.get(t)}
                  query={query}
                  status={statuses.get(mark)}
                  write={local || data.write}
                  pinned={pinned(t)}
                  unread={unread(t)}
                  sourceHit={sourceHit(t, query)}
                  source={[
                    recipientHint(t, query),
                    options.showSource &&
                      [source, agent.machine && item ? '' : agent.machine || hostName].filter(Boolean).join(' · ')
                  ].filter(Boolean).join(' · ')}
                  open={() => go(t)}
                />
              );
            })}
            {firstStep && (sessions.length ? firstStep : (
              <div className="firstInbox">
                <p>新对话会显示在这里</p>
                {firstStep}
              </div>
            ))}
            {!firstStep && !result.length && (
              <Empty title={emptyTitle}>
                {filter && scoped && matches.some(visible) ? (
                  <button onClick={() => filterBy(0)}>查看全部匹配对话</button>
                ) : widerMatch ? (
                  <button
                    onClick={(e) => {
                      viewRuns(false);
                      if (!e.detail) searchRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    {local || data.computer ? '在全部对话中搜索' : '在可见对话中搜索'}
                  </button>
                ) : query ? (
                  <button onClick={clearSearch}>清除关键词</button>
                ) : !showRuns &&
                options.hideRuns &&
                runCount > 0 &&
                !search &&
                !project &&
                !filter &&
                rostered.some((a) => a.backend === 'codex' && matchesAgent(a, agentFilter)) ? (
                  <button onClick={() => viewRuns(true)}>查看已隐藏的运行记录（{runCount}）</button>
                ) : agentFilter ? (
                  <button onClick={() => quickFilter('')}>清除 Agent 筛选</button>
                ) : filter === 2 && !scoped ? (
                  <p>新消息会出现在这里。</p>
                ) : (
                  <button onClick={() => viewRuns(false)}>查看全部</button>
                )}
              </Empty>
            )}
          </div>
          {local && !offline && !!steps.length && !search && !agentFilter && !filter && (
            <ContinueSetup
              steps={steps}
              busy={connecting}
              choose={activate}
              review={reviewSetup}
              dismiss={() => {
                rememberSteps([]);
                devicesButton.current?.focus();
              }}
            />
          )}
          {local && (
            <footer className="connections">
              <button ref={devicesButton} className="machine" onClick={() => panel('devices')}>
                <Monitor />
                {desktopPairingLabels.devices}
                <i className={offline || !locals.length ? 'off' : ''} />
              </button>
              {refreshButton}
              <button
                className="libraryButton"
                aria-label="最近交付物"
                title="最近交付物"
                onClick={() => panel('library')}
              >
                <FolderOpen />
              </button>
              <button aria-label="设备与权限" title="设备与权限" onClick={() => panel('access')}>
                <SlidersHorizontal />
              </button>
            </footer>
          )}
        </section>
      )}
      {!local && (
        <header className="browser">
          {menu ? (
            menu(data)
          ) : (
            <h1>
              <Brand />
            </h1>
          )}
          <small role="status">
            {chatAccess && <span className="chatAccess" title="本次授权允许发送">{chatAccess}</span>}
            <span>{data.write ? '允许发送' : '只读'}</span>
            {' · '}{data.computer ? '全部本地 Agent' : '临时访问'}
          </small>
          <EndAccess
            risks={() => [drafts.current.exitRisk()]}
            leave={() => {
              void api('exit').catch(() => {});
              link.leave();
            }}
          />
        </header>
      )}
      {thread && current ? (
        <Conversation
          api={api}
          key={identity(thread)}
          closeRecord={closeRecord}
          reportRun={reportRun}
          newChat={!local && canCompose && sessions.length === 1 ? () => panel('create') : undefined}
          focusRequest={
            composer?.key === identity(thread) && composer.request === navigation.current
              ? composer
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
          contact={contacts.get(current.id)}
          ordinal={labels.get(thread)?.ordinal}
          projectOrdinal={projectFor(thread)?.ordinal}
          offline={offline || !current.connected}
          tick={tick}
          refresh={() => refresh(true)}
          back={() => {
            revealRow.current = selected;
            open(false);
          }}
          drafts={drafts.current}
          scrolls={scrolls.current}
          reveal={reveal === identity(thread)}
          revealed={() => revealFiles('')}
          fileSource={fileSource(thread, current, labels.get(thread))}
          indexFiles={(names) => {
            const key = fileScope(thread, current);
            if (names.length) library.current.set(key, names);
            else library.current.delete(key);
          }}
          previewReply={(text) => {
            const k = identity(thread);
            if (
              previews.current.get(k)?.text !== text.slice(0, 130) ||
              previews.current.get(k)?.time !== thread.updated ||
              previews.current.get(k)?.epoch !== current.epoch
            ) {
              previews.current.set(k, { text: text.slice(0, 130), time: thread.updated, epoch: current.epoch });
              redraw((n) => n + 1);
            }
          }}
          read={() => {
            const k = identity(thread);
            if (local && !current.machine && lastRead.current !== JSON.stringify([k, thread.updated])) {
              const mark = JSON.stringify([k, thread.updated]);
              lastRead.current = mark;
              void api('read', {
                id: thread.id,
                key: thread.key,
                epoch: current.epoch,
                updated: thread.updated,
              }).catch(() => {
                if (lastRead.current === mark) lastRead.current = '';
              });
            }
            if (seen.current.get(k) !== thread.updated) {
              seen.current.set(k, thread.updated);
              redraw((n) => n + 1);
            }
          }}
          forward={(item) => {
            panel('forward');
            transfer({ ...item, ...reviewedSource(thread, listed, lookup) });
          }}
        />
      ) : (
        <section className="conversation">
          {!sessions.length && firstStep ? firstStep : (
            <Empty title={local || data.computer ? (sessions.length ? '选择一条对话' : '还没有对话') : '这条对话暂时不可用'}>
              {canCompose && (
                <button className="primary" onClick={() => panel('create')}>
                  <Plus />
                  开始新对话
                </button>
              )}
              {refreshButton}
            </Empty>
          )}
        </section>
      )}
      {!modal && warning}

      {modal && !expiredList && (
        <Popup
          close={close}
          stable={
            (modal === 'issues' && statusRows.length > 5) ||
            modal === 'nav' ||
            modal === 'devices' ||
            modal === 'invite' ||
            modal === 'web' ||
            modal === 'forward' ||
            (modal === 'create' && (creationTargets > 4 || choices.some((a) => a.projects.length > 6))) ||
            longList
          }
          title={
            {
              others: (main?.title || '') + ' · 其他会话',
              library: '最近交付物',
              devices: desktopPairingLabels.devices,
              create: chosen?.projects.length ? contacts.get(chosen.id)!.label + ' · 选择项目' : '新对话',
              invite: desktopPairingLabels.phone,
              access: '设备与权限',
              web: '在网页上打开',
              forward: '选择目标对话',
              attention: '等你处理的对话',
              issues: '查看对话状态',
              filters: '排序和筛选',
              nav: '菜单',
              computers: '其他电脑',
            }[modal]
          }
        >
          <fieldset disabled={working}>
            {(modal === 'attention' || modal === 'issues') && (
              <div className="waitingList">
                {modal === 'issues' && !!cat.elsewhere && <p>待办只能在原电脑上处理。</p>}
                {statusRows.map(({ thread: t, label }) => {
                  const agent = lookup(t);
                  const contact = contacts.get(t.id)!;
                  const ordinal = labels.get(t)?.ordinal;
                  const title = listTitle(t, agent);
                  const source = title === contact.label ? undefined : contact.label;
                  const folder = projectFor(t);
                  const deviceNamed = agent.machine && [contact.short, contact.host].includes(agent.machine);
                  const project = folder && deviceNamed
                    ? numberedLabel(projectBasename(t.project?.name) || '项目', folder.ordinal)
                    : folder?.label ?? projectBasename(t.project?.name);
                  return (
                    <button className="choice" key={identity(t)} onClick={() => go(t, modal === 'attention')}>
                      <Avatar agent={agent} />
                      <span className="fill">
                        <ChatTitle title={title} ordinal={ordinal} context={source} />
                        <small>
                          <span>{label}</span>
                          {source && <span>{source}</span>}
                          {project && project !== contact.short && <span>{project}</span>}
                        </small>
                      </span>
                      <ChevronRight />
                    </button>
                  );
                })}
              </div>
            )}
            {modal === 'filters' && (
              <form
                className="inboxOptions"
                onSubmit={(e) => {
                  e.preventDefault();
                  applyFilters();
                }}
              >
                <label>
                  排序
                  <select
                    value={editing.order}
                    onChange={(e) =>
                      editOptions({ ...editing, order: e.target.value as InboxPreferences['order'] })
                    }
                  >
                    {Object.entries(orders).map(([id, text]) => (
                      <option key={id} value={id}>
                        {text}
                      </option>
                    ))}
                  </select>
                </label>
                {!showRuns && (
                  <>
                    <label>
                      Agent
                      <select
                        value={editing.agentFilter}
                        onChange={(e) => editOptions({ ...editing, agentFilter: e.target.value })}
                      >
                        <option value="">全部 Agent</option>
                        {agentChoices(rostered, editing.agentFilter, hostName).map(({ value, label }) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      隐藏 OpenClaw 生成的 Codex 对话
                      <input
                        type="checkbox"
                        role="switch"
                        checked={editing.hideRuns}
                        onChange={(e) => editOptions({ ...editing, hideRuns: e.target.checked })}
                      />
                    </label>
                    {runCount > 0 && (
                      <button type="button" className="link" onClick={() => viewRuns(true)}>
                        查看 OpenClaw 运行记录（{runCount}）<ChevronRight />
                      </button>
                    )}
                  </>
                )}
                <label>
                  显示项目和设备来源
                  <input
                    type="checkbox"
                    role="switch"
                    checked={!!editing.showSource}
                    onChange={(e) => editOptions({ ...editing, showSource: e.target.checked })}
                  />
                </label>
                <div className="actions">
                  <button
                    type="button"
                    onClick={() =>
                      editOptions({
                        ...defaults,
                        hideRuns: showRuns ? options.hideRuns : defaults.hideRuns,
                        agentFilter: '',
                      })
                    }
                  >
                    恢复默认
                  </button>
                  <button type="submit" className="primary">
                    应用
                  </button>
                </div>
              </form>
            )}
            {modal === 'library' && (
              <>
                <p>{fileRows.length ? '选择一条对话查看附件。' : '本次打开过的对话中还没有附件。'}</p>
                {fileRows.map(({ t, agent, previews }) => (
                  <button
                    className="choice fileOrigin"
                    key={identity(t)}
                    onClick={() => {
                      go(t);
                      revealFiles(identity(t));
                    }}
                  >
                    <Avatar agent={agent} />
                    <span className="fill">
                      {listTitle(t, agent)}
                      <small className="fileSource">{fileSource(t, agent, labels.get(t))}</small>
                      {previews.map((line) => (
                        <small key={line} title={line}>{line}</small>
                      ))}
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
                        <p>
                          邀请 90 秒内有效，只能用一次。请私下交给你信任的电脑，任何拿到邀请的人都可能接入。
                        </p>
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
                          <input
                            type="checkbox"
                            checked={allowWrite}
                            onChange={(e) => permit(e.target.checked)}
                          />
                          允许发送指令
                        </label>
                        <p>共享包括历史和工具结果，审批保留在本机。可在「设备与权限」随时撤销。</p>
                        <button
                          className="secondary"
                          disabled={!destination}
                          onClick={() =>
                            run(async () => {
                              const t = writableSources.find((t) => identity(t) === destination);
                              if (!t) return warn('对话暂时不可用，请重新选择。');
                              issued(
                                await api<{ invitation: string; expires: number; id: string }>('offer', {
                                  ip,
                                  scope: destination,
                                  epoch: lookup(t).epoch,
                                  connections: approvalVersion.current,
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
              <div className="connectionScroll">
                <div className="deviceLinks">
                  {!!locals.length && (
                    <button onClick={() => panel('invite')}>
                      <QrCode />
                      {desktopPairingLabels.phone}
                    </button>
                  )}
                  <button onClick={() => panel('web')}>
                    <Globe />
                    在网页上打开
                  </button>
                  <button onClick={() => panel('computers')}>
                    <Monitor />
                    其他电脑
                  </button>
                </div>
                <p className="deviceLabel">这台电脑</p>
                {devices}
                {checkAgain}
              </div>
            )}
            {modal === 'web' && local && (
              <WebPanel
                phones={data.webPhones ?? []}
                localUrl={data.url}
                run={run}
                refresh={refresh}
                manage={() => panel('access')}
                scope={
                  validSelection && shareable
                    ? {
                        id: shareable.id,
                        key: shareable.key,
                        scope: destination,
                        connections: approvalVersion.current,
                        epoch: lookup(shareable).epoch,
                        additional: more,
                      }
                    : undefined
                }
                selection={picker(destination, more, (target, other) => {
                  sendTo(target);
                  extras(other);
                })}
              />
            )}
            {modal === 'access' && (
              <>
                <button className="choice" onClick={() => panel('devices')}>
                  <Monitor />
                  <span className="fill">
                    {machine}
                    <small className="manageLocal">管理本机连接 · 已连接 {locals.length} 个</small>
                  </span>
                  <ChevronRight />
                </button>
                <button className="secondary" onClick={() => panel('web')}>
                  <Globe />
                  在网页上打开
                </button>
                {data.webPhones?.map((phone) => (
                  <LinkedPhone
                    key={phone.id}
                    phone={phone}
                    now={now}
                    remove={() =>
                      void run(async () => {
                        await api('forgetPhone', { phone: phone.id });
                        await refresh();
                      })
                    }
                  />
                ))}
                {data.trusted?.map(device => <div className="grant" key={device.id}>
                  <strong>{device.kind === 'phone' ? '手机' : '浏览器'} {device.code}</strong>
                  <p>{device.kind === 'phone' ? '同步新增 Agent。移除后，已领取的连接仍需单独撤销。' : '所有本地 Agent · ' + (device.write ? '允许发送' : '只读')}</p>
                  <button onClick={() => run(async () => { await api('untrust', { device: device.id }); await refresh(); })}>移除授权</button>
                </div>)}
                {!grants.length && <p>当前没有浏览器访问这台电脑。</p>}
                {grants.map((g) => {
                  const {
                    target,
                    write,
                    additional = [],
                  } = approvals[g.id] || { target: destination, write: false };
                  return (
                    <div className="grant" key={g.id}>
                      {g.computer || g.thread ? (
                        <>
                          <strong>
                            {g.computer ? '这台电脑的所有本地 Agent' : sessions.find((t) => identity(t) === g.thread)?.title || '对话不可用'}
                            {!!g.additional?.length && ' 等 ' + (g.additional.length + 1) + ' 条对话'}
                          </strong>
                          <p>
                            {g.peer ? '电脑' : '浏览器'} {g.webCode ?? g.code} ·{' '}
                            {g.write ? '允许发送' : '只读'} · 剩余{' '}
                            {Math.max(0, Math.ceil((g.expires - now) / 60000))} 分钟
                          </p>
                        </>
                      ) : (
                        <>
                          <p>请核对浏览器上显示的数字。请勿确认陌生请求。</p>
                          <ComparisonDigits layout="code" code={g.code} />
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
                          {g.computer || g.thread ? '撤销访问' : '拒绝'}
                        </button>
                        {!g.computer && !g.thread && (
                          <button
                            disabled={!target || g.expires <= now}
                            className="primary"
                            onClick={() =>
                              run(async () => {
                                const t = writableSources.find((t) => identity(t) === target);
                                if (!t) return warn('对话暂时不可用，请重新选择。');
                                await api('grant', {
                                  grant: g.id,
                                  scope: target,
                                  epoch: lookup(t).epoch,
                                  connections: approvalVersion.current,
                                  id: t.id,
                                  key: t.key,
                                  write,
                                  additional,
                                });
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
                {local && (
                  <NotifySwitch
                    enabled={data.notify !== false}
                    change={(enabled) =>
                      run(async () => {
                        await api('notify', { enabled });
                        await refresh();
                      })
                    }
                  />
                )}
              </>
            )}
            {modal === 'invite' && local && (
              <PhonePanel
                status={data.pairing}
                offline={offline}
                agents={locals}
                connections={approvalVersion.current}
                run={run}
                devices={() => panel('devices')}
                close={close}
              />
            )}
            {modal === 'others' && current && main && (
              <>
                {current.create && (
                  <button className="secondary" onClick={() => create(undefined, current)}>
                    <Plus />
                    另开会话
                  </button>
                )}
                {!!otherChoices.length && (
                  <label className="search otherSearch">
                    <Search />
                    <input
                      type="search"
                      placeholder="搜索其他会话"
                      aria-label="搜索其他会话"
                      value={otherQuery}
                      onChange={(e) => searchOthers(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          e.key === 'Enter' &&
                          !e.nativeEvent.isComposing &&
                          e.keyCode !== 229 &&
                          otherQuery.trim() &&
                          others[0]
                        ) {
                          e.preventDefault();
                          openChat(others[0]);
                        }
                      }}
                    />
                  </label>
                )}
                <div className="otherResults" style={{ minHeight: reservedHeight }}>
                  {!others.length && <p>{otherTerm ? '没有找到匹配的会话' : '还没有其他会话'}</p>}
                  {others.map((t) => {
                    const { drafts: [submitted], message } = previewFor(t);
                    const preview = submitted ? submitted.label + ' · ' + draftSnippet(submitted.text, otherTerm) : message;
                    const line = [recipientHint(t, otherTerm), preview].filter(Boolean).join(' · ');
                    return (
                      <button className="choice otherSession" key={identity(t)} onClick={() => openChat(t)}>
                        <span className="fill">
                          <ChatTitle title={t.title} ordinal={labels.get(t)?.ordinal} match={otherTerm} />
                          {line && <small><Highlight match={otherTerm}>{line}</Highlight></small>}
                        </span>
                        {t.mode === 'watch' && <LockKeyhole aria-label="只读" />}
                        {!!t.updated && <time>{clock(t.updated)}</time>}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            {modal === 'create' && choosingProject && (
              <ChooseProject
                key={chosen.id}
                agent={chosen}
                pending={creationFor(chosen)}
                items={projectItems(visibleProjects, lookup, labels, chosen)}
                filter={project}
                current={thread?.id === chosen.id ? thread.project?.id : undefined}
                local={local}
                back={creationTargets > 1 ? () => {
                  warn('');
                  select('');
                } : undefined}
                create={create}
              />
            )}
            {modal === 'create' && !choosingProject && (
              <>
                {direct.map((t) => (
                  <div className="directChoice" key={identity(t)}>
                    <button className="choice" onClick={() => openChat(t)}>
                      <Avatar agent={lookup(t)} />
                      <span className="fill">
                        {t.title}
                        <small>{t.openClawName && t.title !== names.openclaw && 'OpenClaw · '}继续主对话</small>
                      </span>
                    </button>
                    {lookup(t).create && (
                      <button
                        className="link"
                        aria-label={t.title + ' 另开会话'}
                        aria-busy={!!creationFor(lookup(t)) || undefined}
                        onClick={() => create(undefined, lookup(t))}
                      >
                        {creationFor(lookup(t)) ? '创建中…' : '另开会话'}
                      </button>
                    )}
                  </div>
                ))}
                {availableGateways.map((a) => {
                  const check = needsGatewaySetup(a);
                  return (
                    <button className="choice" key={a.id} onClick={() => check ? reviewSetup(a) : activate(a)}>
                      <Avatar agent={a} />
                      <span className="fill">{names[a.backend]}</span>
                      <span className="link">{check ? '检查网关' : '连接并聊天'}</span>
                    </button>
                  );
                })}
                {choices.map((a) => (
                  <button
                    className="choice"
                    key={a.id}
                    disabled={offline}
                    aria-busy={!!creationFor(a) || undefined}
                    onClick={() => startChat(a)}
                  >
                    <span aria-hidden="true"><Avatar agent={a} /></span>
                    <span className="fill">
                      <bdi>{contacts.get(a.id)!.label}</bdi>
                      <small>{a.projects.length ? '选择项目' : '开始新对话'}</small>
                    </span>
                    {creationFor(a) ? creatingIcon : a.projects.length ? <ChevronRight /> : <Plus />}
                  </button>
                ))}
              </>
            )}
            {modal === 'create' && local && (!choosingProject || creationTargets === 1) && (
              <button className={choosingProject ? 'link connectAnother' : 'secondary'} onClick={() => panel('devices')}>
                <Plus />
                连接其他 Agent
              </button>
            )}
            {modal === 'forward' && handoff && (
              local && !offline && thread && identity(thread) === handoff.source && current?.connected &&
              (current.epoch ?? 0) === handoff.epoch ? (
                <ForwardDraft
                  item={handoff}
                  sessions={[
                    ...labelRows.filter((t) => direct.includes(t)),
                    ...labelRows.filter((t) => !direct.includes(t)),
                  ]}
                  lookup={lookup}
                  agents={rostered}
                  hostName={hostName}
                  drafts={drafts.current}
                  open={go}
                  warn={warn}
                />
              ) : <p role="status">来源对话已断开或更换，请重新选择消息。</p>
            )}
          </fieldset>
          {modal === 'create' && (
            <span
              role="status"
              className={creating?.noticeHeight ? 'notice creatingAgain' : 'creationStatus'}
              style={{ minHeight: creating?.noticeHeight }}
            >
              {creating && '正在创建对话…'}
            </span>
          )}
          {working && !creating && !queue.length && <p className="note">正在处理…</p>}
          {warning}
        </Popup>
      )}
    </main>
  );
}
