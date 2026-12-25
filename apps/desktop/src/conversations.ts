import {
  CAPABILITY_MATRIX,
  sessionActivityAt,
  type AgentQuestion,
  type ChatMessage,
  type SessionDescriptor,
  type SessionFile,
  type SessionFileChunk,
  type SessionHistory,
} from '@clawket/agent-protocol';
import {
  OpenClawActivityClock,
  resolveOpenClawActivityAt,
  type OpenClawSessionMapOptions,
} from '../../mobile/src/connection/adapters/gateway-activity';
import { names, isGateway as gateway } from './model';
import { agentIdFromSessionKey } from '../../mobile/src/chat/agentActivity';
import { configuredAgentName } from '../../mobile/src/services/agent-display-name';
import { requestExpired } from '../../mobile/src/chat/request-deadline';
import { createHash } from 'node:crypto';
import type { Archive } from './archive';
import type { Agent, Approval, Device, History, HistoryMessage, Host, Project, Thread } from './model';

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
    lastInteractionAt?: number;
  },
  queue: boolean,
  activity?: OpenClawSessionMapOptions,
): Thread {
  if (!str(s.key)) throw Error();
  const task = gateway(d) && /:(cron|subagent):/.test(s.key);
  const nativeMain = d.backend === 'hermes' && s.key === 'main' && s.source === 'native';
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
    ...(nativeMain && {
      nativeMain: true,
      canStartMain: s.canContinue !== false && !s.archived && s.kind !== 'cron' && s.kind !== 'subagent',
    }),
    title:
      s.title ||
      s.label ||
      s.derivedTitle ||
      s.displayName ||
      (task ? (s.key.includes(':cron:') ? '定时任务' : '子任务') : '新对话'),
    updated: (d.backend === 'openclaw' ? resolveOpenClawActivityAt(s, activity) : sessionActivityAt(s)) ?? 0,
    preview: s.preview || s.lastMessagePreview || '',
    active: !!s.hasActiveRun,
    attention: s.attention,
    project: s.project && project(s.project),
    origin: s.nativeOrigin || s.source,
    mode: enqueue
      ? 'queue'
      : nativeMain || blocked || task || s.archived || s.kind === 'cron' || s.kind === 'subagent'
        ? 'watch'
        : 'send',
    reason: s.continuationBlockedReason,
  };
}
export const approvalMethod = (d: Device) => (gateway(d) ? 'exec.approval.' : 'approvals.');
export function prompt(d: Device, text: string) {
  return gateway(d) ? { message: text, ...(d.backend === 'openclaw' && { deliver: false }) } : { text };
}
// Resolve the same address as Mobile. A new or quiet main conversation
// need not have a row in the Gateway's bounded recent history.
function gatewayThreads(
  d: Device,
  sessions: SessionDescriptor[],
  roster: Row,
  asThread: (session: SessionDescriptor) => Thread,
) {
  const agents = Array.isArray(roster.agents) ? roster.agents.map(object) : [];
  const id =
    str(roster.defaultId).trim() ||
    (agents.some((a) => a.id === 'main') ? 'main' : agents.length === 1 ? str(agents[0]?.id).trim() : '');
  const alias = str(roster.mainKey).trim() || 'main';
  const scoped = alias.startsWith('agent:') ? alias : `agent:${id}:${alias.toLowerCase()}`;
  const key = d.backend === 'hermes' ? 'main' : scoped;
  // Reuse the roster from this connection's catalog. Never infer a name from
  // a recent title or project another Agent's details into a shared session.
  const directory = new Map<string, string | undefined>();
  for (const a of agents) {
    const member = str(a.id);
    if (!member) continue;
    const name = configuredAgentName({ identity: { name: str(object(a.identity).name) }, name: str(a.name) });
    directory.set(member, directory.has(member) ? undefined : name);
  }
  function recipient(key: string, s?: SessionDescriptor & { agentId?: string }) {
    if (d.backend !== 'openclaw' || (s?.kind && s.kind !== 'direct' && s.kind !== 'main')) return;
    if (!/^agent:[^:\s]+:.+/.test(key) || /:(cron|subagent|group|channel):/.test(key)) return;
    const member = agentIdFromSessionKey(key);
    if (!member || (s?.agentId && member !== s.agentId)) return;
    return directory.get(member);
  }
  const rows = sessions.map((session) => {
    const t = asThread(session);
    const name = recipient(t.key, session);
    if (name) t.openClawName = name;
    return t;
  });
  // A failed or ambiguous roster isn't evidence that this is a stock Gateway.
  // Keep explicitly listed sessions accessible, but don't invent a writable target.
  if (
    d.backend === 'openclaw' &&
    ((!id && !alias.startsWith('agent:')) || !/^agent:[^:\s]+:.+/.test(key) || /:(cron|subagent):/.test(key))
  )
    return rows;
  const existing = rows.find((t) => t.key === key);
  const name = existing ? existing.openClawName : recipient(key);
  const main: Thread = {
    id: d.id,
    key,
    updated: 0,
    preview: '',
    active: false,
    mode: 'send',
    ...existing,
    ...(name && { openClawName: name }),
    title: name || names[d.backend],
    project: undefined,
    direct: 'main',
  };
  const others: Thread[] = rows
    .filter((t) => t.key !== key)
    .map((t) => ({
      ...t,
      project: undefined,
      direct: 'other',
    }));
  return [main, ...others];
}
export async function catalog(host: Host, d: Device, clock?: OpenClawActivityClock): Promise<Agent> {
  const caps = CAPABILITY_MATRIX[d.backend];
  const empty = { ...d, sessions: [], projects: [], create: false, images: false };
  if (!d.connected) return empty;
  const rpc = (name: string) => host.call(d.id, name, {});
  try {
    const health = object(await rpc('health').catch(() => null));
    const multi =
      Array.isArray(health.capabilities) && health.capabilities.includes('hermes.multi-session.v2');
    const legacy = d.backend === 'hermes' && !multi && health.status === 'ok';
    const [raw, roster] = await Promise.all([
      legacy
        ? []
        : gateway(d)
          ? host.call(d.id, 'sessions.list', {
              limit: 200,
              ...(d.backend === 'openclaw' && { includeLastMessage: true, includeDerivedTitles: true }),
            })
          : rpc('sessions.list'),
      d.backend === 'openclaw' ? rpc('agents.list').catch(() => null) : null,
    ]);
    const sessions = Array.isArray(raw) ? raw : object(raw).sessions;
    if (!Array.isArray(sessions)) throw Error();
    const projects =
      caps.projects && health.projects !== false ? await rpc('projects.list').catch(() => []) : [];
    const activity = d.backend === 'openclaw' ? (clock ?? new OpenClawActivityClock()).observe(sessions) : undefined;
    const rows = sessions.filter((s) => !s.archived);
    const asThread = (s: SessionDescriptor) => thread(d, s, health.sessionQueue === 1, activity);
    const threads = gateway(d) ? gatewayThreads(d, rows, object(roster), asThread) : rows.map(asThread);
    const missing = gateway(d) && !threads.some((t) => t.direct === 'main');
    return {
      ...d,
      ...(missing && { issue: 'main_unavailable' }),
      sessions: threads,
      projects: Array.isArray(projects) ? projects.map(project) : [],
      images: caps.attachments && health.vision === true,
      create: !missing && caps.sessionCreate && (d.backend !== 'hermes' || multi),
    };
  } catch {
    return { ...empty, connected: false, issue: 'unavailable' };
  }
}
function blockText(content: unknown): string {
  if (!Array.isArray(content)) return str(content);
  return content
    .map(object)
    .filter((b) => !b.type || ['text', 'input_text', 'output_text'].includes(str(b.type)))
    .map((b) => str(b.text))
    .filter(Boolean)
    .join('\n');
}
function message(
  m: ChatMessage & { content?: unknown; timestamp?: number; toolName?: string; isError?: boolean },
  i: number,
  open: boolean,
): ChatMessage {
  const content = m.content;
  const text =
    str(m.text) ||
    (open
      ? blockText(content)
      : str(content) || (Array.isArray(content) ? content.map((b) => str(b?.text)).join('\n') : ''));
  const tool =
    m.tool ||
    (m.toolName
      ? { name: m.toolName, status: m.isError ? ('error' as const) : ('unknown' as const) }
      : undefined);
  return {
    id: m.id || [m.timestamp, m.role, i].join('-'),
    role: tool ? 'tool' : m.role,
    text: m.artifactDisplayText ?? text,
    timestampMs: m.timestampMs || m.timestamp,
    ...(m.startsTurn === true && { startsTurn: true as const }),
    tool,
    // OpenClaw stores the user turn as <client run ID>:user. Only normalize
    // our UUID-shaped echoes, never collapse two distinct sends with identical text.
    idempotencyKey:
      open && m.role === 'user' && !tool && typeof m.idempotencyKey === 'string'
        ? m.idempotencyKey.replace(
            /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}):user$/,
            '$1',
          )
        : m.idempotencyKey,
    attachments: m.attachments?.map(({ type, name, artifactId, content, mimeType }) => ({
      type,
      name,
      artifactId,
      content,
      mimeType,
    })),
  };
}
// One Gateway event can contain prose, calls, or nested tool results.
// Never stringify private reasoning or display an empty markdown bubble.
function embeddedFiles(blocks: Row[]): NonNullable<ChatMessage['attachments']> {
  return blocks.flatMap<NonNullable<ChatMessage['attachments']>[number]>((raw) => {
    const kind = str(raw.type);
    if (!['attachment', 'image', 'image_url', 'file', 'video', 'audio'].includes(kind)) return [];
    const b = kind === 'attachment' ? object(raw.attachment) : raw;
    const source = object(b.source);
    const artifactId = str(b.artifactId).trim();
    if (artifactId.length > 512) return [];
    const mimeType =
      str(b.mimeType) || str(b.mime_type) || str(source.media_type) || 'application/octet-stream';
    const name = str(b.name) || str(b.fileName) || str(b.label) || str(b.alt);
    const content = str(b.data) || str(source.data) || str(b.content);
    // Never forward ticket URLs or fetch remote media.
    return [
      {
        type: kind === 'image' || kind === 'image_url' ? 'image' : 'file',
        mimeType,
        name: name || undefined,
        ...(artifactId ? { artifactId } : content ? { content } : {}),
      },
    ];
  });
}
type GatewayRow = Parameters<typeof message>[0];
export function gatewayMessages(rows: unknown[]): HistoryMessage[] {
  // One transcript event can project multiple text siblings and tool calls.
  const siblings = new Map<string, number>();
  return rows.flatMap((value, index) => {
    const m = value as GatewayRow;
    const raw = object(m);
    const stable = str(object(raw.__openclaw).id) || str(raw.id);
    const order = siblings.get(stable) ?? 0;
    if (stable) siblings.set(stable, order + 1);
    return openClawRows(m, index, stable && order ? stable + ':row:' + order : stable);
  });
}
export const fingerprint = (session: string) => createHash('sha256').update(session).digest('hex');

function openClawRows(m: GatewayRow, index: number, stable: string): HistoryMessage[] {
  const raw = object(m);
  if (raw.display === false) return [];
  const base = message(m, index, true);
  const meta = object(raw.__openclaw);
  if (stable) base.id = 'gw:' + stable;
  if (!base.timestampMs && typeof meta.recordTimestampMs === 'number')
    base.timestampMs = meta.recordTimestampMs;
  if (base.role === 'system' && (meta.kind === 'reset' || meta.kind === 'compaction')) {
    return [
      {
        id: base.id,
        role: 'system',
        timestampMs: base.timestampMs,
        boundary: meta.kind,
        text: meta.kind === 'reset' ? 'OpenClaw 已开始新的上下文' : 'OpenClaw 已压缩上下文',
      },
    ];
  }
  const result: ChatMessage[] = [];
  const blocks = Array.isArray(m.content) ? m.content.map(object) : [];
  const files = embeddedFiles(blocks).filter(
    (f) =>
      !base.attachments?.some((a) =>
        f.artifactId ? a.artifactId === f.artifactId : !!f.content && f.content === a.content,
      ),
  );
  if (files.length) base.attachments = [...(base.attachments ?? []), ...files];
  const tool = (b: Row, output: boolean, i: number): ChatMessage => {
    const text = output ? blockText(b.content) || str(b.text) : '';
    return {
      id: base.id + ':tool:' + i,
      role: 'tool',
      text: '',
      timestampMs: base.timestampMs,
      tool: {
        name: str(b.toolName) || str(b.name) || '工具',
        callId:
          str(b.toolCallId) ||
          str(b.tool_use_id) ||
          str(b.tool_call_id) ||
          (!output || b !== raw ? str(b.id) : undefined) ||
          undefined,
        status:
          b.isError === true || b.is_error === true
            ? 'error'
            : output && (b.isError === false || b.is_error === false)
              ? 'success'
              : 'unknown',
        ...(output ? { output: text || (b.output ?? b.result) } : { input: b.arguments ?? b.input }),
      },
    };
  };
  if (str(raw.role).toLowerCase().replaceAll('_', '') === 'toolresult' || (m.toolName && !m.tool)) {
    const row = tool(raw, true, 0);
    row.attachments = base.attachments;
    return [row];
  }
  if (base.text.trim() || base.attachments?.length || base.tool) {
    if (!['assistant', 'user', 'tool', 'system'].includes(base.role)) base.role = 'system';
    result.push(base);
  }
  blocks.forEach((b, i) => {
    const kind = str(b.type).toLowerCase().replaceAll('_', '');
    if (kind === 'toolcall' || kind === 'tooluse') result.push(tool(b, false, i));
    if (kind === 'toolresult') result.push(tool(b, true, i));
  });
  return result;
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
  // These calls belong to the Bridge. An OpenClaw Gateway names its own, which only the phone speaks.
  const bridge = d.backend !== 'openclaw';
  const questions: AgentQuestion[] =
    caps.agentQuestions && bridge ? await list('questions.list') : [];
  const approvals: Approval[] =
    caps.execApproval && bridge
      ? (await list(approvalMethod(d) + 'list'))
          .filter((x) => !x.sessionKey || x.sessionKey === sessionKey)
          .map((x) => x.approval ?? x)
          .filter((x) => x.kind === 'exec')
      : [];
  // A host can keep returning a timed-out request while it cleans up.
  const now = Date.now();
  return {
    questions: questions.filter((q) => !requestExpired(q.expiresAtMs, now)),
    approvals: approvals.filter((a) => !requestExpired(a.expiresAtMs, now)),
    partial,
  };
}
export async function history(
  host: Host,
  d: Device,
  sessionKey: string,
  cursor?: string,
  readOnlyPi = false,
  archive?: Archive,
): Promise<History> {
  const open = d.backend === 'openclaw';
  const params: Row = {
    sessionKey,
    ...(open && { limit: 50 }),
    ...(d.backend === 'pi' && { artifacts: true }),
  };
  let expectedSession: string | undefined;
  let resetRef: string | undefined;
  if (cursor?.startsWith('archive:') && open) {
    if (!archive) throw Error();
    return archive.earlier(sessionKey, cursor);
  }
  if (open && cursor?.startsWith('offset:')) {
    const page = object(JSON.parse(cursor.slice(7)));
    if (
      page.key !== sessionKey ||
      !str(page.sessionId) ||
      !Number.isSafeInteger(page.offset) ||
      Number(page.offset) <= 0
    )
      throw Error();
    // Gateway requires a messageId when a wire sessionId is present; offset
    // cannot be combined with messageId. Verify the physical transcript on return.
    if (page.reset && !archive) throw Error();
    resetRef = str(page.reset) || undefined;
    expectedSession = str(page.sessionId);
    params.offset = page.offset;
  } else if (cursor) params.cursor = cursor;
  const raw = (await host.call(d.id, 'chat.history', params)) as SessionHistory & {
    hasMore?: boolean;
    nextOffset?: number;
    sessionId?: string;
    inFlightRun?: SessionHistory['activeRun'];
  };
  if (
    open &&
    ((expectedSession &&
      (raw.sessionId !== expectedSession ||
        object(raw).windowReset === true ||
        (object(raw).offset !== undefined && object(raw).offset !== params.offset))) ||
      (object(raw).sessionKey && object(raw).sessionKey !== sessionKey))
  )
    throw Object.assign(Error(), { code: 'history_changed' });
  if (raw.key && raw.key !== sessionKey) throw Error();
  if (open && !cursor && archive) archive.resume(sessionKey, str(raw.sessionId));
  const { before, reset } =
    open && archive && str(raw.sessionId)
      ? archive.window(sessionKey, str(raw.sessionId), raw.messages, resetRef)
      : { before: undefined, reset: undefined };
  let next = open && raw.hasMore === false ? undefined : raw.nextCursor;
  if (open && raw.hasMore === true) {
    if (
      !Number.isSafeInteger(raw.nextOffset) ||
      Number(raw.nextOffset) <= Number(params.offset ?? 0) ||
      !str(raw.sessionId)
    )
      throw Error();
    next =
      'offset:' +
      JSON.stringify({ key: sessionKey, sessionId: raw.sessionId, offset: raw.nextOffset, reset });
  }
  const messages: HistoryMessage[] = open
    ? gatewayMessages(raw.messages)
    : raw.messages.map((row, i) => ({
        ...message(row, i, false),
        ...(!row.id && { temporaryId: true }),
      }));
  // DeepSeek Harness projects the first matching text fingerprint from
  // the entire log, even if that prompt is no longer on this page. It
  // cannot confirm a send. Only the explicit prompt receipt can do so.
  const seen = new Set<string>();
  for (const row of messages) {
    if (row.role !== 'user' || !row.idempotencyKey) continue;
    if (d.backend === 'deepseek-harness' || seen.has(row.idempotencyKey)) delete row.idempotencyKey;
    else seen.add(row.idempotencyKey);
  }
  if (reset && !next) next = reset;
  const run = raw.activeRun ?? (gateway(d) ? raw.inFlightRun : undefined);
  return {
    messages,
    before,
    transcript: str(raw.sessionId) ? fingerprint(str(raw.sessionId)) : undefined,
    cursor: next,
    run:
      run && str(run.runId)
        ? { runId: run.runId, text: str(run.text), stoppable: run.sessionAbortable === true }
        : undefined,
    ...(readOnlyPi ? { questions: [], approvals: [], partial: false } : await pending(host, d, sessionKey)),
  };
}

// Only handles backed by the selected conversation are accepted. Never open a path or URI.
export async function artifact(
  host: Host,
  d: Device,
  sessionKey: string,
  artifactId: string,
  check: () => void,
) {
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
