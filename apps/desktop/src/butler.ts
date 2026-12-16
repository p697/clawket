import { inboxWorking, needsReview, requestKind, waitingLabels } from '../../mobile/src/chat/inbox-status';
import { canRespond, faceLabel, isMirror, listOrder, listTitle, remoteRequestText } from './inbox';
import { addressOf, identity, names, type Agent, type Thread } from './model';

// The Clawket cat as a butler: one summary of what every visible Agent is
// doing. Pure and derived only from the rows the caller may already see,
// so a guest's sentence never counts a conversation outside its grant.
export type Mood = 'needs_you' | 'trouble' | 'working' | 'quiet' | 'away';
export type Need = 'approval' | 'input' | 'trouble' | 'elsewhere';
export type ButlerRow = {
  /** `identity` of the conversation: what the window needs to open it. */
  scope: string;
  address: string;
  connection: string;
  remote: boolean;
  state: 'waiting' | 'elsewhere' | 'trouble' | 'working' | 'idle';
  need?: 'approval' | 'input';
  title: string;
  agent: string;
};
export type ButlerItem = { scope: string; id: string; key: string; need: Need; label: string };
export type Butler = {
  mood: Mood;
  sentence: string;
  /** Conversations this viewer can answer or approve here. */
  waiting: number;
  /** Conversations that wait for someone at their own computer. */
  elsewhere: number;
  trouble: number;
  working: number;
  /** Most urgent first, at most five. */
  items: ButlerItem[];
  /** The conversation a click on the cat opens. */
  lead?: string;
  /** A catalog is still loading or reconnecting; counts may be short. */
  unsettled: boolean;
  rows: ButlerRow[];
  connections: string[];
  /** Changes only when something a person can see changes. */
  signature: string;
};
export type ButlerOptions = {
  /** The window has confirmed a live run in this exact conversation. */
  liveScope?: string;
  /** The owner's own desktop window or tray, not a temporary guest. */
  local?: boolean;
  /** Leave out hidden OpenClaw run records, as the inbox does. */
  hideRuns?: boolean;
  /** The viewer lost its own link, so every row is stale. */
  offline?: boolean;
};

type StatusLine = { mood: Mood; sentence: string; until?: number };

// Smooth a brief, completely missing catalog. Only a passive caption can
// survive it. Never hold a request, failure, menu item or click destination.
export function statusLine(state: Butler, previous: StatusLine | undefined, now: number): StatusLine {
  const { mood, sentence } = state;
  if (state.unsettled && mood === 'away' && (previous?.mood === 'working' || previous?.mood === 'quiet')) {
    const until = previous.until ?? now + 15_000;
    if (now < until) return { ...previous, until };
  }
  return { mood, sentence };
}

const limit = 5;
const desktopLabels: Record<string, string> = {
  'Waiting for your approval': '等你确认',
  'Waiting for your answer': '等你回答',
};
const needs: Record<Need, string> = {
  ...waitingLabels((key) => desktopLabels[key]),
  trouble: '出了问题',
  elsewhere: '回原电脑处理',
};
const rank: Need[] = ['approval', 'input', 'trouble', 'elsewhere'];

const categories = [
  ['waiting', ' 个在等你'],
  ['trouble', ' 个出了问题'],
  ['elsewhere', ' 个要回原电脑处理'],
  ['working', ' 个在干活'],
] as const;

function summaryCategories(count: Pick<Butler, (typeof categories)[number][0]>) {
  return categories.filter(([key]) => count[key]).slice(0, 2);
}

// Compare only the two counts the user can see. A filtered-out third
// category does not make the numbers in the sentence any less local.
export function summaryOutsideList(state: Butler, listed: readonly Thread[]) {
  const shown = summaryCategories(state);
  if (!shown.length) return false;
  const visible = new Set(listed.map(identity));
  return state.rows.some((row) => shown.some(([key]) => row.state === key) && !visible.has(row.scope));
}

export function needsStatusPicker({ waiting, trouble, elsewhere }: Butler) {
  return waiting > 0 ? waiting > 1 : trouble + elsewhere > 1;
}

// Only rows in the current grant have a label. Search the same text the
// inbox renders, never the private request or a disconnected snapshot.
export function statusLabels(state: Butler, onlyWaiting = false) {
  const labels = new Map<string, string>();
  for (const row of state.rows) {
    if (row.state === 'waiting' && row.need) {
      labels.set(row.scope, needs[row.need]);
    } else if (!onlyWaiting && row.state === 'elsewhere') {
      labels.set(row.scope, remoteRequestText(row.need).label);
    } else if (!onlyWaiting && row.state === 'trouble') {
      labels.set(row.scope, needs.trouble);
    }
  }
  return labels;
}

// The tray stops after five shortcuts. The window can show every current
// destination, in inbox order and with the inbox's original title numbers.
export function statusChoices(state: Butler, conversations: readonly Thread[]) {
  const labels = statusLabels(state, state.waiting > 0);
  return conversations.flatMap((thread) => {
    const label = labels.get(identity(thread));
    return label ? [{ thread, label }] : [];
  });
}

// Titles come from conversation records. Keep one short line.
function line(value: string) {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 40 ? text.slice(0, 39) + '…' : text;
}
function agentsOf(value: unknown): Agent[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (a): a is Agent =>
      !!a &&
      typeof a === 'object' &&
      typeof a.id === 'string' &&
      Object.hasOwn(names, a.backend) &&
      Array.isArray(a.sessions),
  );
}
function threadsOf(agent: Agent): Thread[] {
  const rows: Thread[] = [];
  for (const t of agent.sessions as unknown[]) {
    if (!t || typeof t !== 'object') continue;
    const thread = t as Thread;
    if (typeof thread.id !== 'string' || typeof thread.key !== 'string' || !thread.key) continue;
    rows.push({
      ...thread,
      title: typeof thread.title === 'string' ? thread.title : '',
      updated: Number.isFinite(thread.updated) ? thread.updated : 0,
    });
  }
  return rows;
}

export function butler(input: unknown, options: ButlerOptions = {}): Butler {
  const local = options.local === true;
  const agents = agentsOf(input);
  const online = options.offline ? [] : agents.filter((a) => a.connected === true);
  const rows: ButlerRow[] = [];
  const urgent: { thread: Thread; row: ButlerRow; need: Need }[] = [];
  let busiest: Thread | undefined;
  const count = { waiting: 0, elsewhere: 0, trouble: 0, working: 0, idle: 0 };
  for (const agent of online) {
    const name = faceLabel(agent, agents, '');
    for (const thread of threadsOf(agent)) {
      if (options.hideRuns && isMirror(thread, agent)) continue;
      const asked = requestKind(thread.attention);
      const scope = identity(thread);
      const state: ButlerRow['state'] = asked
        ? canRespond(thread, agent, local)
          ? 'waiting'
          : 'elsewhere'
        : needsReview(thread.attention)
          ? 'trouble'
          : inboxWorking(thread.attention, thread.active, options.liveScope === scope)
            ? 'working'
            : 'idle';
      count[state]++;
      const row: ButlerRow = {
        scope,
        address: addressOf(thread),
        connection: agent.id,
        remote: !!agent.machine,
        state,
        ...(asked && { need: asked }),
        title: line(listTitle(thread, agent)) || name,
        agent: name,
      };
      rows.push(row);
      if (state === 'working' && (!busiest || thread.updated > busiest.updated)) busiest = thread;
      if (state === 'waiting') urgent.push({ thread, row, need: row.need! });
      else if (state === 'trouble' || state === 'elsewhere') urgent.push({ thread, row, need: state });
    }
  }
  const order = listOrder((t) => t.pinned === true, local);
  urgent.sort((a, b) => rank.indexOf(a.need) - rank.indexOf(b.need) || order(a.thread, b.thread));
  const items = urgent.slice(0, limit).map(({ thread, row, need }) => ({
    scope: row.scope,
    id: thread.id,
    key: thread.key,
    need,
    label: [row.agent !== row.title && row.agent, row.title, needs[need]].filter(Boolean).join(' · '),
  }));
  const unsettled = !options.offline && agents.some((a) => a.reconnecting === true || a.issue === 'timeout');
  const { waiting, elsewhere, trouble, working } = count;
  const facts = summaryCategories(count).map(([key, label]) => count[key] + label);
  const mood: Mood = !online.length
    ? 'away'
    : waiting
      ? 'needs_you'
      : trouble
        ? 'trouble'
        : elsewhere
          ? 'needs_you'
          : working
            ? 'working'
            : 'quiet';
  const sentence = options.offline
    ? '暂时连不上'
    : !online.length
      ? unsettled
        ? 'Agent 暂时没回应'
        : local && !agents.some((a) => a.installed === true)
          ? '电脑上还没有 Agent'
          : 'Agent 都不在线'
      : facts.join(' · ') || '都歇着呢';
  const lead = items[0]?.scope ?? (busiest && identity(busiest));
  return {
    mood,
    sentence,
    waiting,
    elsewhere,
    trouble,
    working,
    items,
    lead,
    unsettled,
    rows,
    connections: online.map((a) => a.id),
    signature: JSON.stringify([mood, sentence, waiting, lead, items.map((item) => [item.scope, item.label])]),
  };
}
