import type { ChatMessage } from '@clawket/agent-protocol';
import type { RecipientLabel } from '../../mobile/src/chat/recipientLabels';
import { isSystemPrompt } from '../../mobile/src/chat/turn-model';
import { identity, names, type Agent, type Thread } from './model';

export type FilePart = NonNullable<ChatMessage['attachments']>[number];
type FileGroup = { title: string; files: FilePart[] };

// Use the shared transcript, before local pending messages are inserted.
// A user row can come from another participant or device, including on web.
export function fileGroups(history: ChatMessage[]) {
  const received: FileGroup = { title: 'Agent 提供', files: [] };
  const sent: FileGroup = { title: '发给 Agent', files: [] };
  const events: FileGroup = { title: '系统附件', files: [] };
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i];
    if (!row.attachments?.length) continue;
    const group =
      row.role === 'system' || isSystemPrompt(row) ? events : row.role === 'user' ? sent : received;
    for (const file of row.attachments) group.files.push(file);
  }
  return [received, sent, events].filter((group) => group.files.length);
}

// Only keep a compact name preview in the index. Opening a group always
// returns to its conversation to read files under the current grant.
export function filePreviews(groups: FileGroup[]) {
  return groups.map(({ title, files }) => {
    const first = files[0];
    const name = first.name?.trim().slice(0, 120) || (first.type === 'image' ? '图片' : '附件');
    return title + ' · ' + name + (files.length > 1 ? ' 等 ' + files.length + ' 项' : '');
  });
}

export function fileScope(t: Thread, agent: Agent) {
  return JSON.stringify([identity(t), agent.epoch ?? 0, t.project?.id]);
}

export function fileSource(t: Thread, agent: Agent, label?: RecipientLabel) {
  const product = label?.text || names[agent.backend];
  const name = t.direct === 'main' && product === t.title && !label ? '主对话' : product;
  return [
    name + (label?.ordinal ? ' #' + label.ordinal : ''),
    t.project?.name,
    agent.machine && !product.includes(agent.machine) && agent.machine,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function imageRestriction(queue: boolean, images: boolean) {
  if (queue) return 'Codex 原队列只支持文字。可移除图片再排队，或等对话恢复后发送图文。';
  if (!images) return '当前对话暂不支持图片。图片已保留，移除后可只发文字。';
}
