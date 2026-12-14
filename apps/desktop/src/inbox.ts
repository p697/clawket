import { withoutAppDirectives } from './directives';
import { names, type Agent, type Thread } from './model';

const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
export const shortTime = (d: Date) => (Number.isFinite(d.getTime()) ? time.format(d) : '');
export const shortDay = (d: Date, today: Date) =>
  Number.isFinite(d.getTime()) ? (d.getFullYear() === today.getFullYear() ? day : date).format(d) : '';

export function clock(ts: number) {
  if (!ts) return '';
  const d = new Date(ts);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? shortTime(d) : shortDay(d, today);
}

// A product in the menu can include several devices. Each face represents
// one connection, including two computers running the same product.
export function faceKey(a: Agent) {
  return '@' + a.id;
}

export function faceLabel(a: Agent, siblings: Agent[], hostName: string) {
  const name = names[a.backend];
  if (siblings.filter((item) => item.backend === a.backend).length === 1) return name;
  const device = a.machine || hostName;
  return [name, device].filter(Boolean).join(' · ');
}

export function matchesAgent(a: Agent, value: string) {
  return !value || value === a.backend || value === faceKey(a);
}

// A single connection gets a single label. Preserve the scope of an existing
// avatar filter even if another device disappears while the menu is open.
export function agentChoices(agents: Agent[], selected: string, host: string) {
  const choices: { value: string; label: string }[] = [];
  for (const [backend, name] of Object.entries(names)) {
    const peers = agents.filter((a) => a.backend === backend);
    if (!peers.length && selected !== backend) continue;
    if (peers.length < 2) {
      const exact = peers[0] && faceKey(peers[0]);
      choices.push({ value: selected === exact ? exact : backend, label: name });
      continue;
    }
    choices.push({ value: backend, label: '全部 ' + name });
    for (const peer of peers) {
      choices.push({ value: faceKey(peer), label: faceLabel(peer, peers, host) });
    }
  }
  if (selected && !choices.some((item) => item.value === selected))
    choices.push({ value: selected, label: '已断开的 Agent' });
  return choices;
}

export const needing = (t: Thread) => t.attention === 'input' || t.attention === 'approval';
export function canRespond(t: Thread, agent: Agent, local: boolean) {
  return local && !agent.machine && agent.connected && needing(t);
}

export const orders = {
  standard: '默认排序',
  recent: '最近更新',
  oldest: '最早更新',
  unread: '未读优先',
};
export type InboxPreferences = { order: keyof typeof orders; hideRuns: boolean; showSource?: boolean };
export function preferences(value: unknown): InboxPreferences | undefined {
  if (!value || typeof value !== 'object') return;
  const { order, hideRuns, showSource } = value as InboxPreferences;
  if (showSource !== undefined && typeof showSource !== 'boolean') return;
  if (typeof order === 'string' && Object.hasOwn(orders, order) && typeof hideRuns === 'boolean')
    return { order, hideRuns, ...(showSource === true && { showSource }) };
}

// Codex can make these records writable or queueable after OpenClaw releases them.
export const isMirror = (t: Thread, a: Agent) =>
  a.backend === 'codex' && /^\[?\s*openclaw\s+conversation\b/i.test(t.title.trimStart());
export const listTitle = (t: Thread, a: Agent) => (isMirror(t, a) ? 'OpenClaw 运行记录' : t.title);
export function listOrder(
  pinned: (t: Thread) => boolean,
  local: boolean,
  order: InboxPreferences['order'] = 'standard',
  unread: (t: Thread) => boolean = () => false,
) {
  const group = (t: Thread) => (pinned(t) ? 0 : order === 'standard' && local && t.direct === 'main' ? 1 : 2);
  return (a: Thread, b: Thread) =>
    group(a) - group(b) ||
    (group(a) === 1
      ? Number(b.id === 'openclaw') - Number(a.id === 'openclaw') || a.title.localeCompare(b.title)
      : (order === 'unread' ? Number(unread(b)) - Number(unread(a)) : 0) ||
        (order === 'oldest' ? a.updated - b.updated : b.updated - a.updated));
}
export function previewText(text: string) {
  return withoutAppDirectives(text)
    .replace(/^[#>]+\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
