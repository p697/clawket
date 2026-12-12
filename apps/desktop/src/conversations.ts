import {
  CAPABILITY_MATRIX,
  type AgentQuestion,
  type ChatMessage,
  type SessionDescriptor,
  type SessionFile,
  type SessionFileChunk,
  type SessionHistory,
} from '@clawket/agent-protocol';
import type { Agent, Approval, Device, History, Host, Project, Thread } from './model';

type Row = Record<string, unknown>;
export function object(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
}
export const str = (x: unknown) => (typeof x === 'string' ? x : '');
const project = ({ id, name, available }: Project) => ({ id, name, available });
export function thread(
  d: Device,
  s: SessionDescriptor & {
    canQueue?: boolean;
    label?: string;
    derivedTitle?: string;
    displayName?: string;
    lastMessagePreview?: string;
  },
  queue: boolean,
): Thread {
  if (!str(s.key)) throw Error();
  const blocked = s.canContinue === false || (s.source === 'native' && !s.canContinue);
  const enqueue =
    d.backend === 'codex' &&
    queue &&
    s.canQueue === true &&
    !s.archived &&
    s.source === 'native' &&
    s.canContinue === false &&
    s.continuationBlockedReason === 'in_use';
  return {
    id: d.id,
    key: s.key,
    title: s.title || s.label || s.derivedTitle || s.displayName || '新对话',
    updated: s.lastActivityAt === undefined ? s.updatedAt || 0 : s.lastActivityAt || 0,
    preview: s.preview || s.lastMessagePreview || '',
    active: !!s.hasActiveRun,
    attention: s.attention,
    project: s.project && project(s.project),
    origin: s.nativeOrigin || s.source,
    mode: enqueue
      ? 'queue'
      : blocked || s.archived || s.kind === 'cron' || s.kind === 'subagent'
        ? 'watch'
        : 'send',
    reason: s.continuationBlockedReason,
  };
}
const gateway = (d: Device) => d.backend === 'openclaw' || d.backend === 'hermes';
export const approvalMethod = (d: Device) => (gateway(d) ? 'exec.approval.' : 'approvals.');
export function prompt(d: Device, text: string) {
  return gateway(d) ? { message: text, ...(d.backend === 'openclaw' && { deliver: false }) } : { text };
}
export async function catalog(host: Host, d: Device): Promise<Agent> {
  const caps = CAPABILITY_MATRIX[d.backend];
  const empty = { ...d, sessions: [], projects: [], create: false, images: false };
  if (!d.connected) return empty;
  const rpc = (name: string) => host.call(d.id, name, {});
  try {
    const health = object(await rpc('health').catch(() => null));
    const raw =
      d.backend === 'openclaw'
        ? await host.call(d.id, 'sessions.list', {
            limit: 200,
            includeLastMessage: true,
            includeDerivedTitles: true,
          })
        : await rpc('sessions.list');
    const sessions = Array.isArray(raw) ? raw : object(raw).sessions;
    if (!Array.isArray(sessions)) throw Error();
    const projects = caps.projects && health.projects !== false ? await rpc('projects.list').catch(() => []) : [];
    return {
      ...d,
      sessions: sessions.filter((s) => !s.archived).map((s) => thread(d, s, health.sessionQueue === 1)),
      projects: Array.isArray(projects) ? projects.map(project) : [],
      images: caps.attachments && health.vision === true,
      create: caps.sessionCreate && d.backend !== 'openclaw',
    };
  } catch {
    return { ...empty, connected: false, issue: 'unavailable' };
  }
}
function message(
  m: ChatMessage & { content?: unknown; timestamp?: number; toolName?: string; isError?: boolean },
  i: number,
): ChatMessage {
  const content = m.content;
  const text =
    str(m.text) || str(content) || (Array.isArray(content) ? content.map((b) => str(b?.text)).join('\n') : '');
  const tool =
    m.tool ||
    (m.toolName ? { name: m.toolName, status: m.isError ? ('error' as const) : ('unknown' as const) } : undefined);
  return {
    id: m.id || [m.timestamp, m.role, i].join('-'),
    role: tool ? 'tool' : m.role,
    text: m.artifactDisplayText ?? text,
    timestampMs: m.timestampMs || m.timestamp,
    tool,
    idempotencyKey: m.idempotencyKey,
    attachments: m.attachments?.map(({ type, name, artifactId, content, mimeType }) => ({
      type,
      name,
      artifactId,
      content,
      mimeType,
    })),
  };
}
export async function pending(host: Host, d: Device, sessionKey: string) {
  const caps = CAPABILITY_MATRIX[d.backend];
  let partial = false;
  const list = async (method: string) => {
    try {
      const v = await host.call(d.id, method, { sessionKey });
      if (Array.isArray(v)) return v;
    } catch {
      /* The timeline can still be read. Never substitute an approval. */
    }
    partial = true;
    return [];
  };
  const questions: AgentQuestion[] = caps.agentQuestions ? await list('questions.list') : [];
  const approvals: Approval[] =
    caps.execApproval && d.backend !== 'openclaw'
      ? (await list(approvalMethod(d) + 'list'))
          .filter((x) => !x.sessionKey || x.sessionKey === sessionKey)
          .map((x) => x.approval ?? x)
          .filter((x) => x.kind === 'exec')
      : [];
  return { questions, approvals, partial };
}
export async function history(
  host: Host,
  d: Device,
  sessionKey: string,
  cursor?: string,
  readOnlyPi = false,
): Promise<History> {
  const open = d.backend === 'openclaw';
  const params: Row = { sessionKey, ...(open && { limit: 50 }), ...(d.backend === 'pi' && { artifacts: true }) };
  if (open && cursor?.startsWith('offset:')) {
    const page = object(JSON.parse(cursor.slice(7)));
    if (
      page.key !== sessionKey ||
      !str(page.sessionId) ||
      !Number.isSafeInteger(page.offset) ||
      Number(page.offset) <= 0
    )
      throw Error();
    params.sessionId = page.sessionId;
    params.offset = page.offset;
  } else if (cursor) params.cursor = cursor;
  const raw = (await host.call(d.id, 'chat.history', params)) as SessionHistory & {
    hasMore?: boolean;
    nextOffset?: number;
    sessionId?: string;
    inFlightRun?: SessionHistory['activeRun'];
  };
  let next = raw.nextCursor;
  if (open && raw.hasMore === true) {
    if (!Number.isSafeInteger(raw.nextOffset) || Number(raw.nextOffset) <= 0 || !str(raw.sessionId)) throw Error();
    next = 'offset:' + JSON.stringify({ key: sessionKey, sessionId: raw.sessionId, offset: raw.nextOffset });
  }
  if (raw.key && raw.key !== sessionKey) throw Error();
  const run = raw.activeRun ?? (gateway(d) ? raw.inFlightRun : undefined);
  return {
    messages: raw.messages.map(message),
    cursor: next,
    run:
      run && str(run.runId)
        ? { runId: run.runId, text: str(run.text), stoppable: run.sessionAbortable === true }
        : undefined,
    ...(readOnlyPi ? { questions: [], approvals: [], partial: false } : await pending(host, d, sessionKey)),
  };
}

// Only handles backed by the selected conversation are accepted. Never open a path or URI.
export async function artifact(host: Host, d: Device, sessionKey: string, artifactId: string, check: () => void) {
  const file = (await host.call(d.id, 'clawket.artifacts.open', { sessionKey, artifactId })) as SessionFile;
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > 8 * 1024 ** 2) throw Error();
  const chunks: Buffer[] = [];
  let offset = 0;
  while (offset < file.size) {
    check();
    const piece = (await host.call(d.id, 'clawket.artifacts.read', {
      sessionKey,
      id: file.id,
      offset,
    })) as SessionFileChunk;
    const chunk = Buffer.from(piece.data, 'base64');
    offset += chunk.length;
    if (
      !chunk.length ||
      piece.offset !== offset - chunk.length ||
      piece.total !== file.size ||
      offset > file.size ||
      piece.done !== (file.size === offset) ||
      chunks.length >= 256
    )
      throw Error();
    chunks.push(chunk);
  }
  return { name: file.name, mimeType: file.mimeType, content: Buffer.concat(chunks).toString('base64') };
}
