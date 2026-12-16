import { formatPreviewLine } from '../../mobile/src/utils/message-display';
import { quotedMessage } from '../../mobile/src/chat/messageQuote';
import { numberedLabel, recipientLabels } from '../../mobile/src/chat/recipientLabels';
import { requestKind } from '../../mobile/src/chat/inbox-status';
import { identity, names, type Agent, type Thread } from './model';
import { draftLines, scopedDraft, type Draft } from './outbox';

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

export const projectBasename = (path?: string) =>
  path?.split(/[\\/]/).filter(Boolean).at(-1)?.trim().replace(/\s+/g, ' ');
const projectName = (a: Agent) => projectBasename(a.project);

export function faceName(a: Agent, siblings: Agent[], hostName: string): {
  label: string;
  short: string;
  ordinal?: number;
  host?: string;
} {
  const name = names[a.backend];
  const peers = siblings.filter((item) => item.backend === a.backend);
  // Small avatar captions use the brand. The tooltip, filter, search and
  // recipient text retain the full product name.
  if (peers.length === 1) return { label: name, short: name.split(' ')[0]! };
  const device = (item: Agent) => item.machine || hostName;
  const counts = new Map<string, number>();
  for (const item of peers) counts.set(device(item), (counts.get(device(item)) || 0) + 1);
  // Pi and project-scoped installations may share both name and computer.
  // A display ordinal disambiguates equal basenames without exposing a path or ID.
  const caption = (item: Agent) =>
    ((counts.get(device(item)) || 0) > 1 && projectName(item)) || device(item) || name;
  const short = caption(a);
  // A refresh may reorder agents. Keep equal captions distinct in the same
  // order and put the number outside the label's ellipsis on small screens.
  const same = peers.filter((item) => caption(item) === short).map((item) => item.id).sort();
  const ordinal = same.length > 1 ? same.indexOf(a.id) + 1 : undefined;
  const host = counts.size > 1 && short !== device(a) ? device(a) : '';
  const label = [name, short + (ordinal ? ' ' + ordinal : ''), host].filter(Boolean).join(' · ');
  return { label, short, ordinal, host: host || undefined };
}

export function faceLabel(a: Agent, siblings: Agent[], hostName: string) {
  return faceName(a, siblings, hostName).label;
}

// Use the full visible roster for numbering, even if only one peer can start
// a chat. Keep the bound folder visible on a single local installation too.
export function chatName(a: Agent, siblings: Agent[], hostName: string): ReturnType<typeof faceName> {
  const face = faceName(a, siblings, hostName);
  const project = projectName(a);
  return face.label === names[a.backend] && project
    ? { label: face.label + ' · ' + project, short: project }
    : face;
}

// Search only names this viewer was given. The compact "Pi #2" form used on
// the phone refers to the connection, never to a conversation's own number.
export function contactMatch(query: string, agent: Agent, face?: ReturnType<typeof chatName>) {
  if (!query || !face) return;
  if (face.label.toLowerCase().includes(query)) return query;
  if (!face.ordinal) return;
  const product = names[agent.backend];
  const caption = product + ' · ' + face.short;
  if ([product, caption].some((name) => numberedLabel(name, face.ordinal).toLowerCase().includes(query)))
    return caption + ' ' + face.ordinal;
}

// Keep the product menu order and the same ID order used for equal captions.
export function newChatChoices(agents: Agent[]) {
  const ready = agents.filter((a) =>
    a.connected && !a.reconnecting && !a.issue && !a.machine && !a.remoteGroup &&
    a.create && !a.sessions.some((t) => t.direct === 'main'),
  );
  return Object.keys(names).flatMap((backend) =>
    ready.filter((a) => a.backend === backend).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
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

export const needing = (t: Thread) => !!requestKind(t.attention);

// Only use the type already visible on this conversation, never request details.
export function remoteRequestText(type: Thread['attention'], machine?: string) {
  const device = machine && machine !== '原电脑' ? `「${machine}」` : '原电脑';
  if (type === 'input') return { label: '回原电脑回答', note: `请在${device}上回答问题。` };
  if (type === 'approval') return { label: '回原电脑确认', note: `请在${device}上确认是否允许。` };
  return { label: '回原电脑处理', note: `请在${device}上处理请求。` };
}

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

// A conversation title can describe a task. Only the exact, scoped roster
// match can replace the product in the composer.
export function recipientName(t: Thread, agent: Agent) {
  return (agent.backend === 'openclaw' && t.openClawName) || names[agent.backend];
}

export function recipientHint(t: Thread, query = '') {
  const name = t.openClawName;
  if (!name) return;
  const brand = names.openclaw;
  const foundByBrand = query && brand.toLowerCase().includes(query) && !t.title.toLowerCase().includes(query);
  const person = name !== t.title && name !== brand && name;
  return [person, foundByBrand && brand].filter(Boolean).join(' · ');
}

export function inboxLabels(sessions: Thread[], agents: Agent[], host: string) {
  const faces = new Map(agents.map((a) => [a.id, a]));
  const context = new Map<string, string>();
  return recipientLabels(
    sessions,
    (t) => listTitle(t, faces.get(t.id)!),
    (t) => {
      if (!context.has(t.id)) context.set(t.id, faceLabel(faces.get(t.id)!, agents, host));
      return context.get(t.id)!;
    },
    identity,
  );
}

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
  return formatPreviewLine(text) || '';
}

// The question is often hundreds of characters past the quote. Surface it
// in a one-line preview, but let a match in the original take precedence.
export function draftSnippet(text: string, query: string) {
  const note = quotedMessage(text)?.note.trim();
  if (!note) return text;
  const matches = (s: string) => s.replace(/\s+/g, ' ').toLowerCase().includes(query);
  return query && !matches(note) && matches(text) ? text : note;
}

// The same display line backs search, the inbox and a contact's other sessions.
// The caller supplies only the draft and reply for this exact granted identity.
export function inboxPreview(t: Thread, agent: Agent, draft?: Draft, last?: { time: number; text: string }) {
  const drafts = draftLines(draft && scopedDraft(draft, t.mode, agent.epoch));
  const reply = !t.attention && !t.active && last?.time === t.updated && last.text;
  return { message: reply || previewText(t.preview), drafts };
}

// The submission, next draft and latest reply may coexist. If the search hit
// isn't the usual preview, show the match separately without masking a receipt.
export function matchingLine({ message, drafts }: ReturnType<typeof inboxPreview>, query: string) {
  if (!query) return;
  const contains = (value: string) => value.replace(/\s+/g, ' ').toLowerCase().includes(query);
  const draft = drafts.find((row) => contains(row.label) || contains(row.text));
  if (draft) return draft;
  if (contains(message)) return { label: '消息', text: message };
}
