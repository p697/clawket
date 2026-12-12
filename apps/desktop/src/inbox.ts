import type { Agent, Thread } from './model';

const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
export const shortTime = (d: Date) => (Number.isFinite(d.getTime()) ? time.format(d) : '');
export const shortDay = (d: Date, today: Date) =>
  Number.isFinite(d.getTime()) ? (d.getFullYear() === today.getFullYear() ? day : date).format(d) : '';

// OpenClaw can drive Codex internally. Keep the original read-only records
// reachable in search and by project without filling the inbox with mirrors.
export const isMirror = (t: Thread, a: Agent) =>
  a.backend === 'codex' && t.mode === 'watch' && /^\[OpenClaw conversation info\b/i.test(t.title);
export const listTitle = (t: Thread, a: Agent) => (isMirror(t, a) ? 'OpenClaw 运行记录' : t.title);
export function listOrder(pinned: (t: Thread) => boolean, local: boolean) {
  const group = (t: Thread) => (pinned(t) ? 0 : local && t.direct === 'main' ? 1 : 2);
  return (a: Thread, b: Thread) =>
    group(a) - group(b) ||
    (group(a) === 1
      ? Number(b.id === 'openclaw') - Number(a.id === 'openclaw') || a.title.localeCompare(b.title)
      : b.updated - a.updated);
}
export function previewText(text: string) {
  return text
    .replace(/^[#>]+\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
