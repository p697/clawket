import type { Agent, Thread } from './model';

const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
export const shortTime = (d: Date) => (Number.isFinite(d.getTime()) ? time.format(d) : '');
export const shortDay = (d: Date, today: Date) =>
  Number.isFinite(d.getTime()) ? (d.getFullYear() === today.getFullYear() ? day : date).format(d) : '';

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
export type InboxPreferences = { order: keyof typeof orders; hideRuns: boolean };
export function preferences(value: unknown): InboxPreferences | undefined {
  if (!value || typeof value !== 'object') return;
  const { order, hideRuns } = value as InboxPreferences;
  if (typeof order === 'string' && Object.hasOwn(orders, order) && typeof hideRuns === 'boolean')
    return { order, hideRuns };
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
  return text
    .replace(/^[#>]+\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
